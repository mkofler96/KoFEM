// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

#include "geometry_cache.h"

#include "wasm_util.h"

#include <BRepTools.hxx>

#include <cstdio>
#include <stdexcept>
#include <utility>

// Stored by tessellate_step for reuse by generate_fem_mesh, which builds the
// Netgen OCC geometry directly from this shape (no CAD re-read). Held in a function-local static so the mutable
// state has a single named access path instead of file-scope globals.
namespace {
struct ShapeCache {
    TopoDS_Shape shape;
    TopoDS_Shape left_out;
    std::vector<int32_t> face_entities;
    bool valid = false;
};

ShapeCache& shape_cache() {
    static ShapeCache cache;
    return cache;
}
}  // namespace

bool has_cached_shape() {
    return shape_cache().valid;
}

const TopoDS_Shape& cached_shape() {
    if (!shape_cache().valid)
        throw std::runtime_error("no CAD shape cached — call tessellate_step first");
    return shape_cache().shape;
}

const TopoDS_Shape& cached_left_out() {
    if (!shape_cache().valid)
        throw std::runtime_error("no CAD shape cached — call tessellate_step first");
    return shape_cache().left_out;
}

void set_cached_shape(const TopoDS_Shape& shape, const TopoDS_Shape& left_out,
                      std::vector<int32_t> face_entities) {
    shape_cache().shape = shape;
    shape_cache().left_out = left_out;
    shape_cache().face_entities = std::move(face_entities);
    shape_cache().valid = true;
}

emscripten::val face_step_entities() {
    if (!shape_cache().valid)
        throw std::runtime_error("no CAD shape cached — call tessellate_step first");
    return int32_array(shape_cache().face_entities);
}

void free_geometry_cache() {
    log_mem("free_geometry_cache: before");
    BRepTools::Clean(shape_cache().shape);  // detach BRepMesh triangulations from faces
    shape_cache().shape = TopoDS_Shape();
    shape_cache().left_out = TopoDS_Shape();
    shape_cache().face_entities.clear();
    shape_cache().valid = false;
    printf("[kofem] geometry cache freed\n");
    fflush(stdout);
    log_mem("free_geometry_cache: after");
}
