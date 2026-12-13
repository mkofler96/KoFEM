// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The examples the start screen offers (KOF-529), from the list the example
// report writes from the catalog (examples/validation/lib/start-panel.mjs,
// served at /examples/start-panel.json). Each example is drawn from its id:
// the tile of its figure /examples/<id>.png, the model through openExample(id).

import { tr } from "../i18n/useLocale";
import { exampleNameMessages } from "../i18n/messages/examples";

export const START_PANEL_URL = "/examples/start-panel.json";

// The Tutorial tile's figure, written by tests/tutorial-capture.spec.ts.
export const TUTORIAL_FIGURE = "/samples/wall-bracket.png";

/**
 * The start screen's picture of a figure (KOF-625): a small copy the build
 * makes for the tile, next to the figure (web/vite-start-tiles.ts).
 */
export function tileUrlOf(figure: string): string {
  if (!figure.endsWith(".png"))
    throw new Error(`${figure} is not a PNG figure`);
  return `${figure.slice(0, -".png".length)}.tile.webp`;
}

export const exampleTileUrl = (id: string) => tileUrlOf(`/examples/${id}.png`);

export type StartPanelSectionId = "showcases" | "validation" | "nafems";

export type StartPanelExample = { readonly id: string; readonly name: string };

export type StartPanelSection = {
  readonly id: StartPanelSectionId;
  readonly examples: readonly StartPanelExample[];
};

const SECTION_IDS: readonly StartPanelSectionId[] = [
  "showcases",
  "validation",
  "nafems",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseExample(v: unknown, at: string): StartPanelExample {
  if (!isRecord(v) || typeof v.id !== "string" || typeof v.name !== "string")
    throw new Error(`${at} needs a string id and name`);
  return { id: v.id, name: v.name };
}

function parseSection(v: unknown, at: string): StartPanelSection {
  if (!isRecord(v)) throw new Error(`${at} is not an object`);
  const id = SECTION_IDS.find((s) => s === v.id);
  if (id === undefined)
    throw new Error(`${at} has unknown id ${JSON.stringify(v.id)}`);
  if (!Array.isArray(v.examples)) throw new Error(`${at} has no examples list`);
  return {
    id,
    examples: v.examples.map((e, i) => parseExample(e, `${at}.examples[${i}]`)),
  };
}

/** The sections of a start-panel list; throws on a malformed one. */
export function parseStartPanel(json: unknown): StartPanelSection[] {
  if (!isRecord(json) || !Array.isArray(json.sections))
    throw new Error("the start-panel list has no sections");
  return json.sections.map((s, i) => parseSection(s, `sections[${i}]`));
}

export async function fetchStartPanel(): Promise<StartPanelSection[]> {
  const res = await fetch(START_PANEL_URL);
  if (!res.ok)
    throw new Error(`${START_PANEL_URL} returned HTTP ${res.status}`);
  return parseStartPanel(await res.json());
}

/**
 * An example's name in the language the app speaks (KOF-622). The list names
 * it in English; a newer list than this build (an example added since) shows
 * that English name until the example is translated, which
 * tests/unit/example-names.test.ts requires.
 */
export function exampleName(example: StartPanelExample): string {
  return translatedExampleName(example.id) ?? example.name;
}

/** The name of the example `id` in the app's language; null for an id this
 *  build has no name for (an example added since, or none at all). */
export function translatedExampleName(id: string): string | null {
  const names: Record<string, string> = tr(exampleNameMessages);
  return Object.hasOwn(names, id) ? names[id] : null;
}
