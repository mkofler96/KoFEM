// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { listDesigns } from "./api";
import { designUrl, fileUrl, type DesignSummary } from "./contract";
import { formatDate } from "./format";
import { useLoaded } from "./useLoaded";
import styles from "./community.module.css";

function DesignCard({ design }: { design: DesignSummary }) {
  const { id, title, picture, versionCount, updatedAt } = design;
  return (
    <a className={styles.card} href={designUrl(id)}>
      <span className={styles.picture}>
        {picture !== null && (
          <img src={fileUrl(id, versionCount, picture)} alt="" loading="lazy" />
        )}
      </span>
      <span className={styles.cardText}>
        <strong>{title}</strong>
        <span className={styles.muted}>
          Version {versionCount} · {formatDate(updatedAt)}
        </span>
      </span>
    </a>
  );
}

export function DesignList() {
  const designs = useLoaded(listDesigns);
  return (
    <main className={styles.list}>
      <h1>Designs</h1>
      {designs.state === "failed" && <p role="alert">{designs.reason}</p>}
      {designs.state === "ready" && designs.value.length === 0 && (
        <p className={styles.muted}>
          No designs yet. Ask Claude to export one to KoFEM community.
        </p>
      )}
      {designs.state === "ready" && (
        <div className={styles.grid}>
          {designs.value.map((design) => (
            <DesignCard key={design.id} design={design} />
          ))}
        </div>
      )}
    </main>
  );
}
