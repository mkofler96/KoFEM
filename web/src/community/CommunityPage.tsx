// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM community: `/community/` lists the designs, `/community/?design=<id>`
// shows one. English only, like the public site's pages.

import { DesignList } from "./DesignList";
import { DesignPage } from "./DesignPage";
import styles from "./community.module.css";

export function CommunityPage() {
  const id = new URLSearchParams(window.location.search).get("design");
  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <a className={styles.home} href="/community/">
          <img src="/kofem_logo.svg" alt="" width={24} height={24} />
          <span>KoFEM Community</span>
        </a>
        <a className={styles.link} href="/app/">
          Solver
        </a>
      </header>
      {id === null ? <DesignList /> : <DesignPage id={id} />}
    </div>
  );
}
