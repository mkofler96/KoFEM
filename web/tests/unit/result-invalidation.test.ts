// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A result stands only for the model it was computed from (KOF-615, KOF-616):
// a change the solve reads clears the static result and the optimized design,
// and a change it does not read keeps both.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { BodyPlaneBasis } from "../../src/lib/planeModel";
import type { ModelState, SliceCreator } from "../../src/store/modelStore";

const { useModelStore } = await import("../../src/store/modelStore");
const { createMaterialSlice, STRUCTURAL_STEEL } =
  await import("../../src/store/materialSlice");
const { createBoundarySlice } = await import("../../src/store/boundarySlice");
const { createContactSlice } = await import("../../src/store/contactSlice");
const { createCouplingSlice } = await import("../../src/store/couplingSlice");
const { createTieSlice } = await import("../../src/store/tieSlice");

const face = (label: string, ...nodeIds: number[]) => ({ label, nodeIds });

const model = () => useModelStore.getState();

const standing = () => ({
  static: model().result !== null,
  density: model().densityResult !== null,
});

const BOTH = { static: true, density: true };
const NEITHER = { static: false, density: false };
const STATIC_ONLY = { static: true, density: false };
const DESIGN_ONLY = { static: false, density: true };

// Two bodies of two steels (3 is unused), with one of every group, each on
// two faces, and both kinds of result.
beforeEach(() => {
  model().reset();
  useModelStore.setState({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
      { id: 5, x: 1, y: 1, z: 1 },
    ],
    elements: [
      { id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 },
      { id: 2, type: "CTETRA", nodeIds: [2, 3, 4, 5], propertyId: 2 },
    ],
    properties: [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 2 },
    ],
  });
  for (const name of ["Steel 2", "Steel 3"])
    model().createMaterial({ name, ...STRUCTURAL_STEEL, law: "linearElastic" });
  const sideA = [face("A", 1, 2), face("B", 3)];
  const sideB = [face("C", 4), face("D", 5)];
  model().createBcGroup(sideA, [0, 1, 2], [0, 0, 0]);
  model().createLoadGroup(sideB, 2, 100, "force", [0, 0, 100]);
  model().createTieGroup(sideA, sideB, "surface", 0.5, "mpc");
  model().createContactGroup(sideA, sideB);
  model().createCouplingGroup(sideA, [0, 0, 2], "kinematic", [0, 1, 2]);
  solved();
});

function solved(): void {
  useModelStore.setState({
    result: { displacements: new Float64Array(15) },
    densityResult: {
      density: new Float64Array([0.5, 0.5]),
      history: [],
      outcome: "converged" as const,
      iterations: 52,
    },
  });
}

const firstFace = (faces: { id: number }[]) => faces[0].id;

type Edits = Record<string, () => void>;

