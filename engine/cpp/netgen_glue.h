// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Thin wrappers around Netgen internal APIs that nglib does not expose.
// Implemented in netgen_glue.cpp, which is the only translation unit that
// includes Netgen's internal headers (keeping them out of engine.cpp, which
// already includes MFEM and Embind).
#pragma once

#include <TopoDS_Shape.hxx>

#include <array>
#include <vector>

// Build a netgen::OCCGeometry directly from an already-transferred OCCT shape.
// Equivalent to Ng_OCC_Load_STEP but without re-reading and re-translating the
// STEP file. The returned pointer is an OCCGeometry* usable wherever nglib
// expects an Ng_OCC_Geometry*. Free with kofem_occ_geometry_delete.
void* kofem_occ_geometry_from_shape(const TopoDS_Shape& shape);

void kofem_occ_geometry_delete(void* geom);

// The maximum element size (mm) of one CAD face (KOF-394): `face` is its
// 1-based index in TopExp order, the id surfaceFaceIds reports.
struct KofemFaceMaxSize {
    int face;
    double max_size;
};

// A maximum element size (mm) for one solid, face or edge.
struct KofemShapeMaxSize {
    TopoDS_Shape shape;
    double max_size;
};

// Set the maximum element sizes Netgen meshes `meshed` with: each listed
// shape's size, and no limit for every other solid, face and edge of `meshed`.
// Netgen reads sizes from a static table keyed by shape, so call this before
// every mesh: nothing from an earlier mesh carries over. Netgen's global maxh
// still caps every size. An empty list meshes exactly as if no size had ever
// been set. Which sizes to set is mesh_sizes.h's business.
void kofem_apply_max_sizes(const TopoDS_Shape& meshed, const std::vector<KofemShapeMaxSize>& sizes);

// The faces and the solids of a netgen::OCCGeometry, in Netgen's own order: entry
// k is what face index k + 1 of a surface element, or domain k + 1 of a volume
// element, refers to.
std::vector<TopoDS_Shape> kofem_occ_geometry_faces(void* geom);
std::vector<TopoDS_Shape> kofem_occ_geometry_solids(void* geom);

// The edges of a netgen::OCCGeometry, in Netgen's own order: entry k is what
// edge number k + 1 of a segment refers to. Netgen skips an edge without
// vertices, so this is not always the TopExp order.
std::vector<TopoDS_Shape> kofem_occ_geometry_edges(void* geom);

// A segment of an Ng_Mesh's edge mesh: its two 1-based points and the 1-based
// number of the geometry edge it lies on, in kofem_occ_geometry_edges order.
struct KofemEdgeSegment {
    std::array<int, 2> points;
    int edge;
};

// Every segment of an Ng_Mesh. Netgen records the edge of each segment it
// generates; nglib has no accessor for it (only Ng_GetSegment_2D, for 2D
// meshes), but Ng_Mesh* is a netgen::Mesh* internally.
std::vector<KofemEdgeSegment> kofem_edge_segments(void* mesh);

// OCC face index (1-based) of surface element i (1-based) of an Ng_Mesh.
// Netgen records the owning CAD face of every surface element it generates;
// nglib has no accessor for it, but Ng_Mesh* is a netgen::Mesh* internally.
int kofem_surface_element_face_index(void* mesh, int i);

// Domain (subdomain) index (1-based) of volume element i (1-based) of an
// Ng_Mesh. For OCC-meshed geometry each solid of the shape is one meshing
// domain in TopExp order, so this is the body the tetrahedron belongs to
// (issue #353). Sibling of kofem_surface_element_face_index: nglib exposes no
// accessor for it either.
int kofem_volume_element_domain_index(void* mesh, int i);

// A surface element Netgen's overlap check flagged: its corners and the 1-based
// OCC face it belongs to.
struct KofemSurfaceTriangle {
    std::array<std::array<double, 3>, 3> points;
    int face;
};

// The surface elements of an Ng_Mesh that intersect another surface element.
std::vector<KofemSurfaceTriangle> kofem_overlapping_surface_elements(void* mesh);

// The 1-based OCC faces Netgen's surface mesher gave up on, from the
// netgen::OCCGeometry the surface mesh was generated from. Netgen reports a
// failed face only on stdout and still returns NG_OK, keeping whatever it made
// of the face, so the caller has to ask.
std::vector<int> kofem_unmeshed_faces(void* geom);

// Destroy an Ng_Mesh. Use this instead of nglib::Ng_DeleteMesh, which calls
// Mesh::DeleteMesh() AND then ~Mesh(): both loops `delete` every bcnames /
// materials / cd2names string* (NgArray<string*> holds raw pointers), so the
// strings allocated by Mesh::SetBCName during OCC surface meshing are freed
// twice. The resulting heap-freelist corruption is benign or fatal depending
// on the exact WASM binary layout — a rebuild can flip it from passing to a
// trap mid-pipeline. Running only the destructor frees each string once.
void kofem_delete_mesh(void* mesh);

// Return the blocks of Netgen's static node pools to malloc (KOF-431). Netgen
// allocates the local mesh-size tree (GradingBox) and the nodes of its point
// and box search trees (ADTreeNode3, ADTreeNode6) from pools that keep every block they ever got,
// so after a fine mesh they hold memory in proportion to its fineness for the
// life of the engine. Call only when no Netgen mesh exists: every node still
// in use would be freed with its block.
void kofem_release_netgen_pools();
