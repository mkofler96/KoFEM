// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import {
  CAPABILITIES,
  SITE_SUMMARY,
  capabilitiesHtml,
  capabilityText,
  llmsTxt,
  siteMetaHtml,
  softwareApplicationJsonLd,
} from "../../src/lib/siteCapabilities";

const withoutLinks = (html: string) => html.replace(/<a [^>]*>|<\/a>/g, "");

describe("site capabilities", () => {
  test("the summary fits a search result snippet", () => {
    expect(SITE_SUMMARY.length).toBeLessThanOrEqual(160);
  });

  test("the capabilities section lists every capability as plain HTML", () => {
    const html = capabilitiesHtml();
    for (const capability of CAPABILITIES) {
      expect(html).toContain(`<h3>${capability.title}</h3>`);
      expect(withoutLinks(html)).toContain(
        `<p>${capabilityText(capability)}</p>`,
      );
    }
    expect(html).not.toContain("<script");
  });

  test("a linked part of a detail becomes a link around that text", () => {
    for (const capability of CAPABILITIES)
      for (const part of capability.detail)
        if (typeof part !== "string")
          expect(capabilitiesHtml()).toContain(
            `<a href="${part.href}">${part.text}</a>`,
          );
  });

  test("the head block carries the summary in every description and JSON-LD that parses back", () => {
    const html = siteMetaHtml();
    for (const name of [
      'name="description"',
      'property="og:description"',
      'name="twitter:description"',
    ])
      expect(html).toContain(`<meta ${name} content="${SITE_SUMMARY}" />`);
    const json =
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    if (!json) throw new Error("No JSON-LD block");
    expect(JSON.parse(json[1])).toEqual(softwareApplicationJsonLd());
  });

  test("the JSON-LD names every capability", () => {
    const features = softwareApplicationJsonLd().featureList.join("\n");
    for (const capability of CAPABILITIES) {
      expect(features).toContain(capability.title);
      expect(features).toContain(capabilityText(capability));
    }
  });

  test("the capabilities name beams", () => {
    expect(
      CAPABILITIES.some((capability) =>
        /\bbeams?\b/i.test(`${capability.title} ${capabilityText(capability)}`),
      ),
    ).toBe(true);
  });

  // v0.8.0 optimizes 2D models too (#771); the release notes say so.
  test("topology optimization names 2D models", () => {
    const topology = CAPABILITIES.find(
      (capability) => capability.title === "Topology optimization",
    );
    if (!topology) throw new Error("no topology optimization capability");
    expect(capabilityText(topology)).toMatch(/\b2D\b/);
  });

  test("llms.txt links the release notes", () => {
    expect(llmsTxt()).toContain("(https://kofem.org/notes/)");
  });

  test("llms.txt opens with the title and summary and lists every capability", () => {
    const text = llmsTxt();
    expect(text.startsWith(`# KoFEM\n\n> ${SITE_SUMMARY}\n`)).toBe(true);
    for (const capability of CAPABILITIES)
      expect(text).toContain(
        `- ${capability.title}: ${capabilityText(capability)}`,
      );
  });
});
