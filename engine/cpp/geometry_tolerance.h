// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the engine's checks on a body's CAD geometry count as equal, parallel
// or perpendicular, and the face and body names their errors use. Shared by
// plane_basis.cpp and beam_region.cpp, so a face one of them takes for a cap
// or a side the other takes the same way.
#pragma once

#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Dir.hxx>

#include <string>
#include <utility>

// Two unit directions closer than this (in |cos|, or |sin| for
// perpendicular) are parallel: a CAD file's planes and axes are exact to far
// better.
inline constexpr double kParallel = 1e-9;

// Lengths closer than this share of the body's diagonal are equal; areas
// closer than this share of the larger one.
inline constexpr double kRelativeTolerance = 1e-6;

bool parallel(const gp_Dir& a, const gp_Dir& b);
bool perpendicular(const gp_Dir& a, const gp_Dir& b);

// kRelativeTolerance times the diagonal of the shape's bounding box (mm).
double length_tolerance(const TopoDS_Shape& shape);

std::string body_name(int body);
std::string face_name(int face);
// A length (mm) for a message, to four significant digits: "0.0381", "426.5".
std::string mm(double value);

// The face's normal pointing out of the material, at the middle of its
// parameter range. Throws "<caller>: <what> has a degenerate
// parametrisation, so no normal" where it has none.
gp_Dir outward_normal(const TopoDS_Face& face, const char* caller, const std::string& what);

// Unit axes (u, v) of a plane with unit normal `normal`: u the coordinate axis
// least aligned with the normal, made perpendicular to it; v = normal × u.
std::pair<gp_Dir, gp_Dir> plane_axes(const gp_Dir& normal);
