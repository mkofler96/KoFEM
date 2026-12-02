// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam regions: the end-face pairs of a body, the prism check along each, and
// the section's size. See beam_region.h.

#include "beam_region.h"

#include "cad_io.h"
#include "geometry_cache.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GProp_GProps.hxx>
#include <GeomAbs_CurveType.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <GeomLib_IsPlanarSurface.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>
#include <gp.hxx>
#include <gp_Dir.hxx>
#include <gp_Pln.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using emscripten::val;

namespace {

constexpr const char* kCaller = "beam_region";
// Lengths and areas agree within this fraction of the body's size, as in
// plane_basis.
constexpr double kRelativeTolerance = 1e-6;
// Unit directions are parallel when |a·b| is within this of 1, perpendicular
// when |a·b| is below it, as in plane_basis.
constexpr double kParallel = 1e-9;
constexpr double kDegreesPerRadian = 180.0 / M_PI;

enum class Refusal {
    NoEndFaces,
    EndsNotParallel,
    SectionChanges,
    SideCurved,
    EndSplit,
    NotSlender,
};

const char* reason_code(Refusal reason) {
    switch (reason) {
        case Refusal::NoEndFaces: return "no_end_faces";
        case Refusal::EndsNotParallel: return "ends_not_parallel";
        case Refusal::SectionChanges: return "section_changes";
        case Refusal::SideCurved: return "side_curved";
        case Refusal::EndSplit: return "end_split";
        case Refusal::NotSlender: return "not_slender";
    }
    throw std::logic_error(std::string(kCaller) + ": unknown refusal");
}

// What a face is, as far as the prism check needs it.
enum class SurfaceKind { Plane, Cylinder, Cone, Extrusion, Other };

struct BodyFace {
    int id = 0;  // CAD face id
    TopoDS_Face face;
    SurfaceKind kind = SurfaceKind::Other;
    std::string description;  // "a torus", for messages about an Other face
    gp_Dir direction;         // a plane's outward normal; a cylinder's, cone's or extrusion's axis
    gp_Pnt centroid;
    double area = 0.0;
};

// A pair of planar faces that could be a beam's two ends.
struct EndPair {
    std::size_t start = 0;  // index into the body's faces, the lower face id
    std::size_t end = 0;
    double distance = 0.0;  // centroid to centroid (mm)
};

struct Verdict {
    std::optional<Refusal> refusal;
    std::string message;
    int face = 0;  // the face that breaks the prism, 0 for none
    // For a prism:
    gp_Dir direction;
    double length = 0.0;
    double section_size = 0.0;
};

std::string body_name(int body) { return "body " + std::to_string(body); }

std::string face_name(int face) { return "face " + std::to_string(face); }

std::string mm(double value) {
    std::array<char, 32> text{};
    std::snprintf(text.data(), text.size(), "%.4g", value);
    return text.data();
}

bool parallel(const gp_Dir& a, const gp_Dir& b) {
    return std::abs(std::abs(a.Dot(b)) - 1.0) < kParallel;
}

bool perpendicular(const gp_Dir& a, const gp_Dir& b) { return std::abs(a.Dot(b)) < kParallel; }

std::string surface_description(GeomAbs_SurfaceType type) {
    switch (type) {
        case GeomAbs_Sphere: return "a sphere";
        case GeomAbs_Torus: return "a torus";
        case GeomAbs_SurfaceOfRevolution: return "a surface of revolution";
        case GeomAbs_BezierSurface:
        case GeomAbs_BSplineSurface: return "a free-form surface";
        case GeomAbs_OffsetSurface: return "an offset surface";
        default: return "a curved surface";
    }
}

// The face's normal pointing out of the material, at the middle of its
// parameter range (BRepGProp_Face turns it round for a reversed face).
gp_Dir outward_normal(const TopoDS_Face& face, int id) {
    double u0 = 0.0;
    double u1 = 0.0;
    double v0 = 0.0;
    double v1 = 0.0;
    BRepTools::UVBounds(face, u0, u1, v0, v1);
    const BRepGProp_Face props(face);
    gp_Pnt point;
    gp_Vec normal;
    props.Normal(0.5 * (u0 + u1), 0.5 * (v0 + v1), point, normal);
    if (normal.Magnitude() < gp::Resolution())
        throw std::runtime_error(std::string(kCaller) + ": " + face_name(id) +
                                 " has a degenerate parametrisation, so no normal");
    return {normal};
}

BodyFace describe(const TopoDS_Face& face, int id, double tolerance) {
    BodyFace described;
    described.id = id;
    described.face = face;
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    described.area = props.Mass();
    described.centroid = props.CentreOfMass();

    // The adaptor applies the face's location, so directions are in model space.
    const BRepAdaptor_Surface surface(face);
    switch (surface.GetType()) {
        case GeomAbs_Cylinder:
            described.kind = SurfaceKind::Cylinder;
            described.direction = surface.Cylinder().Axis().Direction();
            return described;
        case GeomAbs_Cone:
            described.kind = SurfaceKind::Cone;
            described.direction = surface.Cone().Axis().Direction();
            return described;
        case GeomAbs_SurfaceOfExtrusion:
            described.kind = SurfaceKind::Extrusion;
            described.direction = surface.Direction();
            return described;
        default:
            break;
    }
    // A plane, also one a file writes as a free-form surface.
    const GeomLib_IsPlanarSurface planar(BRep_Tool::Surface(face), tolerance);
    if (planar.IsPlanar()) {
        described.kind = SurfaceKind::Plane;
        described.direction = outward_normal(face, id);
        return described;
    }
    described.kind = SurfaceKind::Other;
    described.description = surface_description(surface.GetType());
    return described;
}

// The pairs of faces that share an edge, as (lower, higher) CAD face ids.
std::set<std::pair<int, int>> adjacent_faces(const TopoDS_Shape& solid,
                                             const TopTools_IndexedMapOfShape& shape_faces) {
    TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, edge_faces);
    std::set<std::pair<int, int>> adjacent;
    for (int e = 1; e <= edge_faces.Extent(); ++e) {
        std::vector<int> ids;
        for (const TopoDS_Shape& face : edge_faces(e))
            ids.push_back(shape_faces.FindIndex(face));
        for (std::size_t a = 0; a < ids.size(); ++a)
            for (std::size_t b = a + 1; b < ids.size(); ++b)
                adjacent.emplace(std::min(ids[a], ids[b]), std::max(ids[a], ids[b]));
    }
    return adjacent;
}

