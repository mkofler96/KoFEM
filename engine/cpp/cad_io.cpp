// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// OCCT: STEP / IGES → TopoDS_Shape, plus surface-only-geometry repair. See cad_io.h.

#include "cad_io.h"

#include <BOPAlgo_MakeConnected.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <Bnd_Box.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <IGESControl_Reader.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeFix_Solid.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
#include <StepData_StepModel.hxx>
#include <StepShape_Face.hxx>
#include <StepVisual_TessellatedItem.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <Transfer_TransientProcess.hxx>
#include <TransferBRep.hxx>
#include <XSControl_TransferReader.hxx>
#include <XSControl_WorkSession.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>

#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <unistd.h>

// Longest diagonal of the shape's axis-aligned bounding box (mm), or 0 if empty.
// Used to scale the tessellation chord tolerance with model size.
double shape_bbox_diagonal(const TopoDS_Shape& shape) {
    Bnd_Box box;
    BRepBndLib::Add(shape, box);
    if (box.IsVoid())
        return 0.0;
    return std::sqrt(box.SquareExtent());
}

static int count_subshapes(const TopoDS_Shape& shape, TopAbs_ShapeEnum type) {
    int n = 0;
    for (TopExp_Explorer e(shape, type); e.More(); e.Next())
        ++n;
    return n;
}

bool is_open_edge(const TopoDS_Shape& edge, const TopTools_ListOfShape& faces) {
    return faces.Extent() < 2 && !BRep_Tool::Degenerated(TopoDS::Edge(edge));
}

static bool shell_is_closed(const TopoDS_Shell& shell) {
    TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
    TopExp::MapShapesAndAncestors(shell, TopAbs_EDGE, TopAbs_FACE, edge_faces);
    for (int i = 1; i <= edge_faces.Extent(); ++i)
        if (is_open_edge(edge_faces.FindKey(i), edge_faces.FindFromIndex(i)))
            return false;
    return true;
}

// Scales with model size: IGES surface patches typically have sub-millimetre
// gaps at trim boundaries that a fixed absolute tolerance would either miss (too
// tight) or over-merge (too loose).
double import_sewing_tolerance(const TopoDS_Shape& shape) {
    const double diag = shape_bbox_diagonal(shape);
    return (diag > 0.0) ? diag * 1e-4 : 1e-3;
}

SewnFaces sew_faces(const TopoDS_Shape& shape, double tolerance) {
    BRepBuilderAPI_Sewing sewing(tolerance);
    for (TopExp_Explorer e(shape, TopAbs_FACE); e.More(); e.Next())
        sewing.Add(e.Current());
    sewing.Perform();
    return SewnFaces{sewing.SewedShape(), sewing.NbDeletedFaces()};
}

namespace {
// Collects faces that bound no body into one compound, null when there are none.
class LeftOutFaces {
public:
    void add_faces_of(const TopoDS_Shape& shape, TopAbs_ShapeEnum avoid = TopAbs_SHAPE) {
        for (TopExp_Explorer e(shape, TopAbs_FACE, avoid); e.More(); e.Next())
            faces_.push_back(e.Current());
    }
    TopoDS_Shape shape() const { return faces_.empty() ? TopoDS_Shape() : compound_of(faces_); }

private:
    std::vector<TopoDS_Shape> faces_;
};

std::vector<TopoDS_Shape> solids_in(const TopoDS_Shape& shape) {
    std::vector<TopoDS_Shape> solids;
    for (TopExp_Explorer e(shape, TopAbs_SOLID); e.More(); e.Next())
        solids.push_back(e.Current());
    return solids;
}
}  // namespace

TopoDS_Shape compound_of(const std::vector<TopoDS_Shape>& shapes) {
    BRep_Builder builder;
    TopoDS_Compound compound;
    builder.MakeCompound(compound);
    for (const TopoDS_Shape& shape : shapes)
        if (!shape.IsNull())
            builder.Add(compound, shape);
    return compound;
}

