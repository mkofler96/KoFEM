// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// See open_surface.h.

#include "open_surface.h"

#include "cad_io.h"
#include "geometry_cache.h"
#include "geometry_tolerance.h"
#include "json_util.h"
#include "wasm_util.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>
#include <optional>
#include <stdexcept>
#include <vector>

using emscripten::val;

namespace {

// How closely the polyline of an open edge follows its curve: the largest turn
// between two segments (rad), and the chord height as a fraction of the model.
constexpr double MAX_TURN = 0.1;
constexpr double RELATIVE_CHORD = 1e-3;

// A free boundary: open edges joined end to end, as one polyline.
struct Boundary {
    std::vector<gp_Pnt> points;  // the first one again at the end when it is closed
    std::vector<gp_Pnt> middle;  // on the curve, of each segment points[k] to points[k + 1]
    std::vector<size_t> edge;    // of each segment
    bool closed = false;
};

struct OpenEdge {
    TopoDS_Edge edge;
    std::vector<gp_Pnt> polyline;
    std::vector<gp_Pnt> middle;  // on the curve, of each segment of the polyline
    Bnd_Box box;
    size_t boundary = 0;
};

struct OpenEdges {
    std::vector<OpenEdge> edges;
    std::vector<Boundary> boundaries;
};

// Follow the open edges from vertex to vertex.
void join_boundaries(OpenEdges& open) {
    TopTools_IndexedMapOfShape vertices;
    std::vector<std::array<int, 2>> ends;
    std::map<int, std::vector<size_t>> edges_at;
    for (size_t e = 0; e < open.edges.size(); ++e) {
        const TopoDS_Edge& edge = open.edges[e].edge;
        ends.push_back({vertices.Add(TopExp::FirstVertex(edge)),
                        vertices.Add(TopExp::LastVertex(edge))});
        for (const int vertex : ends.back())
            edges_at[vertex].push_back(e);
    }
    std::vector<bool> used(open.edges.size(), false);
    for (size_t first = 0; first < open.edges.size(); ++first) {
        if (used[first])
            continue;
        Boundary boundary;
        const int start = ends[first][0];
        int at = start;
        std::optional<size_t> next = first;
        while (next) {
            const size_t e = *next;
            used[e] = true;
            open.edges[e].boundary = open.boundaries.size();
            std::vector<gp_Pnt> line = open.edges[e].polyline;
            const bool forward = ends[e][0] == at;
            std::vector<gp_Pnt> middle = open.edges[e].middle;
            if (!forward) {
                std::reverse(line.begin(), line.end());
                std::reverse(middle.begin(), middle.end());
            }
            boundary.middle.insert(boundary.middle.end(), middle.begin(), middle.end());
            boundary.points.insert(boundary.points.end(),
                                   line.begin() + (boundary.points.empty() ? 0 : 1), line.end());
            boundary.edge.resize(boundary.points.size() - 1, e);
            at = ends[e][forward ? 1 : 0];
            const std::vector<size_t>& candidates = edges_at[at];
            const auto unused = std::find_if(candidates.begin(), candidates.end(),
                                             [&](size_t c) { return !used[c]; });
            next = at == start || unused == candidates.end() ? std::nullopt
                                                             : std::optional<size_t>(*unused);
        }
        boundary.closed = at == start;
        open.boundaries.push_back(boundary);
    }
}

OpenEdges open_edges(const TopoDS_Shape& sewn, double diagonal) {
    TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
    TopExp::MapShapesAndAncestors(sewn, TopAbs_EDGE, TopAbs_FACE, edge_faces);
    OpenEdges open;
    for (int i = 1; i <= edge_faces.Extent(); ++i) {
        if (!is_open_edge(edge_faces.FindKey(i), edge_faces.FindFromIndex(i)))
            continue;
        OpenEdge entry;
        entry.edge = TopoDS::Edge(edge_faces.FindKey(i));
        const BRepAdaptor_Curve curve(entry.edge);
        const GCPnts_TangentialDeflection points(curve, MAX_TURN, RELATIVE_CHORD * diagonal);
        for (int k = 1; k <= points.NbPoints(); ++k) {
            if (k > 1)
                entry.middle.push_back(
                    curve.Value(0.5 * (points.Parameter(k - 1) + points.Parameter(k))));
            entry.polyline.push_back(points.Value(k));
            entry.box.Add(points.Value(k));
        }
        open.edges.push_back(entry);
    }
    join_boundaries(open);
    return open;
}

double distance_to_segment(const gp_Pnt& p, const gp_Pnt& a, const gp_Pnt& b) {
    const gp_Vec along(a, b);
    const double length2 = along.SquareMagnitude();
    if (length2 == 0.0)
        return p.Distance(a);
    const double t = std::clamp(gp_Vec(a, p).Dot(along) / length2, 0.0, 1.0);
    return p.Distance(a.Translated(along.Multiplied(t)));
}

double distance_to_polyline(const gp_Pnt& p, const std::vector<gp_Pnt>& line) {
    double nearest = std::numeric_limits<double>::infinity();
    for (size_t k = 1; k < line.size(); ++k)
        nearest = std::min(nearest, distance_to_segment(p, line[k - 1], line[k]));
    return nearest;
}

double distance_to_box(const gp_Pnt& p, const Bnd_Box& box) {
    Bnd_Box point;
    point.Set(p);
    return point.Distance(box);
}

double distance_to_edge(const gp_Pnt& p, const TopoDS_Edge& edge) {
    BRepExtrema_DistShapeShape extrema(BRepBuilderAPI_MakeVertex(p).Vertex(), edge);
    if (!extrema.IsDone() || extrema.NbSolution() == 0)
        throw std::runtime_error("open_surface: couldn't measure how far apart two edges are");
    return extrema.Value();
}

// Where on a segment the way across is measured: in the middle and just inside
// the ends. Not at the ends themselves: a corner belongs to two sides, and
// neither lies across from it.
constexpr std::array<double, 3> MEASURED_AT = {1e-3, 0.5, 1.0 - 1e-3};
constexpr size_t MIDDLE = 1;

gp_Pnt measuring_point(const Boundary& boundary, size_t segment, size_t which) {
    if (which == MIDDLE)
        return boundary.middle[segment];
    const gp_XYZ& from = boundary.points[segment].XYZ();
    const gp_XYZ& to = boundary.points[segment + 1].XYZ();
    return from + MEASURED_AT[which] * (to - from);
}

// The way across an opening from a point of its boundary.
struct Crossing {
    double distance = std::numeric_limits<double>::infinity();
    size_t edge = 0;  // the one on the other side
};

// How far the boundary gets from p between segment `on`, which p lies on, and
// each other segment, going forwards or backwards.
std::vector<double> reach_before(const Boundary& boundary, const gp_Pnt& p, size_t on,
                                 bool forward) {
    const size_t n = boundary.edge.size();
    std::vector<double> reach(n, std::numeric_limits<double>::infinity());
    double so_far = 0.0;
    for (size_t step = 1; step < n; ++step) {
        const size_t k = (forward ? on + step : on + n - step) % n;
        if (!boundary.closed && (forward ? k < on : k > on))
            break;
        so_far = std::max(so_far, p.Distance(boundary.points[forward ? k : k + 1]));
        reach[k] = so_far;
    }
    return reach;
}

// The way from point p on segment `on` of a boundary across to another part of
// the same boundary. Along one side of an opening the boundary leads straight to
// every point, so a point counts as across only if the boundary, followed to it
// either way, first gets farther from p than the point is. Without that, the
// way across a hole would be the way to its next corner.
Crossing cross_own_boundary(const Boundary& boundary, const gp_Pnt& p, size_t on) {
    const std::vector<double> ahead = reach_before(boundary, p, on, true);
    const std::vector<double> behind = reach_before(boundary, p, on, false);
    Crossing crossing;
    for (size_t k = 0; k < boundary.edge.size(); ++k) {
        if (k == on)
            continue;
        const double distance =
            distance_to_segment(p, boundary.points[k], boundary.points[k + 1]);
        if (distance < crossing.distance &&
            std::min(ahead[k], behind[k]) > distance * (1.0 + Precision::Confusion()))
            crossing = {distance, boundary.edge[k]};
    }
    return crossing;
}

// The distance from p to an edge on the curve itself. The polyline it was found
// with is off by up to the chord height; a larger difference means that
// another part of the edge is nearer, which is not the way across.
double on_the_curve(const gp_Pnt& p, const Crossing& crossing, const OpenEdges& open,
                    double chord) {
    const double exact = distance_to_edge(p, open.edges[crossing.edge].edge);
    return std::abs(exact - crossing.distance) <= 2.0 * chord ? exact : crossing.distance;
}

// The longest way across from any measuring point of a boundary, to the rest of
// it or to another one. The edge nearest to one point is tried first for the
// next, so the boxes rule out most others.
double widest_crossing(const OpenEdges& open, size_t index, double chord) {
    const Boundary& boundary = open.boundaries[index];
    double widest = 0.0;
    size_t hint = 0;
    for (size_t on = 0; on < boundary.edge.size(); ++on)
        for (size_t which = 0; which < MEASURED_AT.size(); ++which) {
            const gp_Pnt p = measuring_point(boundary, on, which);
            Crossing crossing = cross_own_boundary(boundary, p, on);
            auto try_edge = [&](size_t e) {
                const OpenEdge& edge = open.edges[e];
                if (edge.boundary == index || distance_to_box(p, edge.box) >= crossing.distance)
                    return;
                const double distance = distance_to_polyline(p, edge.polyline);
                if (distance < crossing.distance) {
                    crossing = {distance, e};
                    hint = e;
                }
            };
            try_edge(hint);
            for (size_t e = 0; e < open.edges.size(); ++e)
                try_edge(e);
            if (!std::isfinite(crossing.distance))
                return crossing.distance;
            widest = std::max(widest, on_the_curve(p, crossing, open, chord));
        }
    return widest;
}

double length_of(const std::vector<gp_Pnt>& line) {
    double length = 0.0;
    for (size_t k = 1; k < line.size(); ++k)
        length += line[k - 1].Distance(line[k]);
    return length;
}

// How far apart the faces are where they do not meet: the longest way across
// from any boundary. 0 when no edge is open. None when the opening is not a
// gap between two sides but a missing face: a point of a boundary has no
// other side, or the sides are so far apart that joining them would also join
// the two ends of an edge. Sewing gives every vertex the width of the gap as its
// tolerance, so the ends of an edge shorter than twice that are one point.
std::optional<double> widest_gap(const OpenEdges& open, double diagonal) {
    double widest = 0.0;
    for (size_t b = 0; b < open.boundaries.size(); ++b)
        widest = std::max(widest, widest_crossing(open, b, RELATIVE_CHORD * diagonal));
    const bool two_sides =
        std::all_of(open.edges.begin(), open.edges.end(), [&](const OpenEdge& edge) {
            return length_of(edge.polyline) > 2.0 * widest;
        });
    return two_sides ? std::optional<double>(widest) : std::nullopt;
}

OpenEdges open_edges_after_import_sewing(const TopoDS_Shape& shape) {
    const SewnFaces sewn = sew_faces(shape, import_sewing_tolerance(shape));
    if (sewn.shape.IsNull())
        throw std::runtime_error("open_surface: sewing the faces returned no shape");
    return open_edges(sewn.shape, shape_bbox_diagonal(shape));
}

constexpr const char* NOT_CLOSED =
    "The gaps couldn't be closed: the faces still don't enclose a solid. "
    "Close the part in CAD and import it again.";

}  // namespace

