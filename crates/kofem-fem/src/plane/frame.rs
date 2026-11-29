// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::error::FemError;

/// How far from unit length and from perpendicular the axes may be: the
/// round-off of a frame computed in double precision, not a modelling
/// tolerance.
const AXIS_TOLERANCE: f64 = 1e-9;

/// The orthonormal frame of the 2D model's plane: an origin, the in-plane
/// axes u and v, and the normal u × v.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneFrame {
    origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    normal: [f64; 3],
}

fn dot(left: [f64; 3], right: [f64; 3]) -> f64 {
    left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

fn cross(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]
}

impl PlaneFrame {
    /// # Errors
    /// [`FemError::Plane`] when a value is not finite, an axis is not of unit
    /// length, u and v are not perpendicular, or `normal` is not u × v.
    pub fn new(
        origin: [f64; 3],
        u_axis: [f64; 3],
        v_axis: [f64; 3],
        normal: [f64; 3],
    ) -> Result<Self, FemError> {
        let refuse = |reason: String| Err(FemError::Plane { reason });
        if origin
            .iter()
            .chain(&u_axis)
            .chain(&v_axis)
            .chain(&normal)
            .any(|value| !value.is_finite())
        {
            return refuse("the plane's frame has a value that is not finite".to_owned());
        }
        for (name, axis) in [("u", u_axis), ("v", v_axis), ("normal", normal)] {
            let length = dot(axis, axis).sqrt();
            if (length - 1.0).abs() > AXIS_TOLERANCE {
                return refuse(format!(
                    "the plane's {name} axis must have unit length, but its length is {length}"
                ));
            }
        }
        let skew = dot(u_axis, v_axis);
        if skew.abs() > AXIS_TOLERANCE {
            return refuse(format!(
                "the plane's u and v axes must be perpendicular, but u·v = {skew}"
            ));
        }
        let expected = cross(u_axis, v_axis);
        let mismatch = (0..3)
            .map(|axis| (normal[axis] - expected[axis]).abs())
            .fold(0.0_f64, f64::max);
        if mismatch > AXIS_TOLERANCE {
            return refuse(format!(
                "the plane's normal must be u × v = {expected:?}, but it is {normal:?}"
            ));
        }
        Ok(Self {
            origin,
            u_axis,
            v_axis,
            normal,
        })
    }

    /// The in-plane coordinates (u, v) of a point, and its signed distance
    /// from the plane along the normal.
    #[must_use]
    pub fn project(&self, point: [f64; 3]) -> ([f64; 2], f64) {
        let offset = [
            point[0] - self.origin[0],
            point[1] - self.origin[1],
            point[2] - self.origin[2],
        ];
        (
            [dot(offset, self.u_axis), dot(offset, self.v_axis)],
            dot(offset, self.normal),
        )
    }

    /// The 3D vector of in-plane components (a, b): a·u + b·v.
    #[must_use]
    pub fn vector(&self, [along_u, along_v]: [f64; 2]) -> [f64; 3] {
        [0, 1, 2].map(|axis| along_u * self.u_axis[axis] + along_v * self.v_axis[axis])
    }

    /// The 3D point at in-plane coordinates (u, v).
    #[must_use]
    pub fn point(&self, coordinates: [f64; 2]) -> [f64; 3] {
        let offset = self.vector(coordinates);
        [0, 1, 2].map(|axis| self.origin[axis] + offset[axis])
    }

    /// The axes u, v and normal.
    #[must_use]
    pub fn axes(&self) -> [[f64; 3]; 3] {
        [self.u_axis, self.v_axis, self.normal]
    }
}
