// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D basis of a body: the domain, its Netgen triangle mesh, the plane's
// frame, the CAD face under every boundary edge and the depth of a prism.
// See plane_basis.h.

#include "plane_basis.h"

#include "cad_io.h"
#include "geometry_cache.h"
#include "geometry_edit.h"
#include "json_util.h"
#include "mesh_netgen.h"
#include "netgen_glue.h"
#include "wasm_util.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <GeomLib_IsPlanarSurface.hxx>
#include <Geom_Surface.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_DataMapOfShapeInteger.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Dir.hxx>
#include <gp_Pln.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>
#include <new>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using emscripten::val;

namespace {

constexpr const char* kCaller = "plane_basis";
constexpr double kNoLimit = std::numeric_limits<double>::infinity();
// Two directions closer than this (in |cos|, or |sin| for perpendicular) are
// parallel: a CAD file's planes and axes are exact to far better.
constexpr double kParallel = 1e-9;
// Lengths closer than this share of the body's diagonal are equal.
constexpr double kRelativeTolerance = 1e-6;

std::string body_name(int body) { return "body " + std::to_string(body); }

std::string face_name(int face) { return "face " + std::to_string(face); }

// A required 1-based id.
int id_of(const val& opts, const char* key) {
    const val v = opts[key];
    if (!v.isNumber())
        throw std::runtime_error(std::string(kCaller) + ": \"" + key + "\" must be a number");
    const double id = v.as<double>();
    if (id != std::floor(id) || id < 1.0)
        throw std::runtime_error(std::string(kCaller) + ": \"" + key +
                                 "\" must be a positive whole number, got " + std::to_string(id));
    return static_cast<int>(id);
}

// The domain the basis leaves, before meshing.
struct Domain {
    TopoDS_Compound shape;
    TopTools_IndexedMapOfShape faces;
    // The boundary edges of the domain faces, and per edge the 1-based CAD face
    // of the body it lies on.
    TopTools_IndexedMapOfShape edges;
    std::vector<int> edge_face;
    // The 1-based body of each face of `faces`, by index.
    std::vector<int> face_body;
    gp_Pnt point;  // a point of the plane
    gp_Dir normal;
    // The basis face of each body on a face basis, by body.
    std::map<int, int> basis_face;
};

// An edge two bodies' domains share is added once: it lies inside the
// joined domain, so no load acts on it and its face does not matter.
void add_edge(Domain& domain, const TopoDS_Edge& edge, int face) {
    if (domain.edges.Contains(edge))
        return;
    domain.edges.Add(edge);
    domain.edge_face.push_back(face);
}

std::string surface_kind(const TopoDS_Face& face) {
    switch (BRepAdaptor_Surface(face).GetType()) {
        case GeomAbs_Cylinder: return "a cylinder";
        case GeomAbs_Cone: return "a cone";
        case GeomAbs_Sphere: return "a sphere";
        case GeomAbs_Torus: return "a torus";
        case GeomAbs_BezierSurface:
        case GeomAbs_BSplineSurface: return "a free-form surface";
        default: return "a curved surface";
    }
}

// The face's normal pointing out of the material, at the middle of its
// parameter range (BRepGProp_Face turns it round for a reversed face).
gp_Dir outward_normal(const TopoDS_Face& face) {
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
        throw std::runtime_error(std::string(kCaller) + ": " +
                                 "the face has a degenerate parametrisation, so no normal");
    return {normal};
}

bool parallel(const gp_Dir& a, const gp_Dir& b) { return std::abs(std::abs(a.Dot(b)) - 1.0) < kParallel; }

bool perpendicular(const gp_Dir& a, const gp_Dir& b) { return std::abs(a.Dot(b)) < kParallel; }

double length_tolerance(const TopoDS_Shape& solid) {
    return kRelativeTolerance * shape_bbox_diagonal(solid);
}

// ── Face basis ────────────────────────────────────────────────────────────────

// Add body `body`'s face `face_id` to `domain`: the first face sets the plane,
// every other one must lie in it.
void add_face_domain(Domain& domain, const TopoDS_Shape& shape,
                     const TopTools_IndexedMapOfShape& solids, int body, int face_id) {
    TopTools_IndexedMapOfShape shape_faces;
    TopExp::MapShapes(shape, TopAbs_FACE, shape_faces);
    if (face_id > shape_faces.Extent())
        throw std::runtime_error(std::string(kCaller) + ": " + face_name(face_id) +
                                 " does not exist: the geometry has faces 1 to " +
                                 std::to_string(shape_faces.Extent()));
    const TopoDS_Face& face = TopoDS::Face(shape_faces(face_id));
    const TopoDS_Shape& solid = solids(body);
    TopTools_IndexedMapOfShape body_faces;
    TopExp::MapShapes(solid, TopAbs_FACE, body_faces);
    if (!body_faces.Contains(face)) {
        for (int other = 1; other <= solids.Extent(); ++other) {
            TopTools_IndexedMapOfShape other_faces;
            TopExp::MapShapes(solids(other), TopAbs_FACE, other_faces);
            if (other_faces.Contains(face))
                throw std::runtime_error(std::string(kCaller) + ": " + face_name(face_id) +
                                         " is a face of " + body_name(other) + ", not of " +
                                         body_name(body));
        }
        throw std::runtime_error(std::string(kCaller) + ": " + face_name(face_id) +
                                 " is a free face of no body, not a face of " + body_name(body));
    }

    const GeomLib_IsPlanarSurface planar(BRep_Tool::Surface(face), length_tolerance(solid));
    if (!planar.IsPlanar())
        throw std::runtime_error(std::string(kCaller) + ": " + face_name(face_id) + " of " +
                                 body_name(body) + " is not planar (it is " +
                                 surface_kind(face) +
                                 "): pick a planar face, or place a cut plane");

    const gp_Pln face_plane = planar.Plan();
    if (domain.faces.IsEmpty()) {
        domain.point = face_plane.Location();
        domain.normal = outward_normal(face);
    } else if (!parallel(face_plane.Axis().Direction(), domain.normal) ||
               gp_Pln(domain.point, domain.normal).Distance(face_plane.Location()) >=
                   length_tolerance(solid))
        throw std::runtime_error(std::string(kCaller) + ": " + face_name(face_id) + " of " +
                                 body_name(body) +
                                 " is not in the plane of the other bodies' faces: give all "
                                 "bodies faces in one plane");
    domain.basis_face[body] = face_id;
    BRep_Builder builder;
    builder.Add(domain.shape, face);
    domain.faces.Add(face);
    domain.face_body.push_back(body);

    // Each edge of the face borders exactly one other face of the body: the
    // face a load picked there acts through.
    TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, edge_faces);
    for (TopExp_Explorer e(face, TopAbs_EDGE); e.More(); e.Next()) {
        const TopoDS_Edge& edge = TopoDS::Edge(e.Current());
        if (BRep_Tool::Degenerated(edge) || domain.edges.Contains(edge))
            continue;
        TopTools_IndexedMapOfShape neighbours;
        for (TopTools_ListOfShape::Iterator it(edge_faces.FindFromKey(edge)); it.More(); it.Next())
            if (!it.Value().IsSame(face))
                neighbours.Add(it.Value());
        if (neighbours.Extent() != 1)
            throw std::runtime_error(std::string(kCaller) + ": an edge of " + face_name(face_id) +
                                     " borders " + std::to_string(neighbours.Extent()) +
                                     " other faces of " + body_name(body) +
                                     ", not one, so a load there would act on no single face");
        add_edge(domain, edge, shape_faces.FindIndex(neighbours(1)));
    }
}

