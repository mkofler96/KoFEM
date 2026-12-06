// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The section forces along each Beam body of a result (KOF-552), for the
// Results panel's diagram and the analysis report. The numbers come from the
// Rust module (kofem_fem beam_force_diagram); this file names them and
// places the ends on the body's CAD end faces.

import type { SolverResult } from "../store/resultsSlice";
import { beamForceDiagram } from "../wasm/fem/kofem_wasm.js";
import { solvedBeams, type SolvedModel } from "./beamSurface";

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

export const SECTION_FORCE_KEYS = [
  "axial",
  "shearY",
  "shearZ",
  "torque",
  "momentY",
  "momentZ",
] as const satisfies readonly (keyof SectionForceValues)[];

// Each value per beamForceDiagram's twelve per element.
const PER_END = SECTION_FORCE_KEYS.length;

export interface BeamForceDiagram {
  body: number;
  startFace: number;
  endFace: number;
  // Each axis node's distance from the start face, in mm.
  stations: number[];
  // The forces at the start and end of each element; element k runs from
  // station k to station k + 1.
  forces: [SectionForceValues, SectionForceValues][];
  // The section's y and z axes in model axes.
  sectionY: [number, number, number];
  sectionZ: [number, number, number];
}

const diagrams = new WeakMap<SolverResult, BeamForceDiagram[]>();

// Every Beam body's section forces along its axis; empty for a model
// without beams.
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
      );
      try {
        const values = diagram.forces;
        const end = (at: number): SectionForceValues => {
          const [axial, shearY, shearZ, torque, momentY, momentZ] =
            values.subarray(at, at + PER_END);
          return { axial, shearY, shearZ, torque, momentY, momentZ };
        };
        const stations = Array.from(diagram.stations);
        const axes = diagram.axes;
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
          sectionY: [axes[3], axes[4], axes[5]],
          sectionZ: [axes[6], axes[7], axes[8]],
        };
      } finally {
        diagram.free();
      }
    },
  );
  diagrams.set(result, built);
  return built;
}

// The section forces at the body's start face and at its end face.
export function beamEndForces(
  diagram: BeamForceDiagram,
): [SectionForceValues, SectionForceValues] {
  const { forces } = diagram;
  if (forces.length === 0)
    throw new Error(`beam body ${diagram.body} has no elements`);
  return [forces[0][0], forces[forces.length - 1][1]];
}
