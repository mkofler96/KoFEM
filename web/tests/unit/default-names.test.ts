// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The names a new item gets (KOF-470, Option A): a material, support, load,
// tie, contact, coupling or picked face is saved under its default name in
// the language the app speaks when it is created, and a file keeps the names
// it was saved with, whatever language opens it. Study names are not saved;
// they read in the current language.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { useLocaleStore } = await import("../../src/i18n/useLocale");
const { useModelStore } = await import("../../src/store/modelStore");
const { toFaceEntries } =
  await import("../../src/components/panel/bcFormUtils");
const { faceEntryName } = await import("../../src/lib/facePick");
const { studyName } = await import("../../src/store/studySlice");
const { tr } = await import("../../src/i18n/useLocale");
const { studiesMessages } = await import("../../src/i18n/messages/studies");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");

const picked = [
  { nodeIds: [1, 2, 3], axis: "X" as const, isMax: true, label: "" },
];
const face = { label: "Face 1", nodeIds: [1, 2, 3], geometry: "face" as const };

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));
  beforeEach(() => useModelStore.getState().reset());

  test("the default material is Stahl", () => {
    expect(useModelStore.getState().materials.map((m) => m.name)).toEqual([
      "Stahl",
    ]);
  });

  test("a new support, load, tie, contact and coupling get German names", () => {
    const store = useModelStore.getState();
    store.createBcGroup([face], [0, 1, 2], [0, 0, 0]);
    store.createLoadGroup([face], 0, 100);
    store.createTieGroup([face], [face], "full", 0.1, "merge");
    store.createContactGroup([face], [face]);
    store.createCouplingGroup([face], [0, 0, 0], "distributing", [0, 1, 2]);
    const after = useModelStore.getState();
    expect({
      support: after.bcGroups.map((g) => g.name),
      load: after.loadGroups.map((g) => g.name),
      tie: after.tieGroups.map((g) => g.name),
      contact: after.contactGroups.map((g) => g.name),
      coupling: after.couplingGroups.map((g) => g.name),
    }).toEqual({
      support: ["Lagerung 1"],
      load: ["Last 1"],
      tie: ["Verbindung 1"],
      contact: ["Kontakt 1"],
      coupling: ["Kopplung 1"],
    });
  });

  test("picked faces, edges and nodes are saved as Fläche, Kante, Knoten", () => {
    expect(
      (["face", "edge", "point"] as const).map(
        (geometry) => toFaceEntries(picked, 0, geometry)[0].label,
      ),
    ).toEqual(["Fläche 1", "Kante 1", "Knoten 1"]);
  });

  test("a face list reads Fläche, Kante, Knoten whatever the file was saved in (KOF-622)", () => {
    // The saved label stays as saved; the list names each entry by what was
    // picked and its place, in the language the app speaks.
    const saved = [
      { label: "Face 1", nodeIds: [1], geometry: "face" as const },
      { label: "Edge 2", nodeIds: [2], geometry: "edge" as const },
      { label: "Node 3", nodeIds: [3], geometry: "point" as const },
    ];
    expect(saved.map((entry, i) => faceEntryName(entry, i))).toEqual([
      "Fläche 1",
      "Kante 2",
      "Knoten 3",
    ]);
  });

  test("an entry saved before the pick was recorded keeps its saved label", () => {
    expect(faceEntryName({ label: "Face 4", nodeIds: [1] }, 0)).toBe("Face 4");
  });

  test("a study reads Statisch 1, Optimierung 1, Netzverfeinerung 1", () => {
    const store = useModelStore.getState();
    const staticId = store.addStudy("static");
    store.addStudy("topopt", staticId);
    store.addStudy("refinement", staticId);
    const text = tr(studiesMessages);
    expect(
      useModelStore.getState().studies.map((st) => studyName(text, st)),
    ).toEqual(["Statisch 1", "Optimierung 1", "Netzverfeinerung 1"]);
  });
});

describe("in English", () => {
  beforeEach(() => useModelStore.getState().reset());

  test("a support and a load read Support 1 and Load 1, as in the results", () => {
    const store = useModelStore.getState();
    store.createBcGroup([face], [0, 1, 2], [0, 0, 0]);
    store.createLoadGroup([face], 0, 100);
    const after = useModelStore.getState();
    expect([after.bcGroups[0].name, after.loadGroups[0].name]).toEqual([
      "Support 1",
      "Load 1",
    ]);
  });
});

describe("a file saved with the old English names", () => {
  // The gallery cantilever, its groups renamed to what builds before
  // KOF-470 gave them.
  const example = parseAnalysisFile(
    readFileSync(
      new URL(
        "../../../examples/gallery/site/cantilever-beam.vtu",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const old = serializeAnalysis({
    ...example,
    bcGroups: example.bcGroups.map((g, i) => ({ ...g, name: `BC${i + 1}` })),
    loadGroups: example.loadGroups.map((g, i) => ({
      ...g,
      name: `Load${i + 1}`,
    })),
  });

  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("opens in German with BC1, Load1, Steel and Face 1 unchanged", () => {
    useModelStore.getState().loadAnalysis(parseAnalysisFile(old));
    const model = useModelStore.getState();
    expect({
      materials: model.materials.map((m) => m.name),
      supports: model.bcGroups.map((g) => g.name),
      loads: model.loadGroups.map((g) => g.name),
      label: model.bcGroups[0].faces[0].label,
    }).toEqual({
      materials: ["Steel"],
      supports: ["BC1"],
      loads: ["Load1"],
      label: "Face 1",
    });
  });

  test("saves them again unchanged", () => {
    useModelStore.getState().loadAnalysis(parseAnalysisFile(old));
    const again = parseAnalysisFile(
      serializeAnalysis(useModelStore.getState()),
    );
    expect({
      materials: again.materials.map((m) => m.name),
      supports: again.bcGroups.map((g) => g.name),
      loads: again.loadGroups.map((g) => g.name),
      label: again.bcGroups[0].faces[0].label,
    }).toEqual({
      materials: ["Steel"],
      supports: ["BC1"],
      loads: ["Load1"],
      label: "Face 1",
    });
  });
});
