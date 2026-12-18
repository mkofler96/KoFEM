// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drive a contact solve in the Rust module (crates/kofem-wasm ContactRun) to
// convergence: one active-set iteration per correction solve, logged as it
// finishes, handing control back to the worker's event loop now and then.
// The contact pairs reach the module as the vertices of their two surfaces;
// it finds the faces and picks the slave side. With contact between all
// bodies (KOF-502) it finds the pairs itself, before the solve and after.

import type {
  ContactPairs,
  ContactSolution,
  ElasticModel,
  GeneralContactOptions,
  SolveOptions,
  Ties,
} from "../../wasm/fem/kofem_wasm.js";
import type {
  ContactDefinition,
  ContactResult,
  ContactStabilisation,
  GeneralContactReport,
} from "../contact.js";
import type { VertexIndexer } from "../solveMeshPacking.js";
import type { Node } from "../../workers/solverTypes.js";
import { release } from "./rustFailure.js";
import { tr } from "../../i18n/useLocale.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";
import { listed } from "./rigidBody.js";

export interface ContactFemModule {
  ContactPairs: typeof ContactPairs;
  GeneralContactOptions: typeof GeneralContactOptions;
}

// The active set settles in a handful of iterations; one still changing
// after this many is reported rather than iterated on.
const ACTIVE_SET_LIMIT = 50;

// CG iterations between checks of the clock.
const CG_STEP = 50;

// How long the solve may run without handing control back to the worker's
// event loop.
const YIELD_AFTER_MS = 200;

// The contact solve refused a body only contact holds: its load drives it in
// a motion nothing holds, or one the weak springs that stabilise the solve
// hold a share of its load against, more than the limit they may (KOF-597;
// `stabilised` null for the former). `vertex` is one of its vertices (indexed as the solve's),
// `direction` the motion's unit direction, or its axis where it `turns`.
export class ContactUnheldError extends Error {
  constructor(
    readonly vertex: number,
    readonly direction: [number, number, number],
    readonly turns: boolean,
    readonly stabilised: Stabilised | null,
    cause: unknown,
  ) {
    super(
      `the contact cannot hold the body of vertex ${vertex} along (${direction.join(", ")})`,
      { cause },
    );
  }
}

// The contact solve refused a body only contact holds because reaching the
// contact would carry it `travel` (model units) rigidly, further than its
// own `size` (its bounding-box diagonal): a small-deformation solve does not
// follow a move that large (KOF-627). `vertex` is one of its vertices.
export class ContactTravelError extends Error {
  constructor(
    readonly vertex: number,
    readonly travel: number,
    readonly size: number,
    cause: unknown,
  ) {
    super(
      `reaching the contact carries the body of vertex ${vertex} by ${travel}, more than its size ${size}`,
      { cause },
    );
  }
}

// What a run that can refuse a body only contact holds reports after it has:
// ContactRun, and LargeDeformationRun with contact.
export interface UnheldReport {
  readonly unheldNode: number | undefined;
  readonly unheldDirection: Float64Array | undefined;
  readonly unheldTurns: boolean;
  // Only a large-deformation run stabilises a body with springs.
  readonly stabilisedShare?: number | undefined;
  readonly stabilisedLimit?: number | undefined;
  // Only a small-deformation run refuses a body for how far it moves.
  readonly travelNode?: number | undefined;
  readonly travelDistance?: number | undefined;
  readonly travelSize?: number | undefined;
}

// The share of a body's load stabilising springs held, and the most they may.
export interface Stabilised {
  share: number;
  limit: number;
}

function stabilisedOf(run: UnheldReport): Stabilised | null {
  const { stabilisedShare: share, stabilisedLimit: limit } = run;
  if (share === undefined && limit === undefined) return null;
  if (share === undefined || limit === undefined)
    throw new Error("the run gives a stabilised share without its limit");
  return { share, limit };
}

// `err`, thrown by `run.advance`, as a ContactUnheldError or a
// ContactTravelError where the run says it refused a body only contact holds.
export function unheldOr(run: UnheldReport, err: unknown): unknown {
  const { travelNode, travelDistance, travelSize } = run;
  if (travelNode !== undefined) {
    if (travelDistance === undefined || travelSize === undefined)
      throw new Error(
        "the run names a travelling body without its distance and size",
        {
          cause: err,
        },
      );
    return new ContactTravelError(travelNode, travelDistance, travelSize, err);
  }
  const vertex = run.unheldNode;
  const direction = run.unheldDirection;
  if (vertex === undefined || direction === undefined) return err;
  return new ContactUnheldError(
    vertex,
    [direction[0], direction[1], direction[2]],
    run.unheldTurns,
    stabilisedOf(run),
    err,
  );
}

// The contact pairs as the Rust module takes them: each side's vertices.
export function contactPairs(
  fem: ContactFemModule,
  contacts: readonly ContactDefinition[],
  refVid: VertexIndexer,
): ContactPairs {
  const pairs = new fem.ContactPairs();
  for (const contact of contacts) {
    const side = (faces: ContactDefinition["facesA"], name: string) => {
      const vertices = new Set<number>();
      for (const face of faces)
        for (const id of face.nodeIds)
          vertices.add(refVid(id, `contact "${contact.name}" side ${name}`));
      return Uint32Array.from(vertices);
    };
    pairs.add(side(contact.facesA, "A"), side(contact.facesB, "B"));
  }
  return pairs;
}

