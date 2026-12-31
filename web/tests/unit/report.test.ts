// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The analysis report's document (KOF-391): each body states its element
// family (a shell with its thickness), and a report that would have to make
// up a value refuses instead.

import { describe, expect, test } from "bun:test";
import {
  buildReport,
  type ReportInput,
} from "../../src/lib/report/buildReport";
import { renderReport, texNumber } from "../../src/lib/report/renderReport";
import type { ContactResult } from "../../src/lib/contact";
import type { ContactGroup, TieGroup } from "../../src/store/modelStore";
import type {
  Element,
  Property,
  SolverResult,
  SolveRun,
} from "../../src/store/modelStore";
import type { RefinementStudyRun } from "../../src/store/studySlice";
import {
  assessConvergence,
  type Extrapolator,
} from "../../src/lib/refinementStudy";
import type { DensityResult } from "../../src/store/topOptSlice";
import type { BeamSection } from "../../src/workers/solverTypes";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const steel = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  law: "linearElastic" as const,
  color: "#4e79a7",
};

const run = (
  path: SolveRun["path"],
  properties: Property[] = [],
): SolveRun => ({
  path,
  preconditioner: "amg",
  elementOrder: 1,
  largeDeformation: null,
  warnings: [],
  materials: [steel],
  properties,
});

const result = (solveRun?: SolveRun): SolverResult => ({
  displacements: new Float64Array(12),
  vonMises: new Float64Array(1),
  run: solveRun,
  reactions: {
    supports: [
      {
        support: 0,
        force: [0, 10, 0],
        moment: [0, 0, 0],
        centroid: [0, 0, 0],
        vertices: 3,
      },
    ],
    nodal: [],
    applied: [0, -10, 0],
    appliedOnSupports: [0, 0, 0],
  },
});

const element = (
  id: number,
  type: Element["type"],
  propertyId: number,
): Element => ({
  id,
  type,
  nodeIds:
    type === "CTRIA3" ? [1, 2, 3] : type === "CBEAM" ? [1, 2] : [1, 2, 3, 4],
  propertyId,
});

// A run solved with the model's own bodies, unless the test gives others.
function input(
  properties: Property[],
  elements: Element[],
  given: SolverResult | null,
  beamSections: ReadonlyMap<number, BeamSection> = new Map(),
): ReportInput {
  const solved =
    given?.run && given.run.properties.length === 0
      ? { ...given, run: { ...given.run, properties } }
      : given;
  return {
    modelName: "Bracket",
    createdAt: "25 November 2026",
    version: "dev",
    nodes: [1, 2, 3, 4].map((id) => ({ id, x: id, y: 0, z: 0 })),
    nodeCount: 4,
    elements,
    properties,
    materials: [steel],
    beamSections,
    bcGroups: [
      {
        id: 1,
        name: "Clamp",
        dofs: [0, 1, 2],
        values: [0, 0, 0],
        faces: [{ id: 1, label: "Face 1", nodeIds: [1] }],
      },
    ],
    loadGroups: [
      {
        id: 1,
        name: "Tip",
        dof: 1,
        totalForce: -10,
        components: [0, -10, 0],
        kind: "force",
        faces: [{ id: 2, label: "Face 2", nodeIds: [4] }],
      },
    ],
    interfaces: null,
    tieGroups: [],
    contactGroups: [],
    generalContact: null,
    loadCases: null,
    temperature: null,
    acceleration: null,
    meshSizes: { max: 5, min: 0.5, regions: {} },
    result: solved,
    stats: { maxDisplacement: 1.5, maxVonMises: 200, p99VonMises: 150 },
    safety: [],
    figures: {
      current: { src: "data:image/png;base64,AA", width: 400, height: 300 },
      isometric: { src: "data:image/png;base64,BB", width: 400, height: 300 },
    },
    assets: { fontCss: "@font-face{font-family:Test}", logo: "<svg></svg>" },
    refinement: null,
    topology: null,
    contactFigure: null,
    legend: {
      title: "|u| [mm]",
      min: 0,
      max: 1.5,
      clampsAbove: false,
      clampsBelow: false,
    },
    figureField: "Displacement (magnitude)",
    averaging: { method: "element", threshold: 1, acrossBodies: true },
    shellSurface: null,
    deformFactor: 10,
    resultNotes: [],
    probes: [],
    probeField: "Displacement (magnitude)",
    probeUnit: "mm",
  };
}

