// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use thiserror::Error;

/// Every way the shell idealisation refuses its input or its result. The
/// user-facing variants keep the wording of the TypeScript pipeline they
/// replace, so the app shows the same sentence whichever side produced it.
#[derive(Debug, Error, PartialEq)]
pub enum ShellizeError {
    #[error("{what} has {len} values, which is not a multiple of {stride}")]
    ArrayLength {
        what: &'static str,
        len: usize,
        stride: usize,
    },
    #[error("{what} has {len} entries, but {expected} were expected")]
    ArrayCount {
        what: &'static str,
        len: usize,
        expected: usize,
    },
    #[error("{what} references vertex {vertex}, but the mesh has {count} vertices")]
    VertexOutOfRange {
        what: &'static str,
        vertex: usize,
        count: usize,
    },
    #[error("a non-finite value ({value}) was given for {what}")]
    NonFinite { what: &'static str, value: f64 },
    #[error("{what} must be positive and finite, got {value}")]
    NotPositive { what: &'static str, value: f64 },
    #[error("mid-surface offset asked for unknown wall face {face}")]
    UnknownWallFace { face: i32 },
    #[error(
        "Body {body} is marked \"Shell\", but {lost} of its {total} elements ({percent:.1} % of \
         its volume) lie outside every thin wall the shell idealisation found — a small face, a \
         thick block, or a curved face whose thickness is not steady, that the shells would drop. \
         Split that part into a body of its own and keep it Solid, or set the body to Solid."
    )]
    UncoveredShellBody {
        body: i32,
        lost: usize,
        total: usize,
        percent: f64,
    },
    #[error(
        "Two thin walls of the Shell body meet at a T-junction that could not be welded into a \
         conforming shell mesh. Remesh with a different element size, or set the body to Solid."
    )]
    UnweldableJunction,
    #[error(
        "Body {body} is marked \"Shell\", but one of its thin walls stands on the inside of a \
         curved wall (CAD face {face}), and the shell idealisation cannot weld a junction into a \
         curved wall yet. Set the body to Solid."
    )]
    CurvedWallJunction { body: i32, face: i32 },
    #[error("Degenerate shell triangle at transition")]
    DegenerateShellTriangle,
    #[error(
        "A tie connection overlaps the shell/solid transition. Reverse its master and slave \
         surfaces or keep the body Solid."
    )]
    TieOverlapsTransition,
    #[error(
        "A shell/solid transition node is prescribed. Move the support away from the transition \
         or keep the body Solid."
    )]
    PrescribedTransitionNode,
    #[error("Shell body is too short to retain its solid joint sections. Keep this body Solid.")]
    ShellTooShort,
    #[error(
        "The retained solid joint could not be connected to the shell footprint. Keep this body \
         Solid."
    )]
    FootprintNotConnected,
    #[error(
        "the shell mid-surface has no {what} to map the Shell body's supports, loads and results \
         onto"
    )]
    EmptyMidSurface { what: &'static str },
    #[error("node {node} is kept as two solved nodes, {} and {}", solved[0], solved[1])]
    NodeKeptTwice { node: usize, solved: [usize; 2] },
    #[error("{what} {index} lies nearest mid-surface node {node}, which no shell facet uses")]
    NodeWithoutFacet {
        what: &'static str,
        index: usize,
        node: usize,
    },
    #[error(
        "The mesh is too coarse where curved walls meet (face {face}) to estimate the shell \
         normal there. Refine the mesh at that joint."
    )]
    CoarseCurvedJoint { face: i32 },
    #[error("body {body} cannot be kept separate from the shells: {reason}")]
    SeparateBody { body: i32, reason: &'static str },
    #[error("internal shell idealisation error: {reason}")]
    Internal { reason: &'static str },
    #[error("coupling set is malformed: {reason}")]
    MalformedCoupling { reason: &'static str },
}

impl From<kofem_fem::grid::CellSizeError> for ShellizeError {
    fn from(error: kofem_fem::grid::CellSizeError) -> Self {
        Self::NotPositive {
            what: error.what,
            value: error.value,
        }
    }
}
