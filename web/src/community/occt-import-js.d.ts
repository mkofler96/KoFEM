// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// occt-import-js ships no types. What the community viewer uses of it
// (https://github.com/kovacsv/occt-import-js#processing-the-result).
declare module "occt-import-js" {
  export interface OcctMesh {
    name: string;
    /** Linear RGB, 0 to 1; absent when the file gives none. */
    color?: [number, number, number];
    attributes: {
      position: { array: number[] };
      normal?: { array: number[] };
    };
    index: { array: number[] };
  }
  export interface Occt {
    ReadStepFile(
      content: Uint8Array,
      params: { linearUnit: "millimeter" } | null,
    ): { success: boolean; meshes: OcctMesh[] };
  }
  export default function occtImport(options?: {
    locateFile: (name: string) => string;
  }): Promise<Occt>;
}