// The slices that define the model, each action with an edit it makes.
// `changes` are edits of what the solve reads, `keeps` edits of what it does
// not.
const SLICES: {
  name: string;
  create: SliceCreator<object>;
  changes: Edits;
  keeps: Edits;
}[] = [
  {
    name: "supports and loads",
    create: createBoundarySlice,
    changes: {
      createBcGroup: () => model().createBcGroup([face("E", 5)], [0], [0]),
      addFaceToBcGroup: () => model().addFaceToBcGroup(1, face("E", 5)),
      updateBcGroup: () => model().updateBcGroup(1, [0], [0.1]),
      removeFaceFromBcGroup: () =>
        model().removeFaceFromBcGroup(1, firstFace(model().bcGroups[0].faces)),
      deleteBcGroup: () => model().deleteBcGroup(1),
      clearConstraints: () => model().clearConstraints(),
      createLoadGroup: () => model().createLoadGroup([face("E", 5)], 0, 5),
      addFaceToLoadGroup: () => model().addFaceToLoadGroup(1, face("E", 1)),
      updateLoadGroup: () =>
        model().updateLoadGroup(1, "force", 500, [0, 0, 500]),
      removeFaceFromLoadGroup: () =>
        model().removeFaceFromLoadGroup(
          1,
          firstFace(model().loadGroups[0].faces),
        ),
      deleteLoadGroup: () => model().deleteLoadGroup(1),
      clearLoads: () => model().clearLoads(),
      setTemperature: () => model().setTemperature("20"),
      setAcceleration: () =>
        model().setAcceleration({
          atOrigin: [0, 0, -9810],
          gradient: Array.from({ length: 9 }, () => 0),
        }),
    },
    keeps: {
      renameBcGroup: () => model().renameBcGroup(1, "Wall"),
      renameLoadGroup: () => model().renameLoadGroup(1, "Crate"),
    },
  },
  {
    name: "ties",
    create: createTieSlice,
    changes: {
      createTieGroup: () =>
        model().createTieGroup(
          [face("E", 1)],
          [face("F", 5)],
          "surface",
          0.5,
          "mpc",
        ),
      addFaceToTieGroup: () => model().addFaceToTieGroup(1, "a", face("E", 5)),
      updateTieGroup: () => model().updateTieGroup(1, "surface", 2, "mpc"),
      removeFaceFromTieGroup: () =>
        model().removeFaceFromTieGroup(
          1,
          "a",
          firstFace(model().tieGroups[0].facesA),
        ),
      deleteTieGroup: () => model().deleteTieGroup(1),
      clearTies: () => model().clearTies(),
    },
    keeps: {
      renameTieGroup: () => model().renameTieGroup(1, "Pin to eye"),
    },
  },
  {
    name: "contacts",
    create: createContactSlice,
    changes: {
      createContactGroup: () =>
        model().createContactGroup([face("E", 1)], [face("F", 5)]),
      addFaceToContactGroup: () =>
        model().addFaceToContactGroup(1, "a", face("E", 5)),
      removeFaceFromContactGroup: () =>
        model().removeFaceFromContactGroup(
          1,
          "a",
          firstFace(model().contactGroups[0].facesA),
        ),
      deleteContactGroup: () => model().deleteContactGroup(1),
      setContactSliding: () => model().setContactSliding(1, true),
      setGeneralContact: () =>
        model().setGeneralContact({ limit: null, finiteSliding: false }),
    },
    keeps: {
      renameContactGroup: () => model().renameContactGroup(1, "Seat"),
    },
  },
  {
    name: "couplings",
    create: createCouplingSlice,
    changes: {
      createCouplingGroup: () =>
        model().createCouplingGroup(
          [face("E", 5)],
          [1, 1, 2],
          "distributing",
          [],
        ),
      addFaceToCouplingGroup: () =>
        model().addFaceToCouplingGroup(1, face("E", 5)),
      updateCouplingGroup: () =>
        model().updateCouplingGroup(1, "kinematic", [0], [0, 0, 3]),
      removeFaceFromCouplingGroup: () =>
        model().removeFaceFromCouplingGroup(
          1,
          firstFace(model().couplingGroups[0].faces),
        ),
      deleteCouplingGroup: () => model().deleteCouplingGroup(1),
      clearCouplings: () => model().clearCouplings(),
    },
    keeps: {
      renameCouplingGroup: () => model().renameCouplingGroup(1, "Bolt"),
      // For geometry without a mesh, so without results: refused here.
      prepareCouplingGroup: () =>
        expect(() =>
          model().prepareCouplingGroup("Bolt", [], [0, 0, 0], "kinematic", []),
        ).toThrow("there is a mesh"),
    },
  },
  {
    name: "materials",
    create: createMaterialSlice,
    changes: {
      updateMaterial: () => model().updateMaterial(1, { young: 70000 }),
    },
    // A material no body is made of is not in the solve.
    keeps: {
      addMaterial: () =>
        model().addMaterial({ ...model().materials[0], id: 9 }),
      createMaterial: () =>
        model().createMaterial({
          name: "Aluminium",
          ...STRUCTURAL_STEEL,
          law: "linearElastic",
        }),
      deleteMaterial: () => model().deleteMaterial(3),
    },
  },
];

describe.each(SLICES)("$name", ({ create, changes, keeps }) => {
  // A new action has no edit here until someone says which of the two it is.
  test("every action is listed as changing the model or keeping it", () => {
    const unused = () => {
      throw new Error("a slice creator only defines its actions");
    };
    const slice = create(
      unused,
      unused as unknown as () => ModelState,
      useModelStore as unknown as Parameters<typeof create>[2],
    );
    const actions = Object.entries(slice)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect([...Object.keys(changes), ...Object.keys(keeps)].sort()).toEqual(
      actions.sort(),
    );
  });

  test.each(Object.entries(changes))("%s clears both results", (_, edit) => {
    expect(standing()).toEqual(BOTH);
    edit();
    expect(standing()).toEqual(NEITHER);
  });

  if (Object.keys(keeps).length > 0)
    test.each(Object.entries(keeps))("%s keeps both results", (_, edit) => {
      edit();
      expect(standing()).toEqual(BOTH);
    });
});

