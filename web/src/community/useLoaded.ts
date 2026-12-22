// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

export type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; reason: string }
  | { state: "ready"; value: T };

/** What `load` resolves to; `load` must keep its identity between renders. */
export function useLoaded<T>(load: () => Promise<T>): Loaded<T> {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  useEffect(() => {
    let wanted = true;
    setLoaded({ state: "loading" });
    load().then(
      (value) => {
        if (wanted) setLoaded({ state: "ready", value });
      },
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        if (wanted) setLoaded({ state: "failed", reason });
      },
    );
    return () => {
      wanted = false;
    };
  }, [load]);
  return loaded;
}