ClosedBodies solids_of_closed_shells(const TopoDS_Shape& sewn) {
    std::vector<TopoDS_Shell> shells;
    for (TopExp_Explorer e(sewn, TopAbs_SHELL); e.More(); e.Next())
        shells.push_back(TopoDS::Shell(e.Current()));
    // Sewing leaves a face with no neighbour bare. It can still be closed by
    // itself, as a sphere or a torus is.
    for (TopExp_Explorer e(sewn, TopAbs_FACE, TopAbs_SHELL); e.More(); e.Next()) {
        const BRep_Builder builder;
        TopoDS_Shell shell;
        builder.MakeShell(shell);
        builder.Add(shell, e.Current());
        shells.push_back(shell);
    }

    std::vector<TopoDS_Shape> solids;
    LeftOutFaces left_out;
    for (const TopoDS_Shell& shell : shells) {
        // SolidFromShell orients the shell so the solid has positive volume,
        // which Netgen needs to tell inside from outside.
        const TopoDS_Solid solid =
            shell_is_closed(shell) ? ShapeFix_Solid().SolidFromShell(shell) : TopoDS_Solid();
        if (solid.IsNull())
            left_out.add_faces_of(shell);
        else
            solids.push_back(solid);
    }
    if (solids.empty())
        return {{}, left_out.shape()};
    return {solids.size() == 1 ? solids.front() : compound_of(solids), left_out.shape()};
}

// IGES (and occasionally STEP) files frequently store only free trimmed
// surfaces, never a closed solid. Netgen then meshes the boundary fine but has
// no enclosed region to fill, producing a surface mesh with 0 tetrahedra
// (issue #276). Sew the loose faces into shells and promote every watertight
// shell to a solid so the volume mesher has a region to fill.
//
// A shape that already holds solids (the normal STEP case) is not sewn: a
// surface beside them can be a construction aid as well as a body that failed to
// close, so the user is told of it (describe_open_surface) and decides.
ClosedBodies sew_faces_into_solid(const TopoDS_Shape& shape) {
    if (count_subshapes(shape, TopAbs_SOLID) > 0) {
        LeftOutFaces loose;
        loose.add_faces_of(shape, TopAbs_SOLID);
        const TopoDS_Shape left_out = loose.shape();
        if (left_out.IsNull())
            return {shape, {}};
        return {compound_of(solids_in(shape)), left_out};
    }

    const int nfaces = count_subshapes(shape, TopAbs_FACE);
    if (nfaces == 0)
        return {shape, {}};  // no surfaces to sew

    const double tol = import_sewing_tolerance(shape);
    const SewnFaces sewn = sew_faces(shape, tol);
    if (sewn.shape.IsNull())
        return {shape, {}};

    ClosedBodies closed = solids_of_closed_shells(sewn.shape);
    if (closed.bodies.IsNull()) {
        // Diagnostic output: the printf/fflush return values are intentionally
        // discarded (void cast) — a failed log write must not abort meshing.
        (void)printf("[occt] sew_faces_into_solid: sewed %d surface faces but found no "
                     "watertight shell — geometry is surface-only and not closed; "
                     "volume meshing cannot fill it (tol=%.4g mm)\n", nfaces, tol);
        (void)fflush(stdout);
        return {shape, {}};
    }

    (void)printf("[occt] sew_faces_into_solid: built %d solid(s) from %d surface faces, "
                 "%d face(s) left out (sew tol=%.4g mm)\n",
                 count_subshapes(closed.bodies, TopAbs_SOLID), nfaces,
                 closed.left_out.IsNull() ? 0 : count_subshapes(closed.left_out, TopAbs_FACE),
                 tol);
    (void)fflush(stdout);
    return closed;
}

