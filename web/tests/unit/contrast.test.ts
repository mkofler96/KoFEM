// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// WCAG AA contrast of the solver's grey text and icon buttons (KOF-511).
// Each pair is read from the stylesheets themselves, so the test fails when a
// token value changes or when a rule switches to a weaker token: text people
// read needs 4.5:1 on its surface (1.4.3), an icon button needs 3:1 (1.4.11).
// Input fields keep their light hairline border by the maintainer's design
// decision on KOF-511, so their boundaries are not listed here.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const web = join(import.meta.dir, "../..");

const sheets = {
  tokens: "src/styles/solver-tokens.css",
  panel: "src/components/panel/Panel.module.css",
  tree: "src/components/panel/ModelTree.module.css",
  symbols: "src/components/panel/BoundarySymbol.module.css",
  study: "src/components/panel/RefinementStudy.module.css",
  chart: "src/components/viewport/StudyChart.module.css",
  start: "src/components/viewport/StartScreen.module.css",
  startPanel: "src/components/panel/StartPanel.module.css",
  status: "src/components/statusbar/StatusBar.module.css",
  top: "src/components/topbar/TopBar.module.css",
} as const;
type Sheet = keyof typeof sheets;

interface Rule {
  selectors: string[];
  declarations: Map<string, string>;
}

function parseRules(sheet: Sheet): Rule[] {
  const css = readFileSync(join(web, sheets[sheet]), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const rules: Rule[] = [];
  // Top-level rules only: the default look, not a media query's override.
  let depth = 0;
  let start = 0;
  let prelude = "";
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{") {
      if (depth === 0) {
        prelude = css.slice(start, i).trim();
        start = i + 1;
      }
      depth++;
    } else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        if (!prelude.startsWith("@")) {
          const declarations = new Map<string, string>();
          for (const part of css.slice(start, i).split(";")) {
            const colon = part.indexOf(":");
            if (colon < 0) continue;
            declarations.set(
              part.slice(0, colon).trim(),
              part.slice(colon + 1).trim(),
            );
          }
          rules.push({
            selectors: prelude.split(",").map((s) => s.trim()),
            declarations,
          });
        }
        start = i + 1;
      }
    }
  }
  return rules;
}

const rules = new Map<Sheet, Rule[]>(
  (Object.keys(sheets) as Sheet[]).map((sheet) => [sheet, parseRules(sheet)]),
);

/** The value of `property` that wins for `selector`: its last declaration. */
function declared(sheet: Sheet, selector: string, property: string): string {
  const sheetRules = rules.get(sheet);
  if (sheetRules === undefined) throw new Error(`no sheet ${sheet}`);
  let value: string | undefined;
  for (const rule of sheetRules) {
    if (rule.selectors.includes(selector))
      value = rule.declarations.get(property) ?? value;
  }
  if (value === undefined)
    throw new Error(`${sheets[sheet]}: no ${property} in ${selector}`);
  return value;
}

const tokens = (() => {
  const values = new Map<string, string>();
  for (const [name, value] of parseRules("tokens")
    .find((rule) => rule.selectors.includes(":root"))
    ?.declarations.entries() ?? []) {
    if (name.startsWith("--")) values.set(name, value);
  }
  if (values.size === 0)
    throw new Error(`${sheets.tokens} has no :root tokens`);
  return values;
})();

/** A colour value as six-digit hex: a token reference or a hex literal. */
function hex(value: string): string {
  const reference = value.match(/var\((--[\w-]+)\)/);
  if (reference) {
    const token = tokens.get(reference[1]);
    if (token === undefined) throw new Error(`unknown token ${reference[1]}`);
    return hex(token);
  }
  const literal = value.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
  if (!literal) throw new Error(`no colour in "${value}"`);
  const digits = literal[1].toLowerCase();
  return digits.length === 3 ? digits.replace(/./g, (d) => d + d) : digits;
}

function luminance(colour: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(colour.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(hex(a)), luminance(hex(b))].sort(
    (x, y) => y - x,
  );
  return (light + 0.05) / (dark + 0.05);
}

type Ref = readonly [Sheet, string, string];
interface Pair {
  name: string;
  fg: Ref;
  bg: Ref | string;
  min: 4.5 | 3;
}

const panelSurface: Ref = ["panel", ".aside", "background"];
const inlineForm: Ref = ["panel", ".inlineForm", "background"];
const topBar: Ref = ["top", ".bar", "background"];
const statusBar: Ref = ["status", ".bar", "background"];
const treeSurface: Ref = ["tree", ".tree", "background"];

