// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { equation, tex } from "../operators/math.mjs";

// The contact solver code, reviewed at this revision: the loose bodies'
// springs, their release and anchoring, the held-or-not check and the
// stability check of the large-deformation contact solve.
const revision = "22f64d4b9592c099a835a7a90bf0848f9626bd25";
const codeSource = (path, line, label) =>
  `<a href="https://github.com/mkofler96/KoFEM/blob/${revision}/${path}#L${line}">${label}</a>`;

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
      balance the motion falls away from. Three shifts of the matrix, none
      of which exerts a force, keep the steps on course:</p>
    <ul>
      <li><strong>The deficit.</strong> Along the rigid motions the closed
        contact leaves free, the matrix is raised until it is positive:
        Newton's method with a modified Hessian [2].</li>
      <li><strong>The regularisation.</strong> While the rest of the model is
        out of balance, the force along a motion nothing holds is a
        transient. A shift in proportion to that force and moment keeps the
        weak springs from turning it into a long step, and it vanishes as
        the iterates converge, so the convergence stays quadratic [1]. It
        counts only what the supports and the closed contacts cannot carry.
        The contacts carry a force as far as the pressure change it needs is
        no larger than the pressures they already hold: the flanks of a
        shallow groove carry a push along it by their slope, a facet tilted
        only by the bulge of a body pressed onto it does not. Shifting a
        motion the contacts hold would turn the step away from the balance
        there.</li>
      <li><strong>The trust bound.</strong> A step that would move a body
        rigidly further than a contact edge is damped back to about that
        length, the Levenberg–Marquardt method on the rigid motions: the
        contact integrals follow Newton's model only that far.</li>
    </ul>
    <p>Finally the Newton driver's line search cuts back a correction along
      which the force out of balance does not fall.</p>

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
        tilt many times the elastic displacements, and Newton's model of the
        contact holds over only a small part of that. The line search then
        takes a small part of each correction, and the increment needs more
        iterations: a block in a groove of slope 0.02 pushed by half of what
        the groove holds takes 26 in one increment. More load increments
        shorten each one's way.</li>
    </ul>

    <h2 id="in-kofem">KoFEM implementation</h2>
    <p>The solve finds the loose bodies from the supports and ties before its
      first correction
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 911, "loose bodies")}).
      The spring is a fraction of a body's mean diagonal
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 144, "stabilisation")});
      under small deformation the springs leave the balance once the set has
      settled
      (${codeSource("crates/kofem-fem/src/contact.rs", 81, "release")}), under
      large deformation they are anchored again while they hold more than
      their share
      (${codeSource("crates/kofem-fem/src/finite_contact.rs", 458, "anchoring")}).
      The held-or-not check takes the unheld part of each body's resultant
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 1074, "unheld resultant")})
      and refuses a body whose part does not halve
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 1041, "check")}). The
      operator's shifts are the deficit
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 232, "deficit")}), the
      regularisation
      (${codeSource("crates/kofem-fem/src/loose_body.rs", 187, "regularisation")})
      and the trust bound
      (${codeSource("crates/kofem-fem/src/finite_contact.rs", 1648, "damping")}),
      and the stability check runs restricted conjugate gradients
      (${codeSource("crates/kofem-fem/src/finite_contact.rs", 1451, "stability check")}).
      Both contact solves, under small and large deformation, use it; contact
      acts between solids of linear tetrahedra.</p>

    <h2 id="references">References</h2>
    <ol class="refs">
      <li>D.-H. Li, M. Fukushima, L. Qi and N. Yamashita, “Regularized Newton
        methods for convex minimization problems with singular solutions”,
        <cite>Computational Optimization and Applications</cite> 28 (2004)
        131–147, the regularisation in proportion to the residual (publisher
        only); the method is written out at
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
    </ol>
    <p>Related pages:
      <a href="/theory/numerical-methods/loads-and-constraints/">Loads and constraints</a>
      for supports, and
      <a href="/theory/numerical-methods/linear-solve/">Linear solve</a> for
      conjugate gradients and what non-convergence means.</p>`,
};
