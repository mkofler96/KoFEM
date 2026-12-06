// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The public site's main pages, in the order its footer lists them. The site
// header and footer (web/site-layout.mjs) and the app's site menu
// (components/topbar/SiteMenu.tsx) all read this list, so they do not drift.

export type SitePage = {
  readonly section: "home" | "examples" | "theory";
  readonly href: string;
  readonly label: string;
};

export const SITE_PAGES: readonly SitePage[] = [
  { section: "home", href: "/", label: "Home" },
  { section: "examples", href: "/examples/", label: "Examples" },
  { section: "theory", href: "/theory/", label: "Theory" },
];

// The Theory Guide article on plane stress and plane strain (KOF-524), which
// the 2D element types link to for their assumptions.
export const PLANE_THEORY_HREF =
  "/theory/solid-mechanics/plane-stress-and-plane-strain/";

// The Theory Guide article on how element stresses become the plotted field
// (KOF-428), which the Results panel's averaging options link to.
export const NODAL_RESULTS_THEORY_HREF =
  "/theory/results/nodal-and-element-results/";

// The Theory Guide article on beams (KOF-553), which the Results panel's
// section-force diagram links to.
export const BEAM_THEORY_HREF = "/theory/beams/formulation/";