// Solve `elastic` (assembled) with contact over `pairs` and the ties `ties`
// (an empty table for none), each pair sliding finitely where its flag in
// `finiteSliding` is 1, and with contact between all bodies (KOF-502)
// when `general` is given, which the solve takes over; `options` sets each
// correction's tolerance, preconditioner and CG budget. The caller frees the
// solution. Throws a ContactUnheldError for a body only contact holds that
// its load drives in a motion nothing holds.
export async function runContactSolve(
  elastic: ElasticModel,
  pairs: ContactPairs,
  ties: Ties,
  fixedDofs: Uint32Array,
  fixedValues: Float64Array,
  forces: Float64Array,
  options: SolveOptions,
  finiteSliding: Uint8Array,
  general: GeneralContactOptions | null,
  log: (line: string) => void,
): Promise<ContactSolution> {
  const run = elastic.startContactSolve(
    pairs,
    ties,
    fixedDofs,
    fixedValues,
    forces,
    options,
    ACTIVE_SET_LIMIT,
    finiteSliding,
    general,
  );
  let finished = false;
  try {
    let rounds = 0;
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
      const round = run.rounds;
      if (round !== undefined && round > rounds) {
        rounds = round;
        log(
          `Contact between all bodies, round ${round}: surfaces passed through each other, pairing them and solving again`,
        );
      }
      if (run.cgIterations === 0)
        log(
          `Contact iteration ${run.iteration}: ${run.closedNodes} of ${run.slaveNodes} slave nodes touching, residual ${run.relativeResidual.toExponential(2)}`,
        );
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

// A converged contact solution's contact data, with the slave vertices as
// node ids of `nodes` (indexed as the solve's vertices).
export function readContact(
  solution: ContactSolution,
  nodes: readonly Node[],
): ContactResult {
  const id = (vertex: number) => nodes[vertex].id;
  const report = solution.general;
  let general: GeneralContactReport | null = null;
  if (report !== undefined)
    try {
      const overlapVertices = report.overlapVertices;
      const narrowVertices = report.narrowGapVertices;
      const points = report.narrowGapPoints;
      const widths = report.narrowGapWidths;
      const sizes = report.narrowGapElementSizes;
      general = {
        limit: report.limit,
        interfaces: report.interfaces,
        touchingInterfaces: report.touchingInterfaces,
        candidatePairs: report.candidatePairs,
        leftOut: report.leftOut,
        rounds: report.rounds,
        overlaps: Array.from(report.overlapDepths, (depth, index) => ({
          nodeIds: [
            id(overlapVertices[2 * index]),
            id(overlapVertices[2 * index + 1]),
          ] as [number, number],
          depth,
        })),
        narrowGaps: Array.from(narrowVertices, (vertex, index) => ({
          nodeId: id(vertex),
          point: [
            points[3 * index],
            points[3 * index + 1],
            points[3 * index + 2],
          ] as [number, number, number],
          width: widths[index],
          elementSize: sizes[index],
        })),
      };
    } finally {
      release(report);
    }
  return {
    general,
    nodeIds: Array.from(solution.nodes, id),
    pressure: solution.pressure,
    gap: solution.gap,
    closed: solution.closed,
    area: solution.area,
    contactIndex: solution.pairs,
    normal: solution.normal,
    force: solution.force,
    iterations: solution.iterations,
    stabilisation: stabilisationOf(solution, id),
  };
}

// The body whose stabilising springs hold the largest share of its load,
// where they hold any.
function stabilisationOf(
  solution: ContactSolution,
  id: (vertex: number) => number,
): ContactStabilisation | null {
  const vertex = solution.stabilisedNode;
  const share = solution.stabilisedShare;
  const limit = solution.stabilisedLimit;
  if (vertex === undefined && share === undefined && limit === undefined)
    return null;
  if (vertex === undefined || share === undefined || limit === undefined)
    throw new Error(
      "the contact solution names a stabilised body without its share and limit",
    );
  return { nodeId: id(vertex), share, limit };
}

// The refusal for a contact error the Rust module raised about particular
// pairs (FemError::ContactPair, KOF-627), with each named as the user names
// the contact, from `names` in the order the pairs were given; null for any
// other error. The module sets the pairs on the error as `contactPairs`,
// whether the solve added each as `contactPairsAdded`, and the reason, in
// the module's words, as `contactPairReason`.
export function contactPairRefusal(
  err: unknown,
  names: readonly string[],
): string | null {
  if (!(err instanceof Error)) return null;
  const { contactPairs, contactPairsAdded, contactPairReason } = err as {
    contactPairs?: unknown;
    contactPairsAdded?: unknown;
    contactPairReason?: unknown;
  };
  if (contactPairs === undefined) return null;
  if (
    !(contactPairs instanceof Uint32Array) ||
    !(contactPairsAdded instanceof Uint8Array) ||
    contactPairsAdded.length !== contactPairs.length ||
    typeof contactPairReason !== "string"
  )
    throw new Error(
      "a contact-pair error lacks its pairs, whether they were added, or its reason",
      { cause: err },
    );
  const text = tr(refusalMessages);
  if (contactPairsAdded.some((added) => added === 1))
    return text.contactAddedProblem(contactPairReason);
  const named = [...contactPairs].map((pair) => {
    const name = names[pair];
    if (name === undefined)
      throw new Error(
        `contact pair ${pair} is one the user picked, but only ${names.length} contact(s) were given — the model is inconsistent`,
        { cause: err },
      );
    return `"${name}"`;
  });
  return named.length === 1
    ? text.contactProblem(named[0], contactPairReason)
    : text.contactsProblem(listed(named), contactPairReason);
}
