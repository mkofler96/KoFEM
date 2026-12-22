// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { TERMS_STORAGE_KEY, TERMS_VERSION } from "../../src/lib/terms";

// A browser that has accepted the Terms of Use in force (KOF-661), for the
// Playwright configs: every spec but terms.spec.ts starts in one, so a solve
// runs at the first click. terms.spec.ts tests the question itself.
export function termsAcceptedState(baseURL: string) {
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [
          {
            name: TERMS_STORAGE_KEY,
            value: JSON.stringify({
              version: TERMS_VERSION,
              acceptedAt: "2026-12-21T00:00:00.000Z",
            }),
          },
        ],
      },
    ],
  };
}
