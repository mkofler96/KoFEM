// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// OCCT data-exchange: read STEP/IGES bytes into a TopoDS_Shape and repair
// surface-only geometry into a watertight solid the volume mesher can fill.
#pragma once

#include <TopTools_DataMapOfShapeInteger.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS_Shape.hxx>

#include <cstdint>
#include <string>
#include <vector>

// A CAD file as OCCT read it: the shape and, for a STEP file, the label n of
// the STEP face entity #n each of its faces was built from, keyed by the
// face's TShape (location-free, see step_entities_of_faces). Empty for IGES.
struct CadRead {
    TopoDS_Shape shape;
    TopTools_DataMapOfShapeInteger face_entities;
};

// Read a CAD file (STEP or IGES) from raw bytes into an OCCT shape.
// `format` is "step" (default) or "iges".
CadRead read_cad_shape(const std::vector<uint8_t>& bytes, const std::string& format);

// The STEP face entity of every face of `shape`, in TopExp::MapShapes order,
// from the faces `read` recorded: 0 for a face sewing, healing or imprinting
// rebuilt after the read, and for every face of an IGES file. netgen-rs, which
// reads the STEP file itself, matches its faces to OCCT's by it.
std::vector<int32_t> step_entities_of_faces(const TopoDS_Shape& shape, const CadRead& read);

// The closed bodies of a shape apart from the faces that bound none of them.
struct ClosedBodies {
    TopoDS_Shape bodies;
    TopoDS_Shape left_out;  // compound of faces; null when there are none
};

// Sew loose surface faces into shells and promote every watertight shell to a
// solid, so the volume mesher has a region to fill (issue #276). A shape that
// already contains a solid keeps its solids, and its loose faces are left out
// (KOF-669). When no closed shell forms, the whole shape is returned as
// `bodies`: there is nothing it could be left out of.
ClosedBodies sew_faces_into_solid(const TopoDS_Shape& shape);

// The gap (mm) the import sews across unasked: 1e-4 of the shape's diagonal.
double import_sewing_tolerance(const TopoDS_Shape& shape);

// The faces of a shape joined wherever their edges lie within a tolerance, and
// how many faces were so small that the sewing dropped them.
struct SewnFaces {
    TopoDS_Shape shape;
    int deleted_faces;
};
SewnFaces sew_faces(const TopoDS_Shape& shape, double tolerance);

// The solids the watertight shells of `sewn` enclose (`bodies`: a solid, a
// compound of several, or a null shape when no shell is watertight) and the
// faces of all else.
ClosedBodies solids_of_closed_shells(const TopoDS_Shape& sewn);

// A compound of what the given shapes hold; null ones are passed over.
TopoDS_Shape compound_of(const std::vector<TopoDS_Shape>& shapes);

// Whether an edge is a free boundary, given the faces that use it: a watertight
// shell has none. A seam is used twice by its one face, and a degenerate edge
// is a point.
bool is_open_edge(const TopoDS_Shape& edge, const TopTools_ListOfShape& faces);

// STEP AP214 text of `shape`, the form every geometry edit is handed back in.
std::vector<uint8_t> step_bytes(const TopoDS_Shape& shape);

// Diagnose the imported shape with BRepCheck_Analyzer and, when defects are
// found, repair them with ShapeFix_Shape (small/degenerate edges, wire gaps
// and self-intersections, face orientation). Healing at import is what lets
// Netgen's mesh overlap detection stay enabled (issue #214): the defects it
// repairs are the source of the near-degenerate surface elements that used to
// crash the check. Returns the shape unchanged when it is already valid.
TopoDS_Shape heal_shape(const TopoDS_Shape& shape);

// Imprint the touching faces of a multibody assembly with BOPAlgo_MakeConnected
// so coincident faces become a single TopoDS_Face shared by both solids
// (issue #353). Netgen then meshes each shared face once, giving both bodies
// identical nodes on the interface — the bodies are bonded through mesh
// topology alone, with no constraint equations in the solve. Returns the shape
// unchanged when it holds fewer than two solids.
TopoDS_Shape imprint_touching_solids(const TopoDS_Shape& shape);

// Number of solids (bodies) in the shape.
int count_solids(const TopoDS_Shape& shape);

// Longest diagonal of the shape's axis-aligned bounding box (mm), or 0 if empty.
// Used to scale the tessellation chord tolerance with model size.
double shape_bbox_diagonal(const TopoDS_Shape& shape);
