// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, type ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import {
  ADD_REFINEMENT,
  addSelection,
  isDrawnBoundaryKind,
  itemSelection,
  materialLeftSelection,
  meshSelection,
  type AddKind,
  type TreeGroup,
  type TreeItemKind,
  type TreeSelection,
} from "../../store/viewSlice";
import { canDeleteMaterial } from "../../store/materialSlice";
import { ROW_ACTIONS } from "../../store/treeRowActions";
import { useTreeItems } from "./modelTreeItems";
import { EYE_ICON, EYE_OFF_ICON } from "./bodyIcons";
import { BoundarySymbolIcon } from "./BoundarySymbolIcon";
import { requestDelete } from "../../store/confirmDelete";
import { couplingDependents } from "../../store/couplingSlice";
import { loadCaseDependents } from "../../lib/loadCases";
import { useT } from "../../i18n/useLocale";
import { shellMessages } from "../../i18n/messages/shell";
import styles from "./ModelTree.module.css";

// The dividers in order; each lists its objects and ends in "+ Add". No label
// the app generates for an object may contain a divider label (tests select
// tree buttons by text).
export const TREE_GROUPS: TreeGroup[] = [
  "geometry",
  "materials",
  "mesh",
  "boundary",
  "studies",
  "results",
];

// What deleting a row's object deletes with it.
function dependents(kind: TreeItemKind, id: number): string[] {
  const model = useModelStore.getState();
  if (kind === "coupling") return couplingDependents(model, id);
  if (kind === "loadCase") return loadCaseDependents(model.loadGroups, id);
  return [];
}

type ShellText = (typeof shellMessages)["en"];

export function treeGroupLabel(text: ShellText, group: TreeGroup): string {
  return {
    geometry: text.groupGeometry,
    materials: text.groupMaterials,
    mesh: text.groupMesh,
    boundary: text.groupBoundary,
    studies: text.groupStudies,
    results: text.groupResults,
  }[group];
}

// A row keeps room for every button its kind can carry, filled or not, so its
// label never moves when one appears.
const actionCount = (kind: TreeItemKind) =>
  Number(ROW_ACTIONS[kind].eye) + Number(ROW_ACTIONS[kind].cross);
const ACTION_ROOM = ["", styles.oneAction, styles.twoActions];

