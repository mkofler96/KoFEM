// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The open model with body 1 meshed as `type`: the state of an analysis whose
// body had that element type when its tetrahedra were made, which the solve
// idealises itself. Setting the type on a meshed body is another state: the
// mesh is then out of date (KOF-665, tests/unit/element-type-mesh.test.ts).

import type { Page } from "@playwright/test";

type Type = "solid" | "shell";
interface Body {
  id: number;
  meshedAs?: Type;
}

export async function meshedAs(page: Page, type: Type): Promise<void> {
  await page.evaluate((value) => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            properties: Body[];
            setBodyDiscretization(id: number, type: Type): void;
          };
          setState(state: { properties: Body[] }): void;
        };
      }
    ).__kofemStore;
    store
      .getState()
      .setBodyDiscretization(store.getState().properties[0].id, value);
    store.setState({
      properties: store
        .getState()
        .properties.map(({ meshedAs: _previous, ...body }) => body),
    });
  }, type);
}