const pairs: Pair[] = [
  {
    name: "Top bar crumb 'Workspace'",
    fg: ["top", ".crumbMuted", "color"],
    bg: topBar,
    min: 4.5,
  },
  {
    name: "Top bar crumb separator",
    fg: ["top", ".crumbSep", "color"],
    bg: topBar,
    min: 4.5,
  },
  {
    name: "Top bar text",
    fg: ["top", ".right", "color"],
    bg: topBar,
    min: 4.5,
  },
  {
    name: "Status bar text",
    fg: ["status", ".bar", "color"],
    bg: statusBar,
    min: 4.5,
  },
  {
    name: "Status bar stat",
    fg: ["status", ".stat", "color"],
    bg: statusBar,
    min: 4.5,
  },
  {
    name: "Status bar units and version",
    fg: ["status", ".muted", "color"],
    bg: statusBar,
    min: 4.5,
  },
  {
    name: "Status bar disclaimer links",
    fg: ["status", ".discLink", "color"],
    bg: statusBar,
    min: 4.5,
  },
  {
    name: "Status bar engine status",
    fg: ["status", ".engineChip", "color"],
    bg: statusBar,
    min: 4.5,
  },
  {
    name: "Status bar view buttons",
    fg: ["status", ".reprBtn", "color"],
    bg: statusBar,
    min: 3,
  },
  {
    name: "Section label",
    fg: ["panel", ".sectionLabel", "color"],
    bg: panelSurface,
    min: 4.5,
  },
  {
    name: "Tolerance unit",
    fg: ["panel", ".toleranceUnit", "color"],
    bg: panelSurface,
    min: 4.5,
  },
  {
    name: "Advanced toggle",
    fg: ["panel", ".advancedToggle", "color"],
    bg: panelSurface,
    min: 4.5,
  },
  {
    name: "Form label in an inline form",
    fg: ["panel", ".formLabel", "color"],
    bg: inlineForm,
    min: 4.5,
  },
  {
    name: "Stat tile key",
    fg: ["panel", ".statTileKey", "color"],
    bg: ["panel", ".statTile", "background"],
    min: 4.5,
  },
  {
    name: "Model tree detail",
    fg: ["tree", ".detail", "color"],
    bg: treeSurface,
    min: 4.5,
  },
  {
    name: "Model tree eye button",
    fg: ["tree", ".eye", "color"],
    bg: "var(--hover)",
    min: 3,
  },
  {
    name: "Model tree delete button",
    fg: ["tree", ".rowDelete", "color"],
    bg: "var(--hover)",
    min: 3,
  },
  {
    name: "Refinement study pending row",
    fg: ["study", ".rowPending", "color"],
    bg: panelSurface,
    min: 4.5,
  },
  {
    name: "Study chart sub tick",
    fg: ["chart", ".tickSub", "fill"],
    bg: panelSurface,
    min: 4.5,
  },
  {
    name: "Start screen tile label",
    fg: ["start", ".label", "color"],
    bg: ["start", ".screen", "background"],
    min: 4.5,
  },
  {
    name: "Start screen link to all examples",
    fg: ["start", ".all", "color"],
    bg: ["start", ".screen", "background"],
    min: 4.5,
  },
  {
    name: "Start screen error",
    fg: ["start", ".error", "color"],
    bg: ["start", ".screen", "background"],
    min: 4.5,
  },
  {
    name: "Start panel file extension",
    fg: ["startPanel", ".sub", "color"],
    bg: ["startPanel", ".card", "background"],
    min: 4.5,
  },
  {
    name: "Start panel card title",
    fg: ["startPanel", ".title", "color"],
    bg: ["startPanel", ".card", "background"],
    min: 4.5,
  },
  {
    name: "Start panel coming-soon badge",
    fg: ["startPanel", ".badge", "color"],
    bg: ["startPanel", ".badge", "background"],
    min: 4.5,
  },
];

describe("solver contrast (WCAG AA)", () => {
  for (const pair of pairs) {
    test(`${pair.name} reaches ${pair.min}:1`, () => {
      const fg = declared(...pair.fg);
      const bg = typeof pair.bg === "string" ? pair.bg : declared(...pair.bg);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(pair.min);
    });
  }

  // KOF-537: the kind symbols in the model tree and on the panel's card
  // headers are graphics people need to tell a kind by (1.4.11, 3:1). The
  // load colour is #d97706, not the #f59e0b of the old dot (2.2:1).
  const symbolSurfaces: [string, Ref][] = [
    ["the model tree", treeSurface],
    ["a panel card header", ["panel", ".bcGroupHeader", "background"]],
  ];
  for (const hue of [
    "support",
    "load",
    "tie",
    "contact",
    "coupling",
    "temperature",
    "interface",
  ]) {
    for (const [where, surface] of symbolSurfaces) {
      test(`the ${hue} symbol reaches 3:1 on ${where}`, () => {
        expect(
          contrast(
            declared("symbols", `.${hue}`, "color"),
            declared(...surface),
          ),
        ).toBeGreaterThanOrEqual(3);
      });
    }
  }

  // Every surface a panel row or field sits on, plain, hovered or selected.
  const surfaces = [
    "--surface",
    "--surface-2",
    "--bg",
    "--surface-3",
    "--hover",
    "--accent-soft",
  ];
  for (const surface of surfaces) {
    test(`--muted text reaches 4.5:1 on ${surface}`, () => {
      expect(
        contrast("var(--muted)", `var(${surface})`),
      ).toBeGreaterThanOrEqual(4.5);
    });
    test(`--muted-2 boundaries and icons reach 3:1 on ${surface}`, () => {
      expect(
        contrast("var(--muted-2)", `var(${surface})`),
      ).toBeGreaterThanOrEqual(3);
    });
  }
});
