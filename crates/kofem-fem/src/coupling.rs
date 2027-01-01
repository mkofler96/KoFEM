// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Surface-to-point couplings as master–slave DOF equations.
//!
//! DOFs are numbered 6·node + component, components 0..2 the translations and
//! 3..5 the rotations. A coupling ties a reference node to a set of other
//! nodes; building the constraints turns each into equations "dependent DOF =
//! linear combination of other DOFs", and [`CouplingConstraints::resolve_chains`]
//! rewrites them until every one references independent DOFs only, which a
//! one-pass reduction `K_r = TᵀKT` needs.
//!
//! * Distributing (RBE3): the reference node's six DOFs are dependent — the
//!   weighted least-squares rigid motion of the coupled nodes, fitted about
//!   their weighted centroid and carried to the reference point, wherever it
//!   sits. It adds no stiffness, so the coupled surface
//!   stays flexible, but the point can only be loaded, never fixed or driven.
//! * Beam section: a beam's end follows the face it is cut from, weighted by
//!   the stresses inside a beam (see [`CouplingKind::BeamSection`]).
//! * Kinematic (RBE2): the coupled nodes are dependent and follow the
//!   reference node as a rigid body, `u_i = u_R + θ_R × r_i`. The point stays
//!   independent, so it can be fixed, loaded or tied onward; the coupled
//!   surface becomes rigid.
//! * Relaxed MPC: the shell-to-solid seam variant of the distributing
//!   coupling (Lu, Zhang & Yang 2023) — a shell node follows the rigid
//!   motion of its distance-weighted solid patch, carried to it, and a
//!   relaxed least-squares rotation of it, so the tie stays local.
//! * Shell footprint: a solid node on the footprint of a shell edge follows
//!   that edge with Kirchhoff section kinematics, `u = Σ Nᵢ (uᵢ + θᵢ × r)`.
//! * Tie: a solid node follows the surface it is tied to,
//!   `u = Σ wᵢ uᵢ + Θ × g` with Σ wᵢ = 1, in its translations (see
//!   [`CouplingKind::Tie`] and [`crate::tie`]).

use crate::count::{count_as_f64, index_as_u32};
use crate::extremum::largest;
use std::collections::BTreeMap;

use crate::error::FemError;

/// Unknowns per node in the coupling numbering: three translations, then
/// three rotations.
pub const DOFS_PER_NODE: usize = 6;

/// All six DOFs: what a kinematic coupling ties unless told otherwise.
pub const ALL_DOFS: u8 = 0x3f;

/// How a coupling joins its reference node to its coupled nodes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CouplingKind {
    /// RBE3: the reference node follows the weighted least-squares rigid
    /// motion of the coupled nodes, measured at the reference point.
    Distributing,
    /// RBE3 over a surface: a distributing coupling whose coupled nodes are
    /// the vertices of a picked surface, each weighted by its share of the
    /// surface's area — the nodal shares of a uniform pressure. On linear
    /// faces that is A/3 per corner; on quadratic faces the corners get
    /// nothing and each edge node A/3, so the coupling grips the edge nodes.
    /// The coupled solve derives the weights from the boundary faces whose
    /// corners the coupling names and turns it into a [`Self::Distributing`]
    /// coupling; [`CouplingConstraints::build`] takes only the latter.
    DistributingSurface,
    /// The joint of a beam end to the face it is cut from: the reference node
    /// is the beam's end node, and the coupled nodes are the vertices of the
    /// face. The beam's section forces enter the face as the stresses they
    /// cause inside a beam, and the end follows the face's motion weighted by
    /// the same stresses. The even traction of
    /// [`Self::DistributingSurface`] would fold the walls of a thin-walled
    /// section under a torque or a shear force. The coupled solve derives
    /// the `weights` from the face: three factors for each of the end's six
    /// DOFs, 18 per coupled node.
    BeamSection,
    /// RBE2: the coupled nodes follow the reference node rigidly. Bit c of
    /// `dof_mask` ties DOF c (0..2 translations, 3..5 rotations) of every
    /// coupled node. A rotation bit only acts on a coupled node that has
    /// rotational DOFs (another reference node); a solid node has none.
    Kinematic { dof_mask: u8 },
    /// Relaxed shell-to-solid MPC (Lu, Zhang & Yang, "A Relaxed MPC Method
    /// for Non-rigid Shell to Solid Coupling", J. Phys.: Conf. Ser. 2528
    /// 012064, 2023), generalised to a non-conforming seam: the reference
    /// (shell) node's translations follow the 1/(d² + ε²)-weighted centroid
    /// of its coupled solid nodes, carried to the node by their weighted
    /// least-squares rotation about it, and its rotations `relaxation` times
    /// that rotation. Anchoring on the centroid
    /// rather than the nearest node keeps an equidistant pair of wall-face
    /// nodes from welding the mid-surface to one face (KOF-212).
    RelaxedMpc { relaxation: f64 },
    /// Shell footprint: the reference node is a solid node on a shell edge's
    /// footprint, and its translations follow the two edge nodes (the
    /// coupled nodes, with partition-of-unity `weights`) as a Kirchhoff
    /// section, `u = Σ wᵢ (uᵢ + θᵢ × (x − Σ wⱼ xⱼ))`. Its rotations are not
    /// tied: a solid node has none.
    ShellFootprint,
    /// Constraint tie: the reference node is a tied (slave) node, and each
    /// translation c with bit c of `dof_mask` set follows the coupled
    /// (master) nodes, `u = Σ wᵢ uᵢ + Θ × g`, with the given `weights`
    /// (summing to one; some may be negative, as dual mortar weights are).
    /// g = x − Σ wᵢ xᵢ is the gap from the master surface to the node; Θ is
    /// the least-squares rotation of all coupled nodes, equally weighted —
    /// those with weight zero only measure it, the patch of master surface
    /// around the projection. Without Θ × g a tie across a gap would not
    /// follow a rigid turn of the master and would pass a moment no load
    /// applied (KOF-556); the distributing coupling carries its rotation to
    /// the reference point the same way (KOF-410). Its rotations are not
    /// tied: a solid node has none.
    Tie { dof_mask: u8 },
}