// Every pair of planar faces that could be the two ends of a beam: they share
// no edge, and each faces away from the other.
std::vector<EndPair> end_pairs(const std::vector<BodyFace>& faces,
                               const std::set<std::pair<int, int>>& adjacent, double tolerance) {
    std::vector<EndPair> pairs;
    for (std::size_t a = 0; a < faces.size(); ++a) {
        if (faces[a].kind != SurfaceKind::Plane)
            continue;
        for (std::size_t b = a + 1; b < faces.size(); ++b) {
            if (faces[b].kind != SurfaceKind::Plane)
                continue;
            if (adjacent.count({faces[a].id, faces[b].id}) != 0)
                continue;
            const gp_Vec gap(faces[a].centroid, faces[b].centroid);
            if (gap.Dot(gp_Vec(faces[a].direction)) >= -tolerance ||
                gap.Dot(gp_Vec(faces[b].direction)) <= tolerance)
                continue;
            pairs.push_back({a, b, gap.Magnitude()});
        }
    }
    return pairs;
}

// A frame (u, v) of the plane normal to `d`: u the coordinate axis least
// aligned with d, made perpendicular to it; v = d × u.
std::pair<gp_Dir, gp_Dir> section_frame(const gp_Dir& d) {
    const std::array<gp_Dir, 3> axes{gp::DX(), gp::DY(), gp::DZ()};
    gp_Dir least = axes[0];
    for (const gp_Dir& axis : axes)
        if (std::abs(axis.Dot(d)) < std::abs(least.Dot(d)))
            least = axis;
    const gp_Vec u = gp_Vec(least) - gp_Vec(d) * least.Dot(d);
    const gp_Dir u_dir(u);
    return {u_dir, d.Crossed(u_dir)};
}

using Point2 = std::array<double, 2>;

