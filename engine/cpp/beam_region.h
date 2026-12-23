// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam regions (KOF-547, part of KOF-546): whether a body of the cached shape
// is a straight prism, two planar end faces joined by side faces that all run
// along one direction, and if so its axis, end faces and cross-section. A body
// that is no prism gets the reason, for the app to show.
//
// Side faces of a prism along d are planes parallel to d, cylinders whose
// axis is parallel to d and surfaces of linear extrusion along d. The end
// faces are two planar faces that face away from each other along d. Of the
// prisms a body may be (a box is one along each of its three axes), the beam
// is the longest; a prism shorter than its section is wide across, not long
// along, and no beam.
#pragma once

#include <emscripten/val.h>

// Embind export: the beam region of body `body` (1-based, the ids
// tessellate_step's triangleBodyIds use) of the cached shape.
//
// Face ids are the 1-based CAD face ids of tessellate_step's triangleFaceIds.
//
// A recognised body returns
//   { recognised:  true,
//     body:        the body id,
//     startFace,   the end face where the axis starts, and
//     endFace:     the one where it ends; the start is the lower id
//     start, end:  [x, y, z] (mm), the centroids of startFace and endFace
//     direction:   [x, y, z], the unit extrusion direction from start to end,
//                  the start face's inward normal
//     length:      the distance between the end faces along direction (mm)
//     sectionFace: the cross-section as a planar face of the body (startFace):
//                  plane_basis meshes it with {"body", "face": sectionFace},
//                  its outward normal −direction
//     sectionArea: the section's area (mm²), on the exact surface
//     sectionSize: the section's largest dimension (mm): the longer side of
//                  the smallest rectangle around it (an I's depth, a tube's
//                  diameter), from its outline sampled within the shape's
//                  length tolerance
//     slenderness: length / sectionSize, at least 1 }
//
// A refused body returns
//   { recognised: false,
//     body:       the body id,
//     reason:     "no_end_faces" | "ends_not_parallel" | "section_changes" |
//                 "side_curved" | "end_split" | "not_slender",
//     message:    the reason in a sentence the app can show, naming the faces
//     endFaces:   the two faces the reason concerns as [lower, higher] ids:
//                 of all pairs of planar faces that face away from each other
//                 and share no edge, the two farthest apart (centroid to
//                 centroid), where a beam's ends would be; [] for
//                 "no_end_faces"
//     face:       the face that breaks the prism ("section_changes" on a side,
//                 "side_curved", "end_split"), or null }
//
// The reasons, for the longest pair:
//   no_end_faces       no pair of planar faces faces away from each other
//                      without sharing an edge
//   ends_not_parallel  the two faces are turned against each other
//   section_changes    a side face slopes against the axis or is a cone about
//                      it, a planar face lies across the axis between the ends,
//                      or the end faces differ in area, offset or shape
//   side_curved        a side face is curved along the length: a cylinder or
//                      extrusion across the axis, or another surface
//   end_split          a second planar face lies in an end's plane: the end is
//                      split into several faces
//   not_slender        a prism, but shorter along the axis than its section
//
// Throws when no shape is cached and for a body that does not exist.
emscripten::val beam_region(int body);
