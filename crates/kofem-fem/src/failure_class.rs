// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a [`FemError`] means for the user (KOF-490). The browser bindings send
//! the class next to the message, so the app says what to change and counts
//! the failure without reading the message.

use crate::FemError;

/// The `what` of the [`FemError::NonFinite`] the Newton solve raises for its
/// own internal force: a result, where every other `what` names an input.
pub const INTERNAL_FORCE: &str = "an internal force component";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureClass {
    InvalidInput,
    DegenerateElement,
    ResourceLimit,
    UnsupportedModel,
    /// A malformed payload from the app: a bug in KoFEM, not in the model.
    Internal,
    Numerical(NumericalReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NumericalReason {
    SingularMatrix,
    NotConverged,
    NewtonNotConverged,
    UnstableTangent,
    InvertedElement,
    /// Strained past what the element's material law describes.
    MaterialLimit,
    NonFiniteResult,
}

impl FailureClass {
    #[must_use]
    pub fn category(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid_input",
            Self::DegenerateElement => "degenerate_element",
            Self::ResourceLimit => "resource_limit",
            Self::UnsupportedModel => "unsupported_model",
            Self::Internal => "internal",
            Self::Numerical(_) => "numerical",
        }
    }

    #[must_use]
    pub fn reason(self) -> Option<&'static str> {
        match self {
            Self::Numerical(reason) => Some(match reason {
                NumericalReason::SingularMatrix => "singular_matrix",
                NumericalReason::NotConverged => "not_converged",
                NumericalReason::NewtonNotConverged => "newton_not_converged",
                NumericalReason::UnstableTangent => "unstable_tangent",
                NumericalReason::InvertedElement => "inverted_element",
                NumericalReason::MaterialLimit => "material_limit",
                NumericalReason::NonFiniteResult => "non_finite_result",
            }),
            _ => None,
        }
    }
}

