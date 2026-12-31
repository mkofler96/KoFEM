// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Unit test for the mesh refinement study's arithmetic (src/lib/refinementStudy.ts,
// KOF-401): the element sizes of each level, the size the next level would
// reach, and whether the levels' results have converged.

import { describe, expect, test } from "bun:test";
import type { GeneralContactSetting } from "../../src/lib/contact";
import {
  assessConvergence,
  checkLevelDisplacement,
  checkLevelMaterials,
  DEFAULT_REFINEMENT_INPUT,
  DEFAULT_REFINEMENT_SETTINGS,
  levelSizes,
  nextLevelNodes,
  parseRefinementSettings,
  sizeLabel,
  solverNodes,
  STUDY_NODE_BUDGET,
  studyFingerprint,
  verdictLine,
  type Extrapolator,
  type StudyLevel,
} from "../../src/lib/refinementStudy";

const settings = DEFAULT_REFINEMENT_SETTINGS;
const { ratio } = settings;
const assess = (levels: StudyLevel[], extrapolate: Extrapolator) =>
  assessConvergence(levels, settings.tolerance, extrapolate);
const base = { max: 8, min: 0.8, regions: { 2: 4 }, faces: {} };

function level(
  k: number,
  maxDisplacement: number,
  maxVonMises: number | null,
  meanEdgeLength = 6 / ratio ** k,
): StudyLevel {
  return {
    sizes: levelSizes(base, k, ratio),
    meanEdgeLength,
    nodes: Math.round(1000 * ratio ** (3 * k)),
    elements: Math.round(5000 * ratio ** (3 * k)),
    maxDisplacement,
    maxVonMises,
  };
}

describe("levelSizes", () => {
  test("level 0 is the base mesh", () => {
    expect(levelSizes(base, 0, ratio)).toEqual(base);
  });

  test("each level divides every size by the refinement ratio", () => {
    const fine = levelSizes(base, 2, ratio);
    expect(fine.max).toBeCloseTo(8 / ratio ** 2, 12);
    expect(fine.min).toBeCloseTo(0.8 / ratio ** 2, 12);
    expect(fine.regions[2]).toBeCloseTo(4 / ratio ** 2, 12);
  });

  test("the ratio halves the element size in two levels", () => {
    expect(ratio ** 2).toBeCloseTo(2, 12);
  });

  test("a ratio of 2 halves every size at each level", () => {
    const fine = levelSizes(base, 2, 2);
    expect(fine.max).toBeCloseTo(2, 12);
    expect(fine.min).toBeCloseTo(0.2, 12);
    expect(fine.regions[2]).toBeCloseTo(1, 12);
  });

  // KOF-630: a level opened from a study said "made with max
  // 9.999999999999998 mm"; 20 / √2² is not 10 in floating point.
  test("a finer level meshes at the sizes the study lists, not float noise", () => {
    const coarse = { max: 20, min: 2, regions: { 2: 7 }, faces: { 5: 3 } };
    const fine = levelSizes(coarse, 2, Math.SQRT2);
    expect(fine.max).toBe(10);
    expect(fine.min).toBe(1);
    expect(fine.regions[2]).toBe(3.5);
    expect(fine.faces[5]).toBe(1.5);
    expect(levelSizes(coarse, 1, Math.SQRT2).max).toBe(14.1);
    expect(sizeLabel(levelSizes(coarse, 1, Math.SQRT2).max)).toBe("14.1");
  });

  test("level 0 keeps the sizes as typed, every digit", () => {
    const typed = { max: 2.714, min: 0.2714, regions: {}, faces: {} };
    expect(levelSizes(typed, 0, ratio)).toEqual(typed);
  });

  test("a ratio of 1 or less is refused: the levels would not refine", () => {
    expect(() => levelSizes(base, 1, 1)).toThrow(/ratio/);
  });

  test("a negative level is refused", () => {
    expect(() => levelSizes(base, -1, ratio)).toThrow(/level/);
  });
});

// KOF-630: a study estimated 245K nodes for its next level, Netgen made 309K,
// and the study solved it although its limit is 250K. The limit is checked on
// the estimate before a level is meshed and on the mesh before it is solved.
describe("solverNodes", () => {
  test("a linear mesh solves on its vertices", () => {
    expect(solverNodes(250_000, 1)).toBe(250_000);
    expect(solverNodes(250_000, 1) > STUDY_NODE_BUDGET).toBe(false);
    expect(solverNodes(250_001, 1) > STUDY_NODE_BUDGET).toBe(true);
  });

  test("a quadratic mesh adds about seven edge nodes per vertex", () => {
    expect(solverNodes(31_250, 2)).toBe(STUDY_NODE_BUDGET);
    expect(solverNodes(31_251, 2) > STUDY_NODE_BUDGET).toBe(true);
  });
});

