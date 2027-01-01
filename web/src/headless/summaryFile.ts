// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The answers of summary.ts as summary.yaml has them: each with its unit, and
// the bodies by the study's names.

import type { summarizeDesign } from "./design";
import type { summarize, summarizeCases } from "./summary";
import { quantity } from "./yamlText";

type Summary = ReturnType<typeof summarize>;
type Stresses = NonNullable<Summary["stress"]>["tension"];

/** Each load case's answers by its name, where the study has several. */
export function summaryFile(
  results: NonNullable<ReturnType<typeof summarizeCases>>,
  bodies: ReadonlyMap<string, number>,
) {
  if (!("loadCases" in results)) return answers(results, bodies);
  return {
    loadCases: results.loadCases.map((summary) =>
      "solved" in summary
        ? summary
        : { loadCase: summary.loadCase, ...answers(summary, bodies) },
    ),
  };
}

function answers(
  { movement, reactions, stress }: Summary,
  bodies: ReadonlyMap<string, number>,
) {
  const names = new Map([...bodies].map(([name, body]) => [body, name]));
  const stresses = ({ highest, mostlyBelow }: Stresses) => ({
    highest: highest.map(({ value, at, body, beside }) => ({
      stress: quantity(value, "MPa"),
      at: quantity(at, "mm"),
      body: names.get(body),
      beside,
    })),
    mostlyBelow: quantity(mostlyBelow, "MPa"),
  });
  return {
    movement: {
      largest: quantity(movement.largest, "mm"),
      at: quantity(movement.at, "mm"),
      loads: movement.loads.map(({ name, moved }) => ({
        load: name,
        moved: quantity(moved, "mm"),
      })),
    },
    ...(reactions && {
      reactions: reactions.map(({ name, force }) => ({
        support: name,
        force: quantity(force, "N"),
      })),
    }),
    ...(stress && {
      stress: {
        tension: stresses(stress.tension),
        vonMises: stresses(stress.vonMises),
      },
    }),
  };
}

/** What a topology optimization comes to. */
export function designFile({
  outcome,
  iterations,
  volumeFraction,
  mass,
  compliance,
  fullCompliance,
  stress,
  loadPathBroken,
  pieces,
}: ReturnType<typeof summarizeDesign>) {
  return {
    optimization: {
      outcome,
      iterations,
      volumeFraction: quantity(volumeFraction, "1"),
      ...(mass && {
        mass: {
          kept: quantity(mass.kept, "g"),
          full: quantity(mass.full, "g"),
        },
      }),
      compliance: quantity(compliance, "N*mm"),
      ...(fullCompliance !== undefined && {
        fullCompliance: quantity(fullCompliance, "N*mm"),
      }),
      ...(stress !== undefined && { stress: quantity(stress, "MPa") }),
      ...(loadPathBroken !== undefined && { loadPathBroken }),
      ...(pieces !== undefined && { pieces }),
    },
  };
}
