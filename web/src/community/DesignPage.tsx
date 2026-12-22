// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useState } from "react";
import { deleteDesign, getDesign } from "./api";
import { solverUrl } from "./solverLink";
import {
  fileUrl,
  modelFormat,
  type Design,
  type DesignPart,
  type DesignVersion,
} from "./contract";
import { formatDate, formatName, formatSize } from "./format";
import { ModelView } from "./ModelView";
import { useLoaded } from "./useLoaded";
import styles from "./community.module.css";

function PartRow({
  part,
  urlOf,
  selected,
  onSelect,
}: {
  part: DesignPart;
  urlOf: (path: string) => string;
  selected: boolean;
  onSelect: () => void;
}) {
  const about = [part.material, part.bought ? "Bought" : part.process]
    .filter((text) => text !== null)
    .join(" · ");
  const step = part.files.find((path) => modelFormat(path) === "step");
  return (
    <li className={selected ? styles.partSelected : styles.part}>
      <button
        className={styles.partName}
        aria-pressed={selected}
        onClick={onSelect}
      >
        <span>
          {part.name}
          {part.quantity > 1 && (
            <span className={styles.muted}> × {part.quantity}</span>
          )}
        </span>
        {about && <span className={styles.muted}>{about}</span>}
      </button>
      <span className={styles.partFiles}>
        {part.files.map((path) => (
          <a
            key={path}
            className={styles.button}
            href={urlOf(path)}
            aria-label={`Download ${part.name} as ${formatName(path)}`}
          >
            {formatName(path)}
          </a>
        ))}
        {step !== undefined && (
          <a
            className={styles.button}
            href={solverUrl(urlOf(step))}
            aria-label={`Analyse ${part.name} in KoFEM`}
          >
            Analyse
          </a>
        )}
      </span>
    </li>
  );
}

function VersionPanel({
  design,
  version,
  selected,
  onSelect,
}: {
  design: Design;
  version: DesignVersion;
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  const urlOf = (path: string) => fileUrl(design.id, version.number, path);
  return (
    <>
      <div className={styles.actions}>
        <a className={styles.primary} href={urlOf(version.model)}>
          Download {formatName(version.model)}
        </a>
        {modelFormat(version.model) === "step" && (
          <a className={styles.button} href={solverUrl(urlOf(version.model))}>
            Analyse in KoFEM
          </a>
        )}
      </div>
      {version.parts.length > 0 && (
        <section>
          <h2>Parts</h2>
          <ul className={styles.rows}>
            {version.parts.map((part) => (
              <PartRow
                key={part.name}
                part={part}
                urlOf={urlOf}
                selected={selected === part.name}
                onSelect={() =>
                  onSelect(selected === part.name ? null : part.name)
                }
              />
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>Files</h2>
        <ul className={styles.rows}>
          {version.files.map((file) => (
            <li key={file.path} className={styles.file}>
              <a className={styles.link} href={urlOf(file.path)}>
                {file.path}
              </a>
              <span className={styles.muted}>{formatSize(file.size)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function DesignView({ design }: { design: Design }) {
  const [number, setNumber] = useState(design.versions[0].number);
  const [selected, setSelected] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const version = design.versions.find((entry) => entry.number === number);
  if (!version) throw new Error(`The design has no version ${number}`);

  async function remove() {
    if (!window.confirm(`Delete "${design.title}" with all its versions?`))
      return;
    try {
      await deleteDesign(design.id);
      window.location.assign("/community/");
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <main className={styles.design}>
      <ModelView
        key={version.number}
        url={fileUrl(design.id, version.number, version.model)}
        path={version.model}
        selected={selected}
        onSelect={setSelected}
      />
      <aside className={styles.panel}>
        <h1>{design.title}</h1>
        {design.description && <p>{design.description}</p>}
        <p className={styles.facts}>
          <select
            aria-label="Version"
            value={number}
            onChange={(event) => {
              setNumber(Number(event.target.value));
              setSelected(null);
            }}
          >
            {design.versions.map((entry) => (
              <option key={entry.number} value={entry.number}>
                Version {entry.number} · {formatDate(entry.createdAt)}
              </option>
            ))}
          </select>
          {design.licence !== null && <span>{design.licence}</span>}
          {design.artifactUrl !== null && (
            <a
              className={styles.link}
              href={design.artifactUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Edit with Claude
            </a>
          )}
        </p>
        {version.note !== null && <p>{version.note}</p>}
        <VersionPanel
          design={design}
          version={version}
          selected={selected}
          onSelect={setSelected}
        />
        {failure !== null && <p role="alert">{failure}</p>}
        <button className={styles.delete} onClick={remove}>
          Delete design
        </button>
      </aside>
    </main>
  );
}

export function DesignPage({ id }: { id: string }) {
  const design = useLoaded(useCallback(() => getDesign(id), [id]));
  if (design.state === "loading") return null;
  if (design.state === "failed")
    return (
      <main className={styles.list}>
        <p role="alert">{design.reason}</p>
      </main>
    );
  return <DesignView design={design.value} />;
}
