// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The examples the app's start screen offers (KOF-529), written beside the
// pages as web/public/examples/start-panel.json. Every example is in it unless
// the catalog hides it (HIDDEN_FROM_START_PANEL), so a new example appears
// without a change to the app. The app draws each example from its id: the
// figure at /examples/<id>.png and the model at /app/?example=<id>.

const NAFEMS_GROUP = "nafems";

// Words title case leaves in lower case unless they start the title or follow
// a colon.
const MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "under",
  "with",
]);

/** A name in title case: "Plate with a hole" → "Plate with a Hole". */
export function titleCase(name) {
  const capitalize = (part) => part.charAt(0).toUpperCase() + part.slice(1);
  let afterColon = true;
  return name
    .split(" ")
    .map((word) => {
      const first = afterColon;
      afterColon = word.endsWith(":");
      if (!first && MINOR_WORDS.has(word)) return word;
      return word
        .split(/([-/(])/)
        .map((part, i) => (i % 2 === 0 ? capitalize(part) : part))
        .join("");
    })
    .join(" ");
}

function sectionOf(entry) {
  if (entry.kind === "showcase") return "showcases";
  if (entry.kind !== "case")
    throw new Error(`example "${entry.id}" has unknown kind "${entry.kind}"`);
  return entry.group.id === NAFEMS_GROUP ? "nafems" : "validation";
}

function shownName(entry) {
  const prefix = entry.kind === "case" ? entry.group.namePrefix : "";
  if (prefix && !entry.name.startsWith(prefix))
    throw new Error(`"${entry.name}" does not start with "${prefix}"`);
  return titleCase(entry.name.slice(prefix.length));
}

/**
 * The start panel's sections, from the catalog entries in page order: the
 * showcases, the validation cases, then the NAFEMS benchmarks.
 */
export function startPanel(entries, hidden) {
  const ids = new Set(entries.map((e) => e.id));
  for (const id of hidden)
    if (!ids.has(id))
      throw new Error(`hidden from the start panel: "${id}" is not an example`);
  const sections = ["showcases", "validation", "nafems"].map((id) => ({
    id,
    examples: [],
  }));
  for (const entry of entries) {
    if (hidden.has(entry.id)) continue;
    sections
      .find((s) => s.id === sectionOf(entry))
      .examples.push({ id: entry.id, name: shownName(entry) });
  }
  return { sections };
}