/// One coupling over node indices.
#[derive(Debug, Clone, PartialEq)]
pub struct Coupling {
    pub reference: usize,
    pub nodes: Vec<usize>,
    /// One weight per coupled node; empty means equal weights. Read by the
    /// distributing, relaxed MPC, shell footprint and tie kinds. A resolved
    /// beam section joint has 18 per node (see
    /// [`CouplingKind::BeamSection`]).
    pub weights: Vec<f64>,
    pub kind: CouplingKind,
}

/// Index of "no row" in [`CouplingConstraints`]' row table.
const NO_ROW: u32 = u32::MAX;

/// Master–slave equations over 6·nodes DOFs: each dependent DOF equals a
/// linear combination (DOF, coefficient) of other DOFs.
#[derive(Debug, Clone)]
pub struct CouplingConstraints {
    /// Row of each DOF in `rows`, or `NO_ROW` for an independent DOF.
    row_of: Vec<u32>,
    rows: Vec<Vec<(usize, f64)>>,
    /// The dependent DOF of each row.
    dof_of_row: Vec<usize>,
}

impl CouplingConstraints {
    /// Express every coupling as master–slave equations. `points` holds one
    /// coordinate triple per node; `has_rotation[n]` marks the nodes whose
    /// rotations are unknowns of the system (coupling reference nodes) — a
    /// rotation cannot be tied on a node that has none.
    ///
    /// # Errors
    /// [`FemError::Coupling`] for an out-of-range or repeated node, too few
    /// coupled nodes, bad weights, a kinematic coupling that ties nothing, or
    /// a distributing patch whose rotation cannot be measured (nodes on one
    /// line, when the reference node has rotations; no extent at all
    /// otherwise); [`FemError::CouplingDofConflict`] for a DOF two couplings
    /// both eliminate.
    pub fn build(
        points: &[[f64; 3]],
        couplings: &[Coupling],
        has_rotation: &[bool],
    ) -> Result<Self, FemError> {
        let node_count = points.len();
        if has_rotation.len() != node_count {
            return Err(FemError::CouplingInput {
                reason: format!(
                    "{} rotation flags for {node_count} nodes",
                    has_rotation.len()
                ),
            });
        }
        let mut constraints = Self {
            row_of: vec![NO_ROW; DOFS_PER_NODE * node_count],
            rows: Vec::new(),
            dof_of_row: Vec::new(),
        };
        for (index, coupling) in couplings.iter().enumerate() {
            let fail = |reason: String| FemError::Coupling {
                coupling: index,
                reason,
            };
            let reference = coupling.reference;
            if reference >= node_count {
                return Err(fail(format!(
                    "reference node {reference} is out of range (the model has {node_count} nodes)"
                )));
            }
            for &node in &coupling.nodes {
                if node >= node_count {
                    return Err(fail(format!(
                        "coupled node {node} is out of range (the model has {node_count} nodes)"
                    )));
                }
                if node == reference {
                    return Err(fail(format!(
                        "node {node} is coupled to itself as its own reference node"
                    )));
                }
            }
            match coupling.kind {
                CouplingKind::Kinematic { dof_mask } => {
                    constraints.add_kinematic(points, coupling, dof_mask, has_rotation, &fail)?;
                }
                CouplingKind::Distributing => {
                    constraints.add_distributing(points, coupling, has_rotation, &fail)?;
                }
                CouplingKind::DistributingSurface => {
                    return Err(fail(
                        "its surface weights have not been derived from the mesh: the \
                         coupled solve turns a surface coupling into a weighted \
                         distributing one"
                            .into(),
                    ));
                }
                CouplingKind::BeamSection => {
                    constraints.add_beam_section(coupling, &fail)?;
                }
                CouplingKind::RelaxedMpc { relaxation } => {
                    constraints.add_relaxed_mpc(points, coupling, relaxation, &fail)?;
                }
                CouplingKind::ShellFootprint => {
                    constraints.add_shell_footprint(points, coupling, has_rotation, &fail)?;
                }
                CouplingKind::Tie { dof_mask } => {
                    constraints.add_tie(points, coupling, dof_mask, &fail)?;
                }
            }
        }
        Ok(constraints)
    }

