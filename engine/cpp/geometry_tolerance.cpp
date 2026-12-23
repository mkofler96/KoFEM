// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// See geometry_tolerance.h.

#include "geometry_tolerance.h"

#include "cad_io.h"

#include <BRepGProp_Face.hxx>
#include <BRepTools.hxx>
#include <gp.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>
#include <gp_XYZ.hxx>

#include <array>
#include <cmath>
#include <cstdio>
#include <stdexcept>

bool parallel(const gp_Dir& a, const gp_Dir& b) {
    return std::abs(std::abs(a.Dot(b)) - 1.0) < kParallel;
}

bool perpendicular(const gp_Dir& a, const gp_Dir& b) { return std::abs(a.Dot(b)) < kParallel; }

double length_tolerance(const TopoDS_Shape& shape) {
    return kRelativeTolerance * shape_bbox_diagonal(shape);
}

std::string body_name(int body) { return "body " + std::to_string(body); }

std::string face_name(int face) { return "face " + std::to_string(face); }

std::string mm(double value) {
    std::array<char, 32> text{};
    std::snprintf(text.data(), text.size(), "%.4g", value);
    return text.data();
}

// BRepGProp_Face turns the surface normal round for a reversed face.
gp_Dir outward_normal(const TopoDS_Face& face, const char* caller, const std::string& what) {
    double u0 = 0.0;
    double u1 = 0.0;
    double v0 = 0.0;
    double v1 = 0.0;
    BRepTools::UVBounds(face, u0, u1, v0, v1);
    const BRepGProp_Face props(face);
    gp_Pnt point;
    gp_Vec normal;
    props.Normal(0.5 * (u0 + u1), 0.5 * (v0 + v1), point, normal);
    if (normal.Magnitude() < gp::Resolution())
        throw std::runtime_error(std::string(caller) + ": " + what +
                                 " has a degenerate parametrisation, so no normal");
    return {normal};
}

std::pair<gp_Dir, gp_Dir> plane_axes(const gp_Dir& normal) {
    int least = 1;
    for (int k = 2; k <= 3; ++k)
        if (std::abs(normal.Coord(k)) < std::abs(normal.Coord(least)))
            least = k;
    const gp_XYZ axis(least == 1 ? 1.0 : 0.0, least == 2 ? 1.0 : 0.0, least == 3 ? 1.0 : 0.0);
    const gp_Dir u(axis - normal.XYZ() * axis.Dot(normal.XYZ()));
    return {u, normal.Crossed(u)};
}