describe("the report's bodies", () => {
  test("a solid body is solid, with its element count", () => {
    const doc = buildReport(
      input(
        [{ id: 1, materialId: 1 }],
        [element(1, "CTETRA", 1), element(2, "CTETRA", 1)],
        result(run("solid")),
      ),
    );
    expect(doc.bodies).toHaveLength(1);
    expect(doc.bodies[0]).toMatchObject({
      name: "Body 1",
      family: "solid",
      thickness: null,
      elementType: "Solid, tetrahedra",
      elementCount: 2,
    });
  });

  test("a shell body states its thickness", () => {
    const doc = buildReport(
      input(
        [{ id: 1, materialId: 1, thickness: 2.5 }],
        [element(1, "CTRIA3", 1)],
        result(run("shell")),
      ),
    );
    expect(doc.bodies[0]).toMatchObject({
      family: "shell",
      thickness: 2.5,
      elementType: "Shell, triangles, thickness 2.5 mm",
    });
  });

  test("a coupled model lists the solid body and the shell idealised from another", () => {
    const doc = buildReport(
      input(
        [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 1, discretization: "shell" },
          { id: 3, materialId: 1, thickness: 2, sourceBodyId: 2 },
        ],
        [element(1, "CTETRA", 1), element(2, "CTRIA3", 3)],
        result(run("coupled")),
      ),
    );
    expect(doc.bodies.map((b) => [b.propertyId, b.name, b.family])).toEqual([
      [1, "Body 1", "solid"],
      [3, "Body 2, shell", "shell"],
    ]);
    expect(doc.bodies[1].thickness).toBe(2);
  });

  test("a 2D body states its idealisation, plane and thickness (KOF-522)", () => {
    const frame = {
      origin: [0, 0, 5] as [number, number, number],
      u: [1, 0, 0] as [number, number, number],
      v: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const stress = buildReport(
      input(
        [
          {
            id: 1,
            materialId: 1,
            discretization: "planeStress",
            planeBasis: { basis: { kind: "face", face: 7 }, frame, depth: 5 },
            planeThickness: "5",
          },
        ],
        [element(1, "CPLANE3", 1)],
        result(run("plane")),
      ),
    );
    expect(stress.bodies[0]).toMatchObject({
      family: "plane",
      thickness: 5,
      elementType: "2D plane stress, triangles in Face 7, thickness 5 mm",
    });
    const strain = buildReport(
      input(
        [
          {
            id: 1,
            materialId: 1,
            discretization: "planeStrain",
            planeBasis: {
              basis: { kind: "plane", origin: [0, 0, 2.5], normal: [0, 0, 1] },
              frame,
              depth: null,
            },
            planeThickness: "40",
          },
        ],
        [element(1, "CPLANE3", 1)],
        result(run("plane")),
      ),
    );
    expect(strain.bodies[0].elementType).toBe(
      "2D plane strain, triangles in Plane z = 2.5 mm, depth 40 mm",
    );
  });

  // A 10 × 20 mm rectangle: A = 200 mm², Iy = 20·10³/12, Iz = 10·20³/12.
  const rectangle: BeamSection = {
    area: 200,
    iy: 1666.6667,
    iz: 6666.6667,
    iyz: 0,
    torsionConstant: 4577.4,
    shearAreas: [166.7, 166.7],
    sectionY: [0, 1, 0],
  };

  test("a beam body states its section's A, I and J (KOF-602)", () => {
    const doc = buildReport(
      input(
        [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 1, discretization: "beam" },
        ],
        [
          element(1, "CTETRA", 1),
          element(2, "CBEAM", 2),
          element(3, "CBEAM", 2),
        ],
        result(run("coupled")),
        new Map([[2, rectangle]]),
      ),
    );
    expect(doc.bodies[1]).toMatchObject({
      propertyId: 2,
      family: "beam",
      thickness: null,
      elementType:
        "Beam, 2-node Timoshenko, A 200 mm², Iy 1667 mm⁴, Iz 6667 mm⁴, J 4577 mm⁴",
      elementCount: 2,
    });
    expect(renderReport(doc)).toContain(
      'data-testid="report-body-2" data-element="beam"',
    );
  });

  test("a beam body without its section is refused, not printed blank (KOF-602)", () => {
    expect(() =>
      buildReport(
        input(
          [{ id: 2, materialId: 1, discretization: "beam" }],
          [element(1, "CBEAM", 2)],
          result(run("coupled")),
        ),
      ),
    ).toThrow(/beam elements of property 2 have no section/);
  });

  test("a model with beams says its stress numbers cover the solid regions only (KOF-602)", () => {
    const html = renderReport(
      buildReport(
        input(
          [
            { id: 1, materialId: 1 },
            { id: 2, materialId: 1, discretization: "beam" },
          ],
          [element(1, "CTETRA", 1), element(2, "CBEAM", 2)],
          result(run("coupled")),
          new Map([[2, rectangle]]),
        ),
      ),
    );
    expect(html).toContain(
      'data-testid="report-solid-stress-only">Solid regions only: the beams&#39; stress is in the plot, not in these numbers yet.',
    );
    const solid = renderReport(
      buildReport(
        input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTETRA", 1)],
          result(run("solid")),
        ),
      ),
    );
    expect(solid).not.toContain("report-solid-stress-only");
  });

  test("a body marked Shell on a solid mesh says it is idealised in the solve", () => {
    const doc = buildReport(
      input(
        [{ id: 1, materialId: 1, discretization: "shell" }],
        [element(1, "CTETRA", 1)],
        result(run("auto-shell")),
      ),
    );
    expect(doc.bodies[0].family).toBe("shell");
    expect(doc.bodies[0].thickness).toBeNull();
    expect(doc.bodies[0].elementType).toMatch(/idealised at solve time/);
  });

  test("shell elements without a thickness are refused, not printed blank", () => {
    expect(() =>
      buildReport(
        input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTRIA3", 1)],
          result(run("shell")),
        ),
      ),
    ).toThrow(/property 1 have no thickness/);
  });
});

describe("the report states what was solved", () => {
  test("a material edited after the solve is reported as solved", () => {
    const solvedWith: Property[] = [{ id: 1, materialId: 1 }];
    const doc = buildReport({
      ...input(
        [{ id: 1, materialId: 2 }],
        [element(1, "CTETRA", 1)],
        result(run("solid", solvedWith)),
      ),
      materials: [
        { ...steel, young: 70000 },
        { ...steel, id: 2, name: "Aluminium", young: 70000 },
      ],
    });
    expect(doc.bodies[0].material.name).toBe("Steel");
    expect(doc.bodies[0].material.young).toBe(210000);
  });
});

describe("the report states the deformation it solved", () => {
  const html = (solveRun: SolveRun) =>
    renderReport(
      buildReport(
        input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTETRA", 1)],
          result(solveRun),
        ),
      ),
    );

  test("a linear solve is small deformation", () => {
    expect(html(run("solid"))).toContain(
      "Small deformation (linear elasticity)",
    );
  });

  test("a large-deformation solve names its increments", () => {
    const report = html({
      ...run("solid"),
      largeDeformation: { increments: 12 },
    });
    expect(report).toContain("Large deformation, 12 load increments");
    expect(report).not.toContain("Large deformation (Neo-Hookean)");
  });
});

