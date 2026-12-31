// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Imported faces that do not close into a solid (KOF-669): where they are open,
// how far apart they are, and closing the gaps between them.
#pragma once

#include <emscripten/val.h>

#include <string>

class TopoDS_Shape;

// Describe the open edges of faces that bound no solid, after the sewing every
// import does:
//
//   { edges: Float64Array,   xyz of both ends per line segment (mm)
//     gap:   number | null } the widest distance from an open edge to the
//                            nearest other one (mm): what closing has to
//                            bridge. 0 when no edge is open, null when an edge
//                            has no other to meet.
//
// A missing face shows up as a large gap, the distance across the hole. What is
// small enough to close is the caller's to say, in close_gaps' maxGap.
emscripten::val describe_open_surface(const TopoDS_Shape& shape);

// Close the gaps between the cached faces that bound no solid (the whole shape,
// or the ones left out beside closed bodies) by sewing them (OCCT BRepBuilderAPI_Sewing) across the measured gap.
//
// opts_json:
//   { "maxGap": w }   mm; a wider gap is refused.
//
// Returns { bytes: Uint8Array, bodySources: number[] } and releases the cached
// shape, exactly like split_geometry: STEP AP214 of the closed bodies with the
// new ones after them, and for each the 1-based body it was before, 0 for a new
// one. Throws when every face already bounds a solid, when the gap is too wide, or when the faces still don't enclose a
// valid solid, or one of them was lost, after the sewing.
emscripten::val close_gaps(const std::string& opts_json);