val describe_open_surface(const TopoDS_Shape& shape) {
    const OpenEdges open = open_edges_after_import_sewing(shape);
    std::vector<double> segments;
    for (const OpenEdge& edge : open.edges)
        for (size_t k = 1; k < edge.polyline.size(); ++k)
            for (const gp_Pnt& p : {edge.polyline[k - 1], edge.polyline[k]})
                segments.insert(segments.end(), {p.X(), p.Y(), p.Z()});
    const std::optional<double> gap = widest_gap(open, shape_bbox_diagonal(shape));
    (void)printf("[occt] open surface: %d open edge(s), widest gap %s\n",
                 static_cast<int>(open.edges.size()), gap ? (mm(*gap) + " mm").c_str() : "none");
    (void)fflush(stdout);

    val result = val::object();
    result.set("edges", float64_array(segments));
    result.set("gap", gap ? val(*gap) : val::null());
    return result;
}

val close_gaps(const std::string& opts_json) {
    const double max_gap = jdouble(parse_json(opts_json), "maxGap", 0.0);
    if (!(max_gap > 0.0))
        throw std::runtime_error("close_gaps: maxGap must be a positive width in mm");
    const int n_bodies = count_solids(cached_shape());
    const TopoDS_Shape& shape = n_bodies > 0 ? cached_left_out() : cached_shape();
    if (shape.IsNull())
        throw std::runtime_error("The part is already a closed solid: it has no gaps to close.");

    const std::optional<double> gap =
        widest_gap(open_edges_after_import_sewing(shape), shape_bbox_diagonal(shape));
    if (!gap)
        throw std::runtime_error(NOT_CLOSED);
    if (*gap > max_gap)
        throw std::runtime_error("The gaps are up to " + mm(*gap) + " mm wide, wider than the " +
                                 mm(max_gap) +
                                 " mm that may be closed here. Close them in CAD and import "
                                 "the part again.");

    // Edges closer than the import tolerance already count as one, so that is
    // the margin on the measured gap.
    const SewnFaces sewn = sew_faces(shape, *gap + import_sewing_tolerance(shape));
    if (sewn.shape.IsNull() || sewn.deleted_faces > 0 ||
        !open_edges(sewn.shape, shape_bbox_diagonal(shape)).edges.empty())
        throw std::runtime_error(NOT_CLOSED);
    const ClosedBodies solids = solids_of_closed_shells(sewn.shape);
    if (solids.bodies.IsNull() || !solids.left_out.IsNull())
        throw std::runtime_error(NOT_CLOSED);
    const TopoDS_Shape closed = heal_shape(solids.bodies);
    if (!BRepCheck_Analyzer(closed).IsValid())
        throw std::runtime_error(
            "Closing the gaps left invalid geometry. Close them in CAD and import the part "
            "again.");
    (void)printf("[occt] closed gaps up to %s mm\n", mm(*gap).c_str());
    (void)fflush(stdout);

    // Surface-only geometry was one body before; next to closed ones, every
    // solid made here is new.
    std::vector<int> sources(static_cast<size_t>(count_solids(closed)), 0);
    if (n_bodies == 0)
        sources.front() = 1;
    for (int body = n_bodies; body >= 1; --body)
        sources.insert(sources.begin(), body);
    const std::vector<uint8_t> bytes =
        step_bytes(n_bodies == 0 ? closed : compound_of({cached_shape(), closed}));
    // As for a split: the edit lives in the returned file from here on.
    free_geometry_cache();

    val result = val::object();
    result.set("bytes", uint8_array(bytes));
    result.set("bodySources", val::array(sources));
    return result;
}
