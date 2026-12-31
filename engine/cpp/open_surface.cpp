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
#include <TopExp.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <cstdio>
#include <limits>
#include <optional>
#include <stdexcept>
#include <vector>

using emscripten::val;

namespace {

// How closely the polyline of an open edge follows its curve: the largest turn
// between two segments (rad), and the chord height as a fraction of the model.
constexpr double MAX_TURN = 0.1;
constexpr double RELATIVE_CHORD = 1e-3;

struct OpenEdge {
    TopoDS_Edge edge;
    std::vector<gp_Pnt> polyline;
    // Points on the curve where the distance to the other edges is measured:
    // the polyline's and one between each two of them, since the ends of an edge
    // are usually ends of its neighbours too.
    std::vector<gp_Pnt> samples;
    Bnd_Box box;
};

std::vector<OpenEdge> open_edges(const TopoDS_Shape& sewn, double diagonal) {
    TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
    TopExp::MapShapesAndAncestors(sewn, TopAbs_EDGE, TopAbs_FACE, edge_faces);
    std::vector<OpenEdge> open;
    for (int i = 1; i <= edge_faces.Extent(); ++i) {
        if (!is_open_edge(edge_faces.FindKey(i), edge_faces.FindFromIndex(i)))
            continue;
        OpenEdge entry;
        entry.edge = TopoDS::Edge(edge_faces.FindKey(i));
        const BRepAdaptor_Curve curve(entry.edge);
        const GCPnts_TangentialDeflection points(curve, MAX_TURN, RELATIVE_CHORD * diagonal);
        for (int k = 1; k <= points.NbPoints(); ++k) {
            if (k > 1)
                entry.samples.push_back(
                    curve.Value(0.5 * (points.Parameter(k - 1) + points.Parameter(k))));
            entry.polyline.push_back(points.Value(k));
            entry.samples.push_back(points.Value(k));
            entry.box.Add(points.Value(k));
        }
        open.push_back(entry);
    }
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

// The widest distance from an open edge to the nearest other one. The polylines
// find the pair, the curves themselves give its distance. The edge nearest to
// one sample is tried first for the next, so the boxes rule out most others.
// 0 when the import's sewing left no edge open.
std::optional<double> widest_gap(const std::vector<OpenEdge>& edges) {
    if (edges.empty())
        return 0.0;
    if (edges.size() < 2)
        return std::nullopt;
    double widest = 0.0;
    for (size_t e = 0; e < edges.size(); ++e) {
        size_t nearest_edge = e == 0 ? 1 : 0;
        double furthest = -1.0;
        gp_Pnt furthest_point;
        size_t furthest_edge = nearest_edge;
        for (const gp_Pnt& p : edges[e].samples) {
            double nearest = distance_to_polyline(p, edges[nearest_edge].polyline);
            for (size_t other = 0; other < edges.size(); ++other) {
                if (other == e || distance_to_box(p, edges[other].box) >= nearest)
                    continue;
                const double distance = distance_to_polyline(p, edges[other].polyline);
                if (distance < nearest) {
                    nearest = distance;
                    nearest_edge = other;
                }
            }
            if (nearest > furthest) {
                furthest = nearest;
                furthest_point = p;
                furthest_edge = nearest_edge;
            }
        }
        widest = std::max(widest, distance_to_edge(furthest_point, edges[furthest_edge].edge));
    }
    return widest;
}

std::vector<OpenEdge> open_edges_after_import_sewing(const TopoDS_Shape& shape) {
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
    const std::vector<OpenEdge> edges = open_edges_after_import_sewing(shape);
    std::vector<double> segments;
    for (const OpenEdge& edge : edges)
        for (size_t k = 1; k < edge.polyline.size(); ++k)
            for (const gp_Pnt& p : {edge.polyline[k - 1], edge.polyline[k]})
                segments.insert(segments.end(), {p.X(), p.Y(), p.Z()});
    const std::optional<double> gap = widest_gap(edges);
    (void)printf("[occt] open surface: %d open edge(s), widest gap %s\n",
                 static_cast<int>(edges.size()), gap ? (mm(*gap) + " mm").c_str() : "none");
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

    const std::optional<double> gap = widest_gap(open_edges_after_import_sewing(shape));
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
        !open_edges(sewn.shape, shape_bbox_diagonal(shape)).empty())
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