double cross(const Point2& o, const Point2& a, const Point2& b) {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

// The convex hull of `points`, counter-clockwise: Andrew's monotone chain
// (A. M. Andrew, "Another efficient algorithm for convex hulls in two
// dimensions", Information Processing Letters 9(5), 1979, 216–219; closed).
std::vector<Point2> convex_hull(std::vector<Point2> points) {
    std::sort(points.begin(), points.end());
    points.erase(std::unique(points.begin(), points.end()), points.end());
    if (points.size() < 3)
        return points;
    std::vector<Point2> hull(2 * points.size());
    std::size_t k = 0;
    for (const Point2& p : points) {
        while (k >= 2 && cross(hull[k - 2], hull[k - 1], p) <= 0.0)
            --k;
        hull[k++] = p;
    }
    const std::size_t lower = k + 1;
    for (std::size_t i = points.size() - 1; i > 0; --i) {
        const Point2& p = points[i - 1];
        while (k >= lower && cross(hull[k - 2], hull[k - 1], p) <= 0.0)
            --k;
        hull[k++] = p;
    }
    hull.resize(k - 1);
    return hull;
}

// The longer side of the smallest rectangle around the face's outline. The
// smallest rectangle has a side on an edge of the outline's convex hull
// (H. Freeman and R. Shapira, "Determining the minimum-area encasing rectangle
// for an arbitrary closed curve", Comm. ACM 18(7), 1975, 409–413; closed, no
// open copy found), so each hull edge is tried as that side. Curved edges are
// sampled within `deflection`, which bounds the error of the result.
double section_size(const TopoDS_Face& face, const gp_Dir& d, double deflection, int id) {
    const auto [u, v] = section_frame(d);
    std::vector<Point2> points;
    const auto add = [&](const gp_Pnt& p) {
        points.push_back({p.XYZ().Dot(u.XYZ()), p.XYZ().Dot(v.XYZ())});
    };
    for (TopExp_Explorer e(face, TopAbs_EDGE); e.More(); e.Next()) {
        const TopoDS_Edge& edge = TopoDS::Edge(e.Current());
        if (BRep_Tool::Degenerated(edge))
            continue;
        const BRepAdaptor_Curve curve(edge);
        if (curve.GetType() == GeomAbs_Line) {
            add(curve.Value(curve.FirstParameter()));
            add(curve.Value(curve.LastParameter()));
            continue;
        }
        const GCPnts_QuasiUniformDeflection sampler(curve, deflection);
        if (!sampler.IsDone())
            throw std::runtime_error(std::string(kCaller) + ": an edge of " + face_name(id) +
                                     " could not be sampled to measure the section");
        for (int k = 1; k <= sampler.NbPoints(); ++k)
            add(sampler.Value(k));
    }
    const std::vector<Point2> hull = convex_hull(points);
    if (hull.size() < 3)
        throw std::runtime_error(std::string(kCaller) + ": the outline of " + face_name(id) +
                                 " encloses no area, so the section has no size");
    double best_area = std::numeric_limits<double>::infinity();
    double best_size = 0.0;
    for (std::size_t i = 0; i < hull.size(); ++i) {
        const Point2& a = hull[i];
        const Point2& b = hull[(i + 1) % hull.size()];
        const double length = std::hypot(b[0] - a[0], b[1] - a[1]);
        const Point2 along{(b[0] - a[0]) / length, (b[1] - a[1]) / length};
        double low = std::numeric_limits<double>::infinity();
        double high = -low;
        double depth = 0.0;
        for (const Point2& p : hull) {
            const Point2 r{p[0] - a[0], p[1] - a[1]};
            const double s = r[0] * along[0] + r[1] * along[1];
            low = std::min(low, s);
            high = std::max(high, s);
            depth = std::max(depth, std::abs(r[0] * along[1] - r[1] * along[0]));
        }
        const double width = high - low;
        if (width * depth < best_area) {
            best_area = width * depth;
            best_size = std::max(width, depth);
        }
    }
    return best_size;
}

std::vector<gp_Pnt> vertices_of(const TopoDS_Face& face) {
    TopTools_IndexedMapOfShape vertices;
    TopExp::MapShapes(face, TopAbs_VERTEX, vertices);
    std::vector<gp_Pnt> points;
    points.reserve(static_cast<std::size_t>(vertices.Extent()));
    for (int i = 1; i <= vertices.Extent(); ++i)
        points.push_back(BRep_Tool::Pnt(TopoDS::Vertex(vertices(i))));
    return points;
}

// Whether `end` is `start` moved by `offset`: every vertex of one, moved,
// lands on a vertex of the other.
bool translates_onto(const TopoDS_Face& start, const TopoDS_Face& end, const gp_Vec& offset,
                     double tolerance) {
    const std::vector<gp_Pnt> from = vertices_of(start);
    const std::vector<gp_Pnt> to = vertices_of(end);
    if (from.size() != to.size())
        return false;
    return std::all_of(from.begin(), from.end(), [&](const gp_Pnt& p) {
        const gp_Pnt moved = p.Translated(offset);
        return std::any_of(to.begin(), to.end(),
                           [&](const gp_Pnt& q) { return moved.Distance(q) <= tolerance; });
    });
}

Verdict refuse(Refusal reason, std::string message, int face = 0) {
    Verdict verdict;
    verdict.refusal = reason;
    verdict.message = std::move(message);
    verdict.face = face;
    return verdict;
}

// Whether the body is a prism between the pair's two faces, and if so its
// direction, length and section size.
Verdict judge(const std::vector<BodyFace>& faces, const EndPair& pair, double tolerance) {
    const BodyFace& start = faces[pair.start];
    const BodyFace& end = faces[pair.end];
    const std::string ends = face_name(start.id) + " and " + face_name(end.id);
    const double facing = -start.direction.Dot(end.direction);
    if (facing < 1.0 - kParallel) {
        const double angle = std::acos(std::clamp(facing, -1.0, 1.0)) * kDegreesPerRadian;
        return refuse(Refusal::EndsNotParallel,
                      "The ends are not parallel: " + ends +
                          ", the planar faces farthest apart, are turned " + mm(angle) +
                          "° against each other.");
    }

    const gp_Dir d = start.direction.Reversed();
    const gp_Pln start_plane(start.centroid, d);
    const gp_Pln end_plane(end.centroid, d);
    for (std::size_t k = 0; k < faces.size(); ++k) {
        if (k == pair.start || k == pair.end)
            continue;
        const BodyFace& side = faces[k];
        const std::string name = face_name(side.id);
        switch (side.kind) {
            case SurfaceKind::Plane: {
                if (perpendicular(side.direction, d))
                    break;
                if (!parallel(side.direction, d))
                    return refuse(Refusal::SectionChanges,
                                  "The section changes along the length: " + name +
                                      " between the ends " + ends + " slopes against the axis.",
                                  side.id);
                if (start_plane.Distance(side.centroid) <= tolerance ||
                    end_plane.Distance(side.centroid) <= tolerance)
                    return refuse(Refusal::EndSplit,
                                  "The end is split into several faces: " + name +
                                      " lies in the plane of the end faces " + ends + ".",
                                  side.id);
                return refuse(Refusal::SectionChanges,
                              "The section changes along the length: " + name +
                                  " lies across the axis between the ends " + ends + ".",
                              side.id);
            }
            case SurfaceKind::Cylinder:
            case SurfaceKind::Extrusion:
                if (parallel(side.direction, d))
                    break;
                return refuse(Refusal::SideCurved,
                              "A side face is curved along the length: " + name + " is " +
                                  (side.kind == SurfaceKind::Cylinder ? "a cylinder"
                                                                      : "an extruded surface") +
                                  " across the axis between the ends " + ends + ".",
                              side.id);
            case SurfaceKind::Cone:
                if (parallel(side.direction, d))
                    return refuse(Refusal::SectionChanges,
                                  "The section changes along the length: " + name +
                                      " is a cone about the axis between the ends " + ends +
                                      ", so the section tapers.",
                                  side.id);
                return refuse(Refusal::SideCurved,
                              "A side face is curved along the length: " + name +
                                  " is a cone across the axis between the ends " + ends + ".",
                              side.id);
            case SurfaceKind::Other:
                return refuse(Refusal::SideCurved,
                              "A side face is curved along the length: " + name + " is " +
                                  side.description + ", not a surface along the axis between "
                                  "the ends " + ends + ".",
                              side.id);
        }
    }

    // Side faces all along d enclose one section from end to end; the ends
    // must then be that section, one moved onto the other.
    const gp_Vec gap(start.centroid, end.centroid);
    const double length = gap.Dot(gp_Vec(d));
    if (std::abs(start.area - end.area) > kRelativeTolerance * std::max(start.area, end.area))
        return refuse(Refusal::SectionChanges,
                      "The section changes along the length: the end faces " + ends +
                          " differ in area (" + mm(start.area) + " and " + mm(end.area) +
                          " mm²).");
    const gp_Vec offset = gp_Vec(d) * length;
    if ((gap - offset).Magnitude() > tolerance || !translates_onto(start.face, end.face, offset,
                                                                    tolerance))
        return refuse(Refusal::SectionChanges,
                      "The section changes along the length: the end faces " + ends +
                          " are not one section moved along the axis.");

    Verdict verdict;
    verdict.direction = d;
    verdict.length = length;
    verdict.section_size = section_size(start.face, d, tolerance, start.id);
    if (length < verdict.section_size)
        return refuse(Refusal::NotSlender,
                      "The region is shorter along its axis (" + mm(length) + " mm between " +
                          ends + ") than across its section (" + mm(verdict.section_size) +
                          " mm), so it is no beam.");
    return verdict;
}

val vec3(const gp_XYZ& p) {
    val out = val::array();
    for (int k = 1; k <= 3; ++k)
        out.call<void>("push", p.Coord(k) + 0.0);
    return out;
}

}  // namespace