// ── Cut-plane basis ───────────────────────────────────────────────────────────

// A point inside `face`: the middle of its parameter range when that lies on
// the face, else the first point of a grid over the range that does.
gp_Pnt point_in_face(const TopoDS_Face& face, double tolerance) {
    double u0 = 0.0;
    double u1 = 0.0;
    double v0 = 0.0;
    double v1 = 0.0;
    BRepTools::UVBounds(face, u0, u1, v0, v1);
    const BRepAdaptor_Surface surface(face);
    constexpr int kSamples = 24;
    for (int k = 0; k <= kSamples * kSamples; ++k) {
        // k = 0 is the middle; then the grid's cell centres, row by row.
        const int column = k == 0 ? 0 : (k - 1) % kSamples;
        const int row = k == 0 ? 0 : (k - 1) / kSamples;
        const double a = k == 0 ? 0.5 : (static_cast<double>(column) + 0.5) / kSamples;
        const double b = k == 0 ? 0.5 : (static_cast<double>(row) + 0.5) / kSamples;
        const gp_Pnt2d uv(u0 + a * (u1 - u0), v0 + b * (v1 - v0));
        if (BRepClass_FaceClassifier(face, uv, tolerance).State() == TopAbs_IN)
            return surface.Value(uv.X(), uv.Y());
    }
    throw std::runtime_error(std::string(kCaller) +
                             ": found no point inside a face of the section");
}