describe("a material edit", () => {
  const CHANGES = [
    ["E", { young: 70000 }],
    ["ν", { poisson: 0.33 }],
  ] as const;
  test.each(CHANGES)("of %s clears both results", (_, patch) => {
    model().updateMaterial(2, patch);
    expect(standing()).toEqual(NEITHER);
  });

  // The safety factor reads the yield strength as it is now (KOF-496), and the
  // density only weighs the bodies.
  const KEEPS = [
    ["the name", { name: "S235" }],
    ["the colour", { color: "#000000" }],
    ["the density", { density: 1e-9 }],
    ["the yield strength", { yieldStrength: 355 }],
  ] as const;
  test.each(KEEPS)("of %s keeps both results", (_, patch) => {
    model().updateMaterial(2, patch);
    expect(standing()).toEqual(BOTH);
  });

  test("saved with the values it had keeps both results", () => {
    const { id, ...values } = model().materials[0];
    model().updateMaterial(id, values);
    expect(standing()).toEqual(BOTH);
  });

  test("of a material that does not exist is refused", () => {
    expect(() => model().updateMaterial(9, { young: 70000 })).toThrow(
      "material 9 does not exist",
    );
    expect(standing()).toEqual(BOTH);
  });

  test("of a material no body is made of keeps both results", () => {
    model().updateMaterial(3, { young: 70000 });
    expect(standing()).toEqual(BOTH);
  });

  // Only a large-deformation solve reads the law, and the optimization
  // refuses large deformation.
  test("of the material law counts only with large deformation", () => {
    model().updateMaterial(2, { law: "neoHookean" });
    expect(standing()).toEqual(BOTH);
    model().setLargeDeformation(true);
    solved();
    model().updateMaterial(2, { law: "linearElastic" });
    expect(standing()).toEqual(DESIGN_ONLY);
  });

  test("of α counts only with a temperature change to expand it", () => {
    model().updateMaterial(1, { expansion: 24e-6 });
    expect(standing()).toEqual(BOTH);
    model().setTemperature("20");
    solved();
    model().updateMaterial(1, { expansion: 12e-6 });
    expect(standing()).toEqual(NEITHER);
  });

  test("of the density counts only with weight and inertia", () => {
    model().updateMaterial(1, { density: 2.7e-9 });
    expect(standing()).toEqual(BOTH);
    model().setAcceleration({
      atOrigin: [0, 0, -9810],
      gradient: Array.from({ length: 9 }, () => 0),
    });
    solved();
    model().updateMaterial(1, { density: 7.85e-9 });
    expect(standing()).toEqual(NEITHER);
  });
});

describe("a body", () => {
  test("given another material clears both results", () => {
    model().assignBodyMaterial(1, 3);
    expect(standing()).toEqual(NEITHER);
  });

  test("given the material it has keeps both results", () => {
    model().assignBodyMaterial(1, 1);
    expect(standing()).toEqual(BOTH);
  });

  // The mesh then needs a new mesh before a solve (meshStaleMessage), but
  // the result on screen is of the assembly with the body.
  test("suppressed or restored clears both results", () => {
    model().setBodySuppressed(1, true);
    expect(standing()).toEqual(NEITHER);
    solved();
    model().setBodySuppressed(1, false);
    expect(standing()).toEqual(NEITHER);
  });

  test("left as it is keeps both results", () => {
    model().setBodySuppressed(1, false);
    expect(standing()).toEqual(BOTH);
  });

  test("parted from another by removing their interface clears both results", () => {
    useModelStore.setState({
      interfaces: [{ id: 1, bodyA: 1, bodyB: 2, faceIds: [7], type: "bonded" }],
    });
    model().removeInterface(1);
    expect(standing()).toEqual(NEITHER);
  });
});

// What the solve reads off a body besides its material.
describe("a body setting", () => {
  const basis: BodyPlaneBasis = {
    basis: { kind: "face", face: 1 },
    frame: {
      origin: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 1, 0],
      normal: [0, 0, 1],
    },
    depth: 4,
  };

  test("another element type clears both results", () => {
    model().setBodyDiscretization(1, "shell");
    expect(standing()).toEqual(NEITHER);
  });

  test("the element type it has keeps both results", () => {
    model().setBodyDiscretization(1, "shell");
    solved();
    model().setBodyDiscretization(1, "shell");
    expect(standing()).toEqual(BOTH);
  });

  test("a 2D body's plane and thickness clear both results", () => {
    model().setBodyDiscretization(1, "planeStress");
    solved();
    model().setBodyPlaneBasis(1, basis);
    expect(standing()).toEqual(NEITHER);
    solved();
    model().setBodyPlaneThickness(1, "8");
    expect(standing()).toEqual(NEITHER);
    solved();
    model().setBodyPlaneThickness(1, "8");
    expect(standing()).toEqual(BOTH);
  });

  test("what the optimization may do with it clears only the design", () => {
    model().setRegionOptimizationRole(1, "solid");
    expect(standing()).toEqual(STATIC_ONLY);
    solved();
    model().setRegionOptimizationRole(1, "solid");
    expect(standing()).toEqual(BOTH);
  });
});