val beam_region(int body) {
    if (!has_cached_shape())
        throw std::runtime_error(std::string(kCaller) +
                                 ": no geometry is loaded — call tessellate_step first");
    const TopoDS_Shape& shape = cached_shape();
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(shape, TopAbs_SOLID, solids);
    if (body < 1 || body > solids.Extent())
        throw std::runtime_error(
            std::string(kCaller) + ": " + body_name(body) + " does not exist: the geometry has " +
            (solids.Extent() == 1 ? "body 1"
                                  : "bodies 1 to " + std::to_string(solids.Extent())));
    const TopoDS_Shape& solid = solids(body);
    const double tolerance = kRelativeTolerance * shape_bbox_diagonal(solid);

    // Faces in CAD id order, each with the orientation it has in this body,
    // so a face two regions share points out of this one.
    TopTools_IndexedMapOfShape shape_faces;
    TopExp::MapShapes(shape, TopAbs_FACE, shape_faces);
    TopTools_IndexedMapOfShape body_faces;
    TopExp::MapShapes(solid, TopAbs_FACE, body_faces);
    std::vector<BodyFace> faces;
    faces.reserve(static_cast<std::size_t>(body_faces.Extent()));
    for (int i = 1; i <= body_faces.Extent(); ++i) {
        const TopoDS_Face& face = TopoDS::Face(body_faces(i));
        faces.push_back(describe(face, shape_faces.FindIndex(face), tolerance));
    }
    std::sort(faces.begin(), faces.end(),
              [](const BodyFace& a, const BodyFace& b) { return a.id < b.id; });

    val result = val::object();
    result.set("body", body);
    const std::vector<EndPair> pairs = end_pairs(faces, adjacent_faces(solid, shape_faces),
                                                 tolerance);
    if (pairs.empty()) {
        result.set("recognised", false);
        result.set("reason", reason_code(Refusal::NoEndFaces));
        result.set("message", std::string("The region has no pair of planar end faces: no two "
                                          "planar faces lie apart, facing away from each other."));
        result.set("endFaces", val::array());
        result.set("face", val::null());
        return result;
    }

    // The longest prism is the beam; when there is none, the farthest pair
    // says why.
    std::vector<Verdict> verdicts;
    verdicts.reserve(pairs.size());
    std::optional<std::size_t> beam;
    std::size_t farthest = 0;
    for (std::size_t k = 0; k < pairs.size(); ++k) {
        verdicts.push_back(judge(faces, pairs[k], tolerance));
        if (!verdicts[k].refusal &&
            (!beam || verdicts[k].length > verdicts[*beam].length + tolerance))
            beam = k;
        if (pairs[k].distance > pairs[farthest].distance + tolerance)
            farthest = k;
    }

    if (!beam) {
        const EndPair& pair = pairs[farthest];
        const Verdict& verdict = verdicts[farthest];
        if (!verdict.refusal)
            throw std::logic_error(std::string(kCaller) + ": a prism was not taken as the beam");
        result.set("recognised", false);
        result.set("reason", reason_code(*verdict.refusal));
        result.set("message", verdict.message);
        val ends = val::array();
        ends.call<void>("push", faces[pair.start].id);
        ends.call<void>("push", faces[pair.end].id);
        result.set("endFaces", ends);
        result.set("face", verdict.face == 0 ? val::null() : val(verdict.face));
        return result;
    }

    const EndPair& pair = pairs[*beam];
    const Verdict& verdict = verdicts[*beam];
    const BodyFace& start = faces[pair.start];
    const BodyFace& end = faces[pair.end];
    result.set("recognised", true);
    result.set("startFace", start.id);
    result.set("endFace", end.id);
    result.set("start", vec3(start.centroid.XYZ()));
    result.set("end", vec3(end.centroid.XYZ()));
    result.set("direction", vec3(verdict.direction.XYZ()));
    result.set("length", verdict.length);
    result.set("sectionFace", start.id);
    result.set("sectionArea", start.area);
    result.set("sectionSize", verdict.section_size);
    result.set("slenderness", verdict.length / verdict.section_size);
    return result;
}