describe("nextLevelNodes", () => {
  test("a solid mesh grows with the cube of the ratio", () => {
    expect(nextLevelNodes(1000, 3, ratio)).toBeCloseTo(1000 * ratio ** 3, 6);
  });

  test("a shell mesh grows with the square of the ratio", () => {
    expect(nextLevelNodes(1000, 2, ratio)).toBeCloseTo(2000, 6);
  });
});

// The order and the extrapolated value come from the Rust fit
// (extrapolateToZeroSize) on each level's measured mean edge length; here a
// recording stand-in takes its place, so the test pins the wiring: which
// sizes and values reach the fit, and what the verdict makes of its answer.
// web/tests/integration/refinement-extrapolation.test.mjs runs the real one.
function recordingFit(fit: { limit: number; order: number }) {
  const calls: { sizes: number[]; values: number[] }[] = [];
  const extrapolate: Extrapolator = (sizes, values) => {
    calls.push({ sizes: Array.from(sizes), values: Array.from(values) });
    return { kind: "fit", ...fit };
  };
  return { calls, extrapolate };
}

const refusing: Extrapolator = () => ({
  kind: "refused",
  reason:
    "the results do not change monotonically as the mesh is refined, so they are not in the asymptotic range",
});

describe("assessConvergence", () => {
  const unused: Extrapolator = () => {
    throw new Error("two levels are not extrapolated");
  };

  test("needs at least two levels", () => {
    expect(() => assess([level(0, 1, 1)], unused)).toThrow(/two levels/);
  });

  test("lists each level's change from the level before", () => {
    const { extrapolate } = recordingFit({ limit: 1.2, order: 2 });
    const assessment = assess(
      [level(0, 1.0, 100), level(1, 1.1, 110), level(2, 1.15, 112)],
      extrapolate,
    );
    expect(assessment.displacementChanges[0]).toBeNull();
    expect(assessment.displacementChanges[1]).toBeCloseTo(0.1, 12);
    expect(assessment.displacementChanges[2]).toBeCloseTo(0.05 / 1.1, 12);
    expect(assessment.stressChanges[0]).toBeNull();
    expect(assessment.stressChanges[1]).toBeCloseTo(0.1, 12);
    expect(assessment.stressChanges[2]).toBeCloseTo(2 / 110, 12);
  });

  // KOF-564: Netgen does not produce h0/ratio^k. The fit must get the mean
  // edge lengths the meshes have, not the sizes the study asked for.
  test("the fit gets each level's measured mean edge length, not h0/ratio^k", () => {
    const measured = [6.1, 4.9, 3.2];
    const disp = [1.5, 1.75, 1.875];
    const { calls, extrapolate } = recordingFit({ limit: 2.01, order: 1.7 });
    const assessment = assess(
      measured.map((h, k) => level(k, disp[k], 50, h)),
      extrapolate,
    );
    expect(calls).toEqual([{ sizes: measured, values: disp }]);
    expect(assessment.method).toBe("extrapolation");
    expect(assessment.observedOrder).toBe(1.7);
    expect(assessment.extrapolated).toBe(2.01);
    expect(assessment.estimatedError).toBeCloseTo((2.01 - 1.875) / 2.01, 12);
  });

  test("converged when the extrapolated error is under the tolerance", () => {
    const { extrapolate } = recordingFit({ limit: 2.0, order: 2 });
    const assessment = assess(
      [level(0, 1.95, 50), level(1, 1.975, 50), level(2, 1.99, 50)],
      extrapolate,
    );
    expect(assessment.estimatedError).toBeLessThan(settings.tolerance);
    expect(assessment.converged).toBe(true);
  });

  test("not converged when the extrapolated error is over the tolerance", () => {
    const { extrapolate } = recordingFit({ limit: 2.0, order: 2 });
    const assessment = assess(
      [level(0, 1.0, 50), level(1, 1.5, 50), level(2, 1.75, 50)],
      extrapolate,
    );
    expect(assessment.estimatedError).toBeGreaterThan(settings.tolerance);
    expect(assessment.converged).toBe(false);
  });

  // Small changes that grow are not convergence, however small the last
  // change: the fit refuses them, and so does the verdict.
  test("levels the fit refuses are not in the asymptotic range, never converged", () => {
    const assessment = assess(
      [level(0, 1.0, 50), level(1, 1.005, 50), level(2, 1.0151, 50)],
      refusing,
    );
    expect(assessment.method).toBe("not-asymptotic");
    expect(assessment.observedOrder).toBeNull();
    expect(assessment.extrapolated).toBeNull();
    expect(assessment.estimatedError).toBeNull();
    expect(assessment.refusal).toMatch(/monotonically/);
    expect(assessment.converged).toBe(false);
  });

  // Only the fit's refusal is a verdict: a broken fit (an unloaded module,
  // bad input) is an error the study shows, not "not converged".
  test("an error from the fit is thrown, not turned into a verdict", () => {
    const broken: Extrapolator = () => {
      throw new Error("the Rust module is not loaded");
    };
    expect(() =>
      assess(
        [level(0, 1.0, 50), level(1, 1.005, 50), level(2, 1.0151, 50)],
        broken,
      ),
    ).toThrow(/not loaded/);
  });

  test("two levels judge on their change", () => {
    const assessment = assess([level(0, 1.0, 50), level(1, 1.1, 50)], unused);
    expect(assessment.method).toBe("last-change");
    expect(assessment.estimatedError).toBeCloseTo(0.1, 12);
    expect(assessment.converged).toBe(false);
  });

  test("a zero displacement on the finest level is refused", () => {
    expect(() => assess([level(0, 1.0, 50), level(1, 0, 50)], unused)).toThrow(
      /zero/,
    );
  });

  test("a level without a measured element size is refused", () => {
    const { extrapolate } = recordingFit({ limit: 2, order: 2 });
    expect(() =>
      assess(
        [level(0, 1.0, 50), level(1, 1.5, 50, 0), level(2, 1.75, 50)],
        extrapolate,
      ),
    ).toThrow(/mean edge length/);
  });

  // σ ~ h^-0.4 at a re-entrant corner: the peak grows at every refinement.
  test("a peak stress that keeps rising is flagged as a likely singularity", () => {
    const sigma = (k: number) => 100 * (1 / ratio ** k) ** -0.4;
    const { extrapolate } = recordingFit({ limit: 1.2, order: 2 });
    const assessment = assess(
      [
        level(0, 1.0, sigma(0)),
        level(1, 1.1, sigma(1)),
        level(2, 1.15, sigma(2)),
      ],
      extrapolate,
    );
    expect(assessment.stressRising).toBe(true);
  });

  test("a peak stress that settles is not flagged", () => {
    const { extrapolate } = recordingFit({ limit: 1.2, order: 2 });
    const assessment = assess(
      [level(0, 1.0, 100), level(1, 1.1, 104), level(2, 1.15, 105)],
      extrapolate,
    );
    expect(assessment.stressRising).toBe(false);
  });

  test("no stress on a level means no stress verdict", () => {
    const assessment = assess(
      [level(0, 1.0, null), level(1, 1.0, null)],
      unused,
    );
    expect(assessment.stressChanges).toEqual([null, null]);
    expect(assessment.stressRising).toBe(false);
  });
});

