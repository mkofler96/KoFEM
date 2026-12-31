// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useMemo, useRef } from "react";
import { useModelStore } from "../../store/modelStore";
import { meshRowDetail } from "../../lib/modelDisplay";
import { useMeshNodeCount } from "../../hooks/useMeshStatistics";
import {
  meshKind,
  meshSizesChanged,
  meshStaleMessage,
} from "../../store/geometrySlice";
import { meshIsStudyLevel, plotLabel, studyName } from "../../store/studySlice";
import { studiesMessages } from "../../i18n/messages/studies";
import { geometryMessages } from "../../i18n/messages/geometry";
import {
  interfaceLabel,
  isInterfaceActive,
  listedInterfaces,
  unconnectedBodies,
} from "../../lib/interfaces";
import { bodyGroups, solidName } from "../../lib/regions";
import { listRefinements } from "../../lib/refinements";
import type { BoundarySymbol } from "./BoundarySymbolIcon";
import { loadKind } from "../../store/boundaryGroups";
import { waitingGroupIds } from "../../lib/waitingGroups";
import {
  addSelection,
  MESH_ITEM_ID,
  REACTIONS_ITEM_ID,
  ACCELERATION_ITEM_ID,
  TEMPERATURE_ITEM_ID,
  GENERAL_CONTACT_ITEM_ID,
  type TreeGroup,
  type TreeItemKind,
} from "../../store/viewSlice";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { shellMessages } from "../../i18n/messages/shell";
import { useShownLoads } from "../../hooks/useShownLoads";
import { useJoinedBodies } from "../../hooks/useJoinedBodies";
import { boundaryMessages } from "../../i18n/messages/boundary";

export interface TreeItem {
  kind: TreeItemKind;
  id: number;
  label: string;
  // Swatch colour (bodies and materials carry their material's colour).
  color?: string;
  symbol?: BoundarySymbol;
  // Muted text at the row's end (the mesh's node count, or that it is out of
  // date).
  detail?: string;
  // Out of the analysis (an interface of a suppressed body): drawn dimmed and
  // not highlighted on hover.
  inactive?: boolean;
  // Bodies and regions: the CAD solids the entry stands for — what hovering
  // highlights, the eye hides and suppression takes out.
  solidIds?: number[];
  // A region under its body, a load under its load case: drawn indented.
  nested?: boolean;
}

