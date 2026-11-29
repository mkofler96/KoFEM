// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Check convergence (KOF-492): an order-1 result that looks settled under mesh
// refinement can still be far off on thin walls (KOF-274), where linear
// tetrahedra lock in bending. Re-solving the same mesh at order 2 shows it: the
// max displacement and the P99 von Mises are compared between the two.

import type {
  Element,
  Node,
  Property,
  SolveRun,
  SolverResult,
} from "../store/modelStore";
import type { SolvePayload } from "../workers/solverTypes";
import type { ShellSurface } from "./stressFields";
import { solvePayload, type SolveSource } from "./solve/payload";
import { routeOrRefusal } from "./solve/route";
import { computeResultRange, nodalResultValues } from "./resultField";
import { fieldPercentiles } from "./resultStatistics";
import { percentLabel } from "./refinementStudy";
import { tr } from "../i18n/useLocale";
import { orderCheckMessages } from "../i18n/messages/orderCheck";

/** A change beyond this share of the order-1 value is not converged. */
export const ORDER_CHECK_TOLERANCE = 0.05;

// The stress is compared at the 99th percentile by volume, which unlike the
// max does not grow at a singularity.
const ORDER_CHECK_PERCENTILE = 0.99;

/** The two numbers compared between the orders. */
export interface OrderMetrics {
  maxDisplacement: number;
  p99VonMises: number;
}

export interface OrderCheckVerdict {
  converged: boolean;
  displacementChange: number;
  stressChange: number;
}

/** The signed change from `from` to `to`, as a fraction of `from`. */
export function relativeChange(from: number, to: number): number {
  if (from === 0)
    throw new Error("A change cannot be relative to a value of zero");
  return (to - from) / Math.abs(from);
}

// "104", "1.2", "−30": a percentage with the typographic minus.
export function signedPercent(fraction: number): string {
  return (fraction < 0 ? "−" : "") + percentLabel(Math.abs(fraction));
}

export function orderCheckVerdict(
  linear: OrderMetrics,
  quadratic: OrderMetrics,
): OrderCheckVerdict {
  const displacementChange = relativeChange(
    linear.maxDisplacement,
    quadratic.maxDisplacement,
  );
  const stressChange = relativeChange(
    linear.p99VonMises,
    quadratic.p99VonMises,
  );
  return {
    converged:
      Math.abs(displacementChange) <= ORDER_CHECK_TOLERANCE &&
      Math.abs(stressChange) <= ORDER_CHECK_TOLERANCE,
    displacementChange,
    stressChange,
  };
}

/**
 * The solve request for the order-2 re-solve: the model's mesh, supports and
 * loads at element order 2, with the materials, body properties and large
 * deformation the result was solved with. A material may be edited after a
 * solve without clearing its result, so the check compares like with like.
 */
export function orderCheckPayload(
  model: SolveSource,
  run: SolveRun,
): SolvePayload {
  return {
    ...solvePayload(model),
    elementOrder: 2,
    materials: run.materials,
    properties: run.properties,
    largeDeformation: run.largeDeformation,
  };
}

/**
 * The run the result was solved with, which the order-2 re-solve repeats, or
 * why the result cannot be checked at order 2.
 */
export function orderCheckable(
  result: SolverResult,
  model: SolveSource,
): { run: SolveRun } | { refusal: string } {
  const text = tr(orderCheckMessages);
  const { run } = result;
  if (run === undefined) return { refusal: text.noRun };
  if (run.elementOrder !== 1) return { refusal: text.alreadyQuadratic };
  const { routeRefusal } = routeOrRefusal(orderCheckPayload(model, run));
  return routeRefusal === null
    ? { run }
    : { refusal: text.refused(routeRefusal) };
}

/**
 * The max displacement and the P99 von Mises of a result, read from the same
 * nodal fields as the legend and the percentile rows in Results. The Rust
 * module must be loaded (loadFemModule).
 */
export function orderMetrics(
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  shellSurface: ShellSurface,
): OrderMetrics {
  const text = tr(orderCheckMessages);
  const displacement = computeResultRange(
    result,
    "Displacement (magnitude)",
    nodes,
    elements,
    shellSurface,
  );
  if (displacement === null || displacement.max === 0)
    throw new Error(text.movedNothing);
  const vonMises = nodalResultValues(
    result,
    "Von Mises stress",
    nodes,
    elements,
    shellSurface,
  );
  if (vonMises === null) throw new Error(text.noStress);
  const [p99] = fieldPercentiles(vonMises, nodes, elements, properties, [
    ORDER_CHECK_PERCENTILE,
  ]);
  if (p99 === 0) throw new Error(text.unstressed);
  return { maxDisplacement: displacement.max, p99VonMises: p99 };
}
