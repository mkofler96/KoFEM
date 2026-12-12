// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Finite sliding is set per contact (KOF-597, KOF-613) and travels in the
// analysis file as the contact's `sliding: "finite"`, written only while it
// is on, so a contact without it is written and read as before (small
// sliding), and any other value is refused rather than dropped.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

let text = "";
let analysis = null;

beforeAll(() => {
  text = readFileSync(EXAMPLE, "utf8");
  analysis = parseAnalysisFile(text);
});

// A contact between two faces of the example's mesh.
function contact(id, finiteSliding) {
  const ids = analysis.nodes.slice(0, 6).map((node) => node.id);
  return {
    id,
    name: `Contact${id}`,
    facesA: [{ id: 2 * id, label: "Face 1", nodeIds: ids.slice(0, 3) }],
    facesB: [{ id: 2 * id + 1, label: "Face 2", nodeIds: ids.slice(3) }],
    finiteSliding,
  };
}

function withContacts(...slidings) {
  return {
    ...analysis,
    contactGroups: slidings.map((finite, index) => contact(index + 1, finite)),
    nextContactGroupId: slidings.length + 1,
  };
}

// The KoFEM metadata of `saved`, and `saved` with it edited by `change`.
function metaOf(saved) {
  const match = saved.match(/(Name="KoFEM"[^>]*>)([\s\S]*?)(<\/DataArray>)/);
  const bytes = Buffer.from(match[2].trim(), "base64");
  return { match, meta: JSON.parse(bytes.subarray(4).toString("utf8")) };
}

function withMeta(saved, change) {
  const { match, meta } = metaOf(saved);
  change(meta);
  const json = Buffer.from(JSON.stringify(meta), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  return saved.replace(
    match[0],
    `${match[1]}\n${Buffer.concat([header, json]).toString("base64")}\n${match[3]}`,
  );
}

test("each contact's sliding round-trips", () => {
  const saved = serializeAnalysis(withContacts(false, true));
  const loaded = parseAnalysisFile(saved);
  expect(loaded.contactGroups.map((group) => group.finiteSliding)).toEqual([
    false,
    true,
  ]);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("small sliding is not written", () => {
  const { meta } = metaOf(serializeAnalysis(withContacts(false, true)));
  expect(meta.contactGroups.map((group) => group.sliding)).toEqual([
    undefined,
    "finite",
  ]);
  expect(meta.contactGroups.some((group) => "finiteSliding" in group)).toBe(
    false,
  );
});

// Files written before sliding was set per contact hold contacts without it,
// solved with small sliding.
test("a contact without a sliding loads with small sliding", () => {
  const saved = serializeAnalysis(withContacts(false));
  expect(parseAnalysisFile(saved).contactGroups[0].finiteSliding).toBe(false);
});

test("any other sliding is refused", () => {
  const saved = serializeAnalysis(withContacts(true));
  for (const wrong of ["small", "Finite", true, 1, null, {}])
    expect(() =>
      parseAnalysisFile(
        withMeta(saved, (meta) => {
          meta.contactGroups[0].sliding = wrong;
        }),
      ),
    ).toThrow(/sliding/);
});