    fn add_kinematic(
        &mut self,
        points: &[[f64; 3]],
        coupling: &Coupling,
        dof_mask: u8,
        has_rotation: &[bool],
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        // u_i = u_R + θ_R × r: component c gains +θ_PLUS[c]·r[MINUS[c]] and
        // −θ_MINUS[c]·r[PLUS[c]] (x: +θy·rz − θz·ry, and cyclically).
        const PLUS: [usize; 3] = [1, 2, 0];
        const MINUS: [usize; 3] = [2, 0, 1];
        if coupling.nodes.is_empty() {
            return Err(fail(
                "a kinematic coupling needs at least one coupled node".into(),
            ));
        }
        if dof_mask & !ALL_DOFS != 0 {
            return Err(fail(format!(
                "the kinematic coupling's DOF mask {dof_mask:#x} sets a bit outside bits 0..5 \
                 (u, v, w, θx, θy, θz)"
            )));
        }
        if dof_mask == 0 {
            return Err(fail("the kinematic coupling ties no DOF at all".into()));
        }
        let reference = coupling.reference;
        let origin = points[reference];
        let base = DOFS_PER_NODE * reference;
        for &node in &coupling.nodes {
            let offset = sub(points[node], origin);
            for component in 0..3 {
                if dof_mask & (1 << component) == 0 {
                    continue;
                }
                self.add_row(
                    node,
                    component,
                    vec![
                        (base + component, 1.0),
                        (base + 3 + PLUS[component], offset[MINUS[component]]),
                        (base + 3 + MINUS[component], -offset[PLUS[component]]),
                    ],
                )?;
            }
            if !has_rotation[node] {
                continue;
            }
            for axis in 0..3 {
                if dof_mask & (1 << (3 + axis)) != 0 {
                    self.add_row(node, 3 + axis, vec![(base + 3 + axis, 1.0)])?;
                }
            }
        }
        Ok(())
    }

    fn add_distributing(
        &mut self,
        points: &[[f64; 3]],
        coupling: &Coupling,
        has_rotation: &[bool],
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        let weights = patch_weights(coupling, "distributing", fail)?;
        let total: f64 = weights.iter().sum();
        let origin = points[coupling.reference];
        // Fit the rigid motion about the weighted centroid c, where Σ wᵢ dᵢ = 0
        // drops the translation out of the least-squares rotation, then carry
        // it to the reference point R. Fitting about R itself would be off by
        // the lever arm c − R whenever the point is not at the centroid
        // (KOF-410): a force there would lose its moment, a moment there would
        // arrive scaled.
        let mut centroid = [0.0; 3];
        for (&node, &weight) in coupling.nodes.iter().zip(&weights) {
            for (axis, value) in centroid.iter_mut().enumerate() {
                *value += weight / total * points[node][axis];
            }
        }
        let offsets: Vec<[f64; 3]> = coupling
            .nodes
            .iter()
            .map(|&node| sub(points[node], centroid))
            .collect();
        let inverse = match invert(&inertia(&offsets, &weights)) {
            Some(inverse) => inverse,
            // A solid node (a gap tie's) has no rotations: only its translation
            // is tied, and the spin about the patch's line, which the patch
            // cannot measure, is taken as zero — the least-squares fit of least
            // norm. That spin moves the node only if it is off the line; then
            // a force on the node would lose its moment about the line, and
            // the model would not balance its loads. A point with rotations
            // could be loaded by a moment about the line itself.
            None if !has_rotation[coupling.reference] => {
                let (direction, inverse) =
                    line_pseudo_inverse(&offsets, &weights).ok_or_else(|| {
                        fail(format!(
                            "every coupled node sits at one point, so the patch has no extent \
                             to follow (reference node {})",
                            coupling.reference
                        ))
                    })?;
                let lever = sub(origin, centroid);
                let along = dot(lever, direction);
                let off = norm(sub(lever, direction.map(|value| value * along)));
                let extent = offsets
                    .iter()
                    .map(|offset| norm(*offset))
                    .fold(0.0, f64::max);
                if off > LINE_TOLERANCE * extent {
                    return Err(fail(format!(
                        "the coupled nodes lie on one line, {off:.3e} from reference node {}, \
                         so the patch cannot carry a force's moment about that line — pick \
                         coupled nodes that span a surface",
                        coupling.reference
                    )));
                }
                inverse
            }
            None => {
                return Err(fail(
                    "the coupled nodes lie on one line, so no rotation can be measured from \
                     them — pick a surface, or make the coupling kinematic"
                        .into(),
                ))
            }
        };
        // U_R = U_c + Θ × (R − c) = U_c − [R − c]× Θ.
        let lever = skew(sub(origin, centroid));
        let mut rows = <[Vec<(usize, f64)>; DOFS_PER_NODE]>::default();
        for ((&node, offset), &weight) in coupling.nodes.iter().zip(&offsets).zip(&weights) {
            let share = weight / total;
            // Θ_R = H⁻¹ · Σ wᵢ [dᵢ]× uᵢ.
            let mut inner = skew(*offset);
            for line in &mut inner {
                for value in line.iter_mut() {
                    *value *= weight;
                }
            }
            let spin = multiply(&inverse, &inner);
            let carried = multiply(&lever, &spin);
            for (component, row) in rows.iter_mut().take(3).enumerate() {
                for (target, &coefficient) in carried[component].iter().enumerate() {
                    let identity = if target == component { share } else { 0.0 };
                    let value = identity - coefficient;
                    // A point at the centroid has no lever arm: keep its rows
                    // to the plain weighted mean.
                    if target == component || value != 0.0 {
                        row.push((DOFS_PER_NODE * node + target, value));
                    }
                }
            }
            for (axis, row) in rows.iter_mut().skip(3).enumerate() {
                for (component, &coefficient) in spin[axis].iter().enumerate() {
                    row.push((DOFS_PER_NODE * node + component, coefficient));
                }
            }
        }
        for (component, row) in rows.into_iter().enumerate() {
            self.add_row(coupling.reference, component, row)?;
        }
        Ok(())
    }

