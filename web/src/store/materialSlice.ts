// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Material slice: material definitions and their CRUD actions.

import type { ModelState, SliceCreator } from "./modelStore";
import { invalidateResults, invalidateStaticResult } from "./invalidateResults";
import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";
import type { MaterialLaw } from "../lib/materialLaw";

export interface Material {
  id: number;
  name: string;
  young: number;
  poisson: number;
  density: number;
  // Coefficient of thermal expansion α (1/°C), KOF-449. Absent: none set; a
  // temperature load on a body of this material is refused.
  expansion?: number;
  // Yield strength (MPa), KOF-496. Absent: none set; Results then show no
  // safety factor for the bodies of this material.
  yieldStrength?: number;
  // Material law, KOF-503 (lib/materialLaw.ts).
  law: MaterialLaw;
  // Display colour (hex) used to paint the bodies this material is assigned to
  // in the geometry view, so the body ↔ material mapping is visible at a glance
  // (issue #353). Auto-picked from MATERIAL_PALETTE on creation; user-editable.
  color: string;
}

// Distinct, muted body colours (Tableau-10 order) — enough contrast between
// adjacent bodies of an assembly without the neon look of pure RGB. Reused
// cyclically once exhausted; the picker below prefers unused entries first.
export const MATERIAL_PALETTE = [
  "#4e79a7",
  "#f28e2b",
  "#59a14f",
  "#e15759",
  "#b07aa1",
  "#76b7b2",
  "#edc948",
  "#ff9da7",
  "#9c755f",
  "#bab0ac",
];

// Next palette colour not already used by an existing material; falls back to
// cycling through the palette by count when every colour is taken.
export function pickMaterialColor(existing: Material[]): string {
  const used = new Set(existing.map((m) => m.color));
  const free = MATERIAL_PALETTE.find((c) => !used.has(c));
  return free ?? MATERIAL_PALETTE[existing.length % MATERIAL_PALETTE.length];
}

// Structural steel S235, the one definition a new model's material and the
// new-material form start from (KOF-562). Canonical unit system: N · mm · MPa ·
// tonne, so E = 210 GPa = 210000 MPa and ρ = 7850 kg/m³ = 7.85e-9 t/mm³. STEP
// geometry imports in mm, so materials, loads (N), and results (mm, MPa) must
// share this system to stay consistent.
//
// E, ν and α = 12e-6 1/°C are the EN 1993-1-1 §3.2.6 design values, as the
// Steel Construction Institute restates them openly:
// https://www.steelconstruction.info/Steel_material_properties
// σy = 235 MPa is the minimum yield strength of S235 (EN 10025-2) for a
// nominal thickness up to 16 mm (225 MPa above), as a mill's open EN 10025-2
// table states it:
// https://www.arvedi.it/en/acciaieria/products/hot-rolled-steels/non-alloyed-structural-steels-as-per-en-10025-2/
// EN 1993-1-1 and EN 10025-2 themselves are not openly available.
export const STRUCTURAL_STEEL = Object.freeze({
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  expansion: 12e-6,
  yieldStrength: 235,
});

// Named in the language the app speaks when a model starts (KOF-470).
export function defaultMaterial(): Material {
  return {
    id: 1,
    name: tr(namesMessages).steel,
    ...STRUCTURAL_STEEL,
    law: "linearElastic",
    color: MATERIAL_PALETTE[0],
  };
}

export function hasSteelDefaults(
  m: Pick<
    Material,
    "young" | "poisson" | "density" | "expansion" | "yieldStrength"
  >,
): boolean {
  return (
    m.young === STRUCTURAL_STEEL.young &&
    m.poisson === STRUCTURAL_STEEL.poisson &&
    m.density === STRUCTURAL_STEEL.density &&
    m.expansion === STRUCTURAL_STEEL.expansion &&
    m.yieldStrength === STRUCTURAL_STEEL.yieldStrength
  );
}

export interface MaterialSlice {
  materials: Material[];
  nextMatId: number;

  addMaterial(mat: Material): void;
  // color is optional on create: auto-picked from MATERIAL_PALETTE when omitted.
  // Returns the new material's id.
  createMaterial(
    mat: Omit<Material, "id" | "color"> & { color?: string },
  ): number;
  updateMaterial(id: number, patch: Partial<Omit<Material, "id">>): void;
  deleteMaterial(id: number): void;
}

// A material can go once no body uses it and another one remains.
export function canDeleteMaterial(
  s: { materials: Material[]; properties: { materialId: number }[] },
  id: number,
): boolean {
  return (
    s.materials.length > 1 && !s.properties.some((p) => p.materialId === id)
  );
}

// Whether the static solve and the optimization would read the difference
// between two states of one material in use: E and ν, and α through a
// temperature change, and the density through weight and inertia. Not its name
// or colour, which no solve reads, and not its yield strength, which the safety factor reads as it is now
// (lib/safetyFactor).
function changesTheAnalysis(
  s: Pick<ModelState, "temperature" | "acceleration">,
  before: Material,
  after: Material,
): boolean {
  return (
    before.young !== after.young ||
    before.poisson !== after.poisson ||
    (s.temperature !== null && before.expansion !== after.expansion) ||
    (s.acceleration !== null && before.density !== after.density)
  );
}

export const createMaterialSlice: SliceCreator<MaterialSlice> = (set, get) => ({
  materials: [defaultMaterial()],
  nextMatId: 2,

  addMaterial: (mat) =>
    set((s) => {
      s.materials.push(mat);
    }),

  createMaterial: (mat) => {
    const id = get().nextMatId;
    set((s) => {
      s.materials.push({
        ...mat,
        color: mat.color ?? pickMaterialColor(s.materials),
        id,
      });
      s.nextMatId++;
    });
    return id;
  },

  updateMaterial: (id, patch) =>
    set((s) => {
      const material = s.materials.find((m) => m.id === id);
      if (!material)
        throw new Error(
          `Cannot update material: material ${id} does not exist`,
        );
      const before = { ...material };
      Object.assign(material, patch);
      if (!s.properties.some((p) => p.materialId === id)) return;
      if (changesTheAnalysis(s, before, material)) invalidateResults(s);
      // Only a large-deformation solve reads the law, and the optimization
      // refuses large deformation.
      else if (s.largeDeformation && before.law !== material.law)
        invalidateStaticResult(s);
    }),

  deleteMaterial: (id) =>
    set((s) => {
      if (s.materials.length <= 1)
        throw new Error("The last material cannot be deleted");
      if (s.properties.some((p) => p.materialId === id))
        throw new Error(`Material ${id} is used by a body`);
      s.materials = s.materials.filter((m) => m.id !== id);
    }),
});