describe("verdictLine", () => {
  test("an extrapolation under the target is converged", () => {
    const { extrapolate } = recordingFit({ limit: 2.0, order: 2 });
    const line = verdictLine(
      assess(
        [level(0, 1.95, 50), level(1, 1.975, 50), level(2, 1.99, 50)],
        extrapolate,
      ),
      settings.tolerance,
    );
    expect(line).toEqual({
      converged: true,
      text: "Converged: max |u| within 0.5 %",
    });
  });

  test("levels outside the asymptotic range say so", () => {
    const line = verdictLine(
      assess(
        [level(0, 1.0, 50), level(1, 1.005, 50), level(2, 1.0151, 50)],
        refusing,
      ),
      settings.tolerance,
    );
    expect(line).toEqual({
      converged: false,
      text: "Not converged: no error estimate yet",
    });
  });
});

// What the study holds fixed across its levels: the materials, the bodies'
// assignments and the supports and loads, but not the mesh they sit on.
describe("studyFingerprint", () => {
  const model = {
    materials: [{ id: 1, name: "Steel", young: 210000, poisson: 0.3 }],
    properties: [{ id: 1, materialId: 1, discretization: "solid" }],
    bcGroups: [
      {
        id: 1,
        dofs: [0, 1, 2],
        values: [0, 0, 0],
        faces: [{ cadFaceId: 3, nodeIds: [1, 2] }],
      },
    ],
    loadGroups: [
      {
        id: 2,
        dof: 1,
        totalForce: -1000,
        faces: [{ cadFaceId: 7, nodeIds: [9] }],
      },
    ],
    activeLoadCaseId: null as number | null,
    tieGroups: [],
    contactGroups: [],
    couplingGroups: [
      {
        id: 1,
        name: "Coupling1",
        kind: "kinematic",
        dofs: [0, 1, 2],
        refNodeId: 500,
        point: [1, 2, 3],
        faces: [{ cadFaceId: 4, nodeIds: [5, 6] }],
      },
    ],
    temperature: null as { formula: string } | null,
    generalContact: null as GeneralContactSetting | null,
    largeDeformation: false,
    loadIncrements: 10,
    elementOrder: 1,
    solverMethod: "amg",
  };

  // What the solve reads besides the groups (lib/solve/payload).
  test("general contact switched on or set otherwise changes it", () => {
    const general = {
      ...model,
      generalContact: { limit: null, finiteSliding: false },
    };
    expect(studyFingerprint(general)).not.toBe(studyFingerprint(model));
    const limited = {
      ...model,
      generalContact: { limit: 2, finiteSliding: false },
    };
    expect(studyFingerprint(limited)).not.toBe(studyFingerprint(general));
  });

  test("large deformation and, with it, its load increments change it", () => {
    const large = { ...model, largeDeformation: true };
    expect(studyFingerprint(large)).not.toBe(studyFingerprint(model));
    const finer = { ...large, loadIncrements: 20 };
    expect(studyFingerprint(finer)).not.toBe(studyFingerprint(large));
  });

  test("load increments without large deformation keep it", () => {
    const unread = { ...model, loadIncrements: 20 };
    expect(studyFingerprint(unread)).toBe(studyFingerprint(model));
  });

  // The levels solve the shown load case (KOF-685), and opening one puts the
  // loads of every case back.
  test("another shown load case, or a load edited in another, changes it", () => {
    const [load] = model.loadGroups;
    const cases = {
      ...model,
      activeLoadCaseId: 1,
      loadGroups: [
        { ...load, loadCaseIds: [1] },
        { ...load, id: 3, loadCaseIds: [2] },
      ],
    };
    expect(studyFingerprint({ ...cases, activeLoadCaseId: 2 })).not.toBe(
      studyFingerprint(cases),
    );
    const edited = structuredClone(cases);
    edited.loadGroups[1].totalForce = -7;
    expect(studyFingerprint(edited)).not.toBe(studyFingerprint(cases));
  });

  test("a temperature change applied, edited or removed changes it", () => {
    const heated = { ...model, temperature: { formula: "20" } };
    expect(studyFingerprint(heated)).not.toBe(studyFingerprint(model));
    const edited = { ...model, temperature: { formula: "0.1 * x" } };
    expect(studyFingerprint(edited)).not.toBe(studyFingerprint(heated));
  });

  // A re-mesh re-creates a coupling's reference point as a node of the new
  // mesh (KOF-422): a new node id, the same coupling.
  test("a re-mesh, which gives a coupling a new reference node, keeps it", () => {
    const remeshed = structuredClone(model);
    remeshed.couplingGroups[0].refNodeId = 9001;
    remeshed.couplingGroups[0].faces[0].nodeIds = [70, 71, 72];
    expect(studyFingerprint(remeshed)).toBe(studyFingerprint(model));
  });

  test("a different coupling changes it", () => {
    const edited = structuredClone(model);
    edited.couplingGroups[0].kind = "distributing";
    expect(studyFingerprint(edited)).not.toBe(studyFingerprint(model));
  });

  test("a re-mesh, which moves the groups onto new nodes, keeps it", () => {
    const remeshed = structuredClone(model);
    remeshed.bcGroups[0].faces[0].nodeIds = [11, 12, 13];
    remeshed.loadGroups[0].faces[0].nodeIds = [19, 20];
    expect(studyFingerprint(remeshed)).toBe(studyFingerprint(model));
  });

  test("a different material changes it", () => {
    const edited = structuredClone(model);
    edited.materials[0].young = 70000;
    expect(studyFingerprint(edited)).not.toBe(studyFingerprint(model));
  });

  test("a different load changes it", () => {
    const edited = structuredClone(model);
    edited.loadGroups[0].totalForce = -2000;
    expect(studyFingerprint(edited)).not.toBe(studyFingerprint(model));
  });

  test("a different element order changes it", () => {
    expect(studyFingerprint({ ...model, elementOrder: 2 })).not.toBe(
      studyFingerprint(model),
    );
  });

  // A shell mesh adds the PSHELL sections it derived; the CAD bodies are what
  // the user set.
  test("sections a mesh derived do not change it", () => {
    const meshed = structuredClone(model);
    meshed.properties.push({
      id: 101,
      materialId: 1,
      discretization: "shell",
      sourceBodyId: 1,
    });
    expect(studyFingerprint(meshed)).toBe(studyFingerprint(model));
  });
});