impl FemError {
    #[must_use]
    #[allow(
        clippy::too_many_lines,
        reason = "one arm per error variant, with no wildcard, so that a new variant cannot go \
                  unclassified"
    )]
    pub fn class(&self) -> FailureClass {
        use FailureClass::{
            DegenerateElement, Internal, InvalidInput, Numerical, ResourceLimit, UnsupportedModel,
        };
        use NumericalReason::{
            InvertedElement, MaterialLimit, NewtonNotConverged, NonFiniteResult, NotConverged,
            SingularMatrix, UnstableTangent,
        };
        match self {
            Self::NotPositiveDefinite { .. }
            | Self::GmresSingular { .. }
            | Self::CoarseNotPositiveDefinite { .. }
            | Self::AxisymmetricNotPositive { .. } => Numerical(SingularMatrix),
            Self::NotConverged { .. }
            | Self::GmresNotConverged { .. }
            | Self::EigenvaluesNotConverged { .. }
            | Self::TangentSolve { .. }
            | Self::AxisymmetricNotConverging { .. } => Numerical(NotConverged),
            Self::NewtonNotConverged { .. } | Self::LineSearchCollapsed { .. } => {
                Numerical(NewtonNotConverged)
            }
            Self::TangentNotPositiveDefinite { .. } => Numerical(UnstableTangent),
            Self::InvertedElement { .. } => Numerical(InvertedElement),
            Self::StretchBeyondLaw { .. } => Numerical(MaterialLimit),
            Self::NonFiniteStress { .. } => Numerical(NonFiniteResult),
            Self::NonFinite { what, .. } if *what == INTERNAL_FORCE => Numerical(NonFiniteResult),
            Self::DegenerateTet { .. }
            | Self::DegenerateHex { .. }
            | Self::DegenerateTriangle { .. } => DegenerateElement,
            Self::TooManyNodes { .. } | Self::PlyCount { .. } => ResourceLimit,
            Self::LaminateStress { .. } | Self::ContactPenetration { .. } => UnsupportedModel,
            Self::YoungsModulus { .. }
            | Self::PoissonRatio { .. }
            | Self::EmptyMesh
            | Self::ConflictingConstraint { .. }
            | Self::ConstraintOnUnusedVertex { .. }
            | Self::LoadOnUnusedVertex { .. }
            | Self::NonFinite { .. }
            | Self::InvalidSettings { .. }
            | Self::SurfaceLoadUnmatched { .. }
            | Self::SurfaceLoadArea { .. }
            | Self::MomentLoad { .. }
            | Self::ShellEdgeLoad { .. }
            | Self::Coupling { .. }
            | Self::CouplingInput { .. }
            | Self::Tie { .. }
            | Self::CouplingDofConflict { .. }
            | Self::CouplingCycle { .. }
            | Self::ConstraintOnCoupledDof { .. }
            | Self::RotationWithoutDof { .. }
            | Self::LoadWithoutStiffness { .. }
            | Self::EmptyShellMesh
            | Self::Thickness { .. }
            | Self::Section(_)
            | Self::Contact { .. }
            | Self::ContactPair { .. }
            | Self::Plane { .. }
            | Self::CrossSection { .. }
            | Self::Beam { .. }
            | Self::ContactUnheld { .. }
            | Self::ContactTravel { .. }
            | Self::ContactLanding { .. }
            | Self::ContactStabilised { .. }
            | Self::PartialHexTetInterface { .. }
            | Self::AxisymmetricNonPositive { .. }
            | Self::AxisymmetricMeridianOffAxis { .. }
            | Self::AxisymmetricArcRadii { .. }
            | Self::AxisymmetricSegment { .. } => InvalidInput,
            Self::VertexArrayLength { .. }
            | Self::TetArrayLength { .. }
            | Self::VertexOutOfRange { .. }
            | Self::MaterialIdCount { .. }
            | Self::MaterialOutOfRange { .. }
            | Self::HexArrayLength { .. }
            | Self::HexVertexOutOfRange { .. }
            | Self::HexMaterialOutOfRange { .. }
            | Self::ConnectivityLength { .. }
            | Self::ReactionInput { .. }
            | Self::ReportField { .. }
            | Self::BoundarySummary { .. }
            | Self::RoundFaceInput { .. }
            | Self::WallBendingInput { .. }
            | Self::PlateBehindInput { .. }
            | Self::ExtrusionInput { .. }
            | Self::ReducedSystem
            | Self::MatrixEntry { .. }
            | Self::DofOutOfRange { .. }
            | Self::ConstraintValueCount { .. }
            | Self::ForceLength { .. }
            | Self::DisplacementLength { .. }
            | Self::StressTensorLength { .. }
            | Self::AmgInput { .. }
            | Self::SectionInput { .. }
            | Self::StatisticsInput { .. }
            | Self::MeshStatisticsInput { .. }
            | Self::MeshEstimateInput { .. }
            | Self::SafetyFactorInput { .. }
            | Self::RigidBodyInput { .. }
            | Self::TriangleArrayLength { .. }
            | Self::SolidsWith2dTriangles { .. }
            | Self::TriangleVertexOutOfRange { .. }
            | Self::ThicknessCount { .. }
            | Self::ShellMaterialIdCount { .. }
            | Self::ShellMaterialOutOfRange { .. }
            | Self::ShellSectionIdCount { .. }
            | Self::ShellSectionOutOfRange { .. }
            | Self::ReferenceDirectionCount { .. }
            | Self::ExpansionCoefficientCount { .. }
            | Self::TemperatureCount { .. }
            | Self::DensityCount { .. }
            | Self::ElementOutOfRange { .. }
            | Self::TopologyInput { .. }
            | Self::Convergence { .. }
            | Self::NotAsymptotic { .. }
            | Self::NewtonUnfinished { .. }
            | Self::NonlinearInput { .. }
            | Self::MaterialLawCount { .. } => Internal,
        }
    }
}