// Diagnose and repair the imported shape (see cad_io.h). CAD exports routinely
// carry defects — sliver faces, near-degenerate edges, self-intersecting wires
// at trim boundaries — that survive import as valid-looking topology. Netgen
// then generates near-zero-area surface elements on them, which its overlap
// detection reads as intersecting geometry (issue #214). Repairing the shape
// here, once at import, fixes that at the source for both display tessellation
// and meshing.
TopoDS_Shape heal_shape(const TopoDS_Shape& shape) {
    BRepCheck_Analyzer analyzer(shape);
    if (analyzer.IsValid())
        return shape;

    (void)printf("[occt] heal_shape: imported geometry has invalid subshapes — "
                 "running ShapeFix_Shape\n");
    (void)fflush(stdout);

    Handle(ShapeFix_Shape) fixer = new ShapeFix_Shape(shape);
    // Bound how far healing may move geometry to the same model-size-relative
    // scale used for sewing: unbounded, ShapeFix can merge features that are
    // legitimately close together.
    const double diag = shape_bbox_diagonal(shape);
    if (diag > 0.0)
        fixer->SetMaxTolerance(diag * 1e-4);
    fixer->Perform();

    TopoDS_Shape healed = fixer->Shape();
    if (healed.IsNull()) {
        (void)printf("[occt] heal_shape: ShapeFix_Shape returned no shape — "
                     "keeping the original geometry\n");
        (void)fflush(stdout);
        return shape;
    }

    // A residual defect is not fatal here: meshing may still succeed, and if it
    // does not, the mesher fails with its own explicit error. Report the
    // outcome either way so the log tells the whole story.
    const bool valid_now = BRepCheck_Analyzer(healed).IsValid();
    (void)printf("[occt] heal_shape: %s\n",
                 valid_now ? "geometry repaired — all subshapes valid"
                           : "geometry partially repaired — some defects remain; "
                             "meshing will fail loudly if they matter");
    (void)fflush(stdout);
    return healed;
}

int count_solids(const TopoDS_Shape& shape) {
    return count_subshapes(shape, TopAbs_SOLID);
}

// Imprint the touching faces of a multibody assembly (see cad_io.h). After
// BOPAlgo_MakeConnected, a face where two solids touch exists once and is
// referenced by both solids, so Netgen's OCC mesher generates one triangulation
// for it and the volume meshes of both bodies share those nodes — the bonded
// (tie) interface of issue #353 falls out of mesh topology with no solver
// coupling. Faces that only partially overlap are split first, so the shared
// part is still a single common face.
TopoDS_Shape imprint_touching_solids(const TopoDS_Shape& shape) {
    const int nsolids = count_subshapes(shape, TopAbs_SOLID);
    if (nsolids < 2)
        return shape;

    BOPAlgo_MakeConnected connector;
    for (TopExp_Explorer e(shape, TopAbs_SOLID); e.More(); e.Next())
        connector.AddArgument(e.Current());
    connector.SetRunParallel(false);  // single-threaded WASM build
    // Fuzzy tolerance absorbs sub-modeling-tolerance sloppiness between mating
    // faces of separately modeled bodies. Deliberately much tighter than the
    // sewing/healing tolerance (diag·1e-4): a large fuzzy value in a Boolean
    // operation merges legitimately distinct geometry (thin walls, small
    // clearances) instead of just coincident faces.
    const double diag = shape_bbox_diagonal(shape);
    if (diag > 0.0)
        connector.SetFuzzyValue(diag * 1e-6);
    connector.Perform();
    if (connector.HasErrors())
        throw std::runtime_error(
            "BOPAlgo_MakeConnected failed to imprint the assembly's touching "
            "faces — the bodies cannot be bonded for meshing. Check the CAD "
            "model for overlapping (interpenetrating) solids and re-export.");

    const TopoDS_Shape& connected = connector.Shape();
    if (connected.IsNull() || count_subshapes(connected, TopAbs_SOLID) == 0)
        throw std::runtime_error(
            "BOPAlgo_MakeConnected produced no solids from a multibody assembly "
            "— the imported geometry is inconsistent");

    // Interface census: a face is an interface when two solids reference it.
    // Bodies with no interface float freely unless individually constrained —
    // their solve would be singular — so name them in the log now, where the
    // cause is still obvious.
    TopTools_IndexedDataMapOfShapeListOfShape face_solids;
    TopExp::MapShapesAndAncestors(connected, TopAbs_FACE, TopAbs_SOLID, face_solids);
    int n_interfaces = 0;
    for (int i = 1; i <= face_solids.Extent(); ++i)
        if (face_solids.FindFromIndex(i).Extent() >= 2)
            ++n_interfaces;

    int body_idx = 0;
    for (TopExp_Explorer e(connected, TopAbs_SOLID); e.More(); e.Next()) {
        ++body_idx;
        bool touches_another = false;
        for (TopExp_Explorer f(e.Current(), TopAbs_FACE);
             f.More() && !touches_another; f.Next())
            touches_another = face_solids.FindFromKey(f.Current()).Extent() >= 2;
        if (!touches_another) {
            (void)printf("[occt] imprint: WARNING body %d touches no other body — "
                         "it is unconnected and will float unless it is "
                         "individually constrained\n", body_idx);
            (void)fflush(stdout);
        }
    }

    (void)printf("[occt] imprint: %d bodies made connected — %d shared "
                 "interface face(s) (fuzzy tol=%.4g mm)\n",
                 nsolids, n_interfaces, diag > 0.0 ? diag * 1e-6 : 0.0);
    (void)fflush(stdout);
    return connected;
}

