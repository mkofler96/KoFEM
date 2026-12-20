// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Symbol markup for the analysis report (KOF-391) and the panels: $…$ spans whose
// content becomes MathML, set in Computer Modern (KoFEM Math) like LaTeX.
// Inside $…$: _ and ^ for sub- and superscripts, {…} to group, \u{mm} for
// upright text (units, labels), ~ for a thin space, - for a minus; a single
// letter is an italic variable, a run of digits a number with thin-space
// groups. Chromium renders MathML itself, so no library is needed.
//
// The markup is parsed to a tree once. The report, a saved HTML file, takes
// the tree as an HTML string (`tex`); the panels render it through React
// (`texNodes`), which sets the text itself.

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ENTITIES[c]);

const THIN_SPACE = "\u2009";

type MathTag =
  "math" | "mrow" | "mi" | "mn" | "mo" | "mspace" | "msub" | "msup";

/** A MathML element: its text, or the elements inside it. */
export interface MathNode {
  tag: MathTag;
  attrs: Record<string, string>;
  children: MathNode[] | string;
}

const node = (
  tag: MathTag,
  children: MathNode[] | string,
  attrs: Record<string, string> = {},
): MathNode => ({ tag, attrs, children });

function math(src: string): MathNode {
  let i = 0;
  // Anything but a {group}. Null for a space, which separates and sets
  // nothing.
  const leaf = (): MathNode | null => {
    const char = src[i];
    if (src.startsWith("\\u{", i)) {
      const end = src.indexOf("}", i);
      if (end < 0) throw new Error(`tex: unclosed \\u{ in "${src}"`);
      const text = src.slice(i + 3, end);
      i = end + 1;
      return node("mi", text, { mathvariant: "normal" });
    }
    if (/[0-9.]/.test(char)) {
      let j = i;
      while (
        j < src.length &&
        (/[0-9.]/.test(src[j]) ||
          (src[j] === " " && /[0-9]/.test(src[j + 1] ?? "")))
      )
        j++;
      const digits = src.slice(i, j).replace(/ /g, THIN_SPACE);
      i = j;
      return node("mn", digits);
    }
    i++;
    if (char === " ") return null;
    if (char === "~") return node("mspace", [], { width: "0.17em" });
    if (char === "-" || char === "−") return node("mo", "−");
    if (char === "Σ") return node("mi", "Σ", { mathvariant: "normal" });
    if (char === "/") return node("mo", "/", { lspace: "0", rspace: "0" });
    if (/[A-Za-zα-ωΑ-Ω]/.test(char)) return node("mi", char);
    return node("mo", char);
  };
  const rowOf = (part: MathNode | null): MathNode =>
    node("mrow", part === null ? [] : [part]);
  // The items up to the end of the markup or, in a {group}, up to the brace
  // that closes it.
  function items(inGroup: boolean): MathNode[] {
    const atom = (): MathNode | null => {
      if (src[i] !== "{") return leaf();
      i++;
      const group = items(true);
      i++;
      return node("mrow", group);
    };
    const atEnd = (): boolean => i >= src.length || (inGroup && src[i] === "}");
    const out: MathNode[] = [];
    while (!atEnd()) {
      let base = atom();
      while (src[i] === "_" || src[i] === "^") {
        const tag = src[i] === "_" ? "msub" : "msup";
        i++;
        base = node(tag, [rowOf(base), rowOf(atom())]);
      }
      if (base !== null) out.push(base);
    }
    return out;
  }
  return node("math", items(false));
}

function toHtml({ tag, attrs, children }: MathNode): string {
  const open = [tag, ...Object.entries(attrs).map(([k, v]) => `${k}="${v}"`)];
  if (tag === "mspace") return `<${open.join(" ")}/>`;
  const inner =
    typeof children === "string"
      ? escapeHtml(children)
      : children.map(toHtml).join("");
  return `<${open.join(" ")}>${inner}</${tag}>`;
}

/** Text with $…$ symbol spans, parsed: the text as it is, each span a tree. */
export function texNodes(src: string): (string | MathNode)[] {
  return src
    .split(/(\$[^$]*\$)/)
    .filter((part) => part !== "")
    .map((part) =>
      part.length > 1 && part.startsWith("$") && part.endsWith("$")
        ? math(part.slice(1, -1))
        : part,
    );
}

/** HTML for text with $…$ symbol spans: the text escaped, the spans as MathML. */
export function tex(src: string): string {
  return texNodes(src)
    .map((part) => (typeof part === "string" ? escapeHtml(part) : toHtml(part)))
    .join("");
}
