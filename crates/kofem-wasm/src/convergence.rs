// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for the mesh-convergence arithmetic
//! (`kofem_fem::convergence`): observed rates and extrapolation to zero
//! element size, for the convergence studies on the example pages and the
//! app's refinement study.

use wasm_bindgen::prelude::*;

use crate::to_js;

/// |e| = C·hᵖ fitted to errors by least squares in log–log.
#[wasm_bindgen]
pub struct ConvergenceRate {
    fit: kofem_fem::convergence::RateFit,
}

#[wasm_bindgen]
impl ConvergenceRate {
    /// The order p, the slope of ln|e| against ln h.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn rate(&self) -> f64 {
        self.fit.rate
    }

    /// ln C, the intercept at h = 1.
    #[wasm_bindgen(getter, js_name = logCoefficient)]
    #[must_use]
    pub fn log_coefficient(&self) -> f64 {
        self.fit.log_coefficient
    }

    /// The largest distance of a level from the fitted line, in ln|e|.
    #[wasm_bindgen(getter, js_name = maxLogResidual)]
    #[must_use]
    pub fn max_log_residual(&self) -> f64 {
        self.fit.max_log_residual
    }
}

/// φ(h) ≈ φ∞ + C·hᵖ fitted to the results of a mesh sequence, or why the
/// results are not in the asymptotic range: then the fit's numbers are
/// undefined and `refusal` says why.
#[wasm_bindgen]
pub struct ZeroSizeExtrapolation {
    fit: Result<kofem_fem::convergence::Extrapolation, String>,
}

#[wasm_bindgen]
impl ZeroSizeExtrapolation {
    /// Whether the results are in the asymptotic range, so the fit holds.
    #[wasm_bindgen(getter, js_name = inAsymptoticRange)]
    #[must_use]
    pub fn in_asymptotic_range(&self) -> bool {
        self.fit.is_ok()
    }

    /// Why the results are not in the asymptotic range; undefined when they are.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn refusal(&self) -> Option<String> {
        self.fit.as_ref().err().cloned()
    }

    /// φ∞, the result at zero element size.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn limit(&self) -> Option<f64> {
        self.fit.as_ref().ok().map(|fit| fit.limit)
    }

    /// p, the observed order of convergence.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn order(&self) -> Option<f64> {
        self.fit.as_ref().ok().map(|fit| fit.order)
    }

    /// C, in the units of φ per unit of hᵖ.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn coefficient(&self) -> Option<f64> {
        self.fit.as_ref().ok().map(|fit| fit.coefficient)
    }

    /// Root mean square of the fit's residuals, in the units of φ.
    #[wasm_bindgen(getter, js_name = rmsResidual)]
    #[must_use]
    pub fn rms_residual(&self) -> Option<f64> {
        self.fit.as_ref().ok().map(|fit| fit.rms_residual)
    }
}

/// The observed order of the errors `errors` on meshes of element size
/// `sizes`.
///
/// # Errors
/// Fewer than two levels, mismatched lengths, a size that is not positive, an
/// error of exactly zero or equal sizes.
#[wasm_bindgen(js_name = fitConvergenceRate)]
pub fn fit_convergence_rate(sizes: &[f64], errors: &[f64]) -> Result<ConvergenceRate, JsError> {
    kofem_fem::convergence::fit_rate(sizes, errors)
        .map(|fit| ConvergenceRate { fit })
        .map_err(|error| to_js(&error))
}

/// The results `values` on meshes of element size `sizes`, extrapolated to
/// zero element size. Results not in the asymptotic range give a refusal,
/// not an error.
///
/// # Errors
/// Bad input: fewer than three levels, mismatched lengths, sizes or results
/// that are not finite, or sizes that are all equal.
#[wasm_bindgen(js_name = extrapolateToZeroSize)]
pub fn extrapolate_to_zero_size(
    sizes: &[f64],
    values: &[f64],
) -> Result<ZeroSizeExtrapolation, JsError> {
    match kofem_fem::convergence::extrapolate(sizes, values) {
        Ok(fit) => Ok(ZeroSizeExtrapolation { fit: Ok(fit) }),
        Err(kofem_fem::FemError::NotAsymptotic { reason }) => {
            Ok(ZeroSizeExtrapolation { fit: Err(reason) })
        }
        Err(error) => Err(to_js(&error)),
    }
}

/// Element sizes from element counts, for meshes that refine in `dimension`
/// directions (h ∝ N^(−1/d)); the first level has size 1.
///
/// # Errors
/// No levels, a level without elements, or a dimension other than 1, 2 or 3.
#[wasm_bindgen(js_name = relativeElementSizes)]
pub fn relative_element_sizes(element_counts: &[u32], dimension: u32) -> Result<Vec<f64>, JsError> {
    kofem_fem::convergence::relative_sizes(element_counts, dimension).map_err(|error| to_js(&error))
}

/// The singular exponent λ of a clamped face meeting a free face at the
/// interior angle `angle` (radians), Poisson's ratio `poisson`: displacements
/// grow as r^λ from the edge.
///
/// # Errors
/// An angle outside (0, 2π], a Poisson's ratio outside (−1, 0.5), or no root
/// found.
#[wasm_bindgen(js_name = clampedFreeWedgeExponent)]
pub fn clamped_free_wedge_exponent(angle: f64, poisson: f64) -> Result<f64, JsError> {
    kofem_fem::convergence::clamped_free_wedge_exponent(angle, poisson)
        .map_err(|error| to_js(&error))
}