// Read a CAD file (STEP or IGES) from raw bytes into an OCCT shape.
//
// OCCT provides a separate data-exchange reader per format, but both produce a
// TopoDS_Shape; everything downstream — tessellation for display and Netgen's
// OCC volume meshing — operates on the shape alone, so only the reader differs.
// `format` is "step" (default) or "iges".
namespace {
// A face located nowhere: the key the face entities are recorded under, so a
// part its assembly places still finds its faces.
TopoDS_Shape unlocated(const TopoDS_Shape& face) {
    return face.Located(TopLoc_Location());
}

// The STEP face entity label of every face the reader transferred, from its
// transfer process (after the reader's own shape processing, which updates
// the results it bound).
TopTools_DataMapOfShapeInteger read_face_entities(STEPControl_Reader& reader) {
    TopTools_DataMapOfShapeInteger faces;
    const Handle(Transfer_TransientProcess) process =
        reader.WS()->TransferReader()->TransientProcess();
    const Handle(StepData_StepModel) model = reader.StepModel();
    for (Standard_Integer i = 1; i <= process->NbMapped(); ++i) {
        const Handle(Standard_Transient)& entity = process->Mapped(i);
        if (!entity->IsKind(STANDARD_TYPE(StepShape_Face)))
            continue;
        const TopoDS_Shape face = TransferBRep::ShapeResult(process, entity);
        if (face.IsNull() || face.ShapeType() != TopAbs_FACE)
            continue;
        faces.Bind(unlocated(face), model->IdentLabel(entity));
    }
    return faces;
}
}  // namespace

std::vector<int32_t> step_entities_of_faces(const TopoDS_Shape& shape, const CadRead& read) {
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    std::vector<int32_t> entities;
    entities.reserve(static_cast<size_t>(faces.Extent()));
    for (int i = 1; i <= faces.Extent(); ++i) {
        const int32_t* entity = read.face_entities.Seek(unlocated(faces(i)));
        entities.push_back(entity == nullptr ? 0 : *entity);
    }
    return entities;
}