// The section of the bodies `bodies` by `plane`, cut in one Boolean so the
// edge where two touching bodies' sections meet is one edge of both.
Domain section_domain(const TopoDS_Shape& shape, const TopTools_IndexedMapOfShape& solids,
                      const std::vector<int>& bodies, const gp_Pln& plane) {
    TopTools_IndexedMapOfShape shape_faces;
    TopExp::MapShapes(shape, TopAbs_FACE, shape_faces);
    const gp_Dir& normal = plane.Axis().Direction();
    BRep_Builder builder;
    TopoDS_Compound cut;
    builder.MakeCompound(cut);
    Bnd_Box box;
    for (const int body : bodies) {
        const TopoDS_Shape& solid = solids(body);
        builder.Add(cut, solid);
        BRepBndLib::Add(solid, box);
        const double tolerance = length_tolerance(solid);
        // On a face of the body, the section is that face and the body on one
        // side of it: no cross-section, the face basis is meant.
        TopTools_IndexedMapOfShape body_faces;
        TopExp::MapShapes(solid, TopAbs_FACE, body_faces);
        for (int i = 1; i <= body_faces.Extent(); ++i) {
            const BRepAdaptor_Surface surface(TopoDS::Face(body_faces(i)));
            if (surface.GetType() != GeomAbs_Plane)
                continue;
            const gp_Pln face_plane = surface.Plane();
            if (parallel(face_plane.Axis().Direction(), normal) &&
                plane.Distance(face_plane.Location()) < tolerance)
                throw std::runtime_error(
                    std::string(kCaller) + ": " + describe_plane(plane) + " lies on " +
                    face_name(shape_faces.FindIndex(body_faces(i))) + " of " + body_name(body) +
                    ": pick that face as the basis instead");
        }
    }

    // A planar face that reaches past the bodies in every direction.
    const gp_Pnt centre((box.CornerMin().XYZ() + box.CornerMax().XYZ()) / 2.0);
    const double reach = shape_bbox_diagonal(cut) + centre.Distance(plane.Location());
    const TopoDS_Face tool = BRepBuilderAPI_MakeFace(plane, -reach, reach, -reach, reach).Face();
    BRepAlgoAPI_Common common(cut, tool);
    if (!common.IsDone() || common.HasErrors())
        throw std::runtime_error(std::string(kCaller) + ": OCCT could not cut the bodies with " +
                                 describe_plane(plane));

    Domain domain;
    domain.point = plane.Location();
    domain.normal = normal;
    builder.MakeCompound(domain.shape);
    TopTools_IndexedMapOfShape section;
    TopExp::MapShapes(common.Shape(), TopAbs_FACE, section);
    // Each piece of the section lies in one body.
    for (int i = 1; i <= section.Extent(); ++i) {
        const TopoDS_Face& face = TopoDS::Face(section(i));
        const gp_Pnt inside = point_in_face(face, length_tolerance(cut));
        int owner = 0;
        for (const int body : bodies) {
            BRepClass3d_SolidClassifier classifier(solids(body), inside,
                                                   length_tolerance(solids(body)));
            if (classifier.State() == TopAbs_IN || classifier.State() == TopAbs_ON) {
                owner = body;
                break;
            }
        }
        if (owner == 0)
            throw std::runtime_error(std::string(kCaller) + ": a piece of the section by " +
                                     describe_plane(plane) + " lies in none of the bodies");
        builder.Add(domain.shape, face);
        domain.faces.Add(face);
        domain.face_body.push_back(owner);
    }
    for (const int body : bodies)
        if (std::find(domain.face_body.begin(), domain.face_body.end(), body) ==
            domain.face_body.end())
            throw std::runtime_error(std::string(kCaller) + ": " + describe_plane(plane) +
                                     " misses " + body_name(body) +
                                     ": move the plane through the body");

    // Every section edge is where one face of a body crosses the plane, or
    // an edge of a body that lies in the plane (a cylinder's seam): the
    // Boolean's history says which. An edge between two faces of a body lies
    // on both, and no one of them. A face two touching bodies share crosses
    // the plane inside the joined section.
    TopTools_DataMapOfShapeInteger source;
    constexpr int kSeveral = -1;
    for (const int body : bodies) {
        const TopoDS_Shape& solid = solids(body);
        TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
        TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, edge_faces);
        for (int i = 1; i <= edge_faces.Extent(); ++i) {
            TopTools_IndexedMapOfShape owners;
            for (TopTools_ListOfShape::Iterator it(edge_faces(i)); it.More(); it.Next())
                owners.Add(it.Value());
            const int id = owners.Extent() == 1 ? shape_faces.FindIndex(owners(1)) : kSeveral;
            source.Bind(edge_faces.FindKey(i), id);
            for (TopTools_ListOfShape::Iterator it(common.Modified(edge_faces.FindKey(i)));
                 it.More(); it.Next())
                source.Bind(it.Value(), id);
        }
    }
    for (const int body : bodies) {
        TopTools_IndexedMapOfShape body_faces;
        TopExp::MapShapes(solids(body), TopAbs_FACE, body_faces);
        for (int i = 1; i <= body_faces.Extent(); ++i) {
            const int id = shape_faces.FindIndex(body_faces(i));
            for (TopTools_ListOfShape::Iterator it(common.Generated(body_faces(i))); it.More();
                 it.Next()) {
                if (it.Value().ShapeType() != TopAbs_EDGE)
                    continue;
                if (source.IsBound(it.Value()) && source.Find(it.Value()) != id)
                    source.Bind(it.Value(), kSeveral);
                else
                    source.Bind(it.Value(), id);
            }
        }
    }
    // A section edge two pieces use is inside the domain: it needs no face.
    TopTools_IndexedDataMapOfShapeListOfShape edge_pieces;
    TopExp::MapShapesAndAncestors(domain.shape, TopAbs_EDGE, TopAbs_FACE, edge_pieces);
    for (int i = 1; i <= domain.faces.Extent(); ++i)
        for (TopExp_Explorer e(domain.faces(i), TopAbs_EDGE); e.More(); e.Next()) {
            const TopoDS_Edge& edge = TopoDS::Edge(e.Current());
            if (BRep_Tool::Degenerated(edge) || domain.edges.Contains(edge))
                continue;
            const bool inside = edge_pieces.FindFromKey(edge).Extent() > 1;
            const int body = domain.face_body[static_cast<size_t>(i - 1)];
            if (!source.IsBound(edge)) {
                if (inside) {
                    add_edge(domain, edge, 0);
                    continue;
                }
                throw std::runtime_error(std::string(kCaller) + ": an edge of the section of " +
                                         body_name(body) + " by " + describe_plane(plane) +
                                         " lies on no face of the body");
            }
            if (source.Find(edge) == kSeveral && !inside)
                throw std::runtime_error(std::string(kCaller) + ": " + describe_plane(plane) +
                                         " runs along an edge of " + body_name(body) +
                                         ", so a section edge there lies on two faces");
            add_edge(domain, edge, inside ? 0 : source.Find(edge));
        }
    return domain;
}