describe("checkLevelDisplacement", () => {
  test("a level that moves passes", () => {
    expect(() => checkLevelDisplacement(1.2, 8)).not.toThrow();
  });

  test("a level that moves nothing is refused with its size", () => {
    expect(() => checkLevelDisplacement(0, 8)).toThrow(/8 mm.*moved nothing/);
  });
});

// KOF-413: a finer level's mesh can add a body, which is only offered a
// material. The study must stop before solving that level, not solve it with
// a material nobody chose.
describe("checkLevelMaterials", () => {
  test("a level whose bodies all have chosen materials passes", () => {
    expect(() =>
      checkLevelMaterials([{ id: 1, materialId: 1 }], 8),
    ).not.toThrow();
  });

  test("a level whose mesh added a body is refused with its size and the body", () => {
    expect(() =>
      checkLevelMaterials(
        [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 1, materialUnconfirmed: true },
        ],
        8,
      ),
    ).toThrow(/8 mm.*body 2/);
  });
});

// The study's settings (KOF-424): how many levels, how much finer each is,
// and the error the verdict accepts.
describe("refinement settings", () => {
  test("the defaults are three levels, each √2 finer, judged at 2 %", () => {
    expect(DEFAULT_REFINEMENT_SETTINGS).toEqual({
      levels: 3,
      ratio: Math.SQRT2,
      tolerance: 0.02,
    });
    expect(parseRefinementSettings(DEFAULT_REFINEMENT_INPUT)).toEqual({
      settings: DEFAULT_REFINEMENT_SETTINGS,
      errors: {},
    });
  });

  test("typed values parse, the target as a percentage", () => {
    expect(
      parseRefinementSettings({ levels: "5", ratio: "2", tolerance: "0.5" }),
    ).toEqual({
      settings: { levels: 5, ratio: 2, tolerance: 0.005 },
      errors: {},
    });
  });

  test.each([["1"], ["7"], ["2.5"], [""], ["three"]])(
    "%p levels is refused",
    (levels) => {
      const parsed = parseRefinementSettings({
        ...DEFAULT_REFINEMENT_INPUT,
        levels,
      });
      expect(parsed.settings).toBeNull();
      expect(parsed.errors.levels).toMatch(/2 to 6/);
    },
  );

  test.each([["1"], ["0.8"], ["2.5"], ["x"]])(
    "ratio %p is refused",
    (ratio) => {
      const parsed = parseRefinementSettings({
        ...DEFAULT_REFINEMENT_INPUT,
        ratio,
      });
      expect(parsed.settings).toBeNull();
      expect(parsed.errors.ratio).toMatch(/1 and 2/);
    },
  );

  test.each([["0"], ["0.05"], ["25"], ["-1"], ["%"]])(
    "target %p is refused",
    (tolerance) => {
      const parsed = parseRefinementSettings({
        ...DEFAULT_REFINEMENT_INPUT,
        tolerance,
      });
      expect(parsed.settings).toBeNull();
      expect(parsed.errors.tolerance).toMatch(/0.1 to 20/);
    },
  );

  test("the verdict is judged against the study's target", () => {
    const levels = [level(0, 1.0, 50), level(1, 1.01, 50)];
    const never: Extrapolator = () => {
      throw new Error("two levels are not extrapolated");
    };
    expect(assessConvergence(levels, 0.02, never).converged).toBe(true);
    expect(assessConvergence(levels, 0.005, never).converged).toBe(false);
  });
});
