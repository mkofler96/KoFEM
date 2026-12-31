// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// OCCT: STEP / IGES shape → surface tessellation for display.
// See tessellate.h.

#include "tessellate.h"

#include "cad_io.h"
#include "geometry_cache.h"
#include "json_util.h"
#include "open_surface.h"
#include "wasm_util.h"

#include <BRep_Tool.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <Poly_Triangulation.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <stdexcept>
#include <vector>

using emscripten::val;

namespace {

// The display triangles of a shape's faces: xyz of three corners each.
std::vector<float> display_triangles(const TopoDS_Shape& shape, double linear_defl,
                                     double angular_defl) {
    const BRepMesh_IncrementalMesh mesher(shape, linear_defl, /*isRelative=*/false, angular_defl);
    if (!mesher.IsDone())
        throw std::runtime_error("BRepMesh_IncrementalMesh failed on the faces left out");
    std::vector<float> corners;
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
        TopLoc_Location loc;
        const Handle(Poly_Triangulation) tri =
            BRep_Tool::Triangulation(TopoDS::Face(exp.Current()), loc);
        if (tri.IsNull())
            continue;
        for (int i = 1; i <= tri->NbTriangles(); ++i)
            for (int k = 1; k <= 3; ++k) {
                const gp_Pnt p = tri->Node(tri->Triangle(i).Value(k)).Transformed(loc);
                corners.insert(corners.end(), {static_cast<float>(p.X()), static_cast<float>(p.Y()),
                                               static_cast<float>(p.Z())});
            }
    }
    return corners;
}

}  // namespace