// ── Sizes ─────────────────────────────────────────────────────────────────────

// Each piece of the domain takes its body's size, and the basis face's for a
// face basis; an edge the smallest size of the pieces it bounds, and also
// the size of the face of the body it lies on.
std::vector<KofemShapeMaxSize> domain_sizes(const Domain& domain, const MeshSizes& sizes) {
    std::map<int, double> face_size;
    for (const KofemFaceMaxSize& sized : sizes.face_max) {
        const auto [it, added] = face_size.emplace(sized.face, sized.max_size);
        if (!added)
            it->second = std::min(it->second, sized.max_size);
    }
    auto size_of_face = [&](int face) {
        const auto it = face_size.find(face);
        return it == face_size.end() ? kNoLimit : it->second;
    };
    auto size_of_body = [&](int body) {
        double size =
            sizes.solid_max.empty() ? kNoLimit : sizes.solid_max.at(static_cast<size_t>(body - 1));
        const auto basis = domain.basis_face.find(body);
        if (basis != domain.basis_face.end())
            size = std::min(size, size_of_face(basis->second));
        return size;
    };

    std::vector<KofemShapeMaxSize> out;
    for (int i = 1; i <= domain.faces.Extent(); ++i) {
        const double size = size_of_body(domain.face_body[static_cast<size_t>(i - 1)]);
        if (std::isfinite(size))
            out.push_back({domain.faces(i), size});
    }
    TopTools_IndexedDataMapOfShapeListOfShape edge_pieces;
    TopExp::MapShapesAndAncestors(domain.shape, TopAbs_EDGE, TopAbs_FACE, edge_pieces);
    for (int i = 1; i <= domain.edges.Extent(); ++i) {
        double size = size_of_face(domain.edge_face[static_cast<size_t>(i - 1)]);
        for (TopTools_ListOfShape::Iterator it(edge_pieces.FindFromKey(domain.edges(i))); it.More();
             it.Next()) {
            const int piece = domain.faces.FindIndex(it.Value());
            if (piece > 0)
                size = std::min(size, size_of_body(domain.face_body[static_cast<size_t>(piece - 1)]));
        }
        if (std::isfinite(size))
            out.push_back({domain.edges(i), size});
    }
    return out;
}

