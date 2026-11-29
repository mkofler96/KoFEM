// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The views of a solved example on its page: the solved boundary surface
// coloured by one field, for the static figure (lib/render.mjs), and the
// interactive view's payload with both fields (lib/viewer.mjs).

import { buildResultSurface } from "./app-model.mjs";
import { nodalVonMises } from "./pipeline.mjs";
import { viewerPayload } from "./viewer.mjs";
import { ISO_VIEW } from "./render.mjs";

/**
 * The surface of a static build coloured by `fig.field` (displacement unless
 * the example's figure says vonMises), and `payload(deform)`, the interactive
 * view's data at the deformation scale the figure used.
 */
export function solvedViews(build, id, fig = {}) {
  const field = fig.field ?? "displacement";
  const vonMises = nodalVonMises(build);
  const surface = buildResultSurface(
    build,
    field,
    field === "vonMises" ? vonMises : null,
  );
  const payload = (deform) =>
    viewerPayload(
      id,
      surface,
      {
        displacement: buildResultSurface(build, "displacement").scalars,
        vonMises: Array.from(vonMises),
      },
      { field, deform, view: fig.view ?? ISO_VIEW, focus: fig.focus },
    );
  return { field, surface, payload };
}
