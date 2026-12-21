// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Large deformation (KOF-486): the solid solve in a total-Lagrangian
// formulation, each material under its own law (KOF-503,
// crates/kofem-fem/src/hyperelastic), with or without frictionless contact
// (KOF-487, crates/kofem-fem/src/finite_contact.rs), the loads applied over
// load increments, each solved by Newton's method in the Rust module
// (crates/kofem-wasm LargeDeformationRun). This drives the run
// to convergence, logging each Newton iteration as it finishes and handing
// control back to the worker's event loop now and then.

import type {
  ContactPairs,
  ElasticModel,
  LargeDeformationSolution,
  SolveOptions,
} from "../../wasm/fem/kofem_wasm.js";
import type { MaterialLaw } from "../materialLaw.js";
import type { LargeDeformation } from "../../workers/solverTypes.js";
import { release } from "./rustFailure.js";
import { unheldOr } from "./contactRun.js";

// The load increments a new analysis starts with.
export const DEFAULT_LOAD_INCREMENTS = 10;

// The most load increments the Solve panel offers: past this, more increments
// stop helping a Newton iteration that does not converge.
export const MAX_LOAD_INCREMENTS = 100;

export function isLoadIncrementCount(count: number): boolean {
  return Number.isInteger(count) && count >= 1 && count <= MAX_LOAD_INCREMENTS;
}

// What a solve request carries for the Solve panel's large-deformation
// option and increment count: null while the option is off.
export function largeDeformationSetting(
  on: boolean,
  increments: number,
): LargeDeformation | null {
  return on ? { increments } : null;
}

// The laws a large-deformation solve uses, for the solve log: linear elastic
// is St. Venant–Kirchhoff there.
export function largeDeformationLawNames(laws: MaterialLaw[]): string {
  const name: Record<MaterialLaw, string> = {
    linearElastic: "St. Venant–Kirchhoff",
    neoHookean: "Neo-Hookean",
  };
  const used = [...new Set(laws)].sort();
  return `${used.map((law) => name[law]).join(" and ")} ${used.length === 1 ? "solids" : "solids by material"}`;
}

// Newton iterations allowed per increment. Near the solution each iteration
// squares the error, so an increment that has not converged in this many is
// too large or past a limit load; the error says which increment it was.
const NEWTON_ITERATION_LIMIT = 30;

// CG iterations between checks of the clock.
const CG_STEP = 50;

// How long the solve may run without handing control back to the worker's
// event loop.
const YIELD_AFTER_MS = 200;

// Solve `elastic` with large deformation over `increments` load increments,
// each material under the law set on `elastic`, with contact over `pairs`
// (null for none); `options` sets each correction's tolerance,
// preconditioner and iteration budget (CG, or GMRES with contact), and the
// tolerance of the out-of-balance force. The caller frees the solution.
// Throws a ContactUnheldError for a body only contact holds that its load
// drives in a motion nothing holds.
export async function runLargeDeformationSolve(
  elastic: ElasticModel,
  fixedDofs: Uint32Array,
  fixedValues: Float64Array,
  forces: Float64Array,
  options: SolveOptions,
  increments: number,
  pairs: ContactPairs | null,
  log: (line: string) => void,
): Promise<LargeDeformationSolution> {
  const run =
    pairs === null
      ? elastic.startLargeDeformationSolve(
          fixedDofs,
          fixedValues,
          forces,
          options,
          increments,
          NEWTON_ITERATION_LIMIT,
        )
      : elastic.startLargeDeformationContactSolve(
          pairs,
          fixedDofs,
          fixedValues,
          forces,
          options,
          increments,
          NEWTON_ITERATION_LIMIT,
        );
  let finished = false;
  try {
    let lastYield = performance.now();
    for (;;) {
      let converged: boolean;
      try {
        converged = run.advance(CG_STEP);
      } catch (err) {
        throw unheldOr(run, err);
      }
      if (converged) {
        finished = true;
        return run.finish();
      }
      if (run.iterated) {
        const touching =
          pairs === null
            ? ""
            : `, ${run.closedNodes} of ${run.slaveNodes} slave nodes touching`;
        // A travel carries a body held only by contact to what holds it; it
        // is no Newton iteration and spends none of the limit.
        const step =
          run.travels > 0
            ? `travel ${run.travels} to contact`
            : `Newton iteration ${run.iteration}`;
        log(
          `Increment ${run.increment}/${run.increments} (load factor ${(run.increment / run.increments).toFixed(3)}), ${step}: residual ${run.relativeResidual.toExponential(2)}${touching}`,
        );
      }
      if (performance.now() - lastYield >= YIELD_AFTER_MS) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
  } finally {
    // finish() consumes the run; free it only when it was not reached.
    if (!finished) release(run);
  }
}