    /// The beam end's six rows (see [`CouplingKind::BeamSection`]).
    fn add_beam_section(
        &mut self,
        coupling: &Coupling,
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        let factors = coupling.weights.as_chunks::<3>().0;
        if coupling.nodes.is_empty()
            || coupling.weights.len() != 3 * DOFS_PER_NODE * coupling.nodes.len()
        {
            return Err(fail(format!(
                "a beam section joint needs 18 factors for each of its {} nodes, got {}: the \
                 coupled solve derives them from the face",
                coupling.nodes.len(),
                coupling.weights.len()
            )));
        }
        for component in 0..DOFS_PER_NODE {
            let row = coupling
                .nodes
                .iter()
                .enumerate()
                .flat_map(|(index, &node)| {
                    let along = factors[DOFS_PER_NODE * index + component];
                    (0..3).map(move |axis| (DOFS_PER_NODE * node + axis, along[axis]))
                })
                .collect();
            self.add_row(coupling.reference, component, row)?;
        }
        Ok(())
    }

    /// The relaxed shell-to-solid MPC (see [`CouplingKind::RelaxedMpc`]),
    /// as `coupling_constraints.cpp` builds it.
    fn add_relaxed_mpc(
        &mut self,
        points: &[[f64; 3]],
        coupling: &Coupling,
        relaxation: f64,
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        if !relaxation.is_finite() {
            return Err(fail(format!(
                "the relaxation must be finite, got {relaxation}"
            )));
        }
        let mut weights = patch_weights(coupling, "shell-to-solid MPC", fail)?;
        let origin = points[coupling.reference];
        let radius = largest(
            0.0,
            coupling
                .nodes
                .iter()
                .map(|&node| norm(sub(points[node], origin))),
        );
        if radius <= 0.0 {
            return Err(fail(format!(
                "every coupled node sits on the reference point {}, so the patch has no extent \
                 and no rotation can be measured from it",
                coupling.reference
            )));
        }
        // ε softens the kernel at d → 0 and is a fraction of the patch's own
        // radius, so the weighting is scale-free.
        let softening = (0.05 * radius).powi(2);
        for (weight, &node) in weights.iter_mut().zip(&coupling.nodes) {
            let offset = sub(points[node], origin);
            *weight /= dot(offset, offset) + softening;
        }
        let total: f64 = weights.iter().sum();
        if !(total.is_finite() && total > 0.0) {
            return Err(fail("the weights sum to zero".into()));
        }
        // Anchor on the weighted centroid: Σ wᵢ rᵢ = 0 about it, which drops
        // the translation out of the least-squares rotation.
        let mut anchor = [0.0; 3];
        for (&weight, &node) in weights.iter().zip(&coupling.nodes) {
            for (axis, value) in anchor.iter_mut().enumerate() {
                *value += weight / total * points[node][axis];
            }
        }
        let offsets: Vec<[f64; 3]> = coupling
            .nodes
            .iter()
            .map(|&node| sub(points[node], anchor))
            .collect();
        let mut inertia = [[0.0; 3]; 3];
        for (offset, &weight) in offsets.iter().zip(&weights) {
            let squared = dot(*offset, *offset);
            for row in 0..3 {
                for column in 0..3 {
                    let identity = if row == column { squared } else { 0.0 };
                    inertia[row][column] += weight * (identity - offset[row] * offset[column]);
                }
            }
        }
        let inverse = invert(&inertia).ok_or_else(|| {
            fail(
                "the coupled solid nodes lie on one line, so no rotation can be measured from \
                 them"
                    .into(),
            )
        })?;
        // The shell node sits off the anchor (on the mid-surface, the solid
        // patch on a face beside it), so its translation is the patch's motion
        // carried to it, U_c + Θ × (R − c), as add_distributing carries it
        // (KOF-410). The plain weighted mean would let the patch turn under
        // the shell node without moving it, and the seam would pass a moment
        // no load applied (KOF-396). Only the rotation is relaxed: a rigid
        // motion of the patch still moves the shell node rigidly.
        let lever = skew(sub(origin, anchor));
        let mut rows = <[Vec<(usize, f64)>; DOFS_PER_NODE]>::default();
        for ((&node, offset), &weight) in coupling.nodes.iter().zip(&offsets).zip(&weights) {
            // Θ = H⁻¹ · Σ wᵢ [rᵢ]× uᵢ.
            let mut inner = skew(*offset);
            for line in &mut inner {
                for value in line.iter_mut() {
                    *value *= weight;
                }
            }
            let spin = multiply(&inverse, &inner);
            // U_R = Σ (wᵢ/W) uᵢ − [R − c]× Θ.
            let carried = multiply(&lever, &spin);
            for (component, row) in rows.iter_mut().take(3).enumerate() {
                for (target, &coefficient) in carried[component].iter().enumerate() {
                    let identity = if target == component {
                        weight / total
                    } else {
                        0.0
                    };
                    let value = identity - coefficient;
                    if target == component || value != 0.0 {
                        row.push((DOFS_PER_NODE * node + target, value));
                    }
                }
            }
            // Θ_R = ψ · Θ.
            for (axis, row) in rows.iter_mut().skip(3).enumerate() {
                for (component, &coefficient) in spin[axis].iter().enumerate() {
                    row.push((DOFS_PER_NODE * node + component, relaxation * coefficient));
                }
            }
        }
        for (component, row) in rows.into_iter().enumerate() {
            self.add_row(coupling.reference, component, row)?;
        }
        Ok(())
    }