// The model objects listed under each tree group. Groups without objects map
// to an empty list.
export function useTreeItems(): Record<TreeGroup, TreeItem[]> {
  const hasGeometry = useModelStore(
    (s) => s.stepSurface !== null || s.nodes.length > 0,
  );
  const properties = useModelStore((s) => s.properties);
  const interfaces = useModelStore((s) => s.interfaces);
  const materials = useModelStore((s) => s.materials);
  const bcGroups = useModelStore((s) => s.bcGroups);
  const shownLoads = useShownLoads();
  const loadCases = useModelStore((s) => s.loadCases);
  const activeLoadCaseId = useModelStore((s) => s.activeLoadCaseId);
  const waitingGroups = useModelStore((s) => s.waitingGroups);
  const tieGroups = useModelStore((s) => s.tieGroups);
  const joined = useJoinedBodies();
  const contactGroups = useModelStore((s) => s.contactGroups);
  const generalContact = useModelStore((s) => s.generalContact);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const temperature = useModelStore((s) => s.temperature);
  const acceleration = useModelStore((s) => s.acceleration);
  // The solve's nodes, as the Mesh panel counts them (KOF-665): a
  // quadratic mesh's edge nodes too.
  const nodeCount = useMeshNodeCount();
  const faceSizes = useModelStore((s) => s.faceSizes);
  const meshType = useModelStore((s) =>
    s.nodes.length > 0 ? meshKind(s.elements) : null,
  );
  const text = useT(shellMessages);
  const boundaryText = useT(boundaryMessages);
  const studyText = useT(studiesMessages);
  const geometryText = useT(geometryMessages);
  const intl = useIntlTag();
  const meshOutOfDate = useMeshOutOfDate();
  const studies = useModelStore((s) => s.studies);
  const resultPlots = useModelStore((s) => s.resultPlots);
  const showReactions = useModelStore((s) => s.showReactions);

  return useMemo(() => {
    const colorOf = (materialId: number) =>
      materials.find((m) => m.id === materialId)?.color;
    const unbonded = new Set(unconnectedBodies(interfaces, properties, joined));
    // The tree's note on a body or region whose material the mesh offered
    // and nobody has chosen yet (KOF-413).
    const chooseMaterial = text.chooseMaterial;
    // A support or load picked only on suppressed bodies waits for them
    // (KOF-628): it stays listed, out of the analysis. Before the first mesh
    // it waits for that alone.
    const waiting = waitingGroupIds(waitingGroups);
    const waitingItem = (
      group: { id: number; faces: unknown[] },
      ids: Set<number>,
    ) =>
      group.faces.length === 0 && ids.has(group.id) && meshType !== null
        ? { detail: text.suppressed, inactive: true }
        : {};
    const loadItems = (nested: boolean) =>
      shownLoads.map((g): TreeItem => ({
        kind: "load",
        id: g.id,
        label: g.name,
        symbol: loadKind(g),
        nested,
        ...waitingItem(g, waiting.load),
      }));
    // The loads of the shown case follow it (KOF-685).
    const caseItems = loadCases.flatMap(({ id, name }): TreeItem[] => [
      { kind: "loadCase", id, label: name },
      ...(id === activeLoadCaseId ? loadItems(true) : []),
    ]);
    return {
      // The store always carries a default body; it is only a body of the
      // model once there is geometry.
      // A body is listed by its body number; one that a split cut into
      // regions lists them under it (KOF-257).
      geometry: hasGeometry
        ? bodyGroups(properties).flatMap(({ body, regions }): TreeItem[] => {
            const floating = regions.some((r) => unbonded.has(r.id));
            // A body the mesh added has a material nobody chose (KOF-413).
            const unconfirmed = regions.some((r) => r.materialUnconfirmed);
            if (regions.length === 1)
              return [
                {
                  kind: "body",
                  id: body,
                  label: geometryText.bodyName(body),
                  color: colorOf(regions[0].materialId),
                  detail: unconfirmed
                    ? chooseMaterial
                    : floating
                      ? text.unbonded
                      : undefined,
                  solidIds: [regions[0].id],
                },
              ];
            return [
              {
                kind: "body",
                id: body,
                label: geometryText.bodyName(body),
                detail: unconfirmed
                  ? chooseMaterial
                  : floating
                    ? text.unbonded
                    : text.regionCount(regions.length),
                solidIds: regions.map((r) => r.id),
              },
              ...regions.map((r, k): TreeItem => ({
                kind: "region",
                id: r.id,
                label: geometryText.regionName(k + 1),
                color: colorOf(r.materialId),
                detail: r.materialUnconfirmed ? chooseMaterial : undefined,
                solidIds: [r.id],
                nested: true,
              })),
            ];
          })
        : [],
      materials: materials.map((m) => ({
        kind: "material" as const,
        id: m.id,
        label: m.name,
        color: m.color,
      })),
      // The mesh, and its refinements under it (KOF-517); before there is a
      // mesh the refinements stand on their own.
      mesh: [
        ...(meshType !== null
          ? [
              {
                kind: "mesh" as const,
                id: MESH_ITEM_ID,
                label: {
                  volume: text.volumeMesh,
                  shell: text.shellMesh,
                  mixed: text.mixedMesh,
                  plane: text.planeMesh,
                }[meshType],
                detail: meshRowDetail(nodeCount, meshOutOfDate, intl),
              },
            ]
          : []),
        ...listRefinements(faceSizes, properties).map((r, k): TreeItem =>
          r.kind === "face"
            ? {
                kind: "faceRefinement",
                id: r.key,
                label: text.faceRefinement(k + 1),
                detail: text.refinementFaces(r.size, r.faceIds.length),
                nested: meshType !== null,
              }
            : {
                kind: "bodyRefinement",
                id: r.solidId,
                label: solidName(properties, r.solidId),
                detail: text.refinementSize(r.size),
                nested: meshType !== null,
              },
        ),
      ],
      boundary: [
        ...bcGroups.map((g) => ({
          kind: "bc" as const,
          id: g.id,
          label: g.name,
          symbol: "support" as const,
          ...waitingItem(g, waiting.bc),
        })),
        ...(loadCases.length === 0 ? loadItems(false) : caseItems),
        ...tieGroups.map((g) => ({
          kind: "tie" as const,
          id: g.id,
          label: g.name,
          symbol: "tie" as const,
        })),
        ...contactGroups.map((g) => ({
          kind: "contact" as const,
          id: g.id,
          label: g.name,
          symbol: "contact" as const,
          ...(g.finiteSliding ? { detail: boundaryText.finiteSliding } : {}),
        })),
        // The one contact between all bodies of the model, when it has one.
        ...(generalContact
          ? [
              {
                kind: "generalContact" as const,
                id: GENERAL_CONTACT_ITEM_ID,
                label: boundaryText.kindGeneralContact,
                symbol: "contact" as const,
                ...(generalContact.finiteSliding
                  ? { detail: boundaryText.finiteSliding }
                  : {}),
              },
            ]
          : []),
        ...couplingGroups.map((g) => ({
          kind: "coupling" as const,
          id: g.id,
          label: g.name,
          symbol: "coupling" as const,
        })),
        // The one temperature change of the model, when it has one.
        ...(temperature
          ? [
              {
                kind: "temperature" as const,
                id: TEMPERATURE_ITEM_ID,
                label: text.temperatureChange,
                symbol: "temperature" as const,
                detail: `ΔT = ${temperature.formula}`,
              },
            ]
          : []),
        ...(acceleration
          ? [
              {
                kind: "acceleration" as const,
                id: ACCELERATION_ITEM_ID,
                label: text.kindAcceleration,
                symbol: "acceleration" as const,
              },
            ]
          : []),
        // The interface conditions between bodies, detected from the geometry
        // and marked with their type.
        ...listedInterfaces(interfaces, properties).map((i) => {
          const active = isInterfaceActive(i, properties);
          return {
            kind: "interface" as const,
            id: i.id,
            label: interfaceLabel(i, properties),
            symbol: "interface" as const,
            detail: active ? { bonded: text.bonded }[i.type] : text.inactive,
            inactive: !active,
          };
        }),
      ],
      studies: studies.map((st) => ({
        kind: "study" as const,
        id: st.id,
        label: studyName(studyText, st),
      })),
      // A plot's section cut follows it, indented (a result output of it).
      // The reactions output follows the plots.
      results: [
        ...resultPlots.flatMap((p) => [
          { kind: "plot" as const, id: p.id, label: plotLabel(p) },
          ...(p.section
            ? [
                {
                  kind: "section" as const,
                  id: p.id,
                  label: text.section("XYZ"[p.section.axis]),
                  nested: true,
                },
              ]
            : []),
        ]),
        ...(showReactions
          ? [
              {
                kind: "reactions" as const,
                id: REACTIONS_ITEM_ID,
                label: text.reactions,
              },
            ]
          : []),
      ],
    };
  }, [
    hasGeometry,
    properties,
    interfaces,
    joined,
    materials,
    bcGroups,
    shownLoads,
    loadCases,
    activeLoadCaseId,
    waitingGroups,
    tieGroups,
    contactGroups,
    generalContact,
    couplingGroups,
    temperature,
    acceleration,
    nodeCount,
    faceSizes,
    meshType,
    meshOutOfDate,
    studies,
    resultPlots,
    showReactions,
    text,
    boundaryText,
    studyText,
    geometryText,
    intl,
  ]);
}