// Analysis objects carry the hollow square instead of a dot.
const SQUARE_KINDS: TreeItemKind[] = [
  "mesh",
  "study",
  "plot",
  "section",
  "reactions",
  "loadCase",
];

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 10 10"
      width="9"
      height="9"
      className={open ? styles.chevronOpen : undefined}
    >
      <path
        d="M3.5 2l3 3-3 3"
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DeleteButton({
  testId,
  label,
  onClick,
}: {
  testId: string;
  label: string;
  onClick: () => void;
}) {
  const text = useT(shellMessages);
  return (
    <button
      className={`${styles.action} ${styles.cross}`}
      data-testid={testId}
      title={text.delete}
      aria-label={text.deleteItem(label)}
      onClick={onClick}
    >
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
        <path
          d="M2.5 2.5l5 5M7.5 2.5l-5 5"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

// Hides the body, or the support, load, tie, contact or coupling, in the
// viewport and nowhere else.
function EyeButton({
  testId,
  label,
  hidden,
  onClick,
}: {
  testId: string;
  label: string;
  hidden: boolean;
  onClick: () => void;
}) {
  const text = useT(shellMessages);
  return (
    <button
      className={`${styles.action} ${hidden ? styles.eyeOff : ""}`}
      data-testid={testId}
      title={hidden ? text.show : text.hide}
      aria-label={hidden ? text.showItem(label) : text.hideItem(label)}
      aria-pressed={hidden}
      onClick={onClick}
    >
      {hidden ? EYE_OFF_ICON : EYE_ICON}
    </button>
  );
}

// Vertical model tree: collapsible dividers (Geometry, Materials, …), each
// listing the objects it holds and a "+ Add" entry. Picking
// an entry opens its editor in the properties panel on the right.
export function ModelTree() {
  const selection = useModelStore((s) => s.treeSelection);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const setHighlightBodyId = useModelStore((s) => s.setHighlightBodyId);
  const setHighlightInterfaceId = useModelStore(
    (s) => s.setHighlightInterfaceId,
  );
  const setHighlightTreeItem = useModelStore((s) => s.setHighlightTreeItem);
  const hiddenBodyIds = useModelStore((s) => s.hiddenBodyIds);
  const hiddenBoundary = useModelStore((s) => s.hiddenBoundary);
  const toggleBoundaryVisibility = useModelStore(
    (s) => s.toggleBoundaryVisibility,
  );
  const properties = useModelStore((s) => s.properties);
  const suppressedIds = new Set(
    properties.filter((p) => p.suppressed).map((p) => p.id),
  );
  const toggleBodyVisibility = useModelStore((s) => s.toggleBodyVisibility);
  const setBodiesHidden = useModelStore((s) => s.setBodiesHidden);
  const deleteBcGroup = useModelStore((s) => s.deleteBcGroup);
  const deleteLoadGroup = useModelStore((s) => s.deleteLoadGroup);
  const deleteLoadCase = useModelStore((s) => s.deleteLoadCase);
  const deleteTieGroup = useModelStore((s) => s.deleteTieGroup);
  const deleteContactGroup = useModelStore((s) => s.deleteContactGroup);
  const deleteCouplingGroup = useModelStore((s) => s.deleteCouplingGroup);
  const removeInterface = useModelStore((s) => s.removeInterface);
  const materials = useModelStore((s) => s.materials);
  const deleteMaterial = useModelStore((s) => s.deleteMaterial);
  const deleteFaceRefinement = useModelStore((s) => s.deleteFaceRefinement);
  const setRegionMaxElementSize = useModelStore(
    (s) => s.setRegionMaxElementSize,
  );
  const setTemperature = useModelStore((s) => s.setTemperature);
  const setAcceleration = useModelStore((s) => s.setAcceleration);
  const setGeneralContact = useModelStore((s) => s.setGeneralContact);
  const deleteStudy = useModelStore((s) => s.deleteStudy);
  const deleteResultPlot = useModelStore((s) => s.deleteResultPlot);
  const setPlotSection = useModelStore((s) => s.setPlotSection);
  const deleteReactions = useModelStore((s) => s.deleteReactions);
  const items = useTreeItems();
  const hasGeometry = useModelStore((s) => s.stepSurface !== null);
  const text = useT(shellMessages);
  const [collapsed, setCollapsed] = useState<TreeGroup[]>([]);

  function toggle(id: TreeGroup) {
    setCollapsed((c) =>
      c.includes(id) ? c.filter((x) => x !== id) : [...c, id],
    );
  }

  const target = selection.target;
  const isItem = (group: TreeGroup, kind: TreeItemKind, id: number) =>
    selection.group === group &&
    target.type === "item" &&
    target.kind === kind &&
    target.id === id;
  // Delete a row's object, once the user confirms. The panel showing it goes
  // back to its group: a section cut to its plot, a refinement to the mesh.
  function deleteItem(group: TreeGroup, kind: TreeItemKind, itemId: number) {
    const remove: Partial<Record<TreeItemKind, (id: number) => void>> = {
      material: deleteMaterial,
      faceRefinement: deleteFaceRefinement,
      bodyRefinement: (id) => setRegionMaxElementSize(id, ""),
      bc: deleteBcGroup,
      loadCase: deleteLoadCase,
      load: deleteLoadGroup,
      tie: deleteTieGroup,
      contact: deleteContactGroup,
      generalContact: () => setGeneralContact(null),
      coupling: deleteCouplingGroup,
      temperature: () => setTemperature(null),
      acceleration: () => setAcceleration(null),
      interface: removeInterface,
      study: deleteStudy,
      plot: deleteResultPlot,
      section: (id) => setPlotSection(id, null),
      reactions: () => deleteReactions(),
    };
    const run = remove[kind];
    if (!run) throw new Error(`A ${kind} row cannot be deleted`);
    if (isItem(group, kind, itemId)) {
      const back: TreeSelection =
        kind === "section"
          ? itemSelection("results", "plot", itemId)
          : kind === "material"
            ? materialLeftSelection(materials, itemId)
            : group === "mesh"
              ? meshSelection(items.mesh.some((i) => i.kind === "mesh"))
              : addSelection(group);
      selectTreeNode(back);
    }
    run(itemId);
  }

  const isAdd = (group: TreeGroup, kind: AddKind | null) =>
    selection.group === group &&
    target.type === "add" &&
    (group !== "mesh" || target.kind === kind);

  function entry({
    key,
    active,
    testId,
    onClick,
    marker,
    label,
    detail,
    onHover,
    dimmed,
    actions,
    nested,
    rowClass,
  }: {
    key: string;
    active: boolean;
    testId: string;
    onClick: () => void;
    marker: ReactNode;
    label: string;
    detail?: string;
    onHover?: (on: boolean) => void;
    dimmed?: boolean;
    // An object row's eye and cross, at its right end inside the highlight:
    // siblings of the entry button, since a button may not contain another.
    actions?: ReactNode;
    // A region under its body: indented.
    nested?: boolean;
    // The row's place in a body's subtree: the body over its regions, a
    // region, the last region.
    rowClass?: string;
  }) {
    return (
      <li
        key={key}
        className={`${styles.entryRow} ${rowClass ?? ""}`}
        onMouseEnter={onHover && (() => onHover(true))}
        onMouseLeave={onHover && (() => onHover(false))}
      >
        <button
          className={`${styles.node} ${active ? styles.nodeActive : ""} ${dimmed ? styles.nodeDimmed : ""} ${nested ? styles.nodeNested : ""}`}
          aria-current={active ? "true" : undefined}
          data-testid={testId}
          onClick={onClick}
        >
          <span className={styles.marker}>{marker}</span>
          <span className={styles.label} title={label}>
            {label}
          </span>
          {detail && <span className={styles.detail}>{detail}</span>}
        </button>
        {actions && <span className={styles.actions}>{actions}</span>}
      </li>
    );
  }

  return (
    <nav className={styles.tree} aria-label={text.modelTree}>
      <div className={styles.header}>{text.model}</div>
      {TREE_GROUPS.map((id) => {
        const open = !collapsed.includes(id);
        return (
          <section key={id} className={styles.group}>
            <button
              className={`${styles.divider} ${selection.group === id ? styles.dividerCurrent : ""}`}
              aria-expanded={open}
              data-testid={`tree-group-${id}`}
              onClick={() => toggle(id)}
            >
              <Chevron open={open} />
              <span className={styles.label}>{treeGroupLabel(text, id)}</span>
            </button>
            {open && (
              <ul className={styles.list}>
                {items[id].map((item, k, list) => {
                  // A body's regions follow it: the body opens its subtree,
                  // the last region closes it.
                  const next = list[k + 1];
                  const rowClass = item.nested
                    ? next?.nested
                      ? styles.regionRow
                      : `${styles.regionRow} ${styles.regionLast}`
                    : next?.nested
                      ? styles.bodyWithRegions
                      : undefined;
                  // A body or region stands for its CAD solids (KOF-257).
                  const solids = item.solidIds ?? [];
                  const isBody = solids.length > 0;
                  const isInterface = item.kind === "interface";
                  const inactive = item.inactive === true;
                  const kind = item.kind;
                  const drawnBoundary = isDrawnBoundaryKind(kind);
                  const hidden = drawnBoundary
                    ? hiddenBoundary[kind].includes(item.id)
                    : isBody && solids.every((s) => hiddenBodyIds.includes(s));
                  // Suppressed: as good as deleted, so no eye — it is brought
                  // back from its panel (Suppressed), not shown.
                  const suppressed =
                    isBody && solids.every((s) => suppressedIds.has(s));
                  // What the row's eye toggles; null: the row has no eye.
                  const onToggleVisibility = drawnBoundary
                    ? () => toggleBoundaryVisibility(kind, item.id)
                    : isBody && !suppressed
                      ? () =>
                          solids.length === 1
                            ? toggleBodyVisibility(solids[0])
                            : setBodiesHidden(solids, !hidden)
                      : null;
                  // A material goes only once nothing uses it (MaterialsPanel).
                  const deletable =
                    kind !== "material" ||
                    canDeleteMaterial({ materials, properties }, item.id);
                  return entry({
                    key: `${item.kind}:${item.id}`,
                    rowClass: `${styles.itemRow} ${ACTION_ROOM[actionCount(kind)]} ${rowClass ?? ""}`,
                    active: isItem(id, item.kind, item.id),
                    testId: `tree-${item.kind}-${item.id}`,
                    onClick: () =>
                      selectTreeNode({
                        group: id,
                        target: { type: "item", kind: item.kind, id: item.id },
                      }),
                    marker: item.color ? (
                      <span
                        className={styles.swatch}
                        style={{ background: item.color }}
                      />
                    ) : item.symbol ? (
                      <BoundarySymbolIcon symbol={item.symbol} />
                    ) : SQUARE_KINDS.includes(item.kind) ? (
                      <span className={styles.viewMark} />
                    ) : (
                      <span className={styles.kindDot} />
                    ),
                    label: item.label,
                    // Hovering a row lights up its object in the viewport: a
                    // single-solid body or a region (#353) and a body
                    // refinement their body, an interface its faces, and a
                    // boundary group or face refinement its faces (KOF-574).
                    onHover:
                      isBody && solids.length === 1 && !suppressed
                        ? (on) => setHighlightBodyId(on ? solids[0] : null)
                        : kind === "bodyRefinement"
                          ? (on) => setHighlightBodyId(on ? item.id : null)
                          : isInterface && !inactive
                            ? (on) =>
                                setHighlightInterfaceId(on ? item.id : null)
                            : drawnBoundary || kind === "faceRefinement"
                              ? (on) =>
                                  setHighlightTreeItem(
                                    on ? { kind, id: item.id } : null,
                                  )
                              : undefined,
                    detail: suppressed ? text.suppressed : item.detail,
                    dimmed: hidden || suppressed || inactive,
                    nested: item.nested,
                    actions: actionCount(kind) > 0 && (
                      <>
                        {!ROW_ACTIONS[kind].eye ? null : onToggleVisibility ? (
                          <EyeButton
                            testId={`tree-eye-${kind}-${item.id}`}
                            label={item.label}
                            hidden={hidden}
                            onClick={onToggleVisibility}
                          />
                        ) : (
                          <span className={styles.actionSlot} />
                        )}
                        {!ROW_ACTIONS[kind].cross ? null : deletable ? (
                          <DeleteButton
                            testId={`tree-delete-${kind}-${item.id}`}
                            label={item.label}
                            onClick={() =>
                              requestDelete(
                                item.label,
                                () => deleteItem(id, kind, item.id),
                                dependents(kind, item.id),
                              )
                            }
                          />
                        ) : (
                          <span className={styles.actionSlot} />
                        )}
                      </>
                    ),
                  });
                })}
                {/* A model has one mesh: once it exists it is regenerated from
                    its own entry, and only refinements are added. */}
                {!(
                  id === "mesh" && items.mesh.some((i) => i.kind === "mesh")
                ) &&
                  entry({
                    key: "add",
                    active: isAdd(id, null),
                    testId: `tree-add-${id}`,
                    onClick: () => selectTreeNode(addSelection(id)),
                    marker: <span className={styles.addIcon}>+</span>,
                    label: text.add,
                  })}
                {id === "mesh" &&
                  hasGeometry &&
                  entry({
                    key: "add-refinement",
                    active: isAdd(id, "refinement"),
                    testId: "tree-add-refinement",
                    onClick: () => selectTreeNode(ADD_REFINEMENT),
                    marker: <span className={styles.addIcon}>+</span>,
                    label: text.addRefinement,
                  })}
              </ul>
            )}
          </section>
        );
      })}
    </nav>
  );
}
