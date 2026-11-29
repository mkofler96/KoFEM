// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D basis of a body (KOF-521, part of KOF-408): the plane a 2D body's
// elements live in, and the domain the body leaves in it. The basis is a
// planar CAD face of the body, or a cut plane through it; the domain is that
// face, or the body's cross-section in the plane, which may have holes and
// several pieces. Netgen meshes it as triangles (mesh_faces, mesh_netgen.h).
#pragma once

#include <emscripten/val.h>

#include <string>

// Embind export: the 2D domain of one body of the cached shape and its mesh.
//
// opts_json:
//   { "body":   id,                 1-based body (solid) id
//     "face":   id,                 a planar CAD face of the body (1-based, as
//                                   tessellate_step's triangleFaceIds), or
//     "origin": [x, y, z],          a cut plane, in the shape split_geometry
//     "normal": [nx, ny, nz],       takes it (normal of any length > 0),
//     ... }                         plus the mesh options of generate_fem_mesh:
//                                   max_element_size, min_element_size, grading,
//                                   elementsperedge, elementspercurve,
//                                   optsteps_2d, solid_max_sizes?,
//                                   face_max_sizes?
//
// The domain is meshed with the body's element size; a size on a face of the
// body refines the edges where that face meets the plane, and a size on the
// basis face the whole domain. The triangles carry corner nodes only: the
// solver adds the quadratic nodes for the global element order, as it does for
// every mesh the engine makes.
//
// Returns
//   { vertices:      Float64Array, xyz per node (mm)
//     uv:            Float64Array, (u, v) per node: (p − origin)·u, (p − origin)·v
//     triangles:     Int32Array, three 0-based nodes per triangle, counter-
//                    clockwise about frame.normal
//     boundaryEdges: Int32Array, [a, b, face] per edge of the domain's boundary,
//                    run with the domain on its left; face is the 1-based CAD
//                    face of the body the edge lies on: the face that crosses the
//                    plane there, or for a face basis the face next to it
//     frame:         { origin, u, v, normal }, each [x, y, z]: origin is the point
//                    of the plane closest to the model origin; normal the face's
//                    outward normal, or the cut plane's normal as given, made
//                    unit; u the coordinate axis least aligned with the normal,
//                    made perpendicular to it; v = normal × u
//     depth:         the body's extent along the normal (mm) when the body is a
//                    prism along it — every face a cap at one of two levels or
//                    a surface parallel to the normal — otherwise null }
//
// Throws, naming the face or body, for a body or face that does not exist, a
// face of another body, a face that is not planar, a plane that misses the body
// and a plane that lies on one of its faces.
emscripten::val plane_basis(const std::string& opts_json);
