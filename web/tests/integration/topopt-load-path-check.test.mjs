// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-671: a design from a file that does not record the load-path check is
// checked again, on a run built from the file's model and settings. It must
// come out as its own run reported it: broken or sound, and with the length
// scale the warning names. The design goes through the analysis file's number
// format on the way, as a saved one does. Solved through the functions the
// solver worker calls.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  checkLoadPath,
  optimizePlaneInRust,
  optimizeShellInRust,
  optimizeSolidInRust,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import { buildShellEngineInputs } from "../../src/lib/solve/shell.ts";
import { keepSolidAtVertices } from "../../src/lib/solve/keepSolid.ts";
import { DEFAULT_TOPOPT_SETTINGS } from "../../src/store/topOptSlice.ts";
import { parseTopOptSettings } from "../../src/lib/topOptSettings.ts";
import { beam, plate, shellPlate } from "../support/topopt-models.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const ignore = () => undefined;

function settingsOf(changes) {
  const { settings, errors } = parseTopOptSettings({
    ...DEFAULT_TOPOPT_SETTINGS,
    ...changes,
  });
  if (settings === null) throw new Error(JSON.stringify(errors));
  return settings;
}

const reread = (density) => Float64Array.from(density, (v) => Number(`${v}`));

const reported = ({ loadPathBroken, lengthScale }) => ({
  loadPathBroken,
  lengthScale,
});

describe("a saved design checked again", () => {
  // The radii are those of crates/kofem-fem/tests/topology_load_path.rs: two
  // mean elements hold the coarse beam together, one and a half do not. ℓ is
  // that of topology_level_set.rs, 0.45 of the section.
  test.each([
    ["a sound crisp design", [36, 4, 4], {}, false],
    ["a broken crisp design", [36, 4, 4], { radiusScale: 0.75 }, true],
    ["a broken level set", [33, 3, 3], { level: "45" }, true],
    ["a sound level set", [33, 3, 3], { level: "" }, false],
  ])("%s", (_, cells, { radiusScale, level }, broken) => {
    const model = beam(...cells);
    const auto = settingsOf({});
    const settings =
      level !== undefined
        ? settingsOf({
            method: "level_set",
            filterRadius: level,
            keepLoadsAndSupportsSolid: false,
          })
        : radiusScale === undefined
          ? auto
          : {
              ...auto,
              filterRadius:
                radiusScale *
                solidTopologyRun(
                  fem,
                  { ...model, settings: auto },
                  ignore,
                  (run) => run.filterRadius,
                ),
            };
    const payload = { ...model, settings };
    const finished = optimizeSolidInRust(fem, payload, ignore, ignore);
    expect(finished.loadPathBroken).toBe(broken);
    expect(
      solidTopologyRun(
        fem,
        payload,
        ignore,
        checkLoadPath(reread(finished.density)),
      ),
    ).toEqual(reported(finished));
  });

  test("a crisp 2D design", () => {
    const input = plate();
    const settings = settingsOf({});
    const finished = optimizePlaneInRust(fem, input, settings, ignore, ignore);
    expect(finished.converged).toBe(true);
    expect(
      planeTopologyRun(
        fem,
        input,
        settings,
        ignore,
        checkLoadPath(reread(finished.density)),
      ),
    ).toEqual(reported(finished));
  });

  test("a crisp shell design", () => {
    const shell = shellPlate(8);
    const inputs = buildShellEngineInputs(shell);
    const settings = settingsOf({
      keepLoadsAndSupportsSolid: false,
      tolerance: "0.5",
    });
    const keep = keepSolidAtVertices(shell);
    const finished = optimizeShellInRust(
      fem,
      inputs,
      settings,
      ignore,
      ignore,
      keep,
    );
    expect(finished.converged).toBe(true);
    expect(
      shellTopologyRun(
        fem,
        inputs,
        settings,
        ignore,
        keep,
        checkLoadPath(reread(finished.density)),
      ),
    ).toEqual(reported(finished));
  });

  test("a design of another mesh is refused", () => {
    expect(() =>
      solidTopologyRun(
        fem,
        { ...beam(12, 2, 2), settings: settingsOf({}) },
        ignore,
        checkLoadPath(new Float64Array(3)),
      ),
    ).toThrow("3 entries");
  });
});
