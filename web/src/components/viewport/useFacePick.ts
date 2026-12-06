// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import type { ThreeEvent } from "@react-three/fiber";
import { useModelStore } from "../../store/modelStore";
import {
  pickFaceNodeIds,
  pickEdgeNodeIds,
  pickEdgeSeed,
  pickPointNodeId,
  nearestReferencePoint,
  pickedSolid,
  toggleFaceSelection,
  snapToAxis,
} from "../../lib/facePick";
import { cadShellPick } from "../../lib/cadShell";
import { surfaceTriangleOwners } from "../../lib/interfaceSplit";
import { useFemModule } from "../../hooks/useFemModule";
import type { BoundaryMeshTopo, Vec3 } from "../../lib/facePick";
import { rimEdgeKey, type ShellRim } from "../../lib/shellRim";
import { freeBeamEndFaceNodes } from "../../lib/beamBodies";
import {
  bodyOfTriangle,
  type Property,
  type StepTessellation,
} from "../../store/geometrySlice";
import { tr } from "../../i18n/useLocale";
import { beamMessages } from "../../i18n/messages/beams";

// Picking handler for the undeformed boundary surface: clicks are matched
// against undeformed node positions, so the deformed result surface never
// carries it (a pick session ends when the app leaves Supports & Loads,
// KOF-407). Returns undefined outside pick mode so the mesh carries no onClick
// at all.
//
// Face mode selects a surface region: when OCC face IDs are available (STEP mesh
// via Netgen) an instant face-ID lookup (topologically exact on any CAD face),
// otherwise a BFS flood-fill with normal-angle thresholds (parametric box mesh
// or .inp import). Edge mode selects the boundary polyline near the click — the
// only way to grab the rim of a flat shell, whose whole sheet is one region.
// Where the rim came from a CAD face the shell idealisation collapsed (a
// plate's side face, lib/shellRim), it selects that face's whole rim and
// remembers the face, so the selection survives a re-mesh like a face pick.
// Point mode selects the single nearest node of the clicked facet.
export function useFacePick(
  boundaryMeshTopo: BoundaryMeshTopo | null,
  getPos: (id: number) => Vec3,
  shellRim: ShellRim,
): ((e: ThreeEvent<MouseEvent>) => void) | undefined {
  const pickMode = useModelStore((s) => s.pickMode);
  const pickGeometry = useModelStore((s) => s.pickGeometry);
  const selectedFace = useModelStore((s) => s.selectedFace);
  const pendingFaces = useModelStore((s) => s.pendingFaces);
  const setSelectedFace = useModelStore((s) => s.setSelectedFace);
  const setPendingFaces = useModelStore((s) => s.setPendingFaces);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const interfaces = useModelStore((s) => s.interfaces);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const surfaceTriangles = useModelStore((s) => s.surfaceTriangles);
  const hiddenBodyIds = useModelStore((s) => s.hiddenBodyIds);
  const properties = useModelStore((s) => s.properties);
  const { ready: femReady } = useFemModule();

  // The faces between two bodies, and which bodies own each surface triangle
  // (Rust surface_owners), once per mesh: only a model with interfaces needs
  // them.
  const interfaceFaces = useMemo(
    () => new Set((interfaces ?? []).flatMap((i) => i.faceIds)),
    [interfaces],
  );
  const sides = useMemo(() => {
    if (interfaceFaces.size === 0 || !surfaceTriangles || !femReady)
      return null;
    const key = (t: readonly number[]) =>
      [...t].sort((p, q) => p - q).join(",");
    return {
      triangleAt: new Map(surfaceTriangles.map((t, at) => [key(t), at])),
      owners: surfaceTriangleOwners(
        nodes.map((n) => n.id),
        elements,
        surfaceTriangles,
      ),
      key,
    };
  }, [interfaceFaces, surfaceTriangles, femReady, nodes, elements]);
  const hiddenSolids = useMemo(
    () =>
      new Set([
        ...hiddenBodyIds,
        ...properties.filter((p) => p.suppressed).map((p) => p.id),
      ]),
    [hiddenBodyIds, properties],
  );

  // A whole face between two bodies (an interface face) remembers the body it
  // was picked on, so it keeps to that body's side of the face once the
  // interface is removed (KOF-541). Undefined for any other face.
  function interfaceFaceSolid(
    cadFaceId: number,
    triangle: [number, number, number],
  ): number | undefined {
    if (!interfaceFaces.has(cadFaceId)) return undefined;
    if (!sides)
      throw new Error(
        "Picked an interface face before the Rust module could tell its side",
      );
    const at = sides.triangleAt.get(sides.key(triangle));
    if (at === undefined) return undefined;
    return pickedSolid(
      [sides.owners[2 * at], sides.owners[2 * at + 1]],
      hiddenSolids,
    );
  }

  function handleFacePick(e: ThreeEvent<MouseEvent>) {
    if (!pickMode || e.faceIndex == null || !boundaryMeshTopo) return;
    e.stopPropagation();

    const startIdx = e.faceIndex;
    if (startIdx >= boundaryMeshTopo.triangles.length) return;

    const clickPoint: Vec3 = [e.point.x, e.point.y, e.point.z];
    // The collapsed CAD face behind the rim edge an edge pick starts from.
    let rimFace: number | undefined;
    if (pickGeometry === "edge") {
      const seed = pickEdgeSeed(clickPoint, startIdx, boundaryMeshTopo, getPos);
      if (seed) rimFace = shellRim.faceOfEdge.get(rimEdgeKey(...seed));
    }
    const rimNodes =
      rimFace !== undefined ? shellRim.nodesByFace.get(rimFace) : undefined;
    const picked =
      pickGeometry === "edge"
        ? rimNodes
          ? new Set(rimNodes)
          : pickEdgeNodeIds(clickPoint, startIdx, boundaryMeshTopo, getPos)
        : pickGeometry === "point"
          ? pickPointNodeId(clickPoint, startIdx, boundaryMeshTopo, getPos)
          : pickFaceNodeIds(startIdx, boundaryMeshTopo);
    let faceNodeIds = [...picked];
    if (faceNodeIds.length === 0) return;

    // In point mode a coupling's REFERENCE POINT competes with the mesh node.
    // It belongs to no surface, so the ray can only ever report the mesh behind
    // it — which on a marker drawn over the face it couples is always the mesh.
    // Whether the point or the node was meant is decided by which is nearer to
    // where the click landed, the same rule pickPointNodeId uses to choose
    // between the corners of a facet.
    if (pickGeometry === "point" && couplingGroups.length > 0) {
      const nearestNode = getPos(faceNodeIds[0]);
      const nodeDistSq =
        (clickPoint[0] - nearestNode[0]) ** 2 +
        (clickPoint[1] - nearestNode[1]) ** 2 +
        (clickPoint[2] - nearestNode[2]) ** 2;
      const nearestRef = nearestReferencePoint(
        clickPoint,
        couplingGroups.map((group) => ({
          nodeId: group.refNodeId,
          point: group.point,
        })),
      );
      if (nearestRef && nearestRef.distSq < nodeDistSq)
        faceNodeIds = [nearestRef.nodeId];
    }
    // The normal decides which axis/extreme the picked face is snapped to, and
    // that selection becomes solver input. Substituting +Y for a missing normal
    // would silently snap the pick to the wrong face — drop the pick instead.
    if (!e.face) return;
    const { axis, isMax } = snapToAxis(e.face.normal);

    // Current selection = accumulated pending faces plus the active one.
    // Re-selecting an already-picked face toggles it off instead of adding a
    // duplicate (#264).
    const current = selectedFace
      ? [...pendingFaces, selectedFace]
      : pendingFaces;
    // A face pick on a triangle with a CAD face behind it selected that whole
    // face (pickFaceNodeIds' CAD face ID mode), and an edge pick on a
    // collapsed face's rim that face's whole rim: remember which, so the entry
    // can be re-resolved on a new mesh.
    const cadFaceId =
      pickGeometry === "face"
        ? boundaryMeshTopo.faceIds?.[startIdx]
        : pickGeometry === "edge" && rimNodes
          ? rimFace
          : undefined;
    const solidId =
      pickGeometry === "face" && cadFaceId !== undefined
        ? interfaceFaceSolid(cadFaceId, boundaryMeshTopo.triangles[startIdx])
        : undefined;
    const next = toggleFaceSelection(
      current,
      {
        nodeIds: faceNodeIds,
        axis,
        isMax,
        label: "",
        ...(cadFaceId !== undefined ? { cadFaceId } : {}),
        ...(solidId !== undefined ? { solidId } : {}),
      },
      pickGeometry,
      // A flood-fill face pick toggles off a selection containing the clicked
      // triangle, even when this seed grew a different region (KOF-211).
      pickGeometry === "face" && cadFaceId === undefined
        ? boundaryMeshTopo.triangles[startIdx]
        : undefined,
    );

    // Re-split into pending faces + the active (last) selection.
    setPendingFaces(next.slice(0, -1));
    setSelectedFace(next.length > 0 ? next[next.length - 1] : null);
  }

  return pickMode ? handleFacePick : undefined;
}

