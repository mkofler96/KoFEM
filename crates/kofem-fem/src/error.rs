// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use thiserror::Error;

/// Every way the finite-element pipeline refuses its input. Each variant names
/// the offending item so the message can reach the user unchanged.
#[derive(Debug, Error, PartialEq)]
pub enum FemError {
    #[error("vertex array has {len} values, which is not a multiple of 3")]
    VertexArrayLength { len: usize },
    #[error("tetrahedron array has {len} indices, which is not a multiple of 4")]
    TetArrayLength { len: usize },
    #[error("tetrahedron {tet} references vertex {vertex}, but the mesh has {count} vertices")]
    VertexOutOfRange {
        tet: usize,
        vertex: u32,
        count: usize,
    },
    #[error("tetrahedron {tet} has zero volume (its four vertices are coplanar)")]
    DegenerateTet { tet: usize },
    #[error("{count} material ids given for {elements} elements (tetrahedra, then hexahedra)")]
    MaterialIdCount { count: usize, elements: usize },
    #[error("tetrahedron {tet} uses material {material}, but only {count} materials are defined")]
    MaterialOutOfRange {
        tet: usize,
        material: u32,
        count: usize,
    },
    #[error("hexahedron array has {len} indices, which is not a multiple of 8")]
    HexArrayLength { len: usize },
    #[error("hexahedron {hex} references vertex {vertex}, but the mesh has {count} vertices")]
    HexVertexOutOfRange {
        hex: usize,
        vertex: u32,
        count: usize,
    },
    #[error(
        "hexahedron {hex} is flat or folded: its volume vanishes or turns inside out within the \
         element, so it has no stiffness to integrate"
    )]
    DegenerateHex { hex: usize },
    #[error("hexahedron {hex} uses material {material}, but only {count} materials are defined")]
    HexMaterialOutOfRange {
        hex: usize,
        material: u32,
        count: usize,
    },
    #[error("material {index}: Young's modulus must be positive and finite, got {value}")]
    YoungsModulus { index: usize, value: f64 },
    #[error("material {index}: Poisson's ratio must lie in (-1, 0.5), got {value}")]
    PoissonRatio { index: usize, value: f64 },
    #[error("the mesh has {count} nodes; at most {max} are supported")]
    TooManyNodes { count: usize, max: usize },
    #[error("the mesh has no elements")]
    EmptyMesh,
    #[error("{what} connectivity has {len} corner indices, which is not a multiple of {per}")]
    ConnectivityLength {
        what: &'static str,
        len: usize,
        per: usize,
    },
    #[error("support reactions: {reason}")]
    ReactionInput { reason: String },
    #[error("report: {reason}")]
    ReportField { reason: String },
    #[error("support or load summary: {reason}")]
    BoundarySummary { reason: String },
    #[error("cannot match the round CAD faces: {reason}")]
    RoundFaceInput { reason: String },
    #[error("wall bending estimate: {reason}")]
    WallBendingInput { reason: String },
    #[error("plate behind a beam joint: {reason}")]
    PlateBehindInput { reason: String },
    #[error("planar extrusion: {reason}")]
    ExtrusionInput { reason: String },
    #[error(
        "a coupled, tied or mixed solve works on a reduction of the stiffness matrix, \
         so it has no assembled matrix to give back"
    )]
    ReducedSystem,
    #[error("constrained degree of freedom {dof} is out of range (the model has {count})")]
    DofOutOfRange { dof: u32, count: usize },
    #[error("degree of freedom {dof} is constrained twice, to {first} and {second}")]
    ConflictingConstraint { dof: u32, first: f64, second: f64 },
    #[error("vertex {vertex} is constrained, but no element uses it")]
    ConstraintOnUnusedVertex { vertex: usize },
    #[error("vertex {vertex} carries a load, but no element uses it — the load would be lost")]
    LoadOnUnusedVertex { vertex: usize },
    #[error("{values} constraint values given for {dofs} constrained degrees of freedom")]
    ConstraintValueCount { dofs: usize, values: usize },
    #[error("force vector has {len} entries, but the model has {count} degrees of freedom")]
    ForceLength { len: usize, count: usize },
    #[error("a non-finite value ({value}) was given for {what}")]
    NonFinite { what: &'static str, value: f64 },
    #[error(
        "the stiffness matrix is not positive definite (CG breakdown at iteration {iteration}) — \
         the model is probably not fully constrained"
    )]
    NotPositiveDefinite { iteration: usize },
    #[error(
        "CG did not converge: relative residual {relative_residual:e} after {iterations} \
         iterations (target {target:e})"
    )]
    NotConverged {
        iterations: usize,
        relative_residual: f64,
        target: f64,
    },
    #[error("solver settings are invalid: {reason}")]
    InvalidSettings { reason: &'static str },
    #[error(
        "GMRES did not converge: relative residual {relative_residual:e} after {iterations} \
         iterations (target {target:e})"
    )]
    GmresNotConverged {
        iterations: usize,
        relative_residual: f64,
        target: f64,
    },
    #[error(
        "GMRES broke down after {iterations} iterations: the system is singular — the model is \
         probably not fully held"
    )]
    GmresSingular { iterations: usize },
    #[error("the eigenvalues of a {size} × {size} matrix did not converge in {steps} QR steps")]
    EigenvaluesNotConverged { size: usize, steps: usize },
    #[error("matrix entry ({row}, {column}) lies outside the {count} × {count} matrix")]
    MatrixEntry {
        row: usize,
        column: usize,
        count: usize,
    },
    #[error(
        "surface load {load}: {unmatched} of the {selected} selected face(s) are not on the \
         mesh boundary, so they would carry no load and the rest would carry it all — a \
         stale face selection after a remesh?"
    )]
    SurfaceLoadUnmatched {
        load: usize,
        unmatched: usize,
        selected: usize,
    },
    #[error(
        "surface load {load}: the selected faces have a total area of {area}, so a total \
         force cannot be spread over them"
    )]
    SurfaceLoadArea { load: usize, area: f64 },
    #[error("moment load: {reason}")]
    MomentLoad { reason: &'static str },
    #[error(
        "triangle {triangle}: the recovered stress is {value}, not a finite number — the \
         displacements it was recovered from are not finite or overflow"
    )]
    NonFiniteStress { triangle: usize, value: f64 },
    #[error("displacement vector has {len} entries, but the model has {count} degrees of freedom")]
    DisplacementLength { len: usize, count: usize },
    #[error("{len} stress values are not whole tensors of six")]
    StressTensorLength { len: usize },
    #[error("multigrid setup input is invalid: {reason}")]
    AmgInput { reason: &'static str },
    #[error(
        "the coarsest multigrid matrix ({unknowns} unknowns) is not positive definite — \
         the model is probably not fully constrained"
    )]
    CoarseNotPositiveDefinite { unknowns: usize },
    #[error("section cut: {reason}")]
    SectionInput { reason: String },
    #[error("field statistics: {reason}")]
    StatisticsInput { reason: String },
    #[error("mesh statistics: {reason}")]
    MeshStatisticsInput { reason: String },
    #[error("mesh estimate: {reason}")]
    MeshEstimateInput { reason: String },
    #[error("shell edge load: {reason}")]
    ShellEdgeLoad { reason: String },
    #[error("safety factor: {reason}")]
    SafetyFactorInput { reason: String },
    #[error("coupling {coupling}: {reason}")]
    Coupling { coupling: usize, reason: String },
    #[error("coupling input is invalid: {reason}")]
    CouplingInput { reason: String },
    #[error("tie constraints: {reason}")]
    Tie { reason: String },
    #[error("rigid-body check: {reason}")]
    RigidBodyInput { reason: String },
    #[error(
        "node {node} DOF {component} is eliminated by two couplings — a DOF can be eliminated \
         by only one constraint. Make one of them distributing, or pick surfaces that do not \
         overlap"
    )]
    CouplingDofConflict { node: usize, component: usize },
    #[error(
        "couplings form a cycle — node {first} and node {second} each depend on the other. \
         Break the loop: a chain of couplings must end at nodes that are free"
    )]
    CouplingCycle { first: usize, second: usize },
    #[error(
        "{what} DOF {component} of node {node} lies on a node that follows a coupling \
         (distributing, kinematic, or a shell-to-solid seam or footprint) — its motion is \
         governed by the coupling, so the condition cannot be honoured. Constrain the coupled \
         nodes or a kinematic reference point instead"
    )]
    ConstraintOnCoupledDof {
        node: usize,
        component: usize,
        what: &'static str,
    },
    #[error(
        "node {node} has no rotational degree of freedom, but a {what} acts on its DOF \
         {component} — only shell nodes and coupling reference points carry rotations"
    )]
    RotationWithoutDof {
        node: usize,
        component: usize,
        what: &'static str,
    },
    #[error(
        "node {node} DOF {component} carries a load, but no element or coupling stiffens it — \
         the load would be lost"
    )]
    LoadWithoutStiffness { node: usize, component: usize },
    #[error("triangle array has {len} indices, which is not a multiple of 3")]
    TriangleArrayLength { len: usize },
    #[error("a 2D model has no solid elements, got {solids} beside {triangles} 2D triangles")]
    SolidsWith2dTriangles { solids: usize, triangles: usize },
    #[error("the shell mesh has no triangles")]
    EmptyShellMesh,
    #[error("triangle {triangle} references vertex {vertex}, but the mesh has {count} vertices")]
    TriangleVertexOutOfRange {
        triangle: usize,
        vertex: u32,
        count: usize,
    },
    #[error("triangle {triangle} has zero area (its three vertices are collinear or coincide)")]
    DegenerateTriangle { triangle: usize },
    #[error("{count} shell thicknesses given for {triangles} triangles")]
    ThicknessCount { count: usize, triangles: usize },
    #[error("triangle {triangle}: shell thickness must be positive and finite, got {value}")]
    Thickness { triangle: usize, value: f64 },
    #[error("{count} material ids given for {triangles} triangles")]
    ShellMaterialIdCount { count: usize, triangles: usize },
    #[error(transparent)]
    Section(#[from] SectionError),
    #[error("{count} section ids given for {triangles} triangles")]
    ShellSectionIdCount { count: usize, triangles: usize },
    #[error("triangle {triangle} uses section {section}, but only {count} sections are defined")]
    ShellSectionOutOfRange {
        triangle: usize,
        section: u32,
        count: usize,
    },
    #[error(
        "{count} reference direction values given for {triangles} triangles; 3 per triangle \
         are needed"
    )]
    ReferenceDirectionCount { count: usize, triangles: usize },
    #[error(
        "triangle {triangle} carries a laminate: ply stresses are not available yet, and a \
         homogeneous stress would be wrong"
    )]
    LaminateStress { triangle: usize },
    #[error("the laminate facets hold {count} plies in all; ply results index them as u32")]
    PlyCount { count: usize },
    #[error(
        "triangle {triangle} uses material {material}, but only {count} materials are defined"
    )]
    ShellMaterialOutOfRange {
        triangle: usize,
        material: u32,
        count: usize,
    },
    #[error(
        "{count} thermal expansion coefficients given for {elements} elements (tetrahedra, \
         then hexahedra)"
    )]
    ExpansionCoefficientCount { count: usize, elements: usize },
    #[error(
        "{count} temperature changes given for {nodes} nodes (vertices, then the nodes a \
         quadratic mesh adds)"
    )]
    TemperatureCount { count: usize, nodes: usize },
    #[error("{count} densities given for {elements} elements (tetrahedra, then hexahedra)")]
    DensityCount { count: usize, elements: usize },
    #[error("element {element} is out of range (the mesh has {count})")]
    ElementOutOfRange { element: usize, count: usize },
    #[error("topology optimization: {reason}")]
    TopologyInput { reason: String },
    #[error("mesh convergence: {reason}")]
    Convergence { reason: String },
    /// Results the extrapolation to zero element size refuses because they
    /// are not in the asymptotic range; [`FemError::Convergence`] is bad input.
    #[error("mesh convergence: {reason}")]
    NotAsymptotic { reason: String },
    #[error(
        "Newton increment {increment} of {increments} did not converge: relative residual \
         {relative_residual:e} after {iterations} iterations (target {target:e})"
    )]
    NewtonNotConverged {
        increment: u32,
        increments: u32,
        iterations: usize,
        relative_residual: f64,
        target: f64,
    },
    #[error(
        "Newton increment {increment}, iteration {iteration}: no step along the correction \
         lowers the out-of-balance force, down to steps that differ by rounding alone"
    )]
    LineSearchCollapsed { increment: u32, iteration: usize },
    #[error(
        "Newton increment {increment}, iteration {iteration}: the tangent solve failed: {reason}"
    )]
    TangentSolve {
        increment: u32,
        iteration: usize,
        reason: String,
    },
    #[error(
        "Newton increment {increment} of {increments} (load factor {load_factor}): the tangent \
         stiffness is not positive definite — the model loses stability (it buckles or snaps \
         through) at or below this load, so a static solve cannot follow it further"
    )]
    TangentNotPositiveDefinite {
        increment: u32,
        increments: u32,
        load_factor: f64,
    },
    #[error(
        "element {element} is turned inside out (volume ratio J = {jacobian:e}): the \
         deformation is too large for one load increment, or for the element — try more load \
         increments"
    )]
    InvertedElement { element: usize, jacobian: f64 },
    #[error(
        "{laws} material laws were given for {materials} materials; expected one per material"
    )]
    MaterialLawCount { laws: usize, materials: usize },
    #[error(
        "element {element} is compressed to a principal stretch of {stretch:.4}, past the \
         least St. Venant–Kirchhoff (linear elastic under large deformation) describes, \
         1/√3 = {limit:.4}: further compression would meet less resistance — choose \
         Neo-Hookean for this material"
    )]
    StretchBeyondLaw {
        element: usize,
        stretch: f64,
        limit: f64,
    },
    #[error(
        "the Newton solve has not finished: it stands at increment {increment}, iteration \
         {iteration}"
    )]
    NewtonUnfinished { increment: u32, iteration: usize },
    #[error("nonlinear solve: {reason}")]
    NonlinearInput { reason: String },
    #[error("2D model: {reason}")]
    Plane { reason: String },
    #[error("beam cross-section: {reason}")]
    CrossSection { reason: String },
    #[error("beam model: {reason}")]
    Beam { reason: String },
    #[error("contact: {reason}")]
    Contact { reason: String },
    #[error("contact: {}: {reason}", contact_pairs(pairs))]
    ContactPair {
        /// The pairs it is about, as indices into the contact's pairs: the
        /// user's first, in the order given.
        pairs: Vec<usize>,
        /// Whether the solve added each pair (general contact found it, or
        /// a contact grew into it) rather than the user picking it.
        added: Vec<bool>,
        reason: String,
    },
    #[error(
        "general contact: after {rounds} round(s) of adding contact where the deformed surfaces \
         pass through each other, node {node} still passes {depth:e} through a surface — the \
         gap closes by more than small sliding follows; refine the mesh there, or pick the \
         contact"
    )]
    ContactPenetration {
        rounds: usize,
        node: usize,
        depth: f64,
    },
    #[error(
        "contact: the body with node {node} is held only by contact, and its load would {motion} \
         where no contact or support holds it — add a support"
    )]
    ContactUnheld {
        node: usize,
        motion: crate::contact::UnheldMotion,
    },
    #[error(
        "contact: a body held only by contact was carried towards what holds it {travels} times \
         in a row without coming to rest on it — add a support"
    )]
    ContactLanding {
        /// Travels taken in a row, one per contact condition.
        travels: usize,
    },
    #[error(
        "contact: the body with node {node} is held only by contact, and reaching it moves the \
         body {travel:.3}, more than its own size {size:.3}: a small-deformation solve does not \
         follow a move that large — close the gap in the model, or add a support"
    )]
    ContactTravel {
        node: usize,
        /// How far the solution moves the furthest node of the body
        /// rigidly.
        travel: f64,
        /// The body's bounding-box diagonal.
        size: f64,
    },
    #[error(
        "contact: the body with node {node} is held only by contact, which pushes it to {motion} \
         by {:.2} % of its load, more than the {:.1} % the solve may hold with its stabilising \
         springs — add a support",
        100.0 * share,
        100.0 * limit
    )]
    ContactStabilised {
        node: usize,
        share: f64,
        limit: f64,
        motion: crate::contact::UnheldMotion,
    },
    #[error(
        "hexahedron {hex} meets tetrahedra on {triangles} of the four triangles its face {face} \
         splits into along either diagonal: a hex face must meet tetrahedra on both halves of \
         one diagonal, or not at all"
    )]
    PartialHexTetInterface {
        hex: usize,
        face: usize,
        triangles: usize,
    },
    #[error("an axisymmetric shell's {what} must be positive, got {value}")]
    AxisymmetricNonPositive { what: &'static str, value: f64 },
    #[error(
        "an axisymmetric shell's meridian must end on the axis (r = 0), but it ends at r = {radius}"
    )]
    AxisymmetricMeridianOffAxis { radius: f64 },
    #[error(
        "meridian arc {segment} starts {start} and ends {end} from its centre: an arc's ends must \
         lie at one radius"
    )]
    AxisymmetricArcRadii {
        segment: usize,
        start: f64,
        end: f64,
    },
    #[error("meridian segment {segment} does not exist: the meridian has {count} segments")]
    AxisymmetricSegment { segment: usize, count: usize },
    #[error(
        "the axisymmetric shell's stiffness is not positive at degree of freedom {dof}: the \
         meridian is not supported"
    )]
    AxisymmetricNotPositive { dof: usize },
    #[error(
        "the hoop stress at the end of meridian segment {segment} does not converge as the \
         frustums halve ({values:?})"
    )]
    AxisymmetricNotConverging { segment: usize, values: [f64; 3] },
}

