// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The solve_coupled arguments of the solve-time auto-shell path
// (prepareAutoCoupledSolve) as they were when the stored C++ results were
// recorded (support/engine-solves.mjs hashes them to find the result). The
// builder then took one material per domain: `mat.solid` and `mat.shell` were
// single material objects and the mesh had no attributes. It now selects a
// material per body through `mesh.attributes` and `mesh.shell_attributes`
// (KOF-415), which the C++ solve read the same way; for a model of one
// material per domain both say the same, and this writes it the recorded way.
// A model of several materials per domain has no recorded form.

export function recordedAutoCoupledArgs(args) {
  const { attributes, shell_attributes, ...mesh } = args.mesh;
  const mat = JSON.parse(args.matJson);
  for (const [domain, selected] of [
    ["solid", attributes],
    ["shell", shell_attributes],
  ]) {
    if (mat[domain].length !== 1 || selected.some((index) => index !== 1))
      throw new Error(
        `auto-shell: the ${domain} domain spans ${mat[domain].length} materials; ` +
          "only a model of one material per domain has a recorded C++ result",
      );
  }
  return {
    ...args,
    mesh,
    matJson: JSON.stringify({ solid: mat.solid[0], shell: mat.shell[0] }),
  };
}