    /// The shell footprint (see [`CouplingKind::ShellFootprint`]), as
    /// `coupling_constraints.cpp` builds it.
    fn add_shell_footprint(
        &mut self,
        points: &[[f64; 3]],
        coupling: &Coupling,
        has_rotation: &[bool],
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        if coupling.nodes.len() != 2 || coupling.weights.len() != 2 {
            return Err(fail(format!(
                "a shell footprint needs two shell edge nodes and two weights, got {} and {}",
                coupling.nodes.len(),
                coupling.weights.len()
            )));
        }
        let mut anchor = [0.0; 3];
        let mut total = 0.0;
        for (&node, &weight) in coupling.nodes.iter().zip(&coupling.weights) {
            if !has_rotation[node] {
                return Err(fail(format!(
                    "edge node {node} is not a shell node, so it has no rotation for the \
                     section to follow"
                )));
            }
            if !(weight.is_finite() && (0.0..=1.0).contains(&weight)) {
                return Err(fail(format!(
                    "footprint weights must lie in [0, 1], got {weight}"
                )));
            }
            total += weight;
            for (axis, value) in anchor.iter_mut().enumerate() {
                *value += weight * points[node][axis];
            }
        }
        if (total - 1.0).abs() > 1e-10 {
            return Err(fail(format!(
                "footprint weights must sum to one, got {total}"
            )));
        }
        // u_S = Σ Nᵢ (uᵢ + θᵢ × r) = Σ Nᵢ (uᵢ − [r]× θᵢ): partition of unity
        // and interpolation of the anchor reproduce rigid motion, and the
        // transpose transfers the same resultant and moment.
        let rotation = skew(sub(points[coupling.reference], anchor));
        for (component, rotation_row) in rotation.iter().enumerate() {
            let mut row = Vec::with_capacity(8);
            for (&node, &weight) in coupling.nodes.iter().zip(&coupling.weights) {
                row.push((DOFS_PER_NODE * node + component, weight));
                for (axis, &entry) in rotation_row.iter().enumerate() {
                    row.push((DOFS_PER_NODE * node + 3 + axis, -weight * entry));
                }
            }
            self.add_row(coupling.reference, component, row)?;
        }
        Ok(())
    }

    /// The tie (see [`CouplingKind::Tie`]): one row per tied translation.
    fn add_tie(
        &mut self,
        points: &[[f64; 3]],
        coupling: &Coupling,
        dof_mask: u8,
        fail: &impl Fn(String) -> FemError,
    ) -> Result<(), FemError> {
        if coupling.nodes.is_empty() {
            return Err(fail("a tie needs at least one master node".into()));
        }
        if coupling.weights.len() != coupling.nodes.len() {
            return Err(fail(format!(
                "{} tie weights for {} master nodes",
                coupling.weights.len(),
                coupling.nodes.len()
            )));
        }
        if let Some(&weight) = coupling.weights.iter().find(|weight| !weight.is_finite()) {
            return Err(fail(format!("tie weights must be finite, got {weight}")));
        }
        let carried = tie_rotation(points, coupling, fail)?;
        for component in 0..3 {
            if dof_mask & (1 << component) == 0 {
                continue;
            }
            let mut row = Vec::with_capacity(3 * coupling.nodes.len());
            for (index, (&node, &weight)) in
                coupling.nodes.iter().zip(&coupling.weights).enumerate()
            {
                for target in 0..3 {
                    let identity = if target == component { weight } else { 0.0 };
                    let turn = carried
                        .as_ref()
                        .map_or(0.0, |blocks| blocks[index][component][target]);
                    let value = identity - turn;
                    if value != 0.0 {
                        row.push((DOFS_PER_NODE * node + target, value));
                    }
                }
            }
            self.add_row(coupling.reference, component, row)?;
        }
        Ok(())
    }