/// A shell section, ply or material direction the laminate input refuses
/// (KOF-437). Each variant names the lamina, laminate, ply or facet.
#[derive(Debug, Error, PartialEq)]
pub enum SectionError {
    #[error("lamina {lamina}: {modulus} must be positive and finite, got {value}")]
    LaminaModulus {
        lamina: usize,
        modulus: &'static str,
        value: f64,
    },
    #[error(
        "lamina {lamina}: ν12 must be finite with ν12² < E1/E2 (|ν12| < {limit}), got {value}"
    )]
    LaminaPoisson {
        lamina: usize,
        value: f64,
        limit: f64,
    },
    #[error(
        "laminate {laminate}: the Poisson ratio of its quasi-isotropic part (U4/U1 of A) is \
         {value}; the shell membrane needs it in (-1, 0.5), as for an isotropic material"
    )]
    QuasiIsotropicPoisson { laminate: usize, value: f64 },
    #[error("lamina {lamina}: {strength} must be positive and finite, got {value}")]
    LaminaStrength {
        lamina: usize,
        strength: &'static str,
        value: f64,
    },
    #[error(
        "lamina {lamina} (ply {ply} of triangle {triangle}) has no strengths: failure indices \
         need Xt, Xc, Yt, Yc and S"
    )]
    MissingStrengths {
        lamina: usize,
        triangle: usize,
        ply: usize,
    },
    #[error("laminate {laminate} has no plies")]
    EmptyLaminate { laminate: usize },
    #[error("laminate {laminate}, ply {ply}: thickness must be positive and finite, got {value}")]
    PlyThickness {
        laminate: usize,
        ply: usize,
        value: f64,
    },
    #[error("laminate {laminate}, ply {ply}: the angle must be finite, got {value}")]
    PlyAngle {
        laminate: usize,
        ply: usize,
        value: f64,
    },
    #[error(
        "triangle {triangle} (section {section}): the material reference direction must be a \
         finite, non-zero vector, got {direction:?}"
    )]
    ReferenceDirection {
        triangle: usize,
        section: u32,
        direction: [f64; 3],
    },
    #[error(
        "triangle {triangle} (section {section}): the material reference direction lies \
         {angle:.1}° from the facet normal; it must be at least {limit}° away to give a fibre \
         direction in the facet"
    )]
    ReferenceAlongNormal {
        triangle: usize,
        section: u32,
        angle: f64,
        limit: f64,
    },
}

/// "contact pair 0", or "contact pairs 0 and 1", for a message.
fn contact_pairs(pairs: &[usize]) -> String {
    match pairs {
        [one] => format!("contact pair {one}"),
        _ => format!(
            "contact pairs {}",
            pairs
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(" and ")
        ),
    }
}
