<!-- SPDX-FileCopyrightText: 2026 Michael Kofler -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# KoFEM's files

What people and agents write is YAML. A JSON Schema says exactly what a file may
hold. CAD, meshes and results stay in the formats that exist for them.

| File                | What it is                                   | Schema                                                             |
| ------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| `<name>.study.yaml` | A study: what to solve, without the results. | [study-1.schema.json](../../web/src/lib/study/study-1.schema.json) |

Two complete studies are next to their STEP files, those of the published examples:
[cantilever-beam](../../examples/gallery/site/cantilever-beam.study.yaml) and
[plate-with-hole](../../examples/gallery/site/plate-with-hole.study.yaml).

## Solving a study

```bash
cd web && bun run build:headless
bun web/dist/headless/kofem.js run cantilever-beam.study.yaml --out results
```

| File              | Content                                                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shape.stl`       | Only of a topology optimization: the smooth shape Results shows, closed, in mm.                                                                                                                                               |
| `result.vtu`      | The solved analysis. KoFEM and ParaView open it.                                                                                                                                                                              |
| `summary.yaml`    | How far the part moves, the forces at the supports, and the highest stresses.                                                                                                                                                 |
| `provenance.yaml` | The SHA-256 of the study, the geometry, the results and the two modules that mesh and solve; the settings and materials as solved; the CAD face each point was found on; the mesh; iterations and residual; and the warnings. |

The same study solved twice gives the same files, apart from `times` in the
record. The record names no user and no computer.

A study that cannot be solved ends with exit code 1 and the reasons, and writes
nothing. A folder that already holds results is refused.

A `describe` job (`web/src/headless/main.ts`) lists the CAD faces of a STEP file,
each with a point that names it in a study, and begins a study for the file. A
`solve` job takes the text of a static study, an `optimize` job that of a topology
optimization.

## Rules for every file

1. **UTF-8.** Anything else is refused.
2. **YAML 1.2**, one document in a file. A key used twice is refused.
3. **`format` and `version`** say what the file is. A version KoFEM does not know
   is refused.
4. **`id`** is a UUID that never changes. Files refer to each other by it. Inside
   a file, the `name` refers, and is there once in its list.
5. **Every quantity has its unit:** `{ value: 210, unit: GPa }`. A bare number is
   only a count, such as `order`, or a part of a direction, such as `normal`.
6. **Paths** are relative to the project folder, written with `/`, and stay inside
   it. The project folder is the one with `kofem.yaml`; without one, it is the
   folder the file is in. A web address may say where a file came from (`source`).
   KoFEM never downloads from it.
7. **Nothing is converted.** Text is not read as a number, and a number with a
   leading zero, such as `012`, has to be put in quotes. Tags, anchors and
   aliases are refused.
8. **`extensions`** holds what other programs want to keep, each under a domain
   name of theirs in reverse, such as `org.example.review`. It never changes the
   result. An unknown field anywhere else is refused, so a typing error in a load
   does not lose the load.

A file has no field for a command or a script.

## Units

| Quantity                         | Units                                   |
| -------------------------------- | --------------------------------------- |
| Length                           | `mm`, `cm`, `m`, `in`                   |
| Young's modulus, yield, pressure | `Pa`, `kPa`, `MPa`, `GPa`, `psi`, `ksi` |
| Force                            | `N`, `kN`, `MN`, `lbf`                  |
| Moment                           | `N*mm`, `N*m`, `kN*m`                   |
| Density                          | `t/mm^3`, `g/cm^3`, `kg/m^3`            |
| Thermal expansion                | `1/K`                                   |
| Compliance                       | `N*mm`, `N*m`                           |
| Poisson's ratio, a fraction      | `"1"`, in quotes: it is text            |

## A study

| Field          | Meaning                                                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `geometry`     | The STEP file and its SHA-256. Another file is refused.                                                                                                                      |
| `materials`    | `young`, `poisson` and `density`; `expansion` and `yieldStrength` may be left out.                                                                                           |
| `bodies`       | Every body of the STEP file once. `at` is a point on a face that only this body has. `suppressed: true` leaves it out of the analysis.                                       |
| `apart`        | Optional. Pairs of bodies that touch without being joined.                                                                                                                   |
| `bolts`        | Optional. Bolts that are not in the STEP file: two ends and a radius. Each ties the holes it sits in.                                                                        |
| `splits`       | Optional. Each cuts the faces at its points along a `plane`, in the order of the list.                                                                                       |
| `regions`      | Faces under a name, each given by a point on it.                                                                                                                             |
| `supports`     | The displacement of a region. A direction left out is free.                                                                                                                  |
| `loadCases`    | Optional. Two or more sets of loads that act one at a time, on the same supports. Each load then names its own in `loadCases`; every case is solved and summed up by itself. |
| `loads`        | A `force`, `moment` or `pressure` on a region. A positive pressure pushes on the face.                                                                                       |
| `mesh`         | The largest and smallest element size, and the element order, 1 or 2.                                                                                                        |
| `solver`       | `name: kofem`, an `analysis`, `static` or `topology-optimization`, and a `method`: `amg`, `gauss-seidel`, `incomplete-cholesky` or `auto`.                                   |
| `optimization` | What a topology optimization looks for. See below.                                                                                                                           |

### Why a point names a face

A face's number comes from the CAD library and can change with it. A point stays
on its face. It has to lie on exactly one, within 0.1 % of the model's size: a
point on an edge, or beside the part, is refused and the nearest faces are named.

### A part of a face

A support or a load goes on whole faces, so a part of one is split off first:

```yaml
splits:
  - id: 5d0f2c8e-7b1a-4e36-9c54-a8e3b6d1f702
    name: Edge of the pad
    faces:
      - at: { value: [50, 20, 10], unit: mm }
    plane:
      origin: { value: [40, 0, 0], unit: mm }
      normal: [1, 0, 0]

