// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A study file begun for the open part: its geometry, materials, bodies and
// bolts, and as comments what its author has to add.

import { pointOnFace } from "../lib/faceAtPoint";
import { cadFaceBodies } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import type { Part } from "./analysis";
import { sha256 } from "./sha256";
import { quantity, yamlText } from "./yamlText";

const id = () => crypto.randomUUID();

/** Still to be added, as it would be for a face cut in two. */
const rest = () => `
# To add. A point names the face it lies on; each of the three lists below the
# splits is needed. Also, where they are wanted:
#   suppressed: true      in a body, leaves it out
#   apart: [[Body 1, Body 2]]   touch without being joined
#   loadCases: [{ id, name }, …]   two or more, solved one at a time; every load
#                         then has its own, as loadCases: [name, …]
# A topology optimization looks for the best shape inside the bodies. For one, set
# analysis: topology-optimization and order: 1 above, and add
#   optimization: { objective: min-compliance, volumeFraction: { value: 0.3, unit: "1" } }
#                         the stiffest shape of 30 % of the volume; or min-volume,
#                         with complianceLimit { unit: N*mm }, stressLimit { unit: MPa }
#                         or both. Also filterRadius { unit: mm }, maxIterations and
#                         keepLoadsAndSupportsSolid (true, if it is left out)
#   role: keep-solid      in a body, or keep-empty: it is not shaped
#
# splits:                 # optional: cuts faces, before the regions are found
#   - id: ${id()}
#     name: Edge of the pad
#     faces:
#       - at: { value: [50, 20, 10], unit: mm }
#     plane:
#       origin: { value: [40, 0, 0], unit: mm }
#       normal: [1, 0, 0]
# regions:
#   - id: ${id()}
#     name: Wall
#     faces:
#       - at: { value: [0, 20, 5], unit: mm }
#   - id: ${id()}
#     name: Pad
#     faces:
#       - at: { value: [45, 20, 10], unit: mm }
# supports:
#   - id: ${id()}
#     name: Clamp
#     region: Wall        # a direction left out is free
#     displacement:
#       x: { value: 0, unit: mm }
#       y: { value: 0, unit: mm }
#       z: { value: 0, unit: mm }
# loads:
#   - id: ${id()}
#     name: Weight
#     region: Pad         # with one of force, moment { unit: N*mm } and pressure { unit: MPa }
#     force: { value: [0, 0, -100], unit: N }
`;

export function startStudy({ name, step, bolts }: Part): string {
  const { stepSurface, properties, materials, maxElementSize, minElementSize } =
    useModelStore.getState();
  if (!stepSurface?.faceIds)
    throw new Error("the geometry does not name its CAD faces");
  const { points, triangles, faceIds } = stepSurface;
  const surface = { points, triangles, faceIds };
  const owners = [...cadFaceBodies(stepSurface)];
  const pointOnBody = (body: number) => {
    for (const [face, on] of owners) {
      const at =
        on.length === 1 && on[0] === body && pointOnFace(surface, face);
      if (at) return at;
    }
    throw new Error(`no point names body ${body} alone`);
  };
  const materialOf = (body: number, material: number) => {
    const found = materials.find((each) => each.id === material);
    if (!found) throw new Error(`body ${body} has no material ${material}`);
    return found.name;
  };
  const used = materials.filter((material) =>
    properties.some(
      ({ materialId, materialUnconfirmed }) =>
        materialId === material.id && !materialUnconfirmed,
    ),
  );
  const begun = yamlText({
    format: "kofem-study",
    version: 1,
    id: id(),
    name,
    geometry: {
      path: `${name.replace(/[/\\:]/g, "-")}.step`,
      sha256: sha256(step),
    },
    materials: used.map(({ young, poisson, density, ...material }) => ({
      id: id(),
      name: material.name,
      young: quantity(young, "MPa"),
      poisson: quantity(poisson, "1"),
      density: quantity(density, "t/mm^3"),
      ...(material.expansion !== undefined && {
        expansion: quantity(material.expansion, "1/K"),
      }),
      ...(material.yieldStrength !== undefined && {
        yieldStrength: quantity(material.yieldStrength, "MPa"),
      }),
    })),
    bodies: properties.map(({ id: body, materialId, materialUnconfirmed }) => ({
      id: id(),
      name: `Body ${body}`,
      at: quantity(pointOnBody(body), "mm"),
      // Without one, the study is refused until its author gives it one.
      ...(!materialUnconfirmed && {
        material: materialOf(body, materialId),
      }),
    })),
    ...(bolts.length > 0 && {
      bolts: bolts.map(({ name: bolt, from, to, radius }) => ({
        id: id(),
        name: bolt,
        from: quantity(from, "mm"),
        to: quantity(to, "mm"),
        radius: quantity(radius, "mm"),
      })),
    }),
    mesh: {
      maxSize: quantity(Number(maxElementSize), "mm"),
      minSize: quantity(Number(minElementSize), "mm"),
      order: 2,
    },
    solver: { name: "kofem", analysis: "static", method: "auto" },
  });
  return begun + rest();
}
