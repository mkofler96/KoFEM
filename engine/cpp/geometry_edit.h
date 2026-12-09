// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Geometry editing on the loaded CAD shape: split faces or bodies with a plane,
// so a support or a load can be applied to part of a face (a bearing pad, a
// load patch) instead of the whole of it; and combine bodies with a Boolean.
#pragma once

#include <emscripten/val.h>

#include <gp_Pln.hxx>

#include <string>

// The plane opts.origin, opts.normal give, as split_geometry and plane_basis
// take it. `caller` names the entry point in the errors.
gp_Pln plane_from(const emscripten::val& opts, const char* caller);

// "the plane x = 5 mm" for an axis-aligned plane, the point and normal
// otherwise — the way the user typed it, so an error message reads back their
// own input.
std::string describe_plane(const gp_Pln& plane);

// Split the cached CAD shape (loaded by tessellate_step) with a plane.
//
// opts_json:
//   { "mode":    "faces" | "bodies",
//     "origin":  [x, y, z],            a point on the cutting plane (mm)
//     "normal":  [nx, ny, nz],         the plane normal (any length > 0)
//     "faceIds": [..],                 "faces": the faces to split — 1-based ids
//                                      as tessellate_step's triangleFaceIds
//                                      reports them. Only these faces are cut;
//                                      the solid stays one body.
//     "bodyIds": [..] }                "bodies": the bodies to cut — 1-based
//                                      solid ids; the plane cuts the ones it
//                                      crosses. Absent or empty cuts every body
//                                      the plane crosses.
//
// "faces" imprints the plane's intersection with each picked face as a new edge,
// so the face becomes two (or more) faces of the same solid. "bodies" cuts the
// solids themselves; the pieces are bonded again on reload, like any touching
// bodies of an assembly (imprint_touching_solids).
//
// Returns { bytes: Uint8Array (STEP AP214 of the edited shape), bodySources }.
// bodySources[j] is the old id of new body j+1: a body cut in two appears twice,
// so the app can carry its settings to both pieces. Every requested face must
// actually be split — a plane that misses it, runs along its boundary or lies
// parallel to it is an error naming the face. A body split must cut at least
// one of the requested bodies; a plane that crosses none of them is an error
// naming them, never a silent no-op.
//
// The edit is handed back as a STEP file rather than kept in memory: the app
// re-meshes from file bytes (the worker is torn down after every mesh), so the
// bytes are the geometry. The cached shape is released; load the returned bytes
// with tessellate_step before meshing or editing again, so face ids always
// refer to exactly what the file contains.
emscripten::val split_geometry(const std::string& opts_json);

// Combine bodies of the cached CAD shape with a Boolean operation.
//
// opts_json:
//   { "op":        "union" | "subtract" | "intersect",
//     "target":    id,          the body that is kept and changed (1-based)
//     "tools":     [..],        the bodies it is combined with (1-based)
//     "keepTools": bool }       "subtract" only: keep the tool bodies, so they
//                               end up bonded to the cut target on reload (an
//                               insert in its pocket). Default false.
//
// The result takes the target's place in the body order; tool bodies are
// consumed unless kept, every other body is untouched. "subtract" may leave
// the target in several pieces. A Boolean that changes nothing — a union of
// bodies that do not touch, a subtraction or intersection of bodies that do not
// overlap — is an error naming the bodies, never a silent no-op.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the edited shape) and releases
// the cached shape, exactly like split_geometry.
emscripten::val boolean_geometry(const std::string& opts_json);

// Remove line contacts that generate_fem_mesh reported (see mesh_overlap.h).
//
// opts_json:
//   { "op":     "connect" | "separate",
//     "width":  w,                       width of the repair across the line (mm)
//     "hinges": [{ "bodyId", "start", "end", "normal" }, ..] }
//
// "connect" fuses a box along each line, welding the two sides together with new
// material. "separate" cuts one out, opening a gap between them; if the line was
// the only connection, the body falls apart into several.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the edited shape) and releases
// the cached shape, exactly like split_geometry.
emscripten::val repair_hinges(const std::string& opts_json);

// Divide cone faces that a failed mesh reported (see mesh_overlap.h) into pieces
// Netgen can mesh. The shape itself does not change, and neither do the bodies.
//
// opts_json:
//   { "faceIds": [..] }   1-based ids; faces that aren't closed cone tips are left
//                         alone, but at least one must be.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the edited shape) and releases
// the cached shape, exactly like split_geometry.
emscripten::val split_cone_tips(const std::string& opts_json);

// Remove faces that a failed mesh reported as unmeshed (see mesh_overlap.h) —
// slivers far narrower than an element — by extending the faces around them
// until they close the gap (OCCT defeaturing). The shape changes by about the
// removed faces' width, so this is for faces too small to matter to the
// analysis; the bodies and their order stay the same.
//
// opts_json:
//   { "faceIds": [..] }   1-based ids, at least one.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the edited shape) and releases
// the cached shape, exactly like split_geometry. Throws when OCCT cannot close
// the gap or leaves invalid geometry, so the user knows to fix it in CAD.
emscripten::val remove_faces(const std::string& opts_json);

// Heal faces that a failed mesh reported as unmeshed, slivers where defeaturing
// can't close the gap (a fillet doesn't extend), by collapsing each strip onto
// one of its two long edges, the strip step of Netgen's
// OCCGeometry::HealGeometry (OCCT ShapeFix_FixSmallFace). Only the faces asked
// for change, and their neighbours where they meet; the shape moves by at most
// maxWidth, and the bodies and their order stay the same.
//
// opts_json:
//   { "faceIds": [..],    1-based ids, at least one.
//     "maxWidth": w }     mm; a face wider than this, or whose long edges are
//                         further apart, is refused, not healed.
//
// Returns { bytes: Uint8Array } (STEP AP214 of the edited shape) and releases
// the cached shape, exactly like split_geometry. Throws, naming the face, when
// a face is too wide or isn't healed, or when healing leaves invalid geometry.
emscripten::val heal_faces(const std::string& opts_json);