regions:
  - id: c3a97e14-2f6d-4b80-8a1e-60d5f9b27c13
    name: Pad
    faces:
      - at: { value: [45, 20, 10], unit: mm } # on the new piece
```

The plane has no edges: it cuts all of each named face that it crosses. A pad
inside a face takes four splits, each on the piece that the one before it left.
A point of a split names a face as the splits above it left them, every other
point as the last one did. A plane that does not cut a named face is refused.

A face that closes on itself, such as a whole cylinder, comes apart at its seam too,
so one side of the plane can be two faces. A region then needs a point on each.

### A topology optimization

The bodies are the space the part may fill, and the optimizer takes away what
carries the least. The study has `analysis: topology-optimization`, `method: auto`,
elements of `order: 1`, and what to look for:

```yaml
optimization:
  objective: min-compliance
  volumeFraction: { value: 0.3, unit: "1" }
```

| Field                       | Meaning                                                                                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `objective`                 | `min-compliance`: the stiffest shape of a given volume. `min-volume`: the lightest one within the limits.                                                        |
| `volumeFraction`            | For `min-compliance`: the share of the whole volume that may be kept, bodies kept solid or empty counted in.                                                     |
| `complianceLimit`           | For `min-volume`: the largest force times displacement at the loads, with load cases their mean. An earlier run gives that of the full part as `fullCompliance`. |
| `stressLimit`               | For either: the largest von Mises stress. `min-volume` needs one of the two limits.                                                                              |
| `filterRadius`              | Optional. Sets how thin a member can be. Left out, it is 1.5 mean element sizes.                                                                                 |
| `maxIterations`             | Optional. 100 if it is left out.                                                                                                                                 |
| `keepLoadsAndSupportsSolid` | Optional. `true` if it is left out: the elements at the loads and supports stay solid.                                                                           |

A body with `role: keep-solid` stays as it is, and one with `role: keep-empty` stays
empty. The bodies have to touch, as every body of a study does, to be joined.

The results are those of the optimizer, and no static solve: `summary.yaml` has the mass
that is kept and that of the full part, the compliance of both, and `loadPathBroken`: whether the loads are no longer joined to the
supports, by whole elements or in the smooth shape, where a member about one element
thick fades away. Use smaller elements or a larger `filterRadius` then. It is `null`
where it could not be checked. `result.vtu` has the density of each
element in the field array `Density`, from 0 to 1. It is a shape to design
a part from: that part is solved by a static study of its own.

### Not in version 1

Shells, beams and 2D, ties, contact, temperature, acceleration, element sizes on
single faces, and of topology optimization the level-set method and the weights of
load cases.
