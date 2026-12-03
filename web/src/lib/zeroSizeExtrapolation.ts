// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The refinement study's extrapolation to zero element size (KOF-564): the
// least-squares fit of φ = φ∞ + C·hᵖ in crates/kofem-fem/src/convergence.rs,
// a generalised Richardson extrapolation for any refinement ratios (its doc
// comment names the source). The Rust module must be loaded first
// (loadFemModule).

import { extrapolateToZeroSize } from "../wasm/fem/kofem_wasm.js";
import type { Extrapolator } from "./refinementStudy";

// Throws the fit's reason when the results are not in the asymptotic range.
export const extrapolateZeroSize: Extrapolator = (sizes, values) => {
  const fit = extrapolateToZeroSize(sizes, values);
  try {
    return { limit: fit.limit, order: fit.order };
  } finally {
    fit.free();
  }
};
