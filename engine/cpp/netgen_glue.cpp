// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Netgen internal-API glue — see netgen_glue.h.
//
// Netgen install layouts differ between builds:
//   flat:    <prefix>/include/occgeom.hpp
//   nested:  <prefix>/include/netgen/include/occgeom.hpp (umbrella header)
//   subdirs: <prefix>/include/occ/occgeom.hpp
// CMakeLists.txt adds every existing variant to the include path; the probe
// below picks whichever resolves. occgeom.hpp pulls in meshing.hpp
// (netgen::Mesh, netgen::Element2d) transitively.
#if __has_include(<occgeom.hpp>)
#include <occgeom.hpp>
#elif __has_include(<occ/occgeom.hpp>)
#include <occ/occgeom.hpp>
#else
#error "Netgen occgeom.hpp not found — Netgen must be built with -DUSE_OCC=ON and its headers installed"
#endif

#include "netgen_glue.h"

#include <BRep_Tool.hxx>
#include <GProp_GProps.hxx>
#include <Geom_Curve.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>

#include <algorithm>
#include <cmath>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>

// Netgen does not install occ_edge.hpp. These are the data members of its
// netgen::OCCEdge (libsrc/occ/occ_edge.hpp, pinned at v6.2.2401), which
// OCCGeometry stores behind every GeometryEdge. Never constructed here.
namespace netgen {
class OCCEdge : public GeometryEdge {
public:
    TopoDS_Edge edge;
    Handle(Geom_Curve) curve;
    double s0, s1;
    GProp_GProps props;
};
}  // namespace netgen

// The parameters nglib meshes with. Netgen's headers don't declare them
// (libsrc/meshing/global.hpp has the declaration commented out), so nglib
// declares them itself, as here (nglib/nglib.cpp, v6.2.2401).
namespace netgen {
extern MeshingParameters mparam;
}  // namespace netgen

void* kofem_occ_geometry_from_shape(const TopoDS_Shape& shape) {
    // Same constructor Ng_OCC_Load_STEP ends up in (BuildFMap + bounding box),
    // minus the second STEP read/translate.
    auto* geometry = new netgen::OCCGeometry(shape);
    // A degenerated edge (the collapsed side of a B-spline face) has no 3D
    // curve, but OCCT can compute a small non-zero length for it from the
    // surface. Netgen's FindEdges then takes it for a real edge and divides it
    // through the null curve, which traps. Zero the length so it takes its
    // existing "collapsed edge" skip.
    for (int i = 1; i <= geometry->emap.Extent(); ++i) {
        const TopoDS_Edge& edge = TopoDS::Edge(geometry->emap(i));
        if (BRep_Tool::Degenerated(edge))
            static_cast<netgen::OCCEdge&>(geometry->GetEdge(edge)).props = GProp_GProps();
    }
    return geometry;
}

void kofem_apply_max_sizes(const TopoDS_Shape& meshed,
                           const std::vector<KofemShapeMaxSize>& sizes) {
    // Netgen's "no limit" (ShapeProperties::maxh's default). Every solid, face
    // and edge is assigned, not just the sized ones: Netgen's table is static
    // and keyed by shape, so a size left from an earlier mesh of the same shape
    // would otherwise still apply.
    constexpr double NO_LIMIT = 1e99;
    for (const TopAbs_ShapeEnum kind : {TopAbs_SOLID, TopAbs_FACE, TopAbs_EDGE}) {
        TopTools_IndexedMapOfShape shapes;
        TopExp::MapShapes(meshed, kind, shapes);
        for (int i = 1; i <= shapes.Extent(); ++i)
            netgen::OCCGeometry::GetProperties(shapes(i)).maxh = NO_LIMIT;
    }
    for (const KofemShapeMaxSize& sized : sizes) {
        if (!std::isfinite(sized.max_size) || sized.max_size <= 0.0)
            throw std::runtime_error("kofem_apply_max_sizes: a max size of " +
                                     std::to_string(sized.max_size) +
                                     " mm — it must be a positive number");
        netgen::OCCGeometry::GetProperties(sized.shape).maxh = sized.max_size;
    }
}

std::vector<TopoDS_Shape> kofem_occ_geometry_faces(void* geom) {
    const auto* geometry = static_cast<const netgen::OCCGeometry*>(geom);
    std::vector<TopoDS_Shape> faces;
    faces.reserve(static_cast<size_t>(geometry->fmap.Extent()));
    for (int i = 1; i <= geometry->fmap.Extent(); ++i)
        faces.push_back(geometry->fmap(i));
    return faces;
}

std::vector<TopoDS_Shape> kofem_occ_geometry_solids(void* geom) {
    const auto* geometry = static_cast<const netgen::OCCGeometry*>(geom);
    std::vector<TopoDS_Shape> solids;
    solids.reserve(static_cast<size_t>(geometry->somap.Extent()));
    for (int i = 1; i <= geometry->somap.Extent(); ++i)
        solids.push_back(geometry->somap(i));
    return solids;
}

void kofem_occ_geometry_delete(void* geom) {
    delete static_cast<netgen::OCCGeometry*>(geom);
}

std::vector<TopoDS_Shape> kofem_occ_geometry_edges(void* geom) {
    // OCCGeometry's GetEdge(const TopoDS_Shape&) hides the base class's
    // GetEdge(int), which indexes the edge array that segments number.
    const auto* geometry = static_cast<const netgen::NetgenGeometry*>(
        static_cast<const netgen::OCCGeometry*>(geom));
    std::vector<TopoDS_Shape> edges;
    edges.reserve(geometry->GetNEdges());
    for (size_t i = 0; i < geometry->GetNEdges(); ++i)
        edges.push_back(
            static_cast<const netgen::OCCEdge&>(geometry->GetEdge(static_cast<int>(i))).edge);
    return edges;
}

