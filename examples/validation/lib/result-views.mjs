// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The views of a solved example on its page: the solved boundary surface
// coloured by one field, for the static figure (lib/render.mjs), and the
// interactive view's payload with both fields (lib/viewer.mjs). A Beam region
// is drawn as the app draws it (KOF-552): its section swept along the axis,
// with the displacement and stress the beam carries at each vertex
// (web/src/lib/beamSurface.ts).

import { buildResultSurface } from "./app-model.mjs";
import { nodalVonMises } from "./pipeline.mjs";
import { viewerPayload } from "./viewer.mjs";
import { ISO_VIEW } from "./render.mjs";
import { beamSurfaceValues } from "../../../web/src/lib/beamSurface.ts";

/**
 * The surface of a static build coloured by `fig.field` (displacement unless
 * the example's figure says vonMises), and `payload(deform)`, the interactive
 * view's data at the deformation scale the figure used.
 */
export function solvedViews(build, id, fig = {}) {
  const field = fig.field ?? "displacement";
  if (!Array.isArray(build.beams))
    throw new Error(`${id}: the build is not a static solve with its beams`);
  const { surface: solid, fields } =
    build.beams.length > 0 ? withBeams(build) : meshSurface(build);
  const surface = { ...solid, scalars: fields[field] };
  const payload = (deform) =>
    viewerPayload(id, surface, fields, {
      field,
      deform,
      view: fig.view ?? ISO_VIEW,
      focus: fig.focus,
      caps: fig.caps,
    });
  return { field, surface, payload };
}

// The mesh's boundary over every node of the mesh, with both fields per node.
function meshSurface(build) {
  const surface = buildResultSurface(build, "displacement");
  return {
    surface,
    fields: {
      displacement: surface.scalars,
      vonMises: Array.from(nodalVonMises(build)),
    },
  };
}

// The mesh's boundary and every beam's swept section, with both fields per
// vertex; only the vertices a triangle uses, so a beam's axis nodes, which
// carry no stress of their own, are not part of it.
function withBeams(build) {
  const solid = buildResultSurface(build, "displacement");
  const vonMises = nodalVonMises(build);
  const positions = [];
  const displacements = [];
  const fields = { displacement: [], vonMises: [] };
  const triangles = [];
  const index = new Map();
  for (const v of solid.triangles) {
    if (!index.has(v)) {
      index.set(v, positions.length / 3);
      for (let k = 0; k < 3; k++) {
        positions.push(solid.positions[3 * v + k]);
        displacements.push(solid.displacements[3 * v + k]);
      }
      fields.displacement.push(solid.scalars[v]);
      fields.vonMises.push(vonMises[v]);
    }
    triangles.push(index.get(v));
  }
  for (const { surface: beam } of build.beams) {
    const first = positions.length / 3;
    const magnitude = beamSurfaceValues(beam, "Displacement (magnitude)");
    const stress = beamSurfaceValues(beam, "Von Mises stress");
    positions.push(...beam.positions);
    displacements.push(...beam.displacements);
    fields.displacement.push(...magnitude);
    fields.vonMises.push(...stress);
    for (const v of beam.triangles) triangles.push(first + v);
  }
  return { surface: { positions, displacements, triangles }, fields };
}
