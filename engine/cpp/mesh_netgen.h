// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Netgen meshing: build a tetrahedral FEM mesh directly from the cached OCC
// geometry, and the surface mesh of chosen faces: the CAD mid-surfaces of
// Shell bodies, and the 2D domain of a body (plane_basis.h).
#pragma once

#include "mesh_sizes.h"
#include "netgen_glue.h"

#include <emscripten/val.h>

#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS_Shape.hxx>

#include <array>
#include <string>
#include <vector>

// Mesh the cached CAD shape via Netgen's OCC integration (edge → surface →
// volume). Returns {vertices, tetrahedra, bodyIds, surfaceTriangles,
// surfaceFaceIds} as flat typed arrays (Float64 xyz per vertex, Int32 indices)
// — binary transfer, no JSON text (issue #166).
//
// opts.shell_bodies lists the bodies marked Shell, and then opts.thin_wall is
// required (mid_surface.h). The result adds shellRoutes, one route per Shell
// body. A body on the CAD path is not volume-meshed: its mid-surface is meshed
// as a surface only and returned as
//   midSurface { vertices: Float64Array, triangles: Int32Array (wound so each
//     normal points to the top side), midFace: Int32Array (per triangle, index
//     into faces), faces: [{ body, top, bottom, thickness, topAreaRatio,
//     bottomAreaRatio }] (the area of each source face per unit mid-surface
//     area: 1 when flat, r_face / r_mid when cylindrical), rimEdges:
//     Int32Array ([a, b, sideFace] per rim edge) }
// with its own vertex numbering. The other arrays then hold only the bodies
// meshed as volumes, and are empty when there are none.
//
// When the surface mesh overlaps itself, or Netgen could not mesh some faces,
// no volume mesh exists: returns { overlaps: [..] } instead (see mesh_overlap.h;
// faces that failed to mesh have kind "unmeshed"; a mid face is named by its
// top face).
emscripten::val generate_fem_mesh(const std::string& opts_json);

// The options of one mesh request, as generate_fem_mesh and plane_basis take
// them, validated against the whole shape.
struct MeshOptions {
    double max_size = 10.0;
    double min_size = 0.0;
    double grading = 0.3;
    bool second_order = false;
    double elems_per_edge = 2.0;
    double elems_per_curve = 2.0;
    int optsteps_2d = 0;
    int optsteps_3d = 0;
    MeshSizes sizes;
};

// `caller` names the entry point in the errors.
MeshOptions parse_mesh_options(const emscripten::val& opts, const TopoDS_Shape& shape,
                               const char* caller);

// The Netgen surface mesh of some faces: edges, then surfaces, no volume.
struct FacesSurfaceMesh {
    // xyz per node.
    std::vector<double> vertices;
    // 0-based nodes, in Netgen's winding.
    std::vector<std::array<int, 3>> triangles;
    // Per triangle, the 1-based index into `faces` of the face it meshes.
    std::vector<int> face;
    // The edge mesh: 0-based nodes and the CAD edge each segment lies on.
    struct Segment {
        std::array<int, 2> nodes;
        TopoDS_Shape edge;
    };
    std::vector<Segment> segments;
    // 1-based indices into `faces` of the faces Netgen gave up on.
    std::vector<int> unmeshed;
};

// Mesh `meshed`, a compound of exactly the faces in `faces`, with the given
// sizes and a global maxh of `max_size`. `label` names the stage in the log.
FacesSurfaceMesh mesh_faces(const TopoDS_Shape& meshed, const TopTools_IndexedMapOfShape& faces,
                            const std::vector<KofemShapeMaxSize>& sizes, double max_size,
                            const MeshOptions& o, const char* label);
