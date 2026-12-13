// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The examples' names in the app's language (KOF-622). The start screen lists
// the examples the catalog writes (public/examples/start-panel.json) in
// English; the app names each in the language it speaks.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { useLocaleStore } from "../../src/i18n/useLocale";
import { inLocale } from "../../src/i18n/messages";
import { exampleNameMessages } from "../../src/i18n/messages/examples";
import { exampleName } from "../../src/lib/startPanel";
import { parseStartPanel } from "../../src/lib/startPanel";

const listed = parseStartPanel(
  JSON.parse(
    readFileSync(
      new URL("../../public/examples/start-panel.json", import.meta.url),
      "utf8",
    ),
  ),
).flatMap((section) => section.examples);

describe("every example on the start screen has a name in every language", () => {
  const english: Record<string, string> = inLocale(exampleNameMessages, "en");
  test.each(listed.map((e) => [e.id, e.name]))("%s", (id, name) => {
    // A new example fails here until its name is translated.
    expect(english[id]).toBe(name);
  });
});

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("an example is named in German", () => {
    expect(
      exampleName({ id: "plate-with-hole", name: "Plate with a Hole" }),
    ).toBe("Lochplatte");
    expect(
      exampleName({
        id: "mbb-beam-topopt",
        name: "MBB Beam, Topology Optimization",
      }),
    ).toBe("MBB-Balken, Topologieoptimierung");
  });
});
