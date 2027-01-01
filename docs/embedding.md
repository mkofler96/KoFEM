<!-- SPDX-FileCopyrightText: 2026 Michael Kofler -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# KoFEM inside another page

A page that has the parts, such as a PDM, can show KoFEM in an iframe, hand it a
part and store the analysis. KoFEM itself keeps no file.

```html
<iframe src="/app/?embed&lang=de" title="KoFEM"></iframe>
```

`lang` opens it in the page's language. `up=z` shows the parts of a page that builds
them with z up standing upright; without it, y is up. Coordinates stay as they are
in the STEP file. The frame has no bar of its own: Save
and everything around it is on the page.

## The conversation

The two talk through `window.postMessage`. `kofem` names each message.

| From  | Message                                                                | Meaning                                         |
| ----- | ---------------------------------------------------------------------- | ----------------------------------------------- |
| KoFEM | `{ kofem: "ready" }`                                                   | Waits for a part.                               |
| Page  | `{ kofem: "open", name, step, analysis?, materials?, bolts?, loads? }` | Opens a part. A frame takes one.                |
| KoFEM | `{ kofem: "work", unsaved }`                                           | Whether leaving now loses work.                 |
| Page  | `{ kofem: "save" }`                                                    | The user pressed Save.                          |
| KoFEM | `{ kofem: "save", analysis }`                                          | The analysis as `.vtu` text, to store.          |
| Page  | `{ kofem: "saved" }`                                                   | It is stored. Left out, the work stays unsaved. |

KoFEM listens only to the page around it. "ready" goes to any page; once a page
has opened a part, everything goes to that page's origin alone.

## What "open" takes

`step` is the STEP file as a `Uint8Array`, and `analysis` the text saved for it
before. The rest is what a new analysis starts with; a saved one has its own.
KoFEM's units are mm, N, MPa and t/mm³.

Materials, bolts and loads are each tried, whatever becomes of the others. The part
opens without what KoFEM cannot use, and the user is shown all of it at once. A
message that does not have the form below is refused whole, and no part opens.

**materials**: one for each body, in the order of the bodies in the STEP file, or
`null` where the user has to choose.

```js
{ name: "Aluminium", young: 70000, poisson: 0.33, density: 2.7e-9,
  expansion: 2.3e-5, yieldStrength: 240 } // the last two may be left out
```

**bolts**: those left out of the STEP file. Each becomes a rigid coupling (RBE2)
of the holes it sits in.

```js
{ name: "Bolt M8", from: [0, 0, 0], to: [0, 0, 30], radius: 4 }
```

`from` and `to` are its two ends, the head included, and `radius` is half the
thread's nominal diameter. KoFEM couples the holes around the bolt from 0.75 to
1.25 times its radius, and the seat of a countersunk head. A bolt without a hole,
and a body it goes through but does not hold, are named to the user.

**loads**: what acts on the part where it is joined to its neighbours. KoFEM
meshes the part and puts them on.

```js
{
  held: { name: "Shoulder", at: [0, 0, 0], axis: [0, 1, 0] },
  acting: [
    { name: "Elbow", at: [475, 0, 0], axis: [0, 1, 0],
      force: [0, 0, -137], moment: [0, 22700, 0] },
  ],
  acceleration: { atOrigin: [0, 0, -9810], gradient: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
}
```

`at` is a point on the joint's axis; the joint takes the innermost cylinder
around it. Forces (N) and moments (N·mm, about `at`) act on the part.
`acceleration` is gravity less the part's own acceleration in mm/s²: at the
origin, and its gradient in 1/s², row by row.

## Without a window

`bun run build:headless` builds the same import, mesh, checks and solve as a
command that a program can run. `web/src/headless/main.ts` describes its jobs.
A job with a field this KoFEM does not know is refused.

`solve` takes the text of a [study file](formats/README.md), with its own
materials and bolts, load cases, and splits for a load on a part of a face.
`describe` begins one for the part.

The results have the factors against yield that the app shows in Results, for
each material with a yield strength, and name the materials without one.

The analysis holds the cuts and repairs made on its CAD file. To open it,
send the file as it was.

The messages are typed in `web/src/lib/embedMessages.ts`.
