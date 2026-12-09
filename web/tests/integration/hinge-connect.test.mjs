// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A hinge welded with repair_hinges ("connect") leaves faces narrower than
// OCCT's own tolerance, which Netgen gives up on. They are noise, not
// features, so the volume fill goes on over them. That fill needs the surface
// mesh compacted: Netgen leaves deleted elements of the faces it gave up on,
// and its surface optimisation, which the engine skips once a face failed
// (KOF-600), is what used to compact it.
//
// hinge_contact.step: a plate and an R3.05 pin on a shared base, the pin
// pushed 1e-9 mm into the plate along y = 0, z = 0…14.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { loadEngine } from "../support/wasm.mjs";

const TESSELLATION = JSON.stringify({
  deflection_relative: 0.001,
  angular_deflection: 0.5,
  format: "step",
});

const NETGEN = {
  grading: 0.3,
  second_order: false,
  elementsperedge: 2,
  elementspercurve: 2,
  optsteps_2d: 3,
  optsteps_3d: 3,
};
// hinge-repair.spec.ts meshes at 2 mm to find the hinge. After the edit the
// app suggests 0.258 mm for the welded part, where Netgen gives up on a face
// 6.7e-10 mm wide, below the geometry tolerance.
const FIND = JSON.stringify({
  max_element_size: 2,
  min_element_size: 0.2,
  ...NETGEN,
});
const WELDED = JSON.stringify({
  max_element_size: 0.258,
  min_element_size: 0.0258,
  ...NETGEN,
});

describe("a part with a welded hinge meshes", () => {
  let hinges = null;
  let remeshed = null;
  let log = null;

  beforeAll(async () => {
    const lines = [];
    const engine = await loadEngine({
      print: (line) => lines.push(line),
      printErr: (line) => lines.push(line),
    });
    engine.tessellate_step(
      new Uint8Array(
        readFileSync(
          new URL("../../../test_files/hinge_contact.step", import.meta.url),
        ),
      ),
      TESSELLATION,
    );
    const failed = engine.generate_fem_mesh(FIND);
    hinges = ("overlaps" in failed ? failed.overlaps : []).flatMap((o) =>
      o.hinge
        ? [
            {
              bodyId: o.bodyId,
              start: Array.from(o.hinge.start),
              end: Array.from(o.hinge.end),
              normal: Array.from(o.hinge.normal),
            },
          ]
        : [],
    );
    const { bytes } = engine.repair_hinges(
      JSON.stringify({ op: "connect", width: 3, hinges }),
    );
    engine.tessellate_step(bytes, TESSELLATION);
    lines.length = 0;
    try {
      remeshed = engine.generate_fem_mesh(WELDED);
    } catch (error) {
      remeshed = {
        error:
          typeof error === "number"
            ? engine.getExceptionMessage(error).join(": ")
            : String(error),
      };
    }
    log = lines.join("\n");
  });

  test("the first mesh finds the hinge", () => {
    expect(hinges).toHaveLength(1);
  });

  test("Netgen gives up on a face below the geometry tolerance", () => {
    expect(log).toContain(
      "below the geometry tolerance, so the volume fill goes on",
    );
  });

  test("the welded part meshes", () => {
    expect(remeshed.error, log).toBeUndefined();
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});
