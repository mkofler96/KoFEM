// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The materials a page around KoFEM hands over with a part or an assembly
// (lib/embedMessages): one for each body of the file, in the file's order.

import { isCadBody } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import type { HostMaterial } from "./embedMessages";

/**
 * Gives each body its material. One the host does not know is offered the first
 * of them, and the solve waits until the user has chosen.
 */
export function applyHostMaterials(sent: (HostMaterial | null)[]): void {
  const store = () => useModelStore.getState();
  const bodies = store().properties.filter(isCadBody);
  if (bodies.length !== sent.length)
    throw new Error(
      `the file has ${bodies.length} bodies, but came with ${sent.length} materials`,
    );
  const ids = new Map<string, number>();
  // The first replaces KoFEM's own material.
  bodies.forEach(({ id }, index) => {
    const material = sent[index];
    if (material === null) {
      store().leaveBodyMaterialOpen(id);
      return;
    }
    const key = JSON.stringify(material);
    let known = ids.get(key);
    if (known === undefined) {
      // Named, so that steel's own values do not stay behind.
      const { expansion, yieldStrength } = material;
      const values = { ...material, expansion, yieldStrength };
      if (ids.size === 0) {
        known = store().materials[0].id;
        store().updateMaterial(known, values);
      } else {
        store().createMaterial({ ...values, law: "linearElastic" });
        known = store().materials[store().materials.length - 1].id;
      }
      ids.set(key, known);
    }
    store().assignBodyMaterial(id, known);
  });
}
