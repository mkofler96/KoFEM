// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the hook interlock of GitHub #654, held by contact alone
// (examples/gallery/generate-hook-interlock.mjs). Its files are in the
// example dataset (examples/README.md).

import {
  hookInterlockFigure,
  hookInterlockFreeBodyFigure,
} from "../lib/figures.mjs";

const ISSUE = "https://github.com/mkofler96/KoFEM/issues/654";
const DATASET = "https://huggingface.co/datasets/mkofler96/kofem-examples";

const contactOf = (row, name) => {
  const c = row.contacts.find((x) => x.name === name);
  if (!c)
    throw new Error(`hook-interlock: the record has no contact "${name}"`);
  return c;
};

// Forces to 0.01 N and lengths to 0.01 mm: the mesh moves the contact
// forces by about 0.1 N (the mesh table), so further digits say nothing.
const N = (value) => value.toFixed(2);
const mm = (value) => value.toFixed(2);

const meshShift = (row) =>
  Math.max(...row.meshStudy.contacts.map((c) => Math.abs(c.coarse - c.fine)));

// The fine mesh's solve time over the example's, both timed in one generator
// run, so the page states the cost its own record measured.
const fineCost = (row) => {
  const ratio = row.meshStudy.fine.solveSeconds / row.solveSeconds;
  if (!(ratio > 1))
    throw new Error(
      `hook-interlock: the ${row.meshStudy.fine.maxElementSize} mm mesh solved in ${row.meshStudy.fine.solveSeconds} s, no longer than the example's ${row.solveSeconds} s`,
    );
  return ratio.toFixed(1);
};

