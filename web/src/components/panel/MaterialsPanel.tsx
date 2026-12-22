// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatExact, parseDecimal } from "../../i18n/numbers";
import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import type { Material } from "../../store/modelStore";
import { isCadBody } from "../../store/geometrySlice";
import {
  canDeleteMaterial,
  hasSteelDefaults,
  pickMaterialColor,
  STRUCTURAL_STEEL,
} from "../../store/materialSlice";
import { materialLeftSelection, type TreeTarget } from "../../store/viewSlice";
import { requestDelete } from "../../store/confirmDelete";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { materialsMessages } from "../../i18n/messages/materials";
import { namesMessages } from "../../i18n/messages/names";
import { MATERIAL_LAWS, type MaterialLaw } from "../../lib/materialLaw";
import { solidName } from "../../lib/regions";
import styles from "./Panel.module.css";

function MaterialForm({
  mat,
  defaultColor,
  onSave,
  onCancel,
}: {
  mat?: Material;
  defaultColor?: string;
  onSave(v: Omit<Material, "id">): void;
  onCancel(): void;
}) {
  const names = useT(namesMessages);
  const intl = useIntlTag();
  // A material's numbers in the fields exactly, in the user's decimal
  // separator, so saving the form unchanged keeps them.
  const shown = (value: number) => formatExact(value, intl);
  // Form seeds for the "new material" dialog (`mat` undefined): structural
  // steel, shown in the editable fields and validated in handleSave before it
  // becomes a material. Nothing here reaches the solver unseen.
  /* eslint-disable kofem/no-silent-fallback -- prefilled form values the user sees and edits, not a substitute for missing solver data */
  const seed = mat ?? STRUCTURAL_STEEL;
  const [name, setName] = useState(mat?.name ?? names.material);
  const [young, setYoung] = useState(() => shown(seed.young));
  const [poisson, setPoisson] = useState(() => shown(seed.poisson));
  const [density, setDensity] = useState(() => shown(seed.density));
  const [color, setColor] = useState(mat?.color ?? defaultColor ?? "#4e79a7");
  const [law, setLaw] = useState<MaterialLaw>(mat?.law ?? "linearElastic");
  /* eslint-enable kofem/no-silent-fallback */
  // α: blank for a material without one; a temperature change on it is then
  // refused at the solve.
  const [expansion, setExpansion] = useState(
    seed.expansion === undefined ? "" : shown(seed.expansion),
  );
  const [yieldStrength, setYieldStrength] = useState(
    seed.yieldStrength === undefined ? "" : shown(seed.yieldStrength),
  );
  const showsSteelDefaults = hasSteelDefaults({
    young: parseDecimal(young, intl),
    poisson: parseDecimal(poisson, intl),
    density: parseDecimal(density, intl),
    expansion:
      expansion.trim() === "" ? undefined : parseDecimal(expansion, intl),
    yieldStrength:
      yieldStrength.trim() === ""
        ? undefined
        : parseDecimal(yieldStrength, intl),
  });
  const [error, setError] = useState<string | null>(null);
  const text = useT(materialsMessages);
  const lawName: Record<MaterialLaw, string> = {
    linearElastic: text.lawLinearElastic,
    neoHookean: text.lawNeoHookean,
  };

  function handleSave() {
    const youngModulus = parseDecimal(young, intl);
    const poissonRatio = parseDecimal(poisson, intl);
    const densityValue = parseDecimal(density, intl);

    if (!isFinite(youngModulus) || youngModulus <= 0) {
      setError(text.youngInvalid);
      return;
    }
    // ν must lie in (-1, 0.5); ν = 0 is physically valid (e.g. auxetic foams,
    // cork) and must not be silently replaced by the steel default.
    if (!isFinite(poissonRatio) || poissonRatio <= -1 || poissonRatio >= 0.5) {
      setError(text.poissonInvalid);
      return;
    }
    if (!isFinite(densityValue) || densityValue < 0) {
      setError(text.densityInvalid);
      return;
    }
    const expansionValue =
      expansion.trim() === "" ? undefined : parseDecimal(expansion, intl);
    if (expansionValue !== undefined && !Number.isFinite(expansionValue)) {
      setError(text.expansionInvalid);
      return;
    }
    const yieldValue =
      yieldStrength.trim() === ""
        ? undefined
        : parseDecimal(yieldStrength, intl);
    if (
      yieldValue !== undefined &&
      (!Number.isFinite(yieldValue) || yieldValue <= 0)
    ) {
      setError(text.yieldInvalid);
      return;
    }
    onSave({
      name: name || names.material,
      young: youngModulus,
      poisson: poissonRatio,
      density: densityValue,
      // Always present, so clearing a field removes the saved α or σy.
      expansion: expansionValue,
      yieldStrength: yieldValue,
      law,
      color,
    });
  }

  return (
    <div className={styles.inlineForm}>
      {error && (
        <div className={styles.errorBanner} data-testid="material-error">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.name}</span>
        <input
          className={styles.formInput}
          value={name}
          aria-label={text.name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.colour}</span>
        <input
          className={styles.colorInput}
          type="color"
          value={color}
          data-testid="material-color"
          onChange={(e) => setColor(e.target.value)}
          title={text.colourTitle}
        />
      </div>
      {showsSteelDefaults && (
        <div className={styles.formRow}>
          <span className={styles.formLabel} />
          <span
            className={styles.defaultsTag}
            title={text.steelDefaultsTitle}
            aria-label={text.steelDefaultsTitle}
            data-testid="material-defaults-tag"
          >
            {text.steelDefaultsTag}
          </span>
        </div>
      )}
      <div className={styles.formRow}>
        <span className={styles.formLabel}>E (MPa)</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={young}
          aria-label={text.youngLabel}
          title={text.youngLabel}
          onChange={(e) => setYoung(e.target.value)}
        />
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>ν</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={poisson}
          aria-label={text.poissonLabel}
          title={text.poissonLabel}
          onChange={(e) => setPoisson(e.target.value)}
        />
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.lawLabel}</span>
        <select
          className={styles.formInput}
          value={law}
          data-testid="material-law"
          aria-label={text.lawLabel}
          onChange={(e) => setLaw(e.target.value as MaterialLaw)}
        >
          {MATERIAL_LAWS.map((option) => (
            <option key={option} value={option}>
              {lawName[option]}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>ρ (t/mm³)</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={density}
          aria-label={text.densityLabel}
          onChange={(e) => setDensity(e.target.value)}
          title={text.densityTitle}
        />
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>α (1/°C)</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={expansion}
          placeholder={text.nonePlaceholder}
          data-testid="material-expansion"
          aria-label={text.expansionLabel}
          onChange={(e) => setExpansion(e.target.value)}
          title={text.expansionTitle}
        />
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>σy (MPa)</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={yieldStrength}
          placeholder={text.nonePlaceholder}
          data-testid="material-yield"
          aria-label={text.yieldLabel}
          onChange={(e) => setYieldStrength(e.target.value)}
        />
      </div>
      <div className={styles.formBtns}>
        <button className={styles.cancelBtn} onClick={onCancel}>
          {text.cancel}
        </button>
        <button className={styles.primaryBtn} onClick={handleSave}>
          {text.save}
        </button>
      </div>
    </div>
  );
}

// One material, opened from the model tree: its editor, the bodies made of it,
// and removal once nothing uses it.
function MaterialDetail({ id }: { id: number }) {
  const mat = useModelStore((s) => s.materials.find((m) => m.id === id));
  const deletable = useModelStore((s) => canDeleteMaterial(s, id));
  const properties = useModelStore((s) => s.properties);
  const updateMaterial = useModelStore((s) => s.updateMaterial);
  const deleteMaterial = useModelStore((s) => s.deleteMaterial);
  const materials = useModelStore((s) => s.materials);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  // Remount the form on save so its fields show the stored values again.
  const [revision, setRevision] = useState(0);
  const text = useT(materialsMessages);
  if (!mat) return null;

  const bodies = properties.filter(
    (p) => isCadBody(p) && p.materialId === mat.id,
  );
  return (
    <>
      <MaterialForm
        key={revision}
        mat={mat}
        onSave={(values) => {
          updateMaterial(mat.id, values);
          setRevision((r) => r + 1);
        }}
        onCancel={() => setRevision((r) => r + 1)}
      />
      <div className={styles.sectionLabel}>{text.usedBy}</div>
      {bodies.length === 0 ? (
        <div className={styles.empty}>{text.noBody}</div>
      ) : (
        bodies.map((p) => (
          <div key={p.id} className={styles.statRow}>
            <span className={styles.statKey}>
              {solidName(properties, p.id)}
            </span>
          </div>
        ))
      )}
      {deletable && (
        <button
          className={styles.outlineBtn}
          onClick={() =>
            requestDelete(mat.name, () => {
              selectTreeNode(materialLeftSelection(materials, mat.id));
              deleteMaterial(mat.id);
            })
          }
        >
          {text.removeMaterial}
        </button>
      )}
    </>
  );
}

function NewMaterial() {
  const materials = useModelStore((s) => s.materials);
  const createMaterial = useModelStore((s) => s.createMaterial);
  const [revision, setRevision] = useState(0);
  return (
    <MaterialForm
      key={revision}
      defaultColor={pickMaterialColor(materials)}
      onSave={(values) => createMaterial(values)}
      onCancel={() => setRevision((r) => r + 1)}
    />
  );
}

// Materials (#317/#353): "+ Add" defines one, each entry edits one. Which
// body uses which material is set on the body (Geometry) — the body ↔
// material mapping made explicit, the confusion behind #275.
export function MaterialsPanel({ target }: { target: TreeTarget }) {
  return (
    <div className={styles.panel}>
      <div className={styles.tabContent}>
        {target.type === "add" && <NewMaterial />}
        {target.type === "item" && <MaterialDetail id={target.id} />}
      </div>
    </div>
  );
}