    fn add_row(
        &mut self,
        node: usize,
        component: usize,
        row: Vec<(usize, f64)>,
    ) -> Result<(), FemError> {
        let dof = DOFS_PER_NODE * node + component;
        if self.row_of[dof] != NO_ROW {
            return Err(FemError::CouplingDofConflict { node, component });
        }
        self.row_of[dof] = index_as_u32(self.rows.len());
        self.rows.push(row);
        self.dof_of_row.push(dof);
        Ok(())
    }

    /// Make the translations of `node` follow the mean of the two `ends`
    /// wherever both ends follow a coupling and `node` does not already:
    /// the linear interpolation along an edge whose mid-edge node lies at
    /// its middle. A component in which either end is independent stays
    /// independent. Returns how many components were tied.
    ///
    /// # Errors
    /// [`FemError::CouplingInput`] for a node or end out of range.
    pub fn follow_edge_ends(&mut self, node: usize, ends: [usize; 2]) -> Result<usize, FemError> {
        let node_count = self.row_of.len() / DOFS_PER_NODE;
        if let Some(&outside) = [node, ends[0], ends[1]]
            .iter()
            .find(|&&index| index >= node_count)
        {
            return Err(FemError::CouplingInput {
                reason: format!(
                    "edge node {node} between {} and {}: node {outside} is out of range \
                     (the model has {node_count} nodes)",
                    ends[0], ends[1]
                ),
            });
        }
        let mut tied = 0;
        for component in 0..3 {
            let dof = |index: usize| DOFS_PER_NODE * index + component;
            if self.is_dependent(dof(node))
                || !self.is_dependent(dof(ends[0]))
                || !self.is_dependent(dof(ends[1]))
            {
                continue;
            }
            self.add_row(
                node,
                component,
                vec![(dof(ends[0]), 0.5), (dof(ends[1]), 0.5)],
            )?;
            tied += 1;
        }
        Ok(tied)
    }

