// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The YAML files the program writes (docs/formats).

import { Document, isMap, visit } from "yaml";

/** Rounded nowhere: the caller has. */
export const quantity = <Value extends number | readonly number[]>(
  value: Value,
  unit: string,
) => ({ value, unit });

/** As YAML 1.2, each quantity on one line. */
export function yamlText(data: object): string {
  const document = new Document(data, {
    version: "1.2",
    // The same material or place twice is written twice: an alias is refused
    // in KoFEM's files.
    aliasDuplicateObjects: false,
  });
  visit(document, {
    Map(_, node) {
      if (isMap(node) && node.has("value") && node.has("unit"))
        node.flow = true;
    },
  });
  return document.toString({ lineWidth: 0 });
}
