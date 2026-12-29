// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The answers of summary.ts as summary.yaml has them: each with its unit, and
// the bodies by the study's names.

import type { summarize } from "./summary";
import { quantity } from "./yamlText";

type Summary = ReturnType<typeof summarize>;
type Stresses = NonNullable<Summary["stress"]>["tension"];

export function summaryFile(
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
