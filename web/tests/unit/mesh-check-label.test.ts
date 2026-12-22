// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mesh row of the Solve and Optimize pre-flight checks (KOF-466). It
// counts the nodes the solve has, as the Mesh panel does (KOF-665).

import { expect, test } from "bun:test";
import { meshCheckLabel } from "../../src/lib/modelDisplay";

const counted = (nodes: number) => ({ kind: "value" as const, nodes });

test("no mesh yet says so, instead of a ready mesh of 0 nodes", () => {
  expect(meshCheckLabel(false, null, 0, null)).toBe("No mesh");
});

test("a mesh gives its node and element counts", () => {
  expect(meshCheckLabel(true, counted(12), 5, null)).toBe(
    "Mesh ready · 12 nodes · 5 elements",
  );
});

test("a quadratic mesh gives the solve's nodes, not its corner nodes", () => {
  expect(meshCheckLabel(true, counted(5532), 3000, null)).toBe(
    "Mesh ready · 5532 nodes · 3000 elements",
  );
});

test("while the nodes are counted, it says so", () => {
  expect(meshCheckLabel(true, null, 5, null)).toBe("Counting the nodes");
});

test("a node count that failed gives the reason", () => {
  expect(
    meshCheckLabel(true, { kind: "unreadable", reason: "no module" }, 5, null),
  ).toBe("The nodes cannot be counted: no module");
});

test("a mesh made before a body was suppressed shows why it is stale", () => {
  expect(
    meshCheckLabel(true, counted(12), 5, "Remesh: body 2 was suppressed"),
  ).toBe("Remesh: body 2 was suppressed");
});