// Whether the current mesh no longer matches the model: the mesh settings have
// changed since it was made, or a body was suppressed or restored after it.
// Regenerating the mesh brings it back in line. False without a mesh.
export function useMeshOutOfDate(): boolean {
  return useModelStore((s) => {
    if (s.nodes.length === 0) return false;
    return (
      meshStaleMessage(s) !== null ||
      (meshSizesChanged(
        s.meshSizes,
        s.maxElementSize,
        s.minElementSize,
        s.properties,
        s.faceSizes,
      ) &&
        !meshIsStudyLevel(s))
    );
  });
}

// Keeps the tree selection pointing at something that exists: an object that
// was deleted falls back to its group's "+ Add", and a creation form that just
// created an object moves on to that object — "+ Add" → apply lands on the new
// item, shown as saved (created) rather than with its editor open.
export function useTreeSelectionSync(): void {
  const items = useTreeItems();
  const selection = useModelStore((s) => s.treeSelection);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const previous = useRef(items);

  useEffect(() => {
    const before = previous.current;
    previous.current = items;
    const { group, target } = selection;
    const list = items[group];
    if (
      target.type === "item" &&
      !list.some((i) => i.kind === target.kind && i.id === target.id)
    ) {
      selectTreeNode(addSelection(group));
      return;
    }
    if (target.type !== "add") return;
    const known = new Set(before[group].map((i) => `${i.kind}:${i.id}`));
    const created = list.find(
      (i) =>
        !known.has(`${i.kind}:${i.id}`) &&
        // A boundary "+ Add" creates its own kind; materials have one kind.
        // Interfaces are detected, never created by a form. A refinement is
        // made by its own form, whose Save returns to the mesh settings.
        i.kind !== "interface" &&
        i.kind !== "faceRefinement" &&
        i.kind !== "bodyRefinement" &&
        (target.kind === null || i.kind === target.kind),
    );
    // Import replaces the bodies wholesale and moves on to Mesh by itself.
    if (created && group !== "geometry")
      selectTreeNode({
        group,
        target: {
          type: "item",
          kind: created.kind,
          id: created.id,
          created: true,
        },
      });
  }, [items, selection, selectTreeNode]);
}