// Picking handler for the CAD faces drawn transparent over the mesh: a Shell
// body's on the CAD mid-surface path (KOF-498), and a Beam body's (KOF-552).
// The CAD geometry is the ground truth: a click selects the whole CAD face
// under the cursor, and what it stands for in the mesh says which nodes it
// is. On a shell, Face mode takes a top or bottom face (its facets), Edge
// mode a side face (the rim it collapsed to). On a beam, Face mode takes a
// free end face (its end node); a side face is refused with the reason. A
// click on a face of another kind is left alone, so it reaches the mesh
// behind. Point mode picks mesh nodes only, so it has no handler here.
export function useCadFacePick():
  ((cadFaceId: number, e: ThreeEvent<MouseEvent>) => void) | undefined {
  const pickMode = useModelStore((s) => s.pickMode);
  const pickGeometry = useModelStore((s) => s.pickGeometry);
  const links = useModelStore((s) => s.midSurfaceLinks);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const surfaceFaceIds = useModelStore((s) => s.surfaceFaceIds);
  const stepSurface = useModelStore((s) => s.stepSurface);
  const selectedFace = useModelStore((s) => s.selectedFace);
  const pendingFaces = useModelStore((s) => s.pendingFaces);
  const setSelectedFace = useModelStore((s) => s.setSelectedFace);
  const setPendingFaces = useModelStore((s) => s.setPendingFaces);
  const setPickRefusal = useModelStore((s) => s.setPickRefusal);
  const beamEnds = useMemo(
    () => freeBeamEndFaceNodes({ nodes, elements, surfaceFaceIds }, properties),
    [nodes, elements, surfaceFaceIds, properties],
  );
  const beamFaces = useMemo(
    () => beamBodyFaces(stepSurface, properties, surfaceFaceIds),
    [stepSurface, properties, surfaceFaceIds],
  );
  if (!pickMode || pickGeometry === "point") return undefined;
  if (!links && beamEnds.size === 0) return undefined;

  const select = (
    pick: { nodeIds: number[]; geometry: typeof pickGeometry },
    cadFaceId: number,
    e: ThreeEvent<MouseEvent>,
  ) => {
    if (pick.geometry !== pickGeometry || !e.face) return;
    e.stopPropagation();
    const current = selectedFace
      ? [...pendingFaces, selectedFace]
      : pendingFaces;
    const next = toggleFaceSelection(
      current,
      {
        nodeIds: pick.nodeIds,
        ...snapToAxis(e.face.normal),
        label: "",
        cadFaceId,
      },
      pickGeometry,
    );
    setPendingFaces(next.slice(0, -1));
    setSelectedFace(next.length > 0 ? next[next.length - 1] : null);
  };

  return (cadFaceId, e) => {
    const end = beamEnds.get(cadFaceId);
    if (end !== undefined) {
      select({ nodeIds: end, geometry: "face" }, cadFaceId, e);
      return;
    }
    if (beamFaces.has(cadFaceId)) {
      e.stopPropagation();
      setPickRefusal(tr(beamMessages).sideFacePick);
      return;
    }
    if (!links) return;
    const pick = cadShellPick(links, elements, cadFaceId);
    if (pick) select(pick, cadFaceId, e);
  };
}

