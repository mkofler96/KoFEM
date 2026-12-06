// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The section forces along each Beam body of a result (KOF-552), from the
// Rust module's beam_force_diagram, for the Results panel and the report.

import type { SolverResult } from "../store/resultsSlice";
import { beamForceDiagram } from "../wasm/fem/kofem_wasm.js";
import { solvedBeams, type SolvedModel } from "./beamSurface";
// Beams solve only on the mixed path (lib/solve/route.ts).
import { MIXED_RELATIVE_TOLERANCE } from "./solve/coupledRust";

// The stress resultants on a cut, on the face whose outward normal points
// along the beam from its start face to its end face, in the section's axes.
export interface SectionForceValues {
  axial: number;
  shearY: number;
  shearZ: number;
  torque: number;
  momentY: number;
  momentZ: number;
}

// In beamForceDiagram's order; a moment is in force times length.
export const SECTION_FORCES = [
  { key: "axial", symbol: "N", moment: false },
  { key: "shearY", symbol: "Vy", moment: false },
  { key: "shearZ", symbol: "Vz", moment: false },
  { key: "torque", symbol: "T", moment: true },
  { key: "momentY", symbol: "My", moment: true },
  { key: "momentZ", symbol: "Mz", moment: true },
] as const satisfies readonly {
  key: keyof SectionForceValues;
  symbol: string;
  moment: boolean;
}[];

export const SECTION_FORCE_KEYS = SECTION_FORCES.map(({ key }) => key);

const PER_END = SECTION_FORCES.length;

export interface BeamForceDiagram {
  body: number;
  startFace: number;
  endFace: number;
  // Each axis node's distance from the start face, in mm.
  stations: number[];
  // Element k runs from station k to station k + 1.
  forces: [SectionForceValues, SectionForceValues][];
}

const diagrams = new WeakMap<SolverResult, BeamForceDiagram[]>();

export function beamForceDiagrams(
  result: SolverResult,
  model: SolvedModel,
): BeamForceDiagram[] {
  const kept = diagrams.get(result);
  if (kept !== undefined) return kept;
  const built = solvedBeams(result, model).map(
    ({ property, beam, material, points, dofs }): BeamForceDiagram => {
      const diagram = beamForceDiagram(
        points,
        Float64Array.from(beam.sectionVertices),
        Uint32Array.from(beam.sectionTriangles),
        material.young,
        material.poisson,
        dofs,
        MIXED_RELATIVE_TOLERANCE,
      );
      try {
        const values = diagram.forces;
        const end = (at: number): SectionForceValues => {
          const [axial, shearY, shearZ, torque, momentY, momentZ] =
            values.subarray(at, at + PER_END);
          return { axial, shearY, shearZ, torque, momentY, momentZ };
        };
        const stations = Array.from(diagram.stations);
        return {
          body: property.id,
          startFace: beam.startFace,
          endFace: beam.endFace,
          stations,
          forces: stations
            .slice(1)
            .map(
              (_, k) =>
                [end(2 * PER_END * k), end(2 * PER_END * k + PER_END)] as [
                  SectionForceValues,
                  SectionForceValues,
                ],
            ),
        };
      } finally {
        diagram.free();
      }
    },
  );
  diagrams.set(result, built);
  return built;
}

export function beamEndForces(
  diagram: BeamForceDiagram,
): [SectionForceValues, SectionForceValues] {
  const { forces } = diagram;
  if (forces.length === 0)
    throw new Error(`beam body ${diagram.body} has no elements`);
  return [forces[0][0], forces[forces.length - 1][1]];
}