describe("the material law (KOF-503)", () => {
  const rubber = {
    ...steel,
    id: 2,
    name: "Rubber",
    young: 5,
    poisson: 0.45,
    law: "neoHookean" as const,
  };
  const lawLine = (solveRun: SolveRun, properties: Property[]) => {
    const page = renderReport(
      buildReport({
        ...input(
          properties,
          properties.map((p) => element(p.id, "CTETRA", p.id)),
          result({ ...solveRun, properties }),
        ),
        materials: solveRun.materials,
      }),
    );
    const match = page.match(
      /<p data-testid="report-material-law">([^<]*)<\/p>/,
    );
    if (!match) throw new Error("the report has no material-law line");
    return match[1];
  };

  test("a linear-elastic material under small deformation is Hooke's law", () => {
    expect(lawLine(run("solid"), [{ id: 1, materialId: 1 }])).toBe(
      "Material law: Linear elastic (Hooke&#39;s law)",
    );
  });

  test("a linear-elastic material under large deformation is St. Venant–Kirchhoff", () => {
    expect(
      lawLine({ ...run("solid"), largeDeformation: { increments: 4 } }, [
        { id: 1, materialId: 1 },
      ]),
    ).toBe("Material law: Linear elastic (St. Venant–Kirchhoff)");
  });

  test("bodies of different laws each name their material's law", () => {
    expect(
      lawLine(
        {
          ...run("solid"),
          materials: [steel, rubber],
          largeDeformation: { increments: 4 },
        },
        [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 2 },
        ],
      ),
    ).toBe(
      "Material law: Steel: Linear elastic (St. Venant–Kirchhoff); Rubber: Neo-Hookean",
    );
  });

  test("Neo-Hookean under small deformation says it is Hooke's law there", () => {
    expect(
      lawLine({ ...run("solid"), materials: [rubber] }, [
        { id: 1, materialId: 2 },
      ]),
    ).toBe("Material law: Neo-Hookean (Hooke&#39;s law at small strain)");
  });
});

describe("what the report refuses or says it lacks", () => {
  test("no result: the report says so", () => {
    expect(() =>
      buildReport(input([{ id: 1, materialId: 1 }], [], null)),
    ).toThrow("There is no result to report. Run the static solve first.");
  });

  test("a body whose material is gone is refused", () => {
    expect(() =>
      buildReport(
        input(
          [{ id: 1, materialId: 9 }],
          [element(1, "CTETRA", 1)],
          result(run("solid")),
        ),
      ),
    ).toThrow(/material 9/);
  });

  test("a result loaded from a file says the solver and reactions are not recorded", () => {
    const solved = { ...result(), reactions: undefined };
    const html = renderReport(
      buildReport(
        input([{ id: 1, materialId: 1 }], [element(1, "CTETRA", 1)], solved),
      ),
    );
    expect(html).toContain(
      "Not recorded: this result did not come from a static solve in this session (it was loaded from a file or solved by a study). Solve again to include the solver.",
    );
    expect(html).toContain(
      "Not recorded: this result did not come from a static solve in this session (it was loaded from a file or solved by a study). Solve again to include the reactions.",
    );
    expect(html).not.toContain('data-testid="report-reaction-sum"');
  });

  test("a mesh without recorded sizes says so", () => {
    const html = renderReport(
      buildReport({
        ...input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTETRA", 1)],
          result(run("solid")),
        ),
        meshSizes: null,
      }),
    );
    expect(html).toContain("Not recorded: the mesh was loaded from a file");
  });
});

describe("a support's prescribed values (KOF-620)", () => {
  const supportsOf = (values: number[]) => {
    const given = input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );
    const doc = buildReport({
      ...given,
      bcGroups: [{ ...given.bcGroups[0], values }],
    });
    return { row: doc.supports[0], html: renderReport(doc) };
  };

  test("each held direction is listed at its own value", () => {
    const { row, html } = supportsOf([0.5, 0.1, 0.6]);
    expect(row).toMatchObject({ dofs: "Ux, Uy, Uz", values: [0.5, 0.1, 0.6] });
    expect(html).toContain(
      "<mn>0.5</mn><mo>,</mo><mn>0.1</mn><mo>,</mo><mn>0.6</mn>",
    );
  });

  test("a support at one value for every direction states it once", () => {
    const { html } = supportsOf([0, 0, 0]);
    expect(html).toContain(
      '<td>Ux, Uy, Uz</td><td class="n"><math><mn>0</mn></math></td>',
    );
  });
});