val tessellate_step(val bytes_val, const std::string& opts_json) {
    val opts = parse_json(opts_json);
    // The display chord tolerance must scale with model size: a fixed absolute
    // deflection makes a 900 mm casting ~45x finer than a 20 mm part, producing
    // millions of needless triangles and a multi-second load.  deflection_relative
    // is the chord height as a fraction of the bounding-box diagonal (~0.1% matches
    // the fast browser STEP viewers).  linear_deflection (absolute mm) overrides it
    // when > 0, for callers that want an explicit tolerance.
    double rel_defl     = jdouble(opts, "deflection_relative", 0.001);
    double abs_defl_opt = jdouble(opts, "linear_deflection",   0.0);
    double angular_defl = jdouble(opts, "angular_deflection",  0.5);
    std::string format  = jstring(opts, "format", "step");

    std::vector<uint8_t> bytes = emscripten::vecFromJSArray<uint8_t>(bytes_val);

    // read_cad_shape returns whatever the CAD file stores. IGES (and some STEP)
    // files store only free surfaces, so sew them into a solid here — once, on
    // load — and cache the result for both display and meshing (issue #276).
    // heal_shape then repairs import defects (sliver faces, degenerate edges,
    // self-intersecting trim wires) so downstream meshing can keep Netgen's
    // overlap detection enabled (issue #214). Multibody assemblies finally get
    // their touching faces imprinted into shared faces (issue #353), so the
    // mesher produces conforming — bonded — meshes across body interfaces.
    const CadRead read = read_cad_shape(bytes, format);
    const ClosedBodies closed = sew_faces_into_solid(read.shape);
    TopoDS_Shape shape = imprint_touching_solids(heal_shape(closed.bodies));
    set_cached_shape(shape, closed.left_out, step_entities_of_faces(shape, read));
    const int n_bodies = count_solids(shape);

    // An empty or zero-extent bounding box means the file holds no tessellable
    // geometry; there is nothing to scale a tolerance to, so stop here.
    const double diag = shape_bbox_diagonal(shape);
    if (diag <= 0.0)
        throw std::runtime_error(
            "CAD file contains no geometry with a measurable extent (empty bounding box)");
    const double linear_defl = abs_defl_opt > 0.0
        ? abs_defl_opt          // explicit absolute tolerance
        : diag * rel_defl;      // scale with model size (~0.1% of diagonal)
    printf("[occt] tessellate: bbox diag=%.3f mm -> linear_defl=%.4f mm\n", diag, linear_defl);
    fflush(stdout);

    BRepMesh_IncrementalMesh mesher(shape, linear_defl, /*isRelative=*/false, angular_defl);
    mesher.Perform();
    if (!mesher.IsDone())
        throw std::runtime_error("BRepMesh_IncrementalMesh failed");

    // Body id of a triangle: the 1-based solid index in TopExp order — the same
    // order generate_fem_mesh numbers bodies, so a triangle's body id matches its
    // tets' body id. Faces are emitted per solid, so a face shared by two solids
    // (an imprinted interface or a split's cut, issue #353) is drawn once for
    // each, with that solid's orientation: hiding or dimming one body leaves the
    // other closed. Faces under no solid (surface-only geometry, bodyCount 0)
    // follow as body 1.
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(shape, TopAbs_SOLID, solids);
    // CAD face id of every triangle: the face's 1-based index in the shape's
    // face map — the numbering split_geometry takes its faceIds in, and the
    // order Netgen numbers surface-element faces (surfaceFaceIds).
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    TopTools_IndexedDataMapOfShapeListOfShape face_solids;
    TopExp::MapShapesAndAncestors(shape, TopAbs_FACE, TopAbs_SOLID, face_solids);

    // Float32 positions + Uint32 indices: half the bytes of a JSON double array,
    // ample precision for display (~1e-4 mm relative), and zero text formatting.
    std::vector<float>    verts;
    std::vector<uint32_t> tris;
    std::vector<uint32_t> tri_bodies;  // one 1-based body id per triangle
    std::vector<uint32_t> tri_faces;   // one 1-based CAD face id per triangle

    auto emit_face = [&](const TopoDS_Face& face, uint32_t body) {
        TopLoc_Location loc;
        Handle(Poly_Triangulation) tri = BRep_Tool::Triangulation(face, loc);
        if (tri.IsNull()) return;
        const auto face_id = (uint32_t)faces.FindIndex(face);
        const auto base = (uint32_t)(verts.size() / 3);

        for (int i = 1; i <= tri->NbNodes(); ++i) {
            gp_Pnt pt = tri->Node(i).Transformed(loc);
            verts.push_back((float)pt.X());
            verts.push_back((float)pt.Y());
            verts.push_back((float)pt.Z());
        }

        bool rev = (face.Orientation() == TopAbs_REVERSED);
        for (int i = 1; i <= tri->NbTriangles(); ++i) {
            int n1, n2, n3;
            tri->Triangle(i).Get(n1, n2, n3);
            if (rev) std::swap(n2, n3);
            tris.push_back(base + (uint32_t)(n1 - 1));
            tris.push_back(base + (uint32_t)(n2 - 1));
            tris.push_back(base + (uint32_t)(n3 - 1));
            tri_bodies.push_back(body);
            tri_faces.push_back(face_id);
        }
    };

    for (int s = 1; s <= solids.Extent(); ++s)
        for (TopExp_Explorer exp(solids(s), TopAbs_FACE); exp.More(); exp.Next())
            emit_face(TopoDS::Face(exp.Current()), (uint32_t)s);
    for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
        const bool in_solid = face_solids.Contains(exp.Current()) &&
                              !face_solids.FindFromKey(exp.Current()).IsEmpty();
        if (!in_solid) emit_face(TopoDS::Face(exp.Current()), 1);
    }

    if (verts.empty())
        throw std::runtime_error("shape produced no triangles — try a smaller deflection_relative");

    // {vertices: Float32Array (xyz interleaved), triangles: Uint32Array (3 idx/tri),
    //  triangleBodyIds: Uint32Array (1-based body id per triangle),
    //  triangleFaceIds: Uint32Array (1-based CAD face id per triangle),
    //  bodyCount: number of solids} — bodyCount lets the UI offer per-body
    // material assignment (issue #353) before any mesh exists, and
    // triangleBodyIds lets it colour / highlight / hide each body in the
    // geometry view. triangleFaceIds lets it pick whole CAD faces before any
    // mesh exists (the split tool) and draw the face boundaries. 0 bodyCount
    // means the file held no closed solid (surface-only geometry that failed
    // sewing). openSurface describes the faces that bound no solid, these or
    // the ones left out beside closed bodies, and is null when there are none.
    val result = val::object();
    result.set("vertices",        float32_array(verts));
    result.set("triangles",       uint32_array(tris));
    result.set("triangleBodyIds", uint32_array(tri_bodies));
    result.set("triangleFaceIds", uint32_array(tri_faces));
    result.set("bodyCount",       n_bodies);
    val open = val::null();
    if (n_bodies == 0) {
        open = describe_open_surface(shape);
        open.set("leftOut", float32_array({}));
    } else if (!closed.left_out.IsNull()) {
        open = describe_open_surface(closed.left_out);
        open.set("leftOut", float32_array(display_triangles(closed.left_out, linear_defl, angular_defl)));
    }
    result.set("openSurface", open);
    return result;
}