// The CAD faces of the meshed Beam bodies that no solid region's mesh
// covers: their side faces and free ends, which only the beam stands for.
function beamBodyFaces(
  stepSurface: StepTessellation | null,
  properties: readonly Property[],
  surfaceFaceIds: readonly number[] | null,
): Set<number> {
  const beams = new Set(
    properties.filter((p) => p.beamBody !== undefined).map((p) => p.id),
  );
  const faces = new Set<number>();
  if (beams.size === 0 || !stepSurface?.faceIds) return faces;
  const solid = new Set(surfaceFaceIds ?? []);
  stepSurface.faceIds.forEach((face, t) => {
    if (beams.has(bodyOfTriangle(stepSurface, t)) && !solid.has(face))
      faces.add(face);
  });
  return faces;
}

// Picking handler for a coupling's REFERENCE POINT marker — the second of the
// two routes by which a reference point is selected.
//
// The first is the distance test inside handleFacePick above, which covers the
// usual case: the marker is drawn on or near the surface it couples, so the ray
// reports that surface and the point is chosen by being nearer to the click.
// This one covers the case that test cannot reach — a point placed clear of the
// model, where the ray hits nothing at all and no surface event is raised.
//
// Only in POINT mode: in face or edge mode the marker would sit in front of the
// surface being picked and swallow clicks meant for it. Returns undefined
// otherwise, so the marker carries no onClick at all and stays inert.
export function useReferencePointPick():
  ((nodeId: number) => void) | undefined {
  const pickMode = useModelStore((s) => s.pickMode);
  const pickGeometry = useModelStore((s) => s.pickGeometry);
  const selectedFace = useModelStore((s) => s.selectedFace);
  const pendingFaces = useModelStore((s) => s.pendingFaces);
  const setSelectedFace = useModelStore((s) => s.setSelectedFace);
  const setPendingFaces = useModelStore((s) => s.setPendingFaces);

  function pickReferencePoint(nodeId: number) {
    const current = selectedFace
      ? [...pendingFaces, selectedFace]
      : pendingFaces;
    // A reference point has no surface and so no normal; the axis/isMax fields
    // exist to snap a FACE pick to an extreme and mean nothing here.
    const next = toggleFaceSelection(
      current,
      { nodeIds: [nodeId], axis: "X", isMax: true, label: "" },
      "point",
    );
    setPendingFaces(next.slice(0, -1));
    setSelectedFace(next.length > 0 ? next[next.length - 1] : null);
  }

  return (pickMode === "bc" || pickMode === "load") && pickGeometry === "point"
    ? pickReferencePoint
    : undefined;
}
