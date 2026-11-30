// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The material law of a material (KOF-503): how it maps strain to stress.
// Linear elastic is Hooke's law, St. Venant–Kirchhoff under large
// deformation; Neo-Hookean is the compressible Neo-Hookean solid. Under small
// deformation both are Hooke's law, so the law changes only a
// large-deformation solve (crates/kofem-fem/src/hyperelastic/law.rs). The
// names are the Rust module's (ElasticModel.setMaterialLaws).

export const MATERIAL_LAWS = ["linearElastic", "neoHookean"] as const;
export type MaterialLaw = (typeof MATERIAL_LAWS)[number];

export function isMaterialLaw(value: unknown): value is MaterialLaw {
  return MATERIAL_LAWS.some((law) => law === value);
}
