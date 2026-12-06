// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The refinement study's extrapolation to zero element size (KOF-564): the
// least-squares fit of φ = φ∞ + C·hᵖ in crates/kofem-fem/src/convergence.rs,
// a generalised Richardson extrapolation for any refinement ratios (its doc
// comment names the source). The Rust module must be loaded first
// (loadFemModule).

import { extrapolateToZeroSize } from "../wasm/fem/kofem_wasm.js";
import type { Extrapolator } from "./refinementStudy";

// Bad input throws; results not in the asymptotic range come back refused.
export const extrapolateZeroSize: Extrapolator = (sizes, values) => {
  const fit = extrapolateToZeroSize(sizes, values);
  try {
    const { limit, order, refusal } = fit;
    if (limit !== undefined && order !== undefined)
      return { kind: "fit", limit, order };
    if (refusal === undefined)
      throw new Error("The zero-size fit returned neither a fit nor a refusal");
    return { kind: "refused", reason: refusal };
  } finally {
    fit.free();
  }
};
