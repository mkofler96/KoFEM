// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Imported faces that do not close into a solid (KOF-669): where they are open,
// how far apart they are, and closing the gaps between them.
#pragma once

#include <emscripten/val.h>

#include <string>

class TopoDS_Shape;

// Describe the open edges of a surface-only shape, after the sewing every
// import does:
//
//   { edges: Float64Array,   xyz of both ends per line segment (mm)
//     gap:   number | null } the widest distance from an open edge to the
//                            nearest other one (mm): what closing has to
//                            bridge. Null when an edge has no other to meet.
//
// A missing face shows up as a large gap, the distance across the hole. What is
// small enough to close is the caller's to say, in close_gaps' maxGap.
emscripten::val describe_open_surface(const TopoDS_Shape& shape);

// Close the gaps between the faces of the cached surface-only shape by sewing
// them (OCCT BRepBuilderAPI_Sewing) across the measured gap.
//
// opts_json:
//   { "maxGap": w }   mm; a wider gap is refused.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the closed solid) and releases the
// cached shape, exactly like split_geometry. Throws when the shape is a solid
// already, when the gap is too wide, or when the faces still don't enclose a
// valid solid, or one of them was lost, after the sewing.
emscripten::val close_gaps(const std::string& opts_json);
