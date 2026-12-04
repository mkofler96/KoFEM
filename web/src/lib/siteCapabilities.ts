// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the public site says KoFEM can do (KOF-572). Search engines and AI
// answers repeated the old homepage, which named only STEP import and a
// linear static solve. The homepage's meta descriptions, its capabilities
// section and its schema.org JSON-LD (web/site-layout.mjs), and /llms.txt
// (web/vite.config.ts) are all rendered from this list, so they state the
// same features. Name only what the app ships.

export const SITE_ORIGIN = "https://kofem.org";

// Search results cut a description at about 155–160 characters.
export const SITE_SUMMARY =
  "Free finite element analysis in your browser: solids, shells and 2D, contact, large deformation and topology optimization. Your model is not uploaded.";

export const SITE_INTRO =
  "KoFEM is free, open-source finite element analysis in the browser, from a STEP or IGES part to checked results.";

// Search Console shows visitors typing the name this way.
export const SITE_ALSO_SEARCHED_AS = ["CoFEM"] as const;

export type Capability = {
  readonly title: string;
  readonly detail: string;
  // Part of `detail` that links to the page showing the capability.
  readonly link?: { readonly text: string; readonly href: string };
};

export const CAPABILITIES: readonly Capability[] = [
  {
    title: "Import STEP and IGES",
    detail:
      "Mesh a CAD part with linear or quadratic tetrahedra and put supports and loads on its faces.",
  },
  {
    title: "Shells and mixed models",
    detail:
      "Model thin walls as shells, on their own or joined to solid bodies.",
  },
  {
    title: "2D plane stress and plane strain",
    detail: "Solve a planar face or a section cut through a part in 2D.",
  },
  {
    title: "Loads and connections",
    detail:
      "Forces, moments, pressure and temperature change; ties, couplings and frictionless contact between bodies.",
  },
  {
    title: "Large deformation",
    detail:
      "Solve geometrically nonlinear solids with linear elastic or Neo-Hookean material.",
  },
  {
    title: "Topology optimization",
    detail:
      "SIMP on solid, shell and mixed models, or the level-set method on solids.",
  },
  {
    title: "Validated against known answers",
    detail:
      "Checked on NAFEMS benchmarks and analytical solutions; a mesh refinement study checks your own part.",
    link: {
      text: "NAFEMS benchmarks and analytical solutions",
      href: "/examples/",
    },
  },
  {
    title: "Solve on your device",
    detail:
      "Meshing and solving run in your browser, offline once loaded. Your model is not uploaded.",
  },
];

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function detailHtml(capability: Capability): string {
  const detail = escapeHtml(capability.detail);
  const link = capability.link;
  if (!link) return detail;
  const text = escapeHtml(link.text);
  if (!detail.includes(text))
    throw new Error(
      `Capability "${capability.title}": link text "${link.text}" is not part of its detail`,
    );
  return detail.replace(text, `<a href="${link.href}">${text}</a>`);
}

/** The homepage's capabilities as plain HTML, readable without JavaScript. */
export function capabilitiesHtml(): string {
  return CAPABILITIES.map(
    (capability) => `<div>
          <h3>${escapeHtml(capability.title)}</h3>
          <p>${detailHtml(capability)}</p>
        </div>`,
  ).join("\n        ");
}

export type SoftwareApplicationJsonLd = {
  readonly "@context": "https://schema.org";
  readonly "@type": "SoftwareApplication";
  readonly name: string;
  readonly alternateName: string[];
  readonly url: string;
  readonly applicationCategory: string;
  readonly operatingSystem: string;
  readonly description: string;
  readonly featureList: string[];
  readonly isAccessibleForFree: boolean;
  readonly offers: {
    readonly "@type": "Offer";
    readonly price: string;
    readonly priceCurrency: string;
  };
};

/**
 * schema.org SoftwareApplication data for the homepage
 * (https://schema.org/SoftwareApplication).
 */
export function softwareApplicationJsonLd(): SoftwareApplicationJsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "KoFEM",
    alternateName: [...SITE_ALSO_SEARCHED_AS],
    url: `${SITE_ORIGIN}/`,
    applicationCategory: "EngineeringApplication",
    operatingSystem: "Any (web browser)",
    description: SITE_SUMMARY,
    featureList: CAPABILITIES.map((c) => `${c.title}: ${c.detail}`),
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };
}

/** The homepage's description meta tags and its JSON-LD block. */
export function siteMetaHtml(): string {
  const summary = escapeHtml(SITE_SUMMARY);
  // "</" would end the script element early; JSON allows "<\/".
  const json = JSON.stringify(softwareApplicationJsonLd(), null, 2).replaceAll(
    "</",
    "<\\/",
  );
  return `<meta name="description" content="${summary}" />
  <meta property="og:description" content="${summary}" />
  <meta name="twitter:description" content="${summary}" />
  <script type="application/ld+json">${json}</script>`;
}

const LLMS_PAGES: readonly { name: string; path: string; about: string }[] = [
  {
    name: "Solver",
    path: "/app/",
    about: "the app; runs in the browser without an account",
  },
  {
    name: "Examples",
    path: "/examples/",
    about:
      "benchmarks and worked models, each compared with its analytical or reference answer",
  },
  {
    name: "Theory Guide",
    path: "/theory/",
    about: "the formulations, elements and solvers KoFEM uses",
  },
  {
    name: "Privacy",
    path: "/privacy/",
    about: "what stays on the device and what analytics collect",
  },
  {
    name: "Source code",
    path: "https://github.com/mkofler96/KoFEM",
    about: "AGPL-3.0",
  },
];

/**
 * /llms.txt, in the layout the llms.txt proposal describes: a title, a
 * blockquote summary, free text, then link lists under H2 headings
 * (https://llmstxt.org/).
 */
export function llmsTxt(): string {
  const url = (path: string) =>
    path.startsWith("https://") ? path : `${SITE_ORIGIN}${path}`;
  return [
    "# KoFEM",
    "",
    `> ${SITE_SUMMARY}`,
    "",
    `${SITE_INTRO} Also searched as ${SITE_ALSO_SEARCHED_AS.join(", ")}.`,
    "",
    "## Capabilities",
    "",
    ...CAPABILITIES.map((c) => `- ${c.title}: ${c.detail}`),
    "",
    "## Pages",
    "",
    ...LLMS_PAGES.map((p) => `- [${p.name}](${url(p.path)}): ${p.about}`),
    "",
  ].join("\n");
}
