// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";

// A figure's label must stay readable: one that runs into a part drawn next
// to it loses its end, as the axial-bar figure's "t = P / A" lost its A under
// the cross-section inset (KOF-634). The browser measures the text, so the
// check holds for the font the page uses.

const BAR_FIGURES = [
  "/examples/axial-bar/axial-bar-diagram.svg",
  "/examples/surface-pressure/surface-pressure-diagram.svg",
];

for (const url of BAR_FIGURES)
  test(`no label of ${url} runs into a drawn part`, async ({ page }) => {
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    const overlaps = await page.evaluate(() => {
      const box = (element: SVGGraphicsElement) => element.getBBox();
      const parts = [
        ...document.querySelectorAll<SVGGraphicsElement>(".body"),
      ].map(box);
      return [...document.querySelectorAll<SVGTextElement>("text")].flatMap(
        (text) => {
          const label = box(text);
          return parts.some(
            (part) =>
              label.x < part.x + part.width &&
              part.x < label.x + label.width &&
              label.y < part.y + part.height &&
              part.y < label.y + label.height,
          )
            ? [text.textContent]
            : [];
        },
      );
    });
    expect(overlaps).toEqual([]);
  });
