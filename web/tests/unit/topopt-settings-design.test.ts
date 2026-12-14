// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: what the optimization's settings do to a finished design. A look
// at another setting sets the design aside and setting it back brings it
// back; a change of the model drops it (KOF-616). Switching to minimum
// compliance takes the stress limit off, and switching to minimum volume
// starts its limit at twice the full part's compliance.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { DEFAULT_TOPOPT_SETTINGS, autoLengthOf, startingComplianceLimit } =
  await import("../../src/store/topOptSlice");
const { parseTopOptSettings, sameTopOptSettings } =
  await import("../../src/lib/topOptSettings");

const model = () => useModelStore.getState();

function finished(fullCompliance?: number) {
  const { settings } = parseTopOptSettings(model().topOpt);
  if (settings === null) throw new Error("the default settings parse");
  return {
    density: new Float64Array([0.5, 0.5]),
    history: [],
    converged: true,
    iterations: 52,
    run: settings,
    lengthScale: 21.4,
    ...(fullCompliance === undefined ? {} : { fullCompliance }),
  };
}

beforeEach(() => {
  model().reset();
  useModelStore.setState({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
    ],
    elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
    properties: [{ id: 1, materialId: 1 }],
  });
  model().createLoadGroup(
    [{ label: "A", nodeIds: [1] }],
    2,
    100,
    "force",
    [0, 0, 100],
  );
});

describe("a finished design and the settings it ran with", () => {
  test("a look at the level set and back to SIMP keeps it", () => {
    const design = finished();
    model().setDensityResult(design);
    model().setTopOptMethod("level_set");
    expect(model().densityResult).toBeNull();
    model().setTopOptMethod("simp");
    expect(model().densityResult).toBe(design);
  });

  test("a value typed and typed back keeps it, written either way", () => {
    const design = finished();
    model().setDensityResult(design);
    model().setTopOptSetting("volumeFraction", "0.3");
    expect(model().densityResult).toBeNull();
    model().setTopOptSetting("volumeFraction", "0.50");
    expect(model().densityResult).toBe(design);
  });

  test("other settings leave it aside", () => {
    model().setDensityResult(finished());
    model().setTopOptSetting("volumeFraction", "0.3");
    expect(model().densityResult).toBeNull();
    expect(model().parkedDesign).not.toBeNull();
  });

  test("a change of the model drops it for good", () => {
    model().setDensityResult(finished());
    model().setTopOptMethod("level_set");
    model().updateLoadGroup(1, "force", 500, [0, 0, 500]);
    model().setTopOptMethod("simp");
    expect(model().densityResult).toBeNull();
    expect(model().parkedDesign).toBeNull();
  });

  test("a new run replaces the one set aside", () => {
    model().setDensityResult(finished());
    model().setTopOptSetting("volumeFraction", "0.3");
    const next = finished();
    model().setDensityResult(next);
    model().setTopOptSetting("volumeFraction", "0.5");
    expect(model().densityResult).toBeNull();
    model().setTopOptSetting("volumeFraction", "0.3");
    expect(model().densityResult).toBe(next);
  });
});

// A run started with other settings works on those: setting the fields back
// to a parked design's restores that design, and the run, whose answer would
// now replace it under settings it was not made with, is outdated.
test("a run going under other settings is outdated when a parked design comes back", () => {
  const design = finished();
  model().setDensityResult(design);
  model().setTopOptSetting("volumeFraction", "0.3");
  const run = model().beginRun("optimize");
  if (run === null) throw new Error("the run did not start");
  model().setTopOptSetting("volumeFraction", "0.5");
  expect(model().densityResult).toBe(design);
  expect(model().activeRun?.outdated).toBe(true);
  model().endRun(run);
});

describe("switching the objective", () => {
  test("back to minimum compliance takes the stress limit off", () => {
    model().setTopOptObjective("min_volume");
    model().setStressConstraint(true);
    model().setTopOptObjective("min_compliance");
    expect(model().topOpt.stressConstraint).toBe(false);
  });

  test("to minimum volume starts at twice the full part's compliance", () => {
    model().setDensityResult(finished(13333));
    model().setTopOptObjective("min_volume");
    expect(model().topOpt.complianceLimit).toBe("27000");
  });

  test("to minimum volume keeps a limit the user typed", () => {
    model().setDensityResult(finished(13333));
    model().setTopOptSetting("complianceLimit", "5e4");
    model().setTopOptObjective("min_volume");
    expect(model().topOpt.complianceLimit).toBe("5e4");
  });

  test("to minimum volume without a run leaves the limit to the user, without an error on the empty field's text", () => {
    model().setTopOptObjective("min_volume");
    expect(model().topOpt.complianceLimit).toBe("");
    const { errors } = parseTopOptSettings(model().topOpt);
    expect(errors.complianceLimit).toBe("Enter compliance limit > 0");
  });
});

describe("the filter radius of a new optimization", () => {
  test("is left to the mesh", () => {
    expect(DEFAULT_TOPOPT_SETTINGS.filterRadius).toBe("");
    expect(parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS).settings).toMatchObject(
      { filterRadius: "auto" },
    );
  });
});

describe("startingComplianceLimit", () => {
  test("is twice the full part, to two significant digits", () => {
    expect(startingComplianceLimit(13333)).toBe("27000");
    expect(startingComplianceLimit(0.012345)).toBe("0.025");
  });

  test("refuses a full part without compliance", () => {
    expect(() => startingComplianceLimit(0)).toThrow("must be > 0");
  });
});

// Settings compare by their fields, not by how their object was built: a run
// read back from a saved analysis lists its keys in another order (review of
// #801).
describe("sameTopOptSettings", () => {
  const { settings } = parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS);
  if (settings === null) throw new Error("the default settings parse");

  test("the same fields in another order are the same settings", () => {
    const reordered = Object.fromEntries(
      Object.entries(settings).reverse(),
    ) as typeof settings;
    expect(sameTopOptSettings(settings, reordered)).toBe(true);
  });

  test("a field left undefined is a field left out", () => {
    expect(
      sameTopOptSettings(settings, { ...settings, stress: undefined }),
    ).toBe(true);
  });

  test("another value is other settings", () => {
    expect(
      sameTopOptSettings(settings, {
        ...settings,
        constraints: { volumeFraction: 0.3 },
      }),
    ).toBe(false);
    expect(sameTopOptSettings(settings, { ...settings, filterRadius: 2 })).toBe(
      false,
    );
  });
});

// The radius field's placeholder names a length only when it is the one auto
// gives: a run that left the field empty, with the method now chosen (review
// of #801).
describe("autoLengthOf", () => {
  const run = (filterRadius: "auto" | number, method: "simp" | "level_set") => {
    const { settings } = parseTopOptSettings({
      ...DEFAULT_TOPOPT_SETTINGS,
      method,
      filterRadius: filterRadius === "auto" ? "" : String(filterRadius),
    });
    if (settings === null) throw new Error("the settings parse");
    return { ...finished(), run: settings, lengthScale: 21.4 };
  };

  test("a run sized by the mesh with this method gives its length", () => {
    expect(autoLengthOf(run("auto", "simp"), "simp")).toBe(21.4);
  });

  test("a typed radius is not what auto would use", () => {
    expect(autoLengthOf(run(5, "simp"), "simp")).toBeUndefined();
  });

  test("the other method's auto length is not this method's", () => {
    expect(autoLengthOf(run("auto", "simp"), "level_set")).toBeUndefined();
  });

  test("no design, no length", () => {
    expect(autoLengthOf(null, "simp")).toBeUndefined();
  });
});
