// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The material law of a material (KOF-503): how it maps strain to stress.
// Linear elastic is Hooke's law, St. Venant–Kirchhoff under large
// deformation; Neo-Hookean is the compressible Neo-Hookean solid. Under small
// deformation both are Hooke's law, so the law changes only a
// large-deformation solve (crates/kofem-fem/src/hyperelastic/law.rs). The
// names are the Rust module's (MaterialLaws).

export const MATERIAL_LAWS = ["linearElastic", "neoHookean"] as const;
export type MaterialLaw = (typeof MATERIAL_LAWS)[number];

// What a material stores: nothing for linear elastic, the default, so a model
// and its analysis file read as they did before laws existed.
export type StoredMaterialLaw = Exclude<MaterialLaw, "linearElastic">;

export function materialLaw(material: {
  law?: StoredMaterialLaw;
}): MaterialLaw {
  // eslint-disable-next-line kofem/no-silent-fallback -- absence is how a material stores the default law, linear elastic
  return material.law ?? "linearElastic";
}

// The stored form of `law`: absent for linear elastic.
export function storedLaw(law: MaterialLaw): StoredMaterialLaw | undefined {
  return law === "linearElastic" ? undefined : law;
}

export function isStoredMaterialLaw(
  value: unknown,
): value is StoredMaterialLaw {
  return value === "neoHookean";
}