// The static solve's settings that change its answer; the optimization reads
// none of them. The preconditioner changes only how the answer is found.
describe("solve settings", () => {
  test("another element order clears only the static result", () => {
    model().setElementOrder(2);
    expect(standing()).toEqual(DESIGN_ONLY);
  });

  test("the element order it has keeps both results", () => {
    model().setElementOrder(model().elementOrder);
    expect(standing()).toEqual(BOTH);
  });

  test("large deformation switched on or off clears only the static result", () => {
    model().setLargeDeformation(true);
    expect(standing()).toEqual(DESIGN_ONLY);
    solved();
    model().setLargeDeformation(false);
    expect(standing()).toEqual(DESIGN_ONLY);
  });

  test("the load increments count only with large deformation", () => {
    model().setLoadIncrements(model().loadIncrements + 1);
    expect(standing()).toEqual(BOTH);
    model().setLargeDeformation(true);
    solved();
    model().setLoadIncrements(model().loadIncrements + 1);
    expect(standing()).toEqual(DESIGN_ONLY);
  });

  test("another preconditioner keeps both results", () => {
    model().setSolverMethod(
      model().solverMethod === "amg" ? "gauss-seidel" : "amg",
    );
    expect(standing()).toEqual(BOTH);
  });
});

// The optimization's own settings: the static solve does not read them.
describe("optimization settings", () => {
  const EDITS: Edits = {
    setTopOptMethod: () => model().setTopOptMethod("level_set"),
    setTopOptObjective: () => model().setTopOptObjective("min_volume"),
    setTopOptSetting: () => model().setTopOptSetting("volumeFraction", "0.3"),
    setStressConstraint: () => model().setStressConstraint(true),
    setStressAggregation: () => model().setStressAggregation("ks"),
  };
  test.each(Object.entries(EDITS))("%s clears only the design", (_, edit) => {
    edit();
    expect(standing()).toEqual(STATIC_ONLY);
  });
});

// An opened level of a refinement study is its solve's result on its mesh: a
// change of the model takes its result, so the level is no longer open, and
// the centre goes back to the study's chart.
test("a change of the model closes an opened refinement level", () => {
  useModelStore.setState({ refinementLevelShown: 1 });
  model().updateLoadGroup(1, "force", 500, [0, 0, 500]);
  expect(model().refinementLevelShown).toBeNull();
});

// A solve or an optimization works on the model it was started with: what
// would clear its finished result makes the run outdated, and the worker is
// taken off it (workers/cancelRun).
describe("a run whose model changes under it", () => {
  type Run = NonNullable<ModelState["activeRun"]>["kind"];

  const outdated = (kind: Run, edit: () => void): boolean => {
    const run = model().beginRun(kind);
    if (run === null) throw new Error(`the ${kind} run did not start`);
    edit();
    const marked = model().activeRun?.outdated === true;
    model().endRun(run);
    return marked;
  };
  const changeLoad = () =>
    model().updateLoadGroup(1, "force", 500, [0, 0, 500]);

  test("a changed load outdates a solve and an optimization", () => {
    expect(outdated("solve", changeLoad)).toBe(true);
    expect(outdated("optimize", changeLoad)).toBe(true);
  });

  test("a new name outdates nothing", () => {
    expect(outdated("solve", () => model().renameLoadGroup(1, "Crate"))).toBe(
      false,
    );
  });

  test("a solve setting outdates only a solve", () => {
    expect(outdated("solve", () => model().setElementOrder(2))).toBe(true);
    expect(outdated("optimize", () => model().setElementOrder(1))).toBe(false);
  });

  test("an optimization setting outdates only an optimization", () => {
    const change = () => model().setTopOptSetting("volumeFraction", "0.3");
    expect(outdated("solve", change)).toBe(false);
    expect(outdated("optimize", change)).toBe(true);
    expect(
      outdated("optimize", () => model().setRegionOptimizationRole(1, "solid")),
    ).toBe(true);
  });

  // A mesh puts the groups on its new nodes when it ends, and a refinement
  // study meshes its own levels and checks its fingerprint itself.
  test("a mesh and a refinement study go on", () => {
    expect(outdated("mesh", changeLoad)).toBe(false);
    expect(outdated("study", changeLoad)).toBe(false);
  });
});
