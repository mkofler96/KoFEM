// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// See face_properties.h.

#include "face_properties.h"

#include "geometry_cache.h"
#include "wasm_util.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <GProp_GProps.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <gp.hxx>
#include <gp_Ax1.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>
#include <gp_XYZ.hxx>

#include <array>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using emscripten::val;

namespace {

struct FaceProperties {
    FaceSurfaceType type = FaceSurfaceType::Other;
    double area = 0.0;
    std::array<double, 3> direction{0.0, 0.0, 0.0};
    double radius = 0.0;
    std::array<double, 3> axis_start{0.0, 0.0, 0.0};
    std::array<double, 3> axis_end{0.0, 0.0, 0.0};
    std::array<double, 2> end_radii{0.0, 0.0};
    bool hollow = false;
};

std::array<double, 3> components(const gp_Dir& d) {
    return {d.X(), d.Y(), d.Z()};
}

std::array<double, 3> components(const gp_XYZ& p) {
    return {p.X(), p.Y(), p.Z()};
}

struct OrientedPoint {
    gp_Pnt point;
    gp_Dir normal;
};

// The middle of the face's parameter range, and the normal there pointing out of
// the material: the surface's own normal (∂S/∂u × ∂S/∂v, which an indirect
// placement turns the other way) turned round where the face is reversed in its
// shape.
OrientedPoint outward_normal(const TopoDS_Face& face, const BRepAdaptor_Surface& surface,
                             int face_id) {
    double u0 = 0.0;
    double u1 = 0.0;
    double v0 = 0.0;
    double v1 = 0.0;
    BRepTools::UVBounds(face, u0, u1, v0, v1);
    gp_Pnt point;
    gp_Vec du;
    gp_Vec dv;
    surface.D1(0.5 * (u0 + u1), 0.5 * (v0 + v1), point, du, dv);
    gp_Vec normal = du.Crossed(dv);
    if (normal.Magnitude() < gp::Resolution())
        throw std::runtime_error("cad_face_properties: face " + std::to_string(face_id) +
                                 " has a degenerate parametrisation, so no normal");
    if (face.Orientation() == TopAbs_REVERSED)
        normal.Reverse();
    return {point, gp_Dir(normal)};
}

// Where along its axis a cylinder or cone starts and ends, how wide it is at
// both, and on which side of it the material is. The surface's v runs along the
// axis at one u, evenly, so its bounds are the ends.
void describe_round(const TopoDS_Face& face, const BRepAdaptor_Surface& surface, const gp_Ax1& axis,
                    int face_id, FaceProperties& props) {
    double u0 = 0.0;
    double u1 = 0.0;
    double v0 = 0.0;
    double v1 = 0.0;
    BRepTools::UVBounds(face, u0, u1, v0, v1);
    const gp_XYZ along = axis.Direction().XYZ();
    const auto foot = [&](const gp_Pnt& point) {
        const double down = (point.XYZ() - axis.Location().XYZ()).Dot(along);
        return axis.Location().XYZ() + along * down;
    };
    gp_Pnt start = surface.Value(u0, v0);
    gp_Pnt end = surface.Value(u0, v1);
    if ((end.XYZ() - start.XYZ()).Dot(along) < 0.0)
        std::swap(start, end);
    props.direction = components(axis.Direction());
    props.axis_start = components(foot(start));
    props.axis_end = components(foot(end));
    props.end_radii = {(start.XYZ() - foot(start)).Modulus(), (end.XYZ() - foot(end)).Modulus()};
    const OrientedPoint middle = outward_normal(face, surface, face_id);
    props.hollow = middle.normal.XYZ().Dot(middle.point.XYZ() - foot(middle.point)) < 0.0;
}

FaceProperties describe(const TopoDS_Face& face, int face_id) {
    FaceProperties props;
    GProp_GProps surface_props;
    BRepGProp::SurfaceProperties(face, surface_props);
    props.area = surface_props.Mass();

    // The adaptor applies the face's location, so directions are in model space.
    const BRepAdaptor_Surface surface(face);
    switch (surface.GetType()) {
        case GeomAbs_Plane:
            props.type = FaceSurfaceType::Plane;
            props.direction = components(outward_normal(face, surface, face_id).normal);
            break;
        case GeomAbs_Cylinder:
            props.type = FaceSurfaceType::Cylinder;
            describe_round(face, surface, surface.Cylinder().Axis(), face_id, props);
            props.radius = surface.Cylinder().Radius();
            break;
        case GeomAbs_Cone:
            props.type = FaceSurfaceType::Cone;
            describe_round(face, surface, surface.Cone().Axis(), face_id, props);
            break;
        default:
            props.type = FaceSurfaceType::Other;
            break;
    }
    return props;
}

}  // namespace

val cad_face_properties() {
    // The face map numbers faces exactly as tessellate_step numbers its
    // triangleFaceIds. A face two solids share (an imprinted interface) is
    // kept with the orientation of the first solid holding it, so its normal
    // points out of that solid.
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(cached_shape(), TopAbs_FACE, faces);

    const auto n = static_cast<std::size_t>(faces.Extent());
    std::vector<uint8_t> types;
    std::vector<double> areas;
    std::vector<double> directions;
    std::vector<double> radii;
    std::vector<double> axis_starts;
    std::vector<double> axis_ends;
    std::vector<double> end_radii;
    std::vector<uint8_t> hollow;
    types.reserve(n);
    areas.reserve(n);
    directions.reserve(3 * n);
    radii.reserve(n);
    axis_starts.reserve(3 * n);
    axis_ends.reserve(3 * n);
    end_radii.reserve(2 * n);
    hollow.reserve(n);
    for (int id = 1; id <= faces.Extent(); ++id) {
        const FaceProperties props = describe(TopoDS::Face(faces(id)), id);
        types.push_back(static_cast<uint8_t>(props.type));
        areas.push_back(props.area);
        directions.insert(directions.end(), props.direction.begin(), props.direction.end());
        radii.push_back(props.radius);
        axis_starts.insert(axis_starts.end(), props.axis_start.begin(), props.axis_start.end());
        axis_ends.insert(axis_ends.end(), props.axis_end.begin(), props.axis_end.end());
        end_radii.insert(end_radii.end(), props.end_radii.begin(), props.end_radii.end());
        hollow.push_back(props.hollow ? 1 : 0);
    }

    val result = val::object();
    result.set("surfaceTypes", uint8_array(types));
    result.set("areas",        float64_array(areas));
    result.set("directions",   float64_array(directions));
    result.set("radii",        float64_array(radii));
    result.set("axisStarts",   float64_array(axis_starts));
    result.set("axisEnds",     float64_array(axis_ends));
    result.set("endRadii",     float64_array(end_radii));
    result.set("hollow",       uint8_array(hollow));
    return result;
}