// ── Frame ─────────────────────────────────────────────────────────────────────

struct Frame {
    gp_Pnt origin;
    gp_Dir u;
    gp_Dir v;
    gp_Dir normal;
};

Frame frame_of(const gp_Pnt& point, const gp_Dir& normal) {
    const gp_Pnt origin(normal.XYZ() * point.XYZ().Dot(normal.XYZ()));
    int least = 1;
    for (int k = 2; k <= 3; ++k)
        if (std::abs(normal.Coord(k)) < std::abs(normal.Coord(least)))
            least = k;
    const gp_XYZ axis(least == 1 ? 1.0 : 0.0, least == 2 ? 1.0 : 0.0, least == 3 ? 1.0 : 0.0);
    const gp_Dir u(axis - normal.XYZ() * axis.Dot(normal.XYZ()));
    return {origin, u, normal.Crossed(u), normal};
}

// [x, y, z] with −0 written as 0.
val components(const gp_XYZ& p) {
    val out = val::array();
    for (int k = 1; k <= 3; ++k)
        out.call<void>("push", p.Coord(k) + 0.0);
    return out;
}

// ── Depth ─────────────────────────────────────────────────────────────────────

// The extent of `solid` along `normal` when it is a prism along it: every
// face a surface parallel to the normal, or a cap facing out of one of two
// levels, the caps at each level of equal area. Any other surface, a cap
// between the levels or caps that do not match is no prism: no depth.
std::optional<double> prism_depth(const TopoDS_Shape& solid, const gp_Dir& normal) {
    struct Cap {
        double level;
        double facing;  // outward normal · normal
        double area;
    };
    std::vector<Cap> caps;
    for (TopExp_Explorer f(solid, TopAbs_FACE); f.More(); f.Next()) {
        const TopoDS_Face& face = TopoDS::Face(f.Current());
        const BRepAdaptor_Surface surface(face);
        switch (surface.GetType()) {
            case GeomAbs_Plane: {
                const gp_Pln plane = surface.Plane();
                if (perpendicular(plane.Axis().Direction(), normal))
                    break;
                if (!parallel(plane.Axis().Direction(), normal))
                    return std::nullopt;
                GProp_GProps props;
                BRepGProp::SurfaceProperties(face, props);
                caps.push_back({plane.Location().XYZ().Dot(normal.XYZ()),
                                outward_normal(face).Dot(normal), props.Mass()});
                break;
            }
            case GeomAbs_Cylinder:
                if (!parallel(surface.Cylinder().Axis().Direction(), normal))
                    return std::nullopt;
                break;
            case GeomAbs_SurfaceOfExtrusion:
                if (!parallel(surface.Direction(), normal))
                    return std::nullopt;
                break;
            default:
                return std::nullopt;
        }
    }
    if (caps.empty())
        return std::nullopt;
    const auto [low, high] = std::minmax_element(
        caps.begin(), caps.end(), [](const Cap& a, const Cap& b) { return a.level < b.level; });
    const double bottom = low->level;
    const double top = high->level;
    const double tolerance = length_tolerance(solid);
    if (top - bottom <= tolerance)
        return std::nullopt;
    double bottom_area = 0.0;
    double top_area = 0.0;
    for (const Cap& cap : caps) {
        if (std::abs(cap.level - bottom) <= tolerance && cap.facing < 0.0)
            bottom_area += cap.area;
        else if (std::abs(cap.level - top) <= tolerance && cap.facing > 0.0)
            top_area += cap.area;
        else
            return std::nullopt;
    }
    if (std::abs(top_area - bottom_area) > kRelativeTolerance * std::max(top_area, bottom_area))
        return std::nullopt;
    return top - bottom;
}

