// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The CSR coupling set handed to the coupled solve, and the operations on it
//! that do not depend on how its couplings were found.

/// How a coupling joins its reference node to its partners (the engine's
/// `mpc` code per reference).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum CouplingKind {
    /// Distributing RBE3, for a gapped interface.
    Distributing = 0,
    /// Relaxed shell-to-solid MPC (rigid translation tie + relaxed rotation),
    /// for a continuous-material seam.
    RelaxedMpc = 1,
    /// Kinematic RBE2: the partners follow the reference rigidly.
    Kinematic = 2,
    /// Physical footprint: a solid node follows an interpolated shell edge.
    Footprint = 3,
}

impl CouplingKind {
    #[must_use]
    pub fn code(self) -> i32 {
        self as i32
    }
}

/// All six DOFs of a coupling — the engine's `kAllDofs`.
pub const ALL_DOF_MASK: u32 = 0x3f;

/// CSR coupling set: reference `reference[k]` ties to partners
/// `partner[offsets[k]..offsets[k + 1]]` with interpolation `weights` (one per
/// partner), coupling kind `kind[k]` and tied-DOF bit mask `dof_mask[k]`.
#[derive(Debug, Clone, PartialEq)]
pub struct CouplingSet {
    pub reference: Vec<usize>,
    pub offsets: Vec<usize>,
    pub partner: Vec<usize>,
    pub kind: Vec<CouplingKind>,
    pub weights: Vec<f64>,
    pub dof_mask: Vec<u32>,
}

impl Default for CouplingSet {
    fn default() -> Self {
        Self {
            reference: Vec::new(),
            offsets: vec![0],
            partner: Vec::new(),
            kind: Vec::new(),
            weights: Vec::new(),
            dof_mask: Vec::new(),
        }
    }
}

impl CouplingSet {
    #[must_use]
    pub fn len(&self) -> usize {
        self.reference.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.reference.is_empty()
    }

    /// Append one coupling over all six DOFs.
    pub fn push(
        &mut self,
        reference: usize,
        partners: &[usize],
        weights: &[f64],
        kind: CouplingKind,
    ) {
        self.reference.push(reference);
        self.partner.extend_from_slice(partners);
        self.weights.extend_from_slice(weights);
        self.offsets.push(self.partner.len());
        self.kind.push(kind);
        self.dof_mask.push(ALL_DOF_MASK);
    }

    /// Append one coupling with unit weights over all six DOFs.
    pub fn push_unweighted(&mut self, reference: usize, partners: &[usize], kind: CouplingKind) {
        self.push(reference, partners, &vec![1.0; partners.len()], kind);
    }

    /// The same couplings with every kind set to `kind`.
    #[must_use]
    pub fn with_kind(mut self, kind: CouplingKind) -> Self {
        self.kind.fill(kind);
        self
    }

    /// Partners of coupling `k`.
    #[must_use]
    pub fn partners(&self, k: usize) -> &[usize] {
        &self.partner[self.offsets[k]..self.offsets[k + 1]]
    }

    /// Concatenate `other` after `self`, keeping each set's kinds, masks and
    /// weights.
    #[must_use]
    pub fn concat(mut self, other: &CouplingSet) -> Self {
        let base = self.partner.len();
        self.reference.extend_from_slice(&other.reference);
        self.partner.extend_from_slice(&other.partner);
        self.offsets
            .extend(other.offsets.iter().skip(1).map(|offset| base + offset));
        self.kind.extend_from_slice(&other.kind);
        self.weights.extend_from_slice(&other.weights);
        self.dof_mask.extend_from_slice(&other.dof_mask);
        self
    }
}