std::vector<KofemEdgeSegment> kofem_edge_segments(void* mesh) {
    const auto* m = static_cast<const netgen::Mesh*>(mesh);
    std::vector<KofemEdgeSegment> segments;
    segments.reserve(static_cast<size_t>(m->GetNSeg()));
    for (int i = 1; i <= m->GetNSeg(); ++i) {
        const netgen::Segment& segment = m->LineSegment(i);
        segments.push_back({{static_cast<int>(segment[0]), static_cast<int>(segment[1])},
                            segment.edgenr});
    }
    return segments;
}

int kofem_surface_element_face_index(void* mesh, int i) {
    // Element2d::GetIndex() is the 1-based FaceDescriptor number, which for
    // OCC-meshed geometry equals the position of the owning face in Netgen's
    // face map (TopExp order over the shape).
    return static_cast<netgen::Mesh*>(mesh)->SurfaceElement(i).GetIndex();
}

int kofem_volume_element_domain_index(void* mesh, int i) {
    // Element::GetIndex() is the 1-based subdomain number the volume filler
    // assigned; for OCC geometry the subdomains are the solids of the shape.
    return static_cast<netgen::Mesh*>(mesh)->VolumeElement(i).GetIndex();
}

std::vector<KofemSurfaceTriangle> kofem_overlapping_surface_elements(void* mesh) {
    auto* m = static_cast<netgen::Mesh*>(mesh);
    std::vector<KofemSurfaceTriangle> out;
    // The check Netgen ran stopped the volume fill per domain and its flags died
    // with the per-domain copies, so run it again on the whole surface mesh.
    (void)m->CheckOverlappingBoundary();
    for (int i = 1; i <= m->GetNSE(); ++i) {
        const netgen::Element2d& element = m->SurfaceElement(i);
        if (!element.BadElement())
            continue;
        KofemSurfaceTriangle triangle{};
        triangle.face = element.GetIndex();
        for (int k = 0; k < 3; ++k) {
            const netgen::MeshPoint& point = m->Point(element[k]);
            triangle.points.at(k) = {point(0), point(1), point(2)};
        }
        out.push_back(triangle);
    }
    return out;
}

namespace {
// The faces whose surface mesh Netgen gave up on.
std::vector<int> unmeshed_faces(const netgen::OCCGeometry* geometry) {
    // OCCGeometry::MeshFace sets the status to -1 when both its parameter-space
    // and plane-space attempts fail, and to 1 when one succeeds.
    if (geometry->facemeshstatus.Size() != geometry->fmap.Extent())
        throw std::runtime_error("unmeshed_faces: Netgen holds a mesh status for " +
                                 std::to_string(geometry->facemeshstatus.Size()) +
                                 " faces, but the geometry has " +
                                 std::to_string(geometry->fmap.Extent()));
    std::vector<int> failed;
    for (int i = 0; i < geometry->fmap.Extent(); ++i)
        if (geometry->facemeshstatus[i] == -1)
            failed.push_back(i + 1);
    return failed;
}
}  // namespace

std::vector<int> kofem_generate_surface_mesh(void* geom, void* mesh) {
    auto* geometry = static_cast<netgen::OCCGeometry*>(geom);
    auto* netgen_mesh = static_cast<netgen::Mesh*>(mesh);
    // As in nglib: the mesh refers to the geometry, which the caller owns.
    netgen_mesh->SetGeometry(std::shared_ptr<netgen::NetgenGeometry>(
        geometry, [](netgen::NetgenGeometry*) {}));
    // MeshSurface optimises the mesh itself when every face meshed, and stops
    // before that when one failed (libsrc/meshing/basegeom.cpp, v6.2.2401).
    geometry->MeshSurface(*netgen_mesh, netgen::mparam);
    return unmeshed_faces(geometry);
}

void kofem_optimize_surface_mesh(void* geom, void* mesh) {
    auto* geometry = static_cast<netgen::OCCGeometry*>(geom);
    auto* netgen_mesh = static_cast<netgen::Mesh*>(mesh);
    // What nglib's Ng_OCC_GenerateSurfaceMesh does after MeshSurface
    // (nglib/nglib_occ.cpp, v6.2.2401). OptimizeSurface ends with
    // Mesh::Compress.
    geometry->OptimizeSurface(*netgen_mesh, netgen::mparam);
    netgen_mesh->CalcSurfacesOfNode();
}

void kofem_delete_mesh(void* mesh) {
    // Ng_Mesh* is a netgen::Mesh* internally. ~Mesh() frees every owned
    // resource (including the bcnames/materials/cd2names string*); we skip
    // nglib::Ng_DeleteMesh because it additionally calls Mesh::DeleteMesh()
    // first, double-freeing those strings. See netgen_glue.h.
    delete static_cast<netgen::Mesh*>(mesh);
}

namespace {
// BlockAllocator has no way to give its blocks back: Free only puts a node on
// the free list. Its destructor deletes every block, so end the pool's
// lifetime and start a new, empty one in the same storage.
template <typename Node>
void release_pool() {
    Node::ball.~BlockAllocator();
    new (&Node::ball) netgen::BlockAllocator(sizeof(Node));
}
}  // namespace

void kofem_release_netgen_pools() {
    release_pool<netgen::GradingBox>();
    release_pool<netgen::ADTreeNode3>();
    release_pool<netgen::ADTreeNode6>();
}