    /// Substitute dependent DOFs out of each other's rows until every row
    /// references independent DOFs only. Couplings compose — a reference
    /// point can idealise a surface and at the same time be tied to a second
    /// point — and the one-pass reduction needs each row in independent DOFs.
    ///
    /// # Errors
    /// [`FemError::CouplingCycle`] when constraints depend on each other in a
    /// loop, which has no elimination order.
    pub fn resolve_chains(&mut self) -> Result<(), FemError> {
        #[derive(Clone, Copy, PartialEq)]
        enum State {
            Unvisited,
            InProgress,
            Resolved,
        }
        let mut state = vec![State::Unvisited; self.rows.len()];
        let mut stack: Vec<usize> = Vec::new();
        for start in 0..self.rows.len() {
            if state[start] == State::Resolved {
                continue;
            }
            stack.push(start);
            while let Some(&row) = stack.last() {
                match state[row] {
                    State::Resolved => {
                        stack.pop();
                    }
                    State::InProgress => {
                        // Every dependent DOF this row references is resolved
                        // by now, so one substitution leaves independent DOFs.
                        let mut flat: BTreeMap<usize, f64> = BTreeMap::new();
                        for &(dof, coefficient) in &self.rows[row] {
                            match self.row_of[dof] {
                                NO_ROW => *flat.entry(dof).or_default() += coefficient,
                                other => {
                                    for &(inner, factor) in &self.rows[other as usize] {
                                        *flat.entry(inner).or_default() += coefficient * factor;
                                    }
                                }
                            }
                        }
                        self.rows[row] = flat.into_iter().collect();
                        state[row] = State::Resolved;
                        stack.pop();
                    }
                    State::Unvisited => {
                        state[row] = State::InProgress;
                        let own = self.dof_of_row[row];
                        for &(dof, _) in &self.rows[row] {
                            let other = self.row_of[dof];
                            if other == NO_ROW {
                                continue;
                            }
                            match state[other as usize] {
                                State::InProgress => {
                                    return Err(FemError::CouplingCycle {
                                        first: own / DOFS_PER_NODE,
                                        second: dof / DOFS_PER_NODE,
                                    })
                                }
                                State::Unvisited => stack.push(other as usize),
                                State::Resolved => {}
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// DOFs in the numbering (6 per node).
    #[must_use]
    pub fn dof_count(&self) -> usize {
        self.row_of.len()
    }

    /// The combination `dof` equals, or `None` for an independent DOF.
    #[must_use]
    pub fn row(&self, dof: usize) -> Option<&[(usize, f64)]> {
        match self.row_of[dof] {
            NO_ROW => None,
            row => Some(&self.rows[row as usize]),
        }
    }

    #[must_use]
    pub fn is_dependent(&self, dof: usize) -> bool {
        self.row_of[dof] != NO_ROW
    }
}

/// The weights of a patch coupling (distributing or relaxed MPC): one per
/// coupled node, finite and non-negative, not all zero; equal when absent.
fn patch_weights(
    coupling: &Coupling,
    what: &str,
    fail: &impl Fn(String) -> FemError,
) -> Result<Vec<f64>, FemError> {
    let count = coupling.nodes.len();
    if count < 3 {
        return Err(fail(format!(
            "a {what} coupling needs at least 3 coupled nodes, got {count}"
        )));
    }
    let weights = if coupling.weights.is_empty() {
        vec![1.0; count]
    } else if coupling.weights.len() == count {
        coupling.weights.clone()
    } else {
        return Err(fail(format!(
            "{} weights for {count} coupled nodes",
            coupling.weights.len()
        )));
    };
    if let Some(&weight) = weights
        .iter()
        .find(|&&weight| !(weight.is_finite() && weight >= 0.0))
    {
        return Err(fail(format!(
            "weights must be finite and non-negative, got {weight}"
        )));
    }
    if weights.iter().sum::<f64>() <= 0.0 {
        return Err(fail("the weights sum to zero".into()));
    }
    Ok(weights)
}

/// How far the tied node may sit off its interpolated point, relative to the
/// patch's extent, and still count as on it: rounding, not a gap.
const TIE_GAP_TOLERANCE: f64 = 1e-9;

/// The tie's rotation term, `Θ × g = −[g]× Θ` with Θ = H⁻¹ Σ [dᵢ]× uᵢ the
/// least-squares rotation of the coupled nodes about their centroid, as one
/// 3×3 block per coupled node (`−[g]× H⁻¹ [dᵢ]×`). `None` when the node sits
/// on its interpolated point, where the tie is the plain interpolation.
///
/// # Errors
/// A tie across a gap whose coupled nodes cannot measure the rotation that
/// moves the node: all at one point, or on one line the gap is not along.
fn tie_rotation(
    points: &[[f64; 3]],
    coupling: &Coupling,
    fail: &impl Fn(String) -> FemError,
) -> Result<Option<Vec<[[f64; 3]; 3]>>, FemError> {
    let mut followed = [0.0; 3];
    for (&node, &weight) in coupling.nodes.iter().zip(&coupling.weights) {
        for (axis, value) in followed.iter_mut().enumerate() {
            *value += weight * points[node][axis];
        }
    }
    let gap = sub(points[coupling.reference], followed);
    let count = count_as_f64(coupling.nodes.len());
    let mut centroid = [0.0; 3];
    for &node in &coupling.nodes {
        for (axis, value) in centroid.iter_mut().enumerate() {
            *value += points[node][axis] / count;
        }
    }
    let offsets: Vec<[f64; 3]> = coupling
        .nodes
        .iter()
        .map(|&node| sub(points[node], centroid))
        .collect();
    let extent = offsets
        .iter()
        .map(|offset| norm(*offset))
        .fold(0.0, f64::max);
    if norm(gap) <= TIE_GAP_TOLERANCE * extent {
        return Ok(None);
    }
    let equal = vec![1.0; offsets.len()];
    let inverse = if let Some(inverse) = invert(&inertia(&offsets, &equal)) {
        inverse
    } else {
        // On one line the spin about the line is not measured; it moves the
        // node only if the gap is not along the line.
        let (direction, inverse) = line_pseudo_inverse(&offsets, &equal).ok_or_else(|| {
            fail(format!(
                "tied node {} is {:.4e} off the master surface, but its master nodes sit at \
                 one point, so the surface's rotation cannot be carried across the gap",
                coupling.reference,
                norm(gap)
            ))
        })?;
        let along = dot(gap, direction);
        let off = norm(sub(gap, direction.map(|value| value * along)));
        if off > LINE_TOLERANCE * extent {
            return Err(fail(format!(
                "tied node {} is {:.4e} off the master surface, but its master nodes lie \
                 on one line, so the surface's rotation cannot be carried across the gap",
                coupling.reference,
                norm(gap)
            )));
        }
        inverse
    };
    let lever = skew(gap);
    Ok(Some(
        offsets
            .iter()
            .map(|offset| multiply(&lever, &multiply(&inverse, &skew(*offset))))
            .collect(),
    ))
}

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [lhs[0] - rhs[0], lhs[1] - rhs[1], lhs[2] - rhs[2]]
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

fn norm(vector: [f64; 3]) -> f64 {
    dot(vector, vector).sqrt()
}

/// [a]×, so that [a]×·b = a × b.
fn skew(vector: [f64; 3]) -> [[f64; 3]; 3] {
    [
        [0.0, -vector[2], vector[1]],
        [vector[2], 0.0, -vector[0]],
        [-vector[1], vector[0], 0.0],
    ]
}

fn multiply(lhs: &[[f64; 3]; 3], rhs: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let mut out = [[0.0; 3]; 3];
    for row in 0..3 {
        for column in 0..3 {
            out[row][column] = (0..3)
                .map(|inner| lhs[row][inner] * rhs[inner][column])
                .sum();
        }
    }
    out
}

/// Whether a distributing coupling over equally weighted nodes at `points`
/// can measure all three rotations: their inertia about their centroid is
/// regular by the criterion the coupling itself applies (see `invert`).
/// Nodes on one line cannot measure the spin about that line, so a reference
/// node off the line would lose a force's moment about it; a partner search
/// checks its patch here before it proposes the coupling.
#[must_use]
pub fn patch_spans_a_surface(points: &[[f64; 3]]) -> bool {
    if points.is_empty() {
        return false;
    }
    let count = count_as_f64(points.len());
    let mut centroid = [0.0; 3];
    for point in points {
        for (axis, value) in centroid.iter_mut().enumerate() {
            *value += point[axis] / count;
        }
    }
    let offsets: Vec<[f64; 3]> = points.iter().map(|&point| sub(point, centroid)).collect();
    invert(&inertia(&offsets, &vec![1.0; points.len()])).is_some()
}

/// The weighted inertia of a patch about its centroid, from the nodes'
/// offsets `dᵢ` from it: H = Σ wᵢ (|dᵢ|² I − dᵢ dᵢᵀ).
fn inertia(offsets: &[[f64; 3]], weights: &[f64]) -> [[f64; 3]; 3] {
    let mut out = [[0.0; 3]; 3];
    for (offset, &weight) in offsets.iter().zip(weights) {
        let squared = dot(*offset, *offset);
        for (row, line) in out.iter_mut().enumerate() {
            for (column, value) in line.iter_mut().enumerate() {
                let identity = if row == column { squared } else { 0.0 };
                *value += weight * (identity - offset[row] * offset[column]);
            }
        }
    }
    out
}

/// How far off a line patch's line, relative to the patch's extent, a
/// reference node still counts as on it: rounding, not geometry.
const LINE_TOLERANCE: f64 = 1e-9;

/// The direction of a patch on one line and the pseudo-inverse of its
/// weighted inertia about its centroid: with the scatter
/// `C = Σ wᵢ dᵢ dᵢᵀ = s·a aᵀ` along the unit direction a, the inertia is
/// `s (I − a aᵀ)` and its pseudo-inverse `(I − a aᵀ) / s`. `None` when the
/// patch has no extent (s = 0).
fn line_pseudo_inverse(offsets: &[[f64; 3]], weights: &[f64]) -> Option<([f64; 3], [[f64; 3]; 3])> {
    let mut scatter = [[0.0; 3]; 3];
    for (offset, &weight) in offsets.iter().zip(weights) {
        for row in 0..3 {
            for column in 0..3 {
                scatter[row][column] += weight * offset[row] * offset[column];
            }
        }
    }
    let spread = scatter[0][0] + scatter[1][1] + scatter[2][2];
    if !(spread.is_finite() && spread > 0.0) {
        return None;
    }
    // The row of the largest diagonal entry is s·a_k·a: the direction, up to sign.
    let largest = (0..3).max_by(|&lhs, &rhs| scatter[lhs][lhs].total_cmp(&scatter[rhs][rhs]))?;
    let length = norm(scatter[largest]);
    let direction = scatter[largest].map(|value| value / length);
    let mut out = [[0.0; 3]; 3];
    for (row, line) in out.iter_mut().enumerate() {
        for (column, value) in line.iter_mut().enumerate() {
            let identity = if row == column { 1.0 } else { 0.0 };
            *value = (identity - direction[row] * direction[column]) / spread;
        }
    }
    Some((direction, out))
}

/// Inverse of a symmetric positive semi-definite 3×3 matrix, or `None` when
/// it is singular relative to its own size (a patch of collinear points).
fn invert(matrix: &[[f64; 3]; 3]) -> Option<[[f64; 3]; 3]> {
    let cofactor = |row: usize, column: usize| -> f64 {
        let (r0, r1) = ((row + 1) % 3, (row + 2) % 3);
        let (c0, c1) = ((column + 1) % 3, (column + 2) % 3);
        matrix[r0][c0] * matrix[r1][c1] - matrix[r0][c1] * matrix[r1][c0]
    };
    let determinant: f64 = (0..3)
        .map(|column| matrix[0][column] * cofactor(0, column))
        .sum();
    let trace = matrix[0][0] + matrix[1][1] + matrix[2][2];
    // A collinear patch has one zero principal inertia: det ≈ 0 against
    // (trace/3)³, the determinant of an isotropic patch of the same size.
    if !(determinant.is_finite() && determinant > 1e-12 * (trace / 3.0).powi(3)) {
        return None;
    }
    let mut out = [[0.0; 3]; 3];
    for (row, line) in out.iter_mut().enumerate() {
        for (column, value) in line.iter_mut().enumerate() {
            // The inverse is the transposed cofactor matrix over the determinant.
            *value = cofactor(column, row) / determinant;
        }
    }
    Some(out)
}
