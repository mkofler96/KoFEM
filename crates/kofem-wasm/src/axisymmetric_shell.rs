// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Binding for the axisymmetric Kirchhoff shell
//! (`kofem_fem::axisymmetric_shell`): the validation generator builds a
//! case's meridian segment by segment and reads its thin-shell reference
//! (NAFEMS LE8, KOF-479).

use kofem_fem::axisymmetric_shell::{joint_hoop_stress, MeridianSegment};
use wasm_bindgen::prelude::*;

use crate::to_js;

/// A shell of revolution under pressure, its meridian added segment by
/// segment from `start`.
#[wasm_bindgen]
pub struct AxisymmetricShell {
    shell: kofem_fem::axisymmetric_shell::AxisymmetricShell,
}

#[wasm_bindgen]
impl AxisymmetricShell {
    /// A meridian starting at (`start_r`, `start_z`) mm, of `thickness` mm,
    /// with `young` and `pressure` in megapascals.
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(
        start_r: f64,
        start_z: f64,
        thickness: f64,
        young: f64,
        poisson: f64,
        pressure: f64,
    ) -> Self {
        Self {
            shell: kofem_fem::axisymmetric_shell::AxisymmetricShell {
                start: [start_r, start_z],
                segments: Vec::new(),
                thickness,
                young,
                poisson,
                pressure,
            },
        }
    }

    /// A straight segment to (`to_r`, `to_z`).
    pub fn line(&mut self, to_r: f64, to_z: f64) {
        self.shell
            .segments
            .push(MeridianSegment::Line { to: [to_r, to_z] });
    }

    /// A circular arc to (`to_r`, `to_z`) about (`center_r`, `center_z`),
    /// counter-clockwise in the (r, z) plane when `counter_clockwise`.
    pub fn arc(
        &mut self,
        to_r: f64,
        to_z: f64,
        center_r: f64,
        center_z: f64,
        counter_clockwise: bool,
    ) {
        self.shell.segments.push(MeridianSegment::Arc {
            to: [to_r, to_z],
            center: [center_r, center_z],
            counter_clockwise,
        });
    }

    /// The hoop stress at height `zeta` (mm along the normal) where segment
    /// `segment` ends, on frustums of `size`, `size`/2 and `size`/4:
    /// `[value, value, value, order, extrapolated]`.
    ///
    /// # Errors
    /// The shell's own checks: a non-finite or non-positive input, a meridian
    /// that does not end on the axis, an arc whose ends lie at different
    /// radii, a segment that does not exist, or a value that does not
    /// converge.
    #[wasm_bindgen(js_name = jointHoopStress)]
    pub fn joint_hoop_stress(
        &self,
        segment: u32,
        zeta: f64,
        size: f64,
    ) -> Result<Vec<f64>, JsError> {
        let joint = joint_hoop_stress(&self.shell, segment as usize, zeta, size)
            .map_err(|error| to_js(&error))?;
        let [coarse, middle, fine] = joint.values;
        Ok(vec![coarse, middle, fine, joint.order, joint.extrapolated])
    }
}