CadRead read_cad_shape(const std::vector<uint8_t>& bytes,
                       const std::string& format) {
    const bool is_iges = (format == "iges" || format == "igs");

    // OCCT's ReadFile requires a filesystem path; write to Emscripten's in-memory
    // /tmp.  The extension is cosmetic (both readers detect the format from file
    // contents) but kept accurate for clarity.  Both suffixes are 4 chars, the
    // length mkstemps splices the random component before.
    std::array<char, 32> tmppath;
    std::strcpy(tmppath.data(), is_iges ? "/tmp/kofem_XXXXXX.igs" : "/tmp/kofem_XXXXXX.stp");
    int fd = mkstemps(tmppath.data(), 4);
    if (fd < 0)
        throw std::runtime_error("failed to create /tmp CAD file");
    if (write(fd, bytes.data(), bytes.size()) != (ssize_t)bytes.size()) {
        close(fd); unlink(tmppath.data());
        throw std::runtime_error("failed to write CAD bytes to /tmp");
    }
    close(fd);

    if (is_iges) {
        IGESControl_Reader reader;
        IFSelect_ReturnStatus status = reader.ReadFile(tmppath.data());
        unlink(tmppath.data());
        if (status != IFSelect_RetDone)
            throw std::runtime_error("IGESControl_Reader::ReadFile failed — invalid IGES file");
        if (reader.TransferRoots() == 0 || reader.NbShapes() == 0)
            throw std::runtime_error(
                "IGES file contains no transferable shapes. IGES often stores only "
                "free surfaces; a closed solid is required for volume meshing.");
        return CadRead{reader.OneShape(), {}};
    }

    STEPControl_Reader reader;
    IFSelect_ReturnStatus status = reader.ReadFile(tmppath.data());
    unlink(tmppath.data());
    if (status != IFSelect_RetDone)
        throw std::runtime_error("STEPControl_Reader::ReadFile failed — invalid STEP file");
    // Some exporters write only a tessellated mesh (AP242 tessellated items)
    // and no BRep face. There is nothing to mesh, and transferring those items
    // crashes the reader, so refuse the file before TransferRoots (KOF-361).
    // StepShape_Face is the base of advanced faces and faceted-BRep faces.
    const Handle(StepData_StepModel) model = reader.StepModel();
    bool has_brep_face = false, has_tessellation = false;
    for (Standard_Integer i = 1; i <= model->NbEntities() && !has_brep_face; ++i) {
        const Handle(Standard_Transient)& entity = model->Value(i);
        has_brep_face = entity->IsKind(STANDARD_TYPE(StepShape_Face));
        has_tessellation = has_tessellation ||
                           entity->IsKind(STANDARD_TYPE(StepVisual_TessellatedItem));
    }
    if (!has_brep_face && has_tessellation)
        throw std::runtime_error(
            "This STEP file contains only a tessellated mesh, no CAD solid. "
            "Re-export it with exact (BRep) geometry.");
    if (reader.TransferRoots() == 0 || reader.NbShapes() == 0)
        throw std::runtime_error("STEP file contains no transferable shapes");
    return CadRead{reader.OneShape(), read_face_entities(reader)};
}

// STEP AP214 text of `shape`, through Emscripten's in-memory /tmp — the writer,
// like the reader, only speaks file paths.
std::vector<uint8_t> step_bytes(const TopoDS_Shape& shape) {
    STEPControl_Writer writer;
    if (writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone)
        throw std::runtime_error("geometry edit: STEPControl_Writer could not transfer the edited shape");

    std::array<char, 32> path{};
    std::strcpy(path.data(), "/tmp/kofem_XXXXXX.stp");
    const int fd = mkstemps(path.data(), 4);
    if (fd < 0)
        throw std::runtime_error("geometry edit: failed to create a /tmp STEP file");
    close(fd);
    const IFSelect_ReturnStatus status = writer.Write(path.data());
    if (status != IFSelect_RetDone) {
        unlink(path.data());
        throw std::runtime_error("geometry edit: STEPControl_Writer::Write failed");
    }
    std::ifstream file(path.data(), std::ios::binary);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(file)),
                               std::istreambuf_iterator<char>());
    unlink(path.data());
    if (bytes.empty())
        throw std::runtime_error("geometry edit: the written STEP file is empty");
    return bytes;
}
