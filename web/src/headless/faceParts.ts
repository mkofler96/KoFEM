// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports and loads on a part of a CAD face. The faces are cut with the split
// tool's planes along the boxes a job gives, so what is saved has them as the
// app would have made them. A job names every face by the number `describe`
// gave it, however often the faces are cut before its turn.

import { faceDistances, pointOnFace } from "../lib/faceAtPoint";
import type { FacedSurface } from "../lib/faceAtPoint";
import { requestEdit, type SplitReply } from "../lib/geometryEditRequests";
import { splitPlane, type GeometryEdit } from "../lib/geometryEdits";
import type { StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { boxes, type Box } from "./boxes";
import type { FacePart, PickedFace, StaticSetup } from "./setup";

const AXES = ["x", "y", "z"] as const;

/** mm: what lies closer to a plane than this lies on it. `describe` rounds to
 *  a hundredth, and a box read off it must not cut a sliver from a face. */
const ON_PLANE = 0.006;
/** How far the areas of a face's pieces may miss the area of the face. */
const AREA_TOLERANCE = 1e-3;

/** What a support or load took of a face. */
interface Taken extends FacePart {
  of: string;
  /** mm² */
  area: number;
}

const store = () => useModelStore.getState();

function openSurface(): FacedSurface {
  const { stepSurface } = store();
  if (!stepSurface?.faceIds)
    throw new Error("the geometry does not name its CAD faces");
  const { points, triangles, faceIds } = stepSurface;
  return { points, triangles, faceIds };
}

const areaOf = (face: number): number => {
  const found = store().cadFaces?.[face - 1];
  if (!found) throw new Error(`there is no CAD face ${face}`);
  return found.area;
};

/** The old face each new one is or is a piece of. The engine names those it
 *  left alone; the others lie on the face they come from. */
function originOf(
  sources: number[],
  before: FacedSurface,
  after: FacedSurface,
): number[] {
  const kept = new Set(sources);
  const changed = (face: number) => !kept.has(face);
  return sources.map((old, index) => {
    if (old !== 0) return old;
    const at = pointOnFace(after, index + 1);
    const nearest =
      at && faceDistances(before, at).find(([face]) => changed(face));
    if (!nearest)
      throw new Error(
        `a cut left a piece at CAD face ${index + 1} that is too narrow to tell which face it is of`,
      );
    return nearest[0];
  });
}

async function cut(
  faceIds: number[],
  axis: (typeof AXES)[number],
  position: number,
): Promise<number[]> {
  const { stepBytes, geometryFormat, applyGeometryEdit } = store();
  if (!stepBytes) throw new Error("there is no CAD file to cut");
  const edit: GeometryEdit = {
    type: "split_geometry",
    edit: { split: { mode: "faces", ...splitPlane(axis, position), faceIds } },
  };
  const before = openSurface();
  const { bytes, cadFaces, bodyCount, bodySources, faceSources, ...rest } =
    await requestEdit<SplitReply>(
      { bytes: stepBytes, format: geometryFormat },
      edit,
    );
  const {
    points,
    triangles,
    bodyIds,
    faceIds: faces,
    openSurface: open,
  } = rest;
  const surface: StepTessellation = {
    ...{ points, triangles, bodyIds, faceIds: faces },
    openSurface: open,
  };
  applyGeometryEdit(
    ...([edit, bytes, cadFaces, surface, bodyCount] as const),
    ...([bodySources, "regions", faceSources] as const),
  );
  return originOf(faceSources, before, openSurface());
}

/** Shares more with the box than a side; one that is flat there only lies in
 *  it. */
const overlap = (box: Box, { from, to }: FacePart) =>
  AXES.every((_, i) => {
    const shared = Math.min(box.to[i], to[i]) - Math.max(box.from[i], from[i]);
    const isFlat =
      Math.min(box.to[i] - box.from[i], to[i] - from[i]) <= ON_PLANE;
    return shared > (isFlat ? -ON_PLANE : ON_PLANE);
  });
const within = (box: Box, { from, to }: FacePart) =>
  AXES.every(
    (_, i) =>
      box.from[i] >= from[i] - ON_PLANE && box.to[i] <= to[i] + ON_PLANE,
  );

/** Cuts the open part's faces along the boxes of the setup, and gives the
 *  setup on the faces there are then. Before the part's bolts are linked and
 *  before it is meshed. */
export async function cutFaces(
  setup: StaticSetup<PickedFace>,
): Promise<{ setup: StaticSetup; parts: Taken[] }> {
  const groups = [...setup.supports, ...setup.loads];
  const parts = groups
    .flatMap(({ faces }) => faces)
    .filter((face) => typeof face !== "number");
  const faceCount = store().cadFaces?.length ?? 0;
  const missing = parts.find(({ face }) => face > faceCount);
  if (missing) throw new Error(`there is no CAD face ${missing.face}`);

  // Of each face there is now, the one it was.
  let origins = Array.from({ length: faceCount }, (_, index) => index + 1);
  const areas = origins.map(areaOf);
  const piecesOf = (face: number) =>
    origins.flatMap((origin, index) => (origin === face ? [index + 1] : []));
  const extents = () => {
    const surface = openSurface();
    const all = boxes(surface, surface.faceIds);
    return (face: number): Box => {
      const box = all.get(face);
      if (!box) throw new Error(`CAD face ${face} has no surface`);
      return box;
    };
  };

  for (const part of parts)
    for (const [i, axis] of AXES.entries())
      for (const position of [part.from[i], part.to[i]]) {
        const extent = extents();
        const crossed = piecesOf(part.face).filter((piece) => {
          const box = extent(piece);
          return (
            box.from[i] < position - ON_PLANE &&
            box.to[i] > position + ON_PLANE &&
            overlap(box, part)
          );
        });
        if (crossed.length === 0) continue;
        const before = origins;
        origins = (await cut(crossed, axis, position)).map(
          (face) => before[face - 1],
        );
      }

  for (const [index, area] of areas.entries()) {
    const pieces = piecesOf(index + 1).map(areaOf);
    const sum = pieces.reduce((total, each) => total + each, 0);
    if (Math.abs(sum - area) > AREA_TOLERANCE * area)
      throw new Error(`the pieces of CAD face ${index + 1} do not make it up`);
  }

  const extent = extents();
  const taken: Taken[] = [];
  const onPieces = <Group extends { name: string; faces: PickedFace[] }>(
    group: Group,
  ) => ({
    ...group,
    faces: [
      ...new Set(
        group.faces.flatMap((face) => {
          if (typeof face === "number") {
            // One there is not is refused as on any setup.
            return face > faceCount ? [face] : piecesOf(face);
          }
          const pieces = piecesOf(face.face).filter((piece) =>
            within(extent(piece), face),
          );
          if (pieces.length === 0)
            throw new Error(
              `${group.name}: nothing of CAD face ${face.face} is within its box`,
            );
          const area = pieces.map(areaOf).reduce((sum, each) => sum + each, 0);
          taken.push({ of: group.name, ...face, area: Math.round(area) });
          return pieces;
        }),
      ),
    ],
  });
  return {
    setup: {
      ...setup,
      supports: setup.supports.map(onPieces),
      loads: setup.loads.map(onPieces),
    },
    parts: taken,
  };
}
