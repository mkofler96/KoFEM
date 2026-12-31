// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Cross-call cache of the loaded CAD shape.
//
// The JS API loads geometry once (tessellate_step) and then issues several
// follow-up calls — generate_fem_mesh, split_geometry, boolean_geometry — that need
// the same OCCT shape. Rather than re-reading the CAD file every time, the shape
// is cached here between Embind calls.
//
// Ownership is explicit and one-directional: set_cached_shape is the sole writer
// (called only from tessellate_step), the mesher and geometry edits are
// read-only consumers via cached_shape(), and free_geometry_cache releases it
// once meshing is done so the memory is available for the MFEM solve. Routing
// the former global g_step_shape through these accessors keeps that lifetime
// visible at every call site instead of buried in a mutable file-scope global.
#pragma once

#include <TopoDS_Shape.hxx>

#include <emscripten/val.h>

#include <cstdint>
#include <vector>

// True once a shape has been loaded and not yet freed.
bool has_cached_shape();

// The cached shape. Const because consumers must not rebind it.
const TopoDS_Shape& cached_shape();

// The faces of the file that bound none of the cached shape's solids (KOF-669),
// or a null shape. Kept apart from it, so nothing meshes, picks or edits them;
// a geometry edit writes them back beside its result.
const TopoDS_Shape& cached_left_out();

// Replace the cached shape (tessellate_step only), with the faces left out of
// it and the STEP face entity of each of its faces (step_entities_of_faces in
// cad_io.h).
void set_cached_shape(const TopoDS_Shape& shape, const TopoDS_Shape& left_out,
                      std::vector<int32_t> face_entities);

// Embind export: the STEP face entity of every face of the cached shape, in
// TopExp::MapShapes order, as an Int32Array; 0 where there is none.
emscripten::val face_step_entities();

// Embind export: release the OCCT shape cache.  Call this from JS after meshing
// is done so the memory is available for the MFEM solve.
void free_geometry_cache();