export default {
  searchTitle: "Contact FEA: a sheet-metal clip held by contact",
  description:
    "A sheet-metal clip hooked into a slotted bracket and held by frictionless contact alone, solved in KoFEM with large deformation and checked against the statics of the clip. Runs in your browser.",
  intro: () => `
        <p>A clip hooks its two tabs through the slots of an L-bracket, the
        way a user modelled it in <a href="${ISSUE}">GitHub issue #654</a>.
        Nothing joins the two parts: every gap is 0.2&nbsp;mm, and the clip
        hangs in the bracket by contact alone. Under its load it drops onto
        the slot floors, turns until its upright bears on the wall's front
        and its tab tips on the back, and then bends.</p>`,
  figure: () => hookInterlockFigure(),
  theoryTitle: "The hand check",
  theory: ({ tex, texBlock, row }) => {
    const { hand } = row.couple;
    return `
        <p>Take the clip as a free body. Only the slot floors face the load's
        direction, so they carry all of it:</p>
        ${texBlock(`N = F = ${row.handCheck.value}\\text{ N}.`)}
        <p>The load acts ${tex(`a = ${mm(hand.a)}\\text{ mm}`)} in front of
        where the tab bears on the floor. That couple is taken by the wall:
        it pushes the upright forward on its front and pulls the tab tips
        back on its back, a pair ${tex("H")} at the height
        ${tex("h")} between them:</p>
        ${texBlock(`H = \\frac{F a}{h}.`)}
        <figure class="diagram">
          ${hookInterlockFreeBodyFigure({ loadX: row.couple.loadX })}
          <figcaption>The clip as a free body, cut through one tab. Sketch, not to scale.</figcaption>
        </figure>
        <p>Where each pair acts follows from how the clip settles. It turns
        nose down, so it bears on the floor's front edge
        (${tex(`x = ${hand.floorX}\\text{ mm}`)}), the upright's lowest flat
        point (${tex(`z = ${hand.uprightZ}\\text{ mm}`)}) and the tips'
        highest (${tex(`z = ${mm(hand.tipZ)}\\text{ mm}`)}). Then
        ${tex(`h = ${mm(hand.h)}\\text{ mm}`)} and
        ${tex(`H \\approx ${N(hand.H)}\\text{ N}`)}. The contacts spread
        over a patch rather than a point, so this is an estimate of
        ${tex("H")}. ${tex("N = F")} holds as long as the clip turns little:
        turned, the wall's forces slant and carry a little of the load
        too.</p>`;
  },
  model: ({ row }) => `
        <p>The geometry is the interlock of the contact regression test with
        sheet-metal fillets, made by a
        <a href="${DATASET}/tree/main/cad/hook-interlock-filleted">CadQuery
        script</a> beside the STEP file. Five frictionless contacts are
        picked: the tabs on the slot floors, the upright on the wall's front,
        the tab tips on its back, and each tab's sides on its slot's sides.
        It solves with large deformation in ${row.largeDeformation.increments}
        load increments, so the contacts are paired anew on the displaced
        surfaces as the clip turns.</p>`,
  results: ({ row }) => {
    const floor = contactOf(row, "Hooks on slot floors");
    const front = contactOf(row, "Upright on wall front");
    const back = contactOf(row, "Hook tips on wall back");
    const { hand, solve } = row.couple;
    return `
      <div class="table-wrap">
        <table class="spec">
          <tr><th scope="row"></th><td><strong>Statics</strong></td><td><strong>KoFEM</strong></td></tr>
          <tr><th scope="row">Slot floors, N</th><td>${N(row.handCheck.value)}&nbsp;N</td><td>${N(floor.normalForce)}&nbsp;N</td></tr>
          <tr><th scope="row">Upright on the wall's front, H</th><td>≈&nbsp;${N(hand.H)}&nbsp;N</td><td>${N(front.normalForce)}&nbsp;N</td></tr>
          <tr><th scope="row">Tab tips on the wall's back, H</th><td>≈&nbsp;${N(hand.H)}&nbsp;N</td><td>${N(back.normalForce)}&nbsp;N</td></tr>
          <tr><th scope="row">F·a/h at the solve's contact centres</th><td colspan="2">${N(solve.H)}&nbsp;N (a = ${mm(solve.a)}&nbsp;mm, h = ${mm(solve.h)}&nbsp;mm)</td></tr>
          <tr><th scope="row">Von Mises, 99th percentile</th><td colspan="2">${row.stress.p99.toFixed(0)}&nbsp;MPa</td></tr>
          <tr><th scope="row">Largest displacement</th><td colspan="2">${mm(row.maxDisplacement)}&nbsp;mm</td></tr>
        </table>
      </div>`;
  },
  discussion: ({ row, tex }) => {
    const share = row.clamp.springShare;
    const floor = contactOf(row, "Hooks on slot floors");
    const front = contactOf(row, "Upright on wall front");
    const back = contactOf(row, "Hook tips on wall back");
    return `
        <p>The bracket's clamp carries the load
        (${N(row.clamp.force[2])}&nbsp;N against ${N(row.inputs[0].value)}&nbsp;N),
        so all of it passes through the contacts; the weak springs that
        keep a body held only by contact solvable carry
        ${share === 0 ? "none of it" : `${share.toExponential(0)} of it`}.</p>
        <p>The upright and the tips do not take quite an equal pair. Under
        load the clip turns a few degrees, and the slot floors' contact,
        normal to the turned tabs, pushes them forward by
        ${N(floor.force[0])}&nbsp;N as well as up. Along x, the upright's
        ${N(front.force[0])}&nbsp;N and that push balance the tips'
        ${N(-back.force[0])}&nbsp;N. The hand check's ${tex("H")} lies
        between the two, and with the solve's own contact centres F·a/h
        gives ${N(row.couple.solve.H)}&nbsp;N. The same turn makes the
        floors' force, ${N(floor.normalForce)}&nbsp;N, a little more than
        ${tex("F")}: the slanted upright and tips push the clip down by
        ${N(-(front.force[2] + back.force[2]))}&nbsp;N on net, which the
        floors carry too.</p>
        <p>The example opens on a ${row.mesh.maxElementSize}&nbsp;mm
        mesh, the coarsest on which contact holds the clip: at 0.8&nbsp;mm the
        upright's face has too few nodes to stop it along x. The
        ${row.meshStudy.fine.maxElementSize}&nbsp;mm mesh of the issue's
        prototype takes ${fineCost(row)} times as long to solve and moves no contact
        force by more than ${N(meshShift(row))}&nbsp;N:</p>
        <div class="table-wrap">
          <table class="spec">
            <tr><th scope="row"></th><td><strong>${row.mesh.maxElementSize}&nbsp;mm</strong></td><td><strong>${row.meshStudy.fine.maxElementSize}&nbsp;mm</strong></td></tr>
            ${row.meshStudy.contacts.map((c) => `<tr><th scope="row">${c.name}</th><td>${N(c.coarse)}&nbsp;N</td><td>${N(c.fine)}&nbsp;N</td></tr>`).join("\n            ")}
          </table>
        </div>
        <p>The peak von Mises stress, ${row.stress.peak.toFixed(0)}&nbsp;MPa, sits
        on the front edge of the slot floors, where the tabs bear on the
        bracket. A sharp edge pressed into a flat face carries its force on a
        line of nodes, and the stress there grows as the mesh is refined
        (the issue's 0.4&nbsp;mm prototype showed over 2000&nbsp;MPa): it is
        how the mesh resolves a line contact, not the stress the part
        carries. So the figure's colours stop at the 99th percentile,
        ${row.stress.p99.toFixed(0)}&nbsp;MPa, the value the Results panel shows
        beside the peak: 99&nbsp;% of the volume is at or below it.</p>
        <p>Limitations. The contact is frictionless, so only the slots'
        sides hold the clip along y: the faceted contact surfaces push it
        sideways by a small share of the load, and without those contacts
        the solve refuses the model. A real clip has friction as well. The
        weak springs hold a body that contact alone holds while the solve
        finds its contacts; the solve refuses one whose springs end up
        carrying more than a small share of its load.</p>`;
  },
  references: [
    `GitHub issue <a href="${ISSUE}">#654</a>: the interlock as reported.`,
  ],
};
