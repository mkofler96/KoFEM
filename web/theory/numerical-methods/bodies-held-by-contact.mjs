// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, tex } from "../operators/math.mjs";


export default {
  slug: "numerical-methods/bodies-held-by-contact",
  description:
    "How KoFEM solves a body that only contact holds, with no support of its own: the weak springs that make its system solvable, how they leave the answer, how the solve tells a held body from one its load drives away, and how it judges stability.",
  sections: [
    ["singular", "A body nothing supports"],
    ["springs", "Weak springs"],
    ["release", "Taking the springs out of the answer"],
    ["held", "Held, or driven away"],
    ["steering", "Steering the corrections"],
    ["stability", "Stability without the springs"],
    ["limits", "Limits"],
    ["in-kofem", "KoFEM implementation"],
    ["references", "References"],
  ],
  body: `
    <p class="lede">How does KoFEM solve a body that only contact holds, and when does it refuse one?</p>
    <p>A hook hung on a plate, a block set in a groove, a pin dropped into a
      hole: in each, one body has no support of its own. Only its contact
      with another body holds it, and that contact closes only as the solve
      goes. Until it has closed, and along any direction the contact cannot
      push, the body is free to move as a rigid whole. This page explains how
      the solve stays well posed while that is so, why the converged answer
      owes nothing to the help it gets on the way, and how it decides that a
      body is not held at all.</p>

    <h2 id="singular">A body nothing supports</h2>
    <p>The stiffness matrix ${tex("\\mathbf{K}")} of a body relates nodal
      forces to nodal displacements. A rigid motion, a translation or a
      rotation of the whole body, strains nothing, so it costs no force:</p>
    ${equation("\\mathbf{K} \\mathbf{R} = \\mathbf{0} ,", "The stiffness times any rigid motion R of the body is zero")}
    <p>where each column of ${tex("\\mathbf{R}")} is one of the body's six rigid
      motions. Supports remove these motions; a body without them has a
      singular ${tex("\\mathbf{K}")}, and ${tex("\\mathbf{K} \\mathbf{u} = \\mathbf{f}")}
      has no unique solution. Contact removes them too, but only where it is
      closed and only along its normals. Frictionless contact pushes, it never
      holds a body across the surface: a block resting on a flat face can
      still slide and spin on it. The solve has to work with a system that is
      singular before the contact closes and may stay singular along some
      motions after.</p>

    <h2 id="springs">Weak springs</h2>
    <p>The solve gives such a body, a <em>loose body</em>, a weak spring to
      its rest position on every one of its degrees of freedom:</p>
    ${equation("\\left( \\mathbf{K} + ε \\mathbf{I} \\right) \\mathbf{u} = \\mathbf{f} , \\quad ε = 10^{−9} \\, k_{\\mathrm{mean}} ,", "The stiffness plus a spring epsilon on each of the body's degrees of freedom, epsilon a billionth of the body's mean diagonal stiffness")}
    <p>with ${tex("k_{\\mathrm{mean}}")} the mean of the body's diagonal stiffness. The
      system is now positive definite, and a motion nothing holds is held at
      zero rather than left to drift on rounding. A spring this weak carries
      almost nothing where the contact holds the body: its force is its
      stiffness times a rigid motion of the order of a gap. Where nothing
      holds the body, the spring is all that does, and the body moves as far
      as its load stretches it: a long way, but a finite one, as far as the
      first point where it meets another surface. That is how a body set
      apart from what holds it is carried across the gap onto it.</p>

    <h2 id="release">Taking the springs out of the answer</h2>
    <p>The springs are a device of the solve, not part of the model, so the
      answer must not depend on them. While the contact's active set, the
      points pressed together, is still changing, the springs' force is part
      of the balance each correction is solved for. Once a correction leaves
      the set as it was, the springs are released: their force leaves the
      balance and they stay in the matrix alone,</p>
    ${equation("\\left( \\mathbf{K} + ε \\mathbf{I} \\right) Δ\\mathbf{u} = \\mathbf{f} − \\mathbf{f}_{\\mathrm{int}}(\\mathbf{u}) ,", "A correction solves the stiffness with the springs for the force out of balance without the springs' force")}
    <p>so a converged solution, where the right-hand side vanishes, is
      balanced by contact and supports alone. Each correction removes what
      the springs carried along the motions the contact holds.</p>
    <p>Under large deformation the springs need more care: the contact
      surfaces turn and slide, a motion the contact holds at one iterate may
      be held only weakly at the next, and a correction solved with springs
      the balance lacks takes the springs' step along such a motion, not
      Newton's. There the springs stay in the balance, anchored at an
      iterate rather than at the rest position. Each anchoring starts one
      step of the proximal point method: the solve minimises the model's
      energy plus ${tex("\\frac{ε}{2}")} times the squared distance from the
      anchor, a problem whose answer approaches the model's own as the
      anchors follow it [3]. The springs are anchored again only while they
      hold more than their allowed share of the body's load, and the solve
      states that share with its result and refuses a solution that leaves
      more in them.</p>

    <h2 id="held">Held, or driven away</h2>
    <p>A body whose load drives it along a motion nothing holds has no
      static solution. The springs would still give a number, a large
      displacement balanced by a stretched spring, so the solve checks for
      this case instead of returning it.</p>
    <p>After the set has settled, the solve takes the force out of balance
      on each loose body and its moment, as a resultant
      ${tex("\\mathbf{w}")} of six components. What can hold the body can
      react only some resultants: each closed contact point pushes along its
      normal, and each support reacts along the direction it holds. The part
      of ${tex("\\mathbf{w}")} that none of them can take, the part off the
      span of their resultants, is what drives the body along a free motion.
      Where the body is held, that part goes to zero from one correction to
      the next; where its load drives it away, it stays. The solve refuses a
      body whose unheld part does not at least halve between two
      corrections that leave the active set unchanged, and the refusal names
      the motion: along an axis, or about one.</p>
    <p>That rule judges only corrections under a settled set. A body still on
      its way to what holds it, its set changing as it slides or tilts onto
      a surface, is not judged until it gets there.</p>

    <h2 id="steering">Steering the corrections</h2>
    <p>Each correction is a Newton step: the system above, linearised at the
      current iterate. Along a body's rigid motions that linearisation can
      mislead. Pressures on a surface that turns with the body give a rigid
      rotation a stiffness of either sign, so out of balance a free motion
      can have negative stiffness, and Newton's step would head for a
      balance the motion falls away from. Where the contact holds a motion
      only weakly, the step along it is the force out of balance over next to
      no stiffness, far longer than the linearisation is good for. Two
      measures keep the steps on course, neither of which exerts a force on
      the converged body:</p>
    <ul>
      <li><strong>The deficit.</strong> Along the rigid motions the closed
        contact leaves free, the matrix is raised until it is positive:
        Newton's method with a modified Hessian [2].</li>
      <li><strong>The trust region.</strong> A step moves the bodies rigidly
        by no more than a radius, at most a contact edge: the contact
        integrals follow Newton's model only that far. Only the rigid motion
        is bounded; every other equation is solved in full, so the load still
        comes into balance at Newton's pace.</li>
    </ul>
    <p>With ${tex("\\mathbf{A} \\, δ = \\mathbf{Φ}")} the equations of Newton's
      step ${tex("δ")} and ${tex("\\mathbf{R}")} the bodies' rigid motions, the
      bounded step leaves a wrench ${tex("\\mathbf{μ}")} on the bodies out of
      balance, the smallest that keeps its rigid part
      ${tex("\\mathbf{c}")} within the radius ${tex("Δ")}:</p>
    ${equation("\\mathbf{A} \\, δ = \\mathbf{Φ} − \\mathbf{L} \\mathbf{R} \\mathbf{μ} , \\quad |\\mathbf{c}| ≤ Δ , \\quad \\mathbf{c} = \\mathbf{R}^T δ ,", "The matrix A times the step equals the force out of balance less a wrench mu on the bodies' rigid motions, the smallest wrench for which the step's rigid part c stays within the radius Delta")}
    <p>where ${tex("\\mathbf{L}")} condenses a nodal force to the contact's
      equations. Where Newton's step stays within the radius, the wrench is
      zero and the step is Newton's, so the convergence near the solution
      stays quadratic. Elsewhere this is the Levenberg–Marquardt step [1] of
      the six equations a body. It needs the response to one wrench, along the
      rigid part of Newton's step, and so one more linear solve; where that
      wrench cannot hold the bodies within the radius, others are added, at
      most six a body. A correction that closes several nodes one after the
      other solves again at each. It carries the ratio of ${tex("\\mathbf{μ}")}
      to ${tex("\\mathbf{c}")} over as a spring, and then mostly needs a single
      solve.</p>
    <p>The Newton driver's line search cuts back a correction along which the
      force out of balance does not fall. How much of a correction it takes
      sets the next radius: a fraction ${tex("α")} taken puts the radius at
      ${tex("\\sqrt{α}")} times the correction's rigid part, since the error of
      the linearisation grows with the square of the motion, and a bounded
      correction taken in full doubles it [6]. Where the line search cuts that
      shorter correction as well, the rigid motion was not what it stopped at,
      and the radius is a contact edge again.</p>
    <p>Before the line search cuts a correction, the solve tries to close the
      gaps that its rigid turn opened, with second-order corrections from the
      same matrix. That matrix lacks how the contact normals turned, so each
      is corrected by what the steps before it did, Broyden's method [7].</p>

    <h2 id="stability">Stability without the springs</h2>
    <p>A converged state can be a balance the body falls away from: a
      slender column standing on a block, pressed down past its buckling
      load, is balanced straight and unstable. The test is whether the
      tangent stiffness is positive definite at the solution. With a loose
      body the springs would decide that test, since they make every matrix
      positive along the rigid motions however weak, so the check leaves
      them out.</p>
    <p>It judges the rigid motions and the deformation apart. Along the free
      rigid motions it uses the deficit above: a body whose matrix fell short
      of positive there is refused as unstable. On the deformations, the
      motions with no part along a rigid motion, it runs conjugate gradients
      on the tangent as it is, with no spring. By Finsler's lemma the tangent
      is positive definite on those deformations exactly where a stiff
      enough spring along the rigid motions alone would make it positive
      definite everywhere [4], so a breakdown of conjugate gradients there is
      a motion of the deformation itself that loses stability: the column's
      buckling, not its sliding.</p>

    <h2 id="limits">Limits</h2>
    <ul>
      <li>Contact is frictionless: a loose body on a flat face is free to slide
        on it, and a load along that face is refused, not resisted.</li>
      <li>A loose body must meet what holds it within its own size. A
        correction that would carry it further is refused.</li>
      <li>The springs hold their allowed share of a body's load at most; the
        result states the share. Read it as the part of the load that did not
        reach the contacts.</li>
      <li>Where a body is held along a motion only weakly, for example a block
        in a shallow groove pushed sideways, holding it can take a slide or a
        tilt many times the elastic displacements. Where the push nears what
        the groove can hold and the block has far to climb, the increment can
        still stop at its Newton iteration limit, with an error, rather than
        return a wrong answer.</li>
    </ul>

    <h2 id="in-kofem">KoFEM implementation</h2>
    <p>The solve finds the loose bodies from the supports and ties before its
      first correction
      (${sourceLink("crates/kofem-fem/src/loose_body.rs", "pub(crate) fn loose_bodies(", "loose bodies")}).
      The spring is a fraction of a body's mean diagonal
      (${sourceLink("crates/kofem-fem/src/loose_body.rs", "pub(crate) fn stabilisation(&self,", "stabilisation")});
      under small deformation the springs leave the balance once the set has
      settled
      (${sourceLink("crates/kofem-fem/src/contact.rs", "//! While the set", "release")}), under
      large deformation they are anchored again while they hold more than
      their share
      (${sourceLink("crates/kofem-fem/src/finite_contact.rs", "/// Where the springs", "anchoring")}).
      The held-or-not check takes the unheld part of each body's resultant
      (${sourceLink("crates/kofem-fem/src/loose_body.rs", "pub(crate) fn unheld_resultant(", "unheld resultant")})
      and refuses a body whose part does not halve
      (${sourceLink("crates/kofem-fem/src/loose_body.rs", "pub(crate) fn check_held(", "check")}). The
      operator's shift is the deficit
      (${sourceLink("crates/kofem-fem/src/loose_body.rs", "pub(crate) fn set_deficit(", "deficit")}). The
      trust region bounds a step
      (${sourceLink("crates/kofem-fem/src/finite_contact/rigid_trust.rs", "fn limited(", "bounded step")}),
      its radius follows the line search
      (${sourceLink("crates/kofem-fem/src/finite_contact.rs", "fn accepted(", "radius")}),
      the second-order corrections are Broyden's
      (${sourceLink("crates/kofem-fem/src/nonlinear/newton.rs", "fn broyden_step(", "Broyden's step")}),
      and the stability check runs restricted conjugate gradients
      (${sourceLink("crates/kofem-fem/src/finite_contact.rs", "fn check_solve(", "stability check")}).
      Both contact solves, under small and large deformation, use it; contact
      acts between solids of linear tetrahedra.</p>

    <h2 id="references">References</h2>
    <ol class="refs">
      <li>The Levenberg–Marquardt step and its trust region, written out at
        <a href="https://en.wikipedia.org/wiki/Levenberg%E2%80%93Marquardt_algorithm">Levenberg–Marquardt algorithm</a>.</li>
      <li>J. Nocedal and S. J. Wright, <cite>Numerical Optimization</cite>,
        2nd ed. (2006), Algorithm 3.3, Newton's method with a modified
        Hessian (publisher only); written out at
        <a href="https://en.wikipedia.org/wiki/Newton%27s_method_in_optimization">Newton's method in optimization</a>.</li>
      <li>N. Parikh and S. Boyd, “Proximal Algorithms”,
        <cite>Foundations and Trends in Optimization</cite> 1(3) (2014), §4.1,
        the proximal point method;
        <a href="https://web.stanford.edu/~boyd/papers/prox_algs.html">authors' copy</a>.</li>
      <li>P. Finsler, “Über das Vorkommen definiter und semidefiniter Formen in
        Scharen quadratischer Formen”, <cite>Commentarii Mathematici
        Helvetici</cite> 9 (1936) 188–192;
        <a href="https://www.e-periodica.ch">e-periodica</a>.</li>
      <li>M. Faraji, A. Seitz, C. Meier and W. A. Wall, “A mortar finite
        element formulation for large deformation lubricated contact problems
        with smooth transition between mixed, elasto-hydrodynamic and full
        hydrodynamic lubrication”, preprint (2022), §4.3.2, the contact forces
        on the deformed surfaces;
        <a href="https://arxiv.org/abs/2201.01095">arXiv:2201.01095</a>.</li>
      <li>J. Nocedal and Y. Yuan, “Combining trust region and line search
        techniques”, in <cite>Advances in Nonlinear Programming</cite>, Kluwer
        (1998);
        <a href="https://ftp.cc.ac.cn/pub/yyx/papers/p912.pdf">author's copy</a>.</li>
      <li>P. Deuflhard, <cite>Newton Methods for Nonlinear Problems</cite>,
        Springer (2004), §2.1.4, the recursive form of Broyden's method
        (publisher only); the update is written out at
        <a href="https://en.wikipedia.org/wiki/Broyden%27s_method">Broyden's method</a>.</li>
    </ol>
    <p>Related pages:
      <a href="/theory/numerical-methods/loads-and-constraints/">Loads and constraints</a>
      for supports, and
      <a href="/theory/numerical-methods/linear-solve/">Linear solve</a> for
      conjugate gradients and what non-convergence means.</p>`,
};
