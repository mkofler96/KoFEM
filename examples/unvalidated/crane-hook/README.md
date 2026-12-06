<!--
SPDX-FileCopyrightText: 2026 Michael Kofler
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Crane hook (unvalidated)

The crane hook assembly from `test_files/full-crane-hook.step`. It used to be on
the [/examples/ gallery](https://kofem.org/examples/) and was taken off because
the result is **not trusted yet**: there is a suspected error that has not been
found. Nothing here is served on kofem.org. It moves back to
`examples/gallery/` only once the result is validated against a reference.

| File                       | What it is                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generate-crane-shell.mjs` | Builds the coupled shell + solid analysis below. Writes `crane-hook-shell.vtu` and the gallery card `crane-hook-shell.card.json` (gitignored) here. |
| `crane-hook-shell.vtu`     | Its last output, solved.                                                                                                                            |
| `full-crane-hook.vtu`      | The older all-solid, unsolved setup of the same assembly (#360). **No generator** — it was saved from the app.                                      |
| `crane-load-case.png`      | The reference load-case drawing.                                                                                                                    |

No test compares a solve against these results: they are not validated, so a
change that moves them is not checked against them. `full-crane-hook.vtu`
still serves the multibody-restore tests (`web/tests/crane-hook-example.spec.ts`,
`web/tests/curved-face-deselect.spec.ts`), which check what the app restores,
not what it solves.

`generate-crane-shell.mjs` is not run by CI:

```bash
cd web && bun run examples:generate-crane-shell
```

## The load case

`generate-crane-shell.mjs` builds the coupled shell + solid analysis from
`test_files/full-crane-hook.step`. The STEP holds three bodies:

| body | part                                                            | how it is modelled                                                               | material  |
| ---- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------- |
| 1    | holder — the tapered channel carrying the four lightening holes | thin walls (0.5 mm) collapsed to a shell mid-surface; the base block stays solid | steel     |
| 2    | hook — the curl at the lower end                                | solid tets                                                                       | aluminium |
| 3    | cylinder — the pin through the hook's bore                      | solid tets, tied to the bore by RBE3 across the fit clearance                    | steel     |

Boundary conditions, matching the reference drawing:

- **Clamped**: CAD face 7, the holder's top cap (y = 260, 50 × 170 mm) — all
  six DOF.
- **Loaded**: 1000 N in −Y on **each** end disc of the cylinder — CAD faces 66
  (x = +75) and 67 (x = −125), 472 mm² each. **2 kN in total.** `LOAD_FACES` in
  the generator holds the per-face vector; the `.vtu` load group stores the
  2 kN total, which the app spreads as one uniform traction over both faces
  (`rebuildSurfaceLoads`), and the generator loads its own solve the same way.

![Crane hook load case](crane-load-case.png)

_(Load-case drawing supplied with the external reference run — clamp hatched at
the holder's top, 1000 N at each cylinder end, materials called out per body.)_

### Per-body materials

`mat.solid` handed to the coupled solve is an ARRAY, selected per tet by
`mesh.attributes` (1-based), so the aluminium hook and the steel holder solve
together. The shell side stays a single material: a solve idealises exactly one
body as shells (#376), and here that body is the steel holder.

This is why it had to be added. The C++ `solve_coupled` used to read one solid
material, and the C++ `solve_linear_elastic` — which took a material array since #353 — did
not converge on models containing these 0.5 mm walls, running the full
5000-iteration Gauss-Seidel PCG cap on both the assembly and the holder alone,
the latter stalling at a relative residual of 8e-3. Per-body materials and
"solves at all" used to be mutually exclusive for this model.

### The 6 mm example is NOT mesh-converged

An OptiStruct run of the same load case reports max |u| = 0.5482 mm. The shipped
6 mm model gave 0.2690 mm. That gap is mostly mesh, not physics — the answer is
still climbing at 1.5 mm elements.

Since KOF-410 the shipped 6 mm model gave 0.407 mm, after the seam fix below
(KOF-396) 0.561 mm, and since gap ties take only patches that span a surface
0.490 mm: at 6 mm the pin tie had joined a pin node to three bore nodes on
one line, 5.5 mm off it, and that coupling dropped the force's moment about
the line. Distributing couplings had
measured their patch's motion at its centroid rather than at the reference
node, which made the cylinder↔bore and pin↔hook ties too stiff. The study
below ran before that fix and has not been repeated.

Refinement study, both models per size, materials as above. `F·u` is the
compliance (twice the strain energy) — the measure to read, since max |u| is a
point value at the cylinder end and noisier:

| h [mm] | coupled max \|u\| | coupled F·u | all-solid max \|u\| | all-solid F·u |
| ------ | ----------------- | ----------- | ------------------- | ------------- |
| 10     | 0.2873            | 439.60      | 0.2834              | 426.37        |
| 8      | 0.2498            | 437.27      | 0.2461              | 426.28        |
| 6      | 0.2690            | 439.22      | 0.2643              | 432.59        |
| 4      | 0.2501            | 439.74      | 0.2486              | 437.62        |
| 3      | 0.2508            | 439.73      | 0.2502              | 438.54        |
| 2.5    | 0.3653            | 493.69      | 0.4078              | 494.18        |
| 2      | 0.3623            | 500.14      | 0.4231              | 502.45        |
| 1.5    | 0.3806            | 512.52      | 0.4620              | 516.03        |

The flat run from 10 mm to 3 mm is **not** convergence. At 8, 6 and 4 mm the
0.5 mm wall carries ONE linear tet through its thickness (surface node layers at
x = −50.000 and −49.500 with nothing between), and one linear tet cannot bend, so
the holder is locked solid. Netgen's `min_element_size` is `h/10`, so
through-thickness resolution only improves as h falls; past 3 mm the lock
releases and the holder softens. Its displacement goes 0.0846 → 0.1876 mm
between 3 mm and 2 mm while the hook's and cylinder's own contributions move 5 %.

Nothing else moves across the sweep: holder volume varies 0.2 %, four walls are
detected at every size with thickness exactly 0.5000, and the 2 mm mesh has no
slivers (worst tet quality 8.5e-2, same as 3 mm).

At 1.5 mm the all-solid model is at 0.4620 mm against the reference's 0.5482 mm
— 1.19×, down from 2.19× at 3 mm — and still rising. Whatever remains is
smaller than the discretisation error at the sizes anyone would actually run.

Ruled out as causes of the residual gap:

- **The shell idealisation.** Compliance tracks the all-solid model to 0.7 % at
  every size from 2.5 mm down (493.7/494.2, 500.1/502.5, 512.5/516.0), for 3–5×
  fewer CG iterations. The comparison is only meaningful below 3 mm, though —
  above it the all-solid reference is locked, so the two agreeing there is the
  shell model matching a locked model, not two converged answers.
- **The holder/hook connection.** In the all-solid model that interface is
  conformal shared nodes with no tie of any kind, and the answer does not move.
- **Load direction.** −Y gives 0.191 mm, −Z 3.976 mm, −X 6.916 mm (all-steel at
  6 mm); the reference's contour bands run perpendicular to the arm and bunch
  toward the narrow end, which is what axial tension of a tapering section
  looks like.

The "max |u| diverges" puzzle this section ended on is solved below: the
seam between the walls and the bottom plate broke equilibrium.

## Shell + solid against all-solid (KOF-396)

`compare-all-solid.mjs` solves the hook twice on one Netgen mesh: as shell +
solid (this setup) and all-solid, every holder tetrahedron kept. Mesh,
materials, clamp, load and the pin-to-hook tie (distributing couplings) are
the same in both, so the difference is the shell idealisation and its seam.
It also checks equilibrium: the clamp's reaction moment plus the applied
load's moment about the clamp, which must be zero.

```bash
cd web && bun ../examples/unvalidated/crane-hook/compare-all-solid.mjs 4 3 2 1.5
```

At 1.5 mm, before and after the fix below (tip: mean |u| of the pin's
outboard end face 66; peaks: von Mises away from the joints, the holder walls
for y from −150 to 200 mm and the hook below its plate joint, 8 mm or more
off the pin):

| model                        | tip \|u\| [mm]  | wall peak [MPa] | hook peak [MPa] | moment imbalance [N·mm] |
| ---------------------------- | --------------- | --------------- | --------------- | ----------------------- |
| all-solid (reference)        | 0.4856          | 65.93           | 82.87           | 0                       |
| shell + solid, before        | 0.3564 (−27 %)  | 77.80 (+18 %)   | 82.71 (−0.2 %)  | −3127 about z           |
| shell + solid, after the fix | 0.4801 (−1.1 %) | 65.56 (−0.6 %)  | 82.69 (−0.2 %)  | 0                       |

Max |u| is now 0.517 mm (shell + solid) and 0.524 mm (all-solid), against
OptiStruct's 0.5482 mm.

**The cause** was the relaxed shell-to-solid MPC that joins the walls'
mid-surface edges to the bottom plate (`add_relaxed_mpc`,
`crates/kofem-fem/src/coupling.rs`). It set a shell node's translation to
the weighted mean of its solid patch, without carrying it to the node by the
patch's rotation: the defect KOF-410 fixed in the distributing coupling, left
in this one. The shell node sits off its patch's centroid, so a rigid
rotation of the plate did not move the walls with it, and the seam passed a
moment no load applied. The holder is a channel loaded off its centroid; that
moment bent it the other way, so its sideways sway at mid-height was 0.041 mm
instead of the all-solid 0.077 mm, and the pin end moved too little.
Compliance hid it: the load is in −y and the missing motion is in x.
`crates/kofem-fem/tests/coupling_relaxed_mpc_offset.rs` pins the fix.

The hook still is not back in the gallery: an example is built from a recipe
through the GUI, and this setup is not one yet (per-body materials, and the
holder's bottom plate made a Solid body of its own so the walls can be
Shell).