describe("the HTML file", () => {
  const html = renderReport(
    buildReport(
      input(
        [{ id: 1, materialId: 1 }],
        [element(1, "CTETRA", 1)],
        result({ ...run("solid"), warnings: ["Thin <wall>"] }),
      ),
    ),
  );

  test("is one file with no script and nothing to fetch", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toMatch(/<script|<link|@import|url\(/i);
    expect(html).not.toMatch(/(src|href)\s*=\s*["']?(https?:)?\/\//i);
  });

  test("states the numbers exactly and the reactions' balance", () => {
    expect(html).toContain(
      'data-testid="report-max-von-mises" data-value="200"',
    );
    expect(html).toContain(
      'data-testid="report-p99-von-mises" data-value="150"',
    );
    expect(html).toContain('data-force="0,10,0"');
    expect(html).toContain('data-balanced="true"');
  });

  test("escapes the text it carries", () => {
    expect(html).toContain("<li>Thin &lt;wall&gt;</li>");
  });
});

describe("the printed report", () => {
  const base = () =>
    input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );

  test("prints on A4 with a footer naming the model on every page", () => {
    const html = renderReport(
      buildReport({ ...base(), modelName: 'Bracket "A"' }),
    );
    expect(html).toMatch(/@page\s*\{[^}]*size:\s*A4/);
    expect(html).toContain('"KoFEM analysis report · Bracket \\"A\\""');
    expect(html).toContain('"Page " counter(page) " of " counter(pages)');
  });

  test("embeds its fonts and logo, and fetches nothing", () => {
    const html = renderReport(buildReport(base()));
    expect(html).toContain("@font-face{font-family:Test}");
    expect(html).toContain("<svg></svg>");
    expect(html).not.toMatch(/<script|<link|@import/i);
  });

  test("every section is a block print keeps whole, and no table sits beside a figure", () => {
    const html = renderReport(buildReport(base()));
    expect((html.match(/<section class="blk"/g) ?? []).length).toBeGreaterThan(
      4,
    );
    for (const row of html.match(
      /<div class="figs">[\s\S]*?<\/div><\/section>/g,
    ) ?? [])
      expect(row).not.toContain("<table");
  });

  test("lists no safety factor without a yield strength", () => {
    const html = renderReport(buildReport(base()));
    expect(html).not.toContain("report-safety");
  });

  test("lists the safety factor on the max and p99 von Mises, per body when given per body", () => {
    const row = {
      materialId: 1,
      yieldStrength: 250,
      maxVonMises: 200,
      p99VonMises: 100,
      maxFactor: 1.25,
      p99Factor: 2.5,
    };
    const model = renderReport(
      buildReport({ ...base(), safety: [{ ...row, propertyId: null }] }),
    );
    expect(model).toContain('data-testid="report-safety-max-model"');
    expect(model).toContain('data-value="1.25"');
    expect(model).toContain('data-testid="report-safety-p99-model"');
    expect(model).toContain('data-value="2.5"');

    const perBody = buildReport({
      ...base(),
      safety: [{ ...row, propertyId: 1 }],
    });
    expect(perBody.safety).toEqual([
      {
        key: "1",
        body: "Body 1 · Steel, 250 MPa",
        maxFactor: 1.25,
        p99Factor: 2.5,
      },
    ]);
    const html = renderReport(perBody);
    expect(html).toContain('data-testid="report-safety-max-1"');
    expect(html).toContain("Body 1 · Steel, 250 MPa");
  });

  // The levels as a study stores them, with its verdict from a stand-in for
  // the Rust fit (web/tests/integration/refinement-extrapolation.test.mjs runs
  // the real one).
  function refinementRun(extrapolate: Extrapolator): RefinementStudyRun {
    const levels = [
      [11.2, 6.42, 38899, 1.9013, 59.01],
      [7.92, 4.71, 125483, 1.9113, 66.3],
      [5.6, 3.95, 302114, 1.9118, 68.1],
    ].map(([max, meanEdgeLength, elements, maxDisplacement, maxVonMises]) => ({
      sizes: { max, min: max / 10, regions: {}, faces: {} },
      meanEdgeLength,
      nodes: Math.round(elements / 5),
      elements,
      maxDisplacement,
      maxVonMises,
    }));
    const settings = { levels: 3, ratio: Math.SQRT2, tolerance: 0.02 };
    return {
      status: "done",
      settings,
      step: null,
      phase: null,
      plannedSizes: levels.map((l) => l.sizes.max),
      levels,
      assessment: assessConvergence(levels, settings.tolerance, extrapolate),
      snapshots: [],
      fingerprint: "",
      stopNote: null,
      error: null,
    };
  }

  test("a refinement study adds its charts, verdict and levels", () => {
    const study = refinementRun(() => ({
      kind: "fit",
      limit: 1.9121,
      order: 2.04,
    }));
    const html = renderReport(buildReport({ ...base(), refinement: study }));
    expect(html).toContain('data-testid="report-refinement"');
    expect((html.match(/<svg class="chart/g) ?? []).length).toBe(2);
    expect(html).toContain('data-elements="125483"');
    expect(html).toContain("Converged");
    expect(html).toContain("Observed order");
  });

  // KOF-564: the levels' sizes as measured, next to the sizes they asked for.
  test("the refinement levels list each level's measured mean edge", () => {
    const study = refinementRun(() => ({
      kind: "fit",
      limit: 1.9121,
      order: 2.04,
    }));
    const html = renderReport(buildReport({ ...base(), refinement: study }));
    expect(html).toContain("Mean edge");
    for (const h of [6.42, 4.71, 3.95])
      expect(html).toContain(`data-mean-edge="${h}"`);
  });

  test("levels outside the asymptotic range are reported so, never converged", () => {
    const study = refinementRun(() => ({
      kind: "refused",
      reason: "not monotonic",
    }));
    const html = renderReport(buildReport({ ...base(), refinement: study }));
    expect(html).toContain("Not converged: no error estimate yet");
    expect(html).not.toContain("Converged");
    expect(html).not.toContain("Observed order");
  });

  test("a topology optimization adds its charts, density figure and settings", () => {
    const history = [192.5, 120, 60, 47.4].map((c, k) => ({
      it: k + 1,
      objective: c,
      compliance: c,
      volume: [0.5, 0.46, 0.49, 0.5][k],
      max_change: 0.1,
    }));
    const density: DensityResult = {
      density: new Float64Array(3),
      history,
      outcome: "converged",
      iterations: 4,
      run: {
        method: "simp",
        objective: "min_compliance",
        constraints: { volumeFraction: 0.5 },
        penalty: 3,
        filterRadius: 10,
        moveLimit: 0.2,
        maxIterations: 200,
        tolerance: 0.01,
        keepLoadsAndSupportsSolid: false,
        projection: false,
      },
    };
    const html = renderReport(
      buildReport({
        ...base(),
        topology: {
          result: density,
          threshold: 0.5,
          figure: { src: "data:image/png;base64,CC", width: 300, height: 200 },
        },
      }),
    );
    expect(html).toContain('data-testid="report-topology"');
    expect((html.match(/<svg class="chart/g) ?? []).length).toBe(2);
    expect(html).toContain(
      'data-testid="report-topology-iterations" data-value="4"',
    );
    expect(html).toContain(
      'data-testid="report-density-cutoff" data-value="0.5"',
    );
    expect(html).toContain('data-testid="report-figure-density"');
  });

  // KOF-629: a cancelled run's design is reported as such, never as converged.
  test("a cancelled optimization says where it was cancelled", () => {
    const history = [192.5, 120, 60].map((c, k) => ({
      it: k + 1,
      objective: c,
      compliance: c,
      volume: 0.5,
      max_change: 0.1,
    }));
    const html = renderReport(
      buildReport({
        ...base(),
        topology: {
          result: {
            density: new Float64Array(3),
            history,
            outcome: "cancelled",
            iterations: 3,
          },
          threshold: 0.5,
          figure: { src: "data:image/png;base64,CC", width: 300, height: 200 },
        },
      }),
    );
    expect(html).toContain("(cancelled — not converged)");
    expect(html).toContain(
      "cancelled at iteration <math><mn>3</mn></math>, not converged",
    );
    expect(html).not.toContain("(converged)");
    expect(html).not.toContain("stopped at the limit");
  });
});

// A model without contact or ties prints the report it printed before
// contact was reported (KOF-504): the file is the output of the code before
// that change, byte for byte.
describe("a report without contact (KOF-504)", () => {
  test("is the report it was before contact was reported", () => {
    const html = renderReport(
      buildReport(
        input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTETRA", 1), element(2, "CTETRA", 1)],
          result({
            ...run("solid"),
            warnings: [
              "Thin wall on body 1: about 2.0 linear elements across 3.0 mm — results may be far too stiff. Use quadratic elements (Mesh panel) or set the body to Shell.",
            ],
          }),
        ),
      ),
    );
    const before = readFileSync(
      join(import.meta.dir, "../fixtures/report/no-contact.html"),
      "utf8",
    );
    expect(html).toBe(before);
  });
});

// Two contacts: Contact1 has one of its two slave nodes touching, Contact2
// all three. Force per contact = Σ pressure · area over its slave nodes.
const face = (id: number, nodeIds: number[]) => ({
  id,
  label: `Face ${id}`,
  nodeIds,
});

const contactGroups: ContactGroup[] = [
  {
    id: 1,
    name: "Contact1",
    facesA: [face(3, [1, 2])],
    facesB: [face(4, [3, 4])],
    finiteSliding: false,
  },
  {
    id: 2,
    name: "Contact2",
    facesA: [face(5, [5, 6])],
    facesB: [face(6, [7, 8]), face(7, [8, 9])],
    finiteSliding: true,
  },
];

const contactResult: ContactResult = {
  nodeIds: [3, 4, 7, 8, 9],
  pressure: new Float64Array([5, 0, 1, 3, 2]),
  gap: new Float64Array([0, 0.1, 0, 0, 0]),
  closed: new Uint8Array([1, 0, 1, 1, 1]),
  area: new Float64Array([2, 2, 1, 1, 1]),
  contactIndex: new Uint32Array([0, 0, 1, 1, 1]),
  force: 16,
  iterations: 3,
  general: null,
  stabilisation: null,
};

function contactInput(
  solveRun: SolveRun = run("solid"),
  contact: ContactResult = contactResult,
): ReportInput {
  const base = input(
    [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1 },
    ],
    // Body 1 holds nodes 1–4, body 2 nodes 5–9: each surface lies on one.
    [
      element(1, "CTETRA", 1),
      { id: 2, type: "CTETRA", nodeIds: [5, 6, 7, 8], propertyId: 2 },
      { id: 3, type: "CTETRA", nodeIds: [6, 7, 8, 9], propertyId: 2 },
    ],
    { ...result(solveRun), contact },
  );
  return { ...base, contactGroups };
}

const contactFigure = {
  figure: { src: "data:image/png;base64,CC", width: 400, height: 300 },
  legend: {
    title: "Contact pressure [MPa]",
    min: 0,
    max: 5,
    clampsAbove: false,
    clampsBelow: false,
  },
};

describe("a report with contact (KOF-504)", () => {
  test("lists each contact with its surfaces and node counts", () => {
    const doc = buildReport(contactInput());
    expect(doc.contacts).toEqual([
      {
        id: 1,
        name: "Contact1",
        facesA: ["Face 3 · Body 1"],
        facesB: ["Face 4 · Body 1"],
        nodesA: 2,
        nodesB: 2,
        sliding: "small",
      },
      {
        id: 2,
        name: "Contact2",
        facesA: ["Face 5 · Body 2"],
        facesB: ["Face 6 · Body 2", "Face 7 · Body 2"],
        nodesA: 2,
        nodesB: 3,
        sliding: "finite",
      },
    ]);
  });

  test("states each contact's force, touching nodes and peak pressure, and the iterations", () => {
    const doc = buildReport(contactInput());
    expect(doc.contact).toMatchObject({
      force: 16,
      iterations: 3,
      rows: [
        { id: 1, name: "Contact1", force: 10, touching: 1, total: 2, peak: 5 },
        { id: 2, name: "Contact2", force: 6, touching: 3, total: 3, peak: 3 },
      ],
      figure: null,
    });
  });

  test("the HTML lists the contacts beside the supports and loads, with their results", () => {
    const html = renderReport(buildReport(contactInput()));
    const boundary = html.slice(
      html.indexOf("Boundary conditions"),
      html.indexOf("Mesh and solver"),
    );
    expect(boundary).toContain('data-testid="report-contact-def-1"');
    expect(boundary).toContain("Face 6 · Body 2, Face 7 · Body 2");
    expect(html).toContain(
      'data-testid="report-contact-1" data-force="10" data-touching="1" data-total="2" data-peak="5"',
    );
    expect(html).toContain(
      'data-testid="report-contact-2" data-force="6" data-touching="3" data-total="3" data-peak="3"',
    );
    expect(html).toContain(
      'data-testid="report-contact-iterations" data-value="3"',
    );
    expect(html).toContain(
      'data-testid="report-contact-force" data-value="16"',
    );
  });

  // KOF-664: the counted side is the one with the smaller elements, which
  // on a small face against a large one is also the side with fewer nodes;
  // "finer" read as the side with more.
  test("the note names the side whose nodes are counted by its element size", () => {
    const html = renderReport(buildReport(contactInput()));
    expect(html).toContain(
      "Nodes are counted on the side with the smaller elements.",
    );
  });

  // KOF-597: the springs that stabilise a body only contact holds under
  // large deformation are part of the solution, up to a stated share.
  test("states the share of a body's load stabilising springs carry", () => {
    const stabilised = {
      ...contactResult,
      stabilisation: { nodeId: 4, share: 2.4e-4, limit: 1e-3 },
    };
    const doc = buildReport(contactInput(run("solid"), stabilised));
    expect(doc.contact?.stabilisation).toEqual({
      body: 1,
      share: 2.4e-4,
      limit: 1e-3,
    });
    const html = renderReport(doc);
    expect(html).toContain(
      'data-testid="report-contact-stabilisation" data-value="0.00024"',
    );
    expect(html).toContain("0.024 % of body 1&#39;s load (at most 0.1 %)");
  });

  test("states no stabilisation where the springs carry nothing", () => {
    const html = renderReport(buildReport(contactInput()));
    expect(html).not.toContain("report-contact-stabilisation");
  });

  test("names the solve nonlinear, by active set, not linear elastic", () => {
    const html = renderReport(buildReport(contactInput()));
    expect(html).toContain(
      'data-testid="report-solver-path" data-path="solid" data-contact="active-set"',
    );
    expect(html).toContain(
      "Solid with frictionless contact (nonlinear: active set; static)",
    );
    expect(html).not.toContain("linear elastic, static");
  });

  // KOF-597, KOF-613: how far each contact was let slide is its own setting.
  test("states the sliding of each contact a linear solve used", () => {
    const html = renderReport(buildReport(contactInput()));
    expect(html).toContain(
      'data-testid="report-contact-sliding-1" data-sliding="small"',
    );
    expect(html).toContain("Small sliding<");
    expect(html).toContain(
      'data-testid="report-contact-sliding-2" data-sliding="finite"',
    );
    expect(html).toContain("Finite sliding<");
  });

  test("a large-deformation contact solve is paired on the deformed surfaces", () => {
    const html = renderReport(
      buildReport(
        contactInput({ ...run("solid"), largeDeformation: { increments: 4 } }),
      ),
    );
    expect(html).toContain(
      'data-testid="report-contact-sliding-1" data-sliding="finite"',
    );
    expect(html).not.toContain('data-sliding="small"');
  });

  test("states contact between all bodies with its search distance and sliding", () => {
    const without = renderReport(buildReport(contactInput()));
    expect(without).not.toContain("report-general-contact");
    const auto = renderReport(
      buildReport({
        ...contactInput(),
        generalContact: { limit: null, finiteSliding: false },
      }),
    );
    expect(auto).toContain(
      'data-testid="report-general-contact" data-sliding="small"',
    );
    expect(auto).toContain(
      "Contact between all bodies: search distance Auto, small sliding",
    );
    const set = renderReport(
      buildReport({
        ...contactInput(),
        generalContact: { limit: 0.3, finiteSliding: true },
      }),
    );
    expect(set).toContain(
      "Contact between all bodies: search distance 0.3 mm, finite sliding",
    );
  });

  test("a solve without contact states no sliding", () => {
    const html = renderReport(
      buildReport(
        input(
          [{ id: 1, materialId: 1 }],
          [element(1, "CTETRA", 1)],
          result(run("solid")),
        ),
      ),
    );
    expect(html).not.toContain("report-contact-sliding");
  });

  test("includes the contact pressure figure when its plot exists", () => {
    const without = renderReport(buildReport(contactInput()));
    expect(without).not.toContain("report-figure-contact-pressure");
    const html = renderReport(
      buildReport({ ...contactInput(), contactFigure }),
    );
    expect(html).toContain('data-testid="report-figure-contact-pressure"');
    expect(html).toContain('src="data:image/png;base64,CC"');
    expect(html).toContain("Contact pressure [MPa]");
  });

  // KOF-632: "Contact between all bodies" finds its own interfaces, so a
  // general contact solve has a result with no picked contact behind it.
  test("a general contact solve without picked contacts reports what it found", () => {
    const general = {
      limit: 0.5,
      interfaces: 2,
      touchingInterfaces: 1,
      candidatePairs: 40,
      leftOut: 0,
      rounds: 0,
      overlaps: [],
      narrowGaps: [],
    };
    const doc = buildReport({
      ...contactInput(run("solid"), { ...contactResult, general }),
      contactGroups: [],
      generalContact: { limit: null, finiteSliding: false },
    });
    expect(doc.contact?.rows).toEqual([]);
    expect(doc.contact?.general).toEqual({
      interfaces: 2,
      touchingInterfaces: 1,
      force: 16,
      touching: 4,
      total: 5,
      peak: 5,
    });
    const html = renderReport(doc);
    expect(html).toContain(
      'data-testid="report-contact-general" data-force="16" data-touching="4" data-total="5" data-peak="5"',
    );
    expect(html).toContain(
      'data-testid="report-contact-interfaces" data-value="1" data-total="2"',
    );
  });

  test("a contact result without the contacts that made it is refused", () => {
    expect(() => buildReport({ ...contactInput(), contactGroups: [] })).toThrow(
      /contact/,
    );
  });

  test("contacts without a contact result are refused", () => {
    const base = contactInput();
    const solved = base.result?.run;
    if (!solved) throw new Error("the contact fixture has no run");
    expect(() => buildReport({ ...base, result: result(solved) })).toThrow(
      /contact/,
    );
  });

  test("a contact figure without a contact result is refused", () => {
    const base = input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );
    expect(() => buildReport({ ...base, contactFigure })).toThrow(/contact/);
  });
});

describe("a report with ties (KOF-504)", () => {
  const ties: TieGroup[] = [
    {
      id: 1,
      name: "Tie1",
      facesA: [face(3, [1, 2])],
      facesB: [face(4, [3, 4, 5])],
      extent: "full",
      searchDistance: 0.5,
      method: "mpc",
    },
    {
      id: 2,
      name: "Tie2",
      facesA: [face(5, [6])],
      facesB: [face(6, [7])],
      extent: "region",
      searchDistance: 0.25,
      method: "merge",
    },
  ];

  test("lists each tie with its surfaces, node counts, method and extent", () => {
    const base = input(
      [{ id: 1, materialId: 1 }],
      [
        element(1, "CTETRA", 1),
        { id: 2, type: "CTETRA", nodeIds: [4, 5, 6, 7], propertyId: 1 },
      ],
      result(run("solid")),
    );
    const doc = buildReport({ ...base, tieGroups: ties });
    expect(doc.ties).toEqual([
      {
        id: 1,
        name: "Tie1",
        facesA: ["Face 3 · Body 1"],
        facesB: ["Face 4 · Body 1"],
        nodesA: 2,
        nodesB: 3,
        method: "Constraint (MPC)",
        extent: "Full surface",
      },
      {
        id: 2,
        name: "Tie2",
        facesA: ["Face 5 · Body 1"],
        facesB: ["Face 6 · Body 1"],
        nodesA: 1,
        nodesB: 1,
        method: "Node merge",
        extent: "Within 0.25 mm",
      },
    ]);
    const html = renderReport(doc);
    const boundary = html.slice(
      html.indexOf("Boundary conditions"),
      html.indexOf("Mesh and solver"),
    );
    expect(boundary).toContain('data-testid="report-tie-1"');
    expect(boundary).toContain('data-testid="report-tie-2"');
  });
});

// KOF-632: the report says what the app did — the averaging it used, the
// notes it showed beside the result, the scale the figures are drawn at —
// and what it read: the probes, the shell surface and the reaction moments.
describe("the report states what the app showed (KOF-632)", () => {
  const solid = () =>
    input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );

  test("states the averaging the plot used", () => {
    const html = (method: "element" | "mean" | "patch" | "none") =>
      renderReport(
        buildReport({
          ...solid(),
          averaging: { method, threshold: 1, acrossBodies: true },
        }),
      );
    expect(html("none")).toContain(
      'data-testid="report-averaging" data-method="none"',
    );
    expect(html("none")).toContain("unaveraged");
    expect(html("none")).not.toContain(
      "averaged from the elements around them",
    );
    expect(html("patch")).toContain("patch recovery");
    expect(html("element")).toContain("averaged from the elements around them");
  });

  test("lists the notes Results showed beside the result as warnings", () => {
    const note = "On support “Clamp”: likely a singularity. Use P99 = 150 MPa.";
    const html = renderReport(buildReport({ ...solid(), resultNotes: [note] }));
    expect(html).toContain(note);
    expect(html).not.toContain("None shown during the analysis.");
  });

  test("says the figures are drawn deformed, and at what scale", () => {
    const html = renderReport(buildReport({ ...solid(), deformFactor: 105 }));
    expect(html).toContain(
      'data-testid="report-deform-scale" data-value="105"',
    );
    expect(html).toContain("deformed ×105");
    const flat = renderReport(buildReport({ ...solid(), deformFactor: 0 }));
    expect(flat).toContain("undeformed");
  });

  test("lists each probe with its point and value", () => {
    const html = renderReport(
      buildReport({
        ...solid(),
        probes: [
          { name: "P1", at: [10, 0, 5], value: 12.5 },
          { name: "P2", at: [20, 1, 0], value: 0.25 },
        ],
        probeField: "Von Mises stress",
        probeUnit: "MPa",
      }),
    );
    expect(html).toContain('data-testid="report-probe-P1" data-value="12.5"');
    expect(html).toContain('data-testid="report-probe-P2" data-value="0.25"');
  });

  test("states the shell surface the stress is read on", () => {
    const html = renderReport(buildReport({ ...solid(), shellSurface: "top" }));
    expect(html).toContain(
      'data-testid="report-shell-surface" data-surface="top"',
    );
    expect(html).toContain("Top (+normal)");
    expect(renderReport(buildReport(solid()))).not.toContain(
      "report-shell-surface",
    );
  });

  test("states each support's reaction moment about its centroid", () => {
    const base = solid();
    const reactions = base.result?.reactions;
    if (!reactions) throw new Error("the fixture has reactions");
    const html = renderReport(
      buildReport({
        ...base,
        result: {
          ...base.result!,
          reactions: {
            ...reactions,
            supports: [
              {
                ...reactions.supports[0],
                moment: [0, 0, 2500],
                centroid: [0, 5, 0],
              },
            ],
          },
        },
      }),
    );
    expect(html).toContain(
      'data-testid="report-reaction-moment-0" data-moment="0,0,2500"',
    );
  });
});

// KOF-665: the report counts the nodes the solve has unknowns at, the
// number the Mesh panel shows, not only the mesh's corner nodes.
const solidModel = () =>
  input(
    [{ id: 1, materialId: 1 }],
    [element(1, "CTETRA", 1)],
    result(run("solid")),
  );

describe("the report counts the solve's nodes (KOF-665)", () => {
  test("a quadratic mesh's node count includes its edge nodes", () => {
    const doc = buildReport({ ...solidModel(), nodeCount: 10 });
    expect(doc.mesh.nodes).toBe(10);
  });
});

// KOF-665: the moment table prints four significant figures in powers of
// ten too, and a centroid coordinate at round-off as 0.
describe("the reaction moment table prints its numbers (KOF-665)", () => {
  test("a moment of 1e7 keeps four figures and round-off prints as 0", () => {
    const base = solidModel();
    const reactions = base.result?.reactions;
    if (!reactions) throw new Error("the fixture has reactions");
    const html = renderReport(
      buildReport({
        ...base,
        result: {
          ...base.result!,
          reactions: {
            ...reactions,
            supports: [
              {
                ...reactions.supports[0],
                moment: [0, 2.5e6, 1e7],
                centroid: [0, 50, -7.781e-18],
              },
            ],
          },
        },
      }),
    );
    const row = html.slice(
      html.indexOf('data-testid="report-reaction-moment-0"'),
    );
    const cells = row.slice(0, row.indexOf("</tr>"));
    expect(cells).toContain('<td class="n">0, 50, 0</td>');
    expect(cells).not.toContain("e-18");
    expect(texNumber(1e7, 4)).toBe("1.000×10^{7}");
  });
});

// KOF-632: a support and a load on different faces never read "Face 1"
// both; each face is named as the app names it, a contact face with its body.
describe("the report names faces as the app does (KOF-632)", () => {
  test("supports and loads name their CAD faces", () => {
    const base = input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );
    const doc = buildReport({
      ...base,
      bcGroups: [
        {
          ...base.bcGroups[0],
          faces: [
            {
              id: 1,
              label: "Face 1",
              nodeIds: [1],
              geometry: "face",
              cadFaceId: 2,
            },
          ],
        },
      ],
      loadGroups: [
        {
          ...base.loadGroups[0],
          faces: [
            {
              id: 2,
              label: "Face 1",
              nodeIds: [4],
              geometry: "face",
              cadFaceId: 7,
            },
          ],
        },
      ],
    });
    expect(doc.supports[0].faces).toEqual(["Face 2"]);
    expect(doc.loads[0].faces).toEqual(["Face 7"]);
  });

  test("a contact face says which body it is on", () => {
    const doc = buildReport({
      ...contactInput(),
      contactGroups: [
        {
          ...contactGroups[0],
          facesA: [
            {
              id: 3,
              label: "Face 1",
              nodeIds: [1, 2],
              geometry: "face",
              cadFaceId: 4,
            },
          ],
        },
        contactGroups[1],
      ],
    });
    expect(doc.contacts[0].facesA).toEqual(["Face 4 · Body 1"]);
  });
});

// KOF-627: an interface is named in the report as in the model tree: by the
// user's name, or by its two bodies until it has one. A removed interface and
// the cut between two regions of one body join nothing the user set up.
describe("the report's interfaces", () => {
  const twoBodies: Property[] = [
    { id: 1, materialId: 1 },
    { id: 2, materialId: 1 },
    { id: 3, materialId: 1, body: 2 },
  ];
  const base = () =>
    input(twoBodies, [element(1, "CTETRA", 1)], result(run("solid")));
  const iface = (id: number, bodyA: number, bodyB: number) => ({
    id,
    bodyA,
    bodyB,
    faceIds: [id],
    type: "bonded" as const,
  });

  test("lists each interface by its name, with its bodies and type", () => {
    const doc = buildReport({
      ...base(),
      interfaces: [
        { ...iface(1, 1, 2), name: "Weld seam" },
        iface(2, 1, 3),
        { ...iface(3, 1, 2), removed: true },
        iface(4, 2, 3),
      ],
    });
    expect(doc.interfaces).toEqual([
      {
        id: 1,
        name: "Weld seam",
        bodies: "Body 1 ↔ Body 2 · Region 1",
        type: "Bonded",
      },
      {
        id: 2,
        name: "Body 1 ↔ Body 2 · Region 2",
        bodies: "Body 1 ↔ Body 2 · Region 2",
        type: "Bonded",
      },
    ]);
    const html = renderReport(doc);
    const boundary = html.slice(
      html.indexOf("Boundary conditions"),
      html.indexOf("Mesh and solver"),
    );
    expect(boundary).toContain('data-testid="report-interface-1"');
    expect(boundary).toContain("Weld seam");
    expect(boundary).not.toContain('data-testid="report-interface-3"');
  });

  test("a model without interfaces has no interface table", () => {
    const html = renderReport(buildReport({ ...base(), interfaces: null }));
    expect(html).not.toContain("report-interface-");
  });
});

describe("the report's load cases (KOF-685)", () => {
  const base = () =>
    input(
      [{ id: 1, materialId: 1 }],
      [element(1, "CTETRA", 1)],
      result(run("solid")),
    );
  const [tip] = base().loadGroups;

  test("a model with one case names none", () => {
    const html = renderReport(buildReport(base()));
    expect(html).not.toContain("report-load-case");
  });

  test("each case has its loads and its largest results, the shown one named", () => {
    const html = renderReport(
      buildReport({
        ...base(),
        loadGroups: [
          { ...tip, loadCaseIds: [1, 2] },
          { ...tip, id: 2, name: "Side", loadCaseIds: [2] },
        ],
        loadCases: {
          shown: "Braking",
          rows: [
            { id: 1, name: "Dead", largest: null },
            {
              id: 2,
              name: "Braking",
              largest: { maxDisplacement: 1.5, maxVonMises: 200 },
            },
          ],
        },
      }),
    );
    expect(html).toMatch(/data-testid="report-load-case-shown">Braking</);
    expect(html).toMatch(/data-testid="report-load-case-1"[^>]*>Dead</);
    expect(html).toMatch(/data-testid="report-load-case-2"[^>]*>Braking</);
    expect(html).toMatch(/data-testid="report-load-cases-1">Dead, Braking</);
    expect(html).toMatch(/data-testid="report-load-cases-2">Braking</);
  });
});
