// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Beam check of a region (KOF-552, KOF-582) without what the engine needs:
// an analysis opened from a file keeps no CAD file, and one saved before face
// ids has no interfaces. Each is refused with the reason, and the worker is
// not asked.

import { expect, test } from "bun:test";
import { requestBeamCheck } from "../../src/lib/beamCheckRequest";
import { tr } from "../../src/i18n/useLocale";
import { beamMessages } from "../../src/i18n/messages/beams";

const neverSent = () => {
  throw new Error("the worker was asked");
};

test("a model without its CAD file is refused with the reason", async () => {
  const check = await requestBeamCheck(
    {
      stepBytes: null,
      format: "step",
      interfaces: [],
      properties: [],
    },
    2,
    neverSent,
  );
  expect(check).toEqual({
    kind: "refused",
    message: tr(beamMessages).noCadFile,
  });
});

test("a model without interfaces is refused with the reason", async () => {
  const check = await requestBeamCheck(
    {
      stepBytes: new Uint8Array([1]),
      format: "step",
      interfaces: null,
      properties: [],
    },
    2,
    neverSent,
  );
  expect(check).toEqual({
    kind: "refused",
    message: tr(beamMessages).interfacesUnknown,
  });
});
