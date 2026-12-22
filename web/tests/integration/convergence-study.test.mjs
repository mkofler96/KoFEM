// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mesh-convergence studies on the example pages
// (examples/validation/convergence.mjs): each level refines the whole mesh at
// one element size, and the chart shows the results and nothing chosen
// around them.

import { describe, expect, test } from "bun:test";
import { studyLevelRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import { convergenceChart } from "../../../examples/validation/lib/page.mjs";

describe("a study level", () => {
  const recipe = {
    discretization: { kind: "solid" },
    mesh: {
      maxElementSize: 4,
      order: 2,
      localSizes: [{ faces: [{ at: [1, 2, 3] }], size: 0.5 }],
      regionSizes: [{ faces: [{ at: [4, 5, 6] }], size: 1 }],
    },
  };

  test("meshes the whole part at the level's size, without the case's local sizes", () => {
    const level = studyLevelRecipe(recipe, 2, 1);
    expect(level.mesh).toEqual({
      maxElementSize: 2,
      order: 1,
      localSizes: [],
      regionSizes: [],
    });
  });

  test("leaves the case's own recipe as it was", () => {
    studyLevelRecipe(recipe, 2, 1);
    expect(recipe.mesh.localSizes).toHaveLength(1);
    expect(recipe.mesh.regionSizes).toHaveLength(1);
  });
});

describe("the convergence chart", () => {
  const study = {
    id: "made-up",
    title: "Made-up study",
    series: [
      {
        label: "P2",
        points: [
          { mesh: "4 mm", dofs: 1000, errPct: 2.5, ci: false },
          { mesh: "2 mm", dofs: 4000, errPct: -0.8, ci: true },
          { mesh: "1 mm", dofs: 16000, errPct: 0.2, ci: false },
        ],
      },
    ],
  };
  const svg = convergenceChart(study);

  test("marks every level alike, the example's own mesh included", () => {
    expect(svg).not.toContain("ci-ring");
    expect(svg.match(/class="mark /g)).toHaveLength(3);
  });

  // KOF-646: whether a level lands above or below the reference depends on
  // the reference chosen, so the point does not encode it.
  test("draws a point the same whether it is above or below the reference", () => {
    const marks = [...svg.matchAll(/<circle class="(mark [^"]*)"/g)].map(
      (m) => m[1],
    );
    expect(marks).toEqual(["mark s1", "mark s1", "mark s1"]);
  });

  test("draws no tolerance line", () => {
    expect(svg).not.toContain('class="tol');
    expect(svg).not.toContain("tolerance");
  });
});
