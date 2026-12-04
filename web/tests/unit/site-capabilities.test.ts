// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the public site says KoFEM can do (KOF-572). The homepage's meta
// description, its capabilities section, its schema.org JSON-LD and
// /llms.txt all come from one list, so search engines and AI answers read
// the same features everywhere.

import { describe, expect, test } from "bun:test";
import {
  CAPABILITIES,
  SITE_ALSO_SEARCHED_AS,
  SITE_INTRO,
  SITE_SUMMARY,
  capabilitiesHtml,
  llmsTxt,
  siteMetaHtml,
  softwareApplicationJsonLd,
} from "../../src/lib/siteCapabilities";

describe("site capabilities", () => {
  test("the summary fits a search result snippet and names the strong features", () => {
    // Google cuts descriptions at about 155–160 characters.
    expect(SITE_SUMMARY.length).toBeLessThanOrEqual(160);
    for (const feature of ["shells", "2D", "topology optimization"])
      expect(SITE_SUMMARY).toContain(feature);
    expect(SITE_SUMMARY).not.toContain("linear static");
  });

  test("the intro does not call KoFEM a linear static solver", () => {
    expect(SITE_INTRO).toContain("finite element analysis in the browser");
    expect(SITE_INTRO).not.toContain("linear static");
  });

  test("the capabilities section lists every capability as plain HTML", () => {
    const html = capabilitiesHtml();
    const text = html.replace(/<a [^>]*>|<\/a>/g, "");
    for (const capability of CAPABILITIES) {
      expect(html).toContain(`<h3>${capability.title}</h3>`);
      expect(text).toContain(`<p>${capability.detail}</p>`);
    }
    expect(html).not.toContain("<script");
  });

  test("the verification capability links to the benchmarks", () => {
    const verified = CAPABILITIES.find((c) => c.link?.href === "/examples/");
    expect(verified?.title).toBe("Validated against known answers");
    expect(capabilitiesHtml()).toContain(
      '<a href="/examples/">NAFEMS benchmarks and analytical solutions</a>',
    );
  });

  test("the JSON-LD repeats the summary, the feature list and the misspelling", () => {
    const data = softwareApplicationJsonLd();
    expect(data["@type"]).toBe("SoftwareApplication");
    expect(data.description).toBe(SITE_SUMMARY);
    expect(data.featureList).toEqual(
      CAPABILITIES.map((c) => `${c.title}: ${c.detail}`),
    );
    expect(data.alternateName).toEqual([...SITE_ALSO_SEARCHED_AS]);
    expect(SITE_ALSO_SEARCHED_AS).toContain("CoFEM");
  });

  test("the head block carries the summary in every description and valid JSON-LD", () => {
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

  test("llms.txt follows the llms.txt layout and lists the same capabilities", () => {
    const text = llmsTxt();
    expect(text.startsWith("# KoFEM\n\n> " + SITE_SUMMARY + "\n")).toBe(true);
    expect(text).toContain(SITE_INTRO);
    expect(text).toContain("## Capabilities");
    for (const capability of CAPABILITIES)
      expect(text).toContain(`- ${capability.title}: ${capability.detail}`);
    expect(text).toContain("CoFEM");
    expect(text).toContain("[Examples](https://kofem.org/examples/)");
  });
});