// ── Mesh ──────────────────────────────────────────────────────────────────────

gp_Pnt node(const std::vector<double>& vertices, int v) {
    const size_t i = 3 * static_cast<size_t>(v);
    return {vertices[i], vertices[i + 1], vertices[i + 2]};
}

// The bodies to mesh and their bases: { "body", "face" } or { "body" } with
// the cut plane's "origin" and "normal", or a list of them in "bodies". Each
// body once; all on a face basis, or all on the one cut plane.
struct Request {
    std::vector<int> bodies;
    std::vector<int> faces;  // by body, on a face basis
    std::optional<gp_Pln> plane;
};

Request request_of(const val& opts, int body_count) {
    std::vector<val> entries;
    if (!opts["bodies"].isUndefined()) {
        if (!opts["body"].isUndefined() || !opts["face"].isUndefined())
            throw std::runtime_error(std::string(kCaller) +
                                     ": give \"bodies\", or \"body\" with its basis, not both");
        const val list = opts["bodies"];
        const int count = list["length"].as<int>();
        if (count == 0)
            throw std::runtime_error(std::string(kCaller) + ": \"bodies\" is empty");
        for (int k = 0; k < count; ++k)
            entries.push_back(list[k]);
    } else {
        entries.push_back(opts);
    }
    const bool cut = !opts["origin"].isUndefined() || !opts["normal"].isUndefined();
    Request request;
    for (const val& entry : entries) {
        const int body = id_of(entry, "body");
        if (body > body_count)
            throw std::runtime_error(std::string(kCaller) + ": " + body_name(body) +
                                     " does not exist: the geometry has bodies 1 to " +
                                     std::to_string(body_count));
        if (std::find(request.bodies.begin(), request.bodies.end(), body) != request.bodies.end())
            throw std::runtime_error(std::string(kCaller) + ": " + body_name(body) +
                                     " is listed twice");
        const bool by_face = !entry["face"].isUndefined();
        const bool by_plane = !entry["origin"].isUndefined() || !entry["normal"].isUndefined() ||
                              (entries.size() == 1 && cut);
        if (by_face == by_plane)
            throw std::runtime_error(std::string(kCaller) +
                                     ": give the basis as \"face\", or as \"origin\" and \"normal\" "
                                     "of a cut plane, and not both");
        if (by_face && cut)
            throw std::runtime_error(std::string(kCaller) +
                                     ": the bodies need one kind of basis: all faces, or one "
                                     "cut plane");
        if (by_plane) {
            if (!request.faces.empty())
                throw std::runtime_error(std::string(kCaller) +
                                         ": the bodies need one kind of basis: all faces, or "
                                         "one cut plane");
            const gp_Pln plane = plane_from(entry["origin"].isUndefined() ? opts : entry, kCaller);
            if (request.plane && (!parallel(request.plane->Axis().Direction(),
                                            plane.Axis().Direction()) ||
                                  request.plane->Distance(plane.Location()) > kRelativeTolerance))
                throw std::runtime_error(std::string(kCaller) +
                                         ": the bodies need one cut plane, not " +
                                         describe_plane(*request.plane) + " and " +
                                         describe_plane(plane));
            request.plane = plane;
        } else {
            if (request.plane)
                throw std::runtime_error(std::string(kCaller) +
                                         ": the bodies need one kind of basis: all faces, or "
                                         "one cut plane");
            request.faces.push_back(id_of(entry, "face"));
        }
        request.bodies.push_back(body);
    }
    return request;
}

