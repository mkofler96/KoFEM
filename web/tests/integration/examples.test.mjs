// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The public examples (/examples/). Each one is built and solved from its
// recipe and compared with its closed-form or published value by
// examples/validation/run.mjs, which also checks that what is published for it
// is current; rules.mjs holds what every example must meet (KOF-322);
// oracle.mjs compares each with what the removed C++ solvers computed for it,
// or says why there is no such result (KOF-536). They are
// command-line programs (`bun run validate`), so these tests run them as such.
// One test per case, so each fits the watchdog (tests/support/setup.mjs) and a
// failure names its case.

import { expect, test } from "bun:test";
import cases from "../../../examples/validation/cases/index.mjs";
import galleryRecipes from "../../../examples/gallery/recipes/index.mjs";
import { runProgram } from "../support/program.mjs";

const RUNNER = "../examples/validation/run.mjs";
const ORACLE = "../examples/validation/oracle.mjs";

const CHECKS = [
  ...cases.map((c) => [
    `${c.id} reproduces its reference value and its published result`,
    RUNNER,
    ["--case", c.id],
  ]),
  ...[...cases.map((c) => c.id), ...Object.keys(galleryRecipes)].map((id) => [
    `${id} matches its stored C++ result, or says why it has none`,
    ORACLE,
    ["--example", id],
  ]),
  [
    "the example pages, figures and sitemap are what their sources render",
    RUNNER,
    ["--check-pages"],
  ],
  [
    "every example meets the rules for examples",
    "../examples/validation/rules.mjs",
    [],
  ],
  [
    "the crane holder solves as shells coupled to the solid pin and hook",
    "../examples/shell-coupling/crane-holder-shell.mjs",
    [],
  ],
];

test.each(CHECKS)("%s", async (_name, file, args) => {
  const { exitCode, output } = await runProgram(file, args);
  expect(exitCode, output).toBe(0);
});