std::string bodies_name(const std::vector<int>& bodies) {
    if (bodies.size() == 1)
        return body_name(bodies.front());
    std::string out = "bodies";
    for (size_t k = 0; k < bodies.size(); ++k)
        out += (k == 0 ? " " : ", ") + std::to_string(bodies[k]);
    return out;
}

val plane_basis_owned(const std::string& opts_json) {
    if (!has_cached_shape())
        throw std::runtime_error(std::string(kCaller) +
                                 ": no CAD shape loaded — call tessellate_step first");
    const val opts = parse_json(opts_json);
    const TopoDS_Shape& shape = cached_shape();
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(shape, TopAbs_SOLID, solids);
    const Request request = request_of(opts, solids.Extent());
    const MeshOptions options = parse_mesh_options(opts, shape, kCaller);

    Domain domain;
    if (request.plane) {
        domain = section_domain(shape, solids, request.bodies, *request.plane);
    } else {
        BRep_Builder builder;
        builder.MakeCompound(domain.shape);
        for (size_t k = 0; k < request.bodies.size(); ++k)
            add_face_domain(domain, shape, solids, request.bodies[k], request.faces[k]);
    }
    const Frame frame = frame_of(domain.point, domain.normal);
    // One depth for all the bodies, when each is a prism of that depth.
    std::optional<double> depth;
    for (size_t k = 0; k < request.bodies.size(); ++k) {
        const std::optional<double> own = prism_depth(solids(request.bodies[k]), domain.normal);
        if (!own || (k > 0 && (!depth || std::abs(*own - *depth) >
                                             length_tolerance(solids(request.bodies[k]))))) {
            depth = std::nullopt;
            break;
        }
        depth = own;
    }
    const std::string body = bodies_name(request.bodies);

    double max_size = options.max_size;
    if (!options.sizes.solid_max.empty())
        for (const int b : request.bodies)
            max_size = std::max(max_size, options.sizes.solid_max.at(static_cast<size_t>(b - 1)));
    const FacesSurfaceMesh mesh = mesh_faces(domain.shape, domain.faces,
                                             domain_sizes(domain, options.sizes), max_size, options,
                                             "plane-basis step");
    if (!mesh.unmeshed.empty())
        throw std::runtime_error(std::string(kCaller) + ": Netgen could not mesh the 2D domain of " +
                                 body);

    // Counter-clockwise about the normal. Netgen winds the triangles of one
    // face one way; a face that needs both is a folded mesh.
    std::vector<int> triangles;
    triangles.reserve(3 * mesh.triangles.size());
    std::vector<int> winding(static_cast<size_t>(domain.faces.Extent()), 0);
    for (size_t t = 0; t < mesh.triangles.size(); ++t) {
        std::array<int, 3> tri = mesh.triangles[t];
        const gp_Pnt a = node(mesh.vertices, tri[0]);
        const gp_Vec n =
            gp_Vec(a, node(mesh.vertices, tri[1])).Crossed(gp_Vec(a, node(mesh.vertices, tri[2])));
        const int sense = n.Dot(gp_Vec(frame.normal)) > 0.0 ? 1 : -1;
        int& face_winding = winding.at(static_cast<size_t>(mesh.face[t] - 1));
        if (face_winding == 0)
            face_winding = sense;
        else if (face_winding != sense)
            throw std::runtime_error(std::string(kCaller) + ": Netgen wound the triangles of the "
                                     "2D domain of " + body +
                                     " both ways, so the mesh folds over");
        if (sense < 0)
            std::swap(tri[1], tri[2]);
        triangles.insert(triangles.end(), tri.begin(), tri.end());
    }

    // The boundary: the edges one triangle uses, in that triangle's direction.
    std::map<std::pair<int, int>, std::pair<int, std::pair<int, int>>> uses;
    for (size_t t = 0; t < triangles.size() / 3; ++t)
        for (size_t k = 0; k < 3; ++k) {
            const int p = triangles[3 * t + k];
            const int q = triangles[3 * t + (k + 1) % 3];
            auto& use = uses[{std::min(p, q), std::max(p, q)}];
            use.first += 1;
            use.second = {p, q};
        }
    // Netgen records the CAD edge of every segment of the edge mesh.
    std::map<std::pair<int, int>, int> segment_edge;
    for (const FacesSurfaceMesh::Segment& segment : mesh.segments) {
        const auto [p, q] = segment.nodes;
        segment_edge[{std::min(p, q), std::max(p, q)}] = domain.edges.FindIndex(segment.edge);
    }
    std::vector<int> boundary;
    for (const auto& [ends, use] : uses) {
        if (use.first > 2)
            throw std::runtime_error(std::string(kCaller) + ": a mesh edge of the 2D domain of " +
                                     body + " joins " + std::to_string(use.first) +
                                     " triangles");
        if (use.first == 2)
            continue;
        const auto edge = segment_edge.find(ends);
        if (edge == segment_edge.end() || edge->second == 0 ||
            domain.edge_face[static_cast<size_t>(edge->second - 1)] == 0)
            throw std::runtime_error(std::string(kCaller) + ": a boundary edge of the 2D mesh of " +
                                     body + " lies on no edge of its domain");
        const auto [p, q] = use.second;
        boundary.insert(boundary.end(),
                        {p, q, domain.edge_face[static_cast<size_t>(edge->second - 1)]});
    }

    std::vector<double> uv;
    uv.reserve(2 * mesh.vertices.size() / 3);
    for (size_t i = 0; i < mesh.vertices.size() / 3; ++i) {
        const gp_Vec d(frame.origin, node(mesh.vertices, static_cast<int>(i)));
        uv.push_back(d.Dot(gp_Vec(frame.u)));
        uv.push_back(d.Dot(gp_Vec(frame.v)));
    }
    (void)printf("[netgen] plane basis of %s: %d pieces, %d triangles, %d boundary edges\n",
                 body.c_str(), domain.faces.Extent(), static_cast<int>(triangles.size() / 3),
                 static_cast<int>(boundary.size() / 3));
    (void)fflush(stdout);

    val frame_js = val::object();
    frame_js.set("origin", components(frame.origin.XYZ()));
    frame_js.set("u", components(frame.u.XYZ()));
    frame_js.set("v", components(frame.v.XYZ()));
    frame_js.set("normal", components(frame.normal.XYZ()));
    val result = val::object();
    result.set("vertices", float64_array(mesh.vertices));
    result.set("uv", float64_array(uv));
    result.set("triangles", int32_array(triangles));
    result.set("boundaryEdges", int32_array(boundary));
    std::vector<int> triangle_bodies;
    triangle_bodies.reserve(mesh.face.size());
    for (const int face : mesh.face)
        triangle_bodies.push_back(domain.face_body.at(static_cast<size_t>(face - 1)));
    result.set("triangleBodies", int32_array(triangle_bodies));
    result.set("frame", frame_js);
    result.set("depth", depth ? val(*depth) : val::null());
    return result;
}

}  // namespace

// Netgen's node pools are released on every way out, once mesh_faces has freed
// its mesh and geometry (KOF-431), and running out of memory is reported as such.
val plane_basis(const std::string& opts_json) {
    try {
        val result = plane_basis_owned(opts_json);
        kofem_release_netgen_pools();
        return result;
    } catch (const std::bad_alloc&) {
        kofem_release_netgen_pools();
        throw std::runtime_error(
            "Meshing the 2D domain ran out of memory at this element size. Use a larger "
            "maximum element size and mesh again.");
    } catch (...) {
        kofem_release_netgen_pools();
        throw;
    }
}
