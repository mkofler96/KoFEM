// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The two-node Timoshenko beam (KOF-549) against beam theory: cantilevers
//! with and without shear deformation, a slender beam that must not lock, an
//! axial and a torsion bar, bending about rotated and unsymmetric sections,
//! a determinate 2D portal frame and a 3D L-frame by the unit-load method,
//! the element's rigid-body modes, and a model left free to move.
//!
//! The frame references follow from the principle of virtual work
//! (Δ = Σ∫ N·n/EA + M·m/EI + V·v/(G·`A_s`) + T·t/GJ ds), as in any structural
//! analysis text, e.g. R. C. Hibbeler, *Structural Analysis*, ch. 9; both
//! frames are statically determinate, so the internal forces follow from
//! equilibrium alone.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small models whose indices fit any integer type, and a fixture \
              that fails to build should abort the test"
)]

mod cross_section_support;

use cross_section_support::rectangle as meshed_rectangle;
use kofem_fem::beam::{
    assemble_beam_stiffness, beam_stiffness, solve_beam_static, BeamMesh, BeamSection,
    SecondMoments, BEAM_NODE_DOFS,
};
use kofem_fem::{CgSettings, FailureClass, FemError, Isotropic, NumericalReason, StoppingRule};

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-13,
    max_iterations: 10_000,
    stopping: StoppingRule::ResidualNorm,
};

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;

fn steel() -> Isotropic {
    Isotropic::new(0, YOUNG, POISSON).expect("valid material")
}

fn shear_modulus() -> f64 {
    YOUNG / (2.0 * (1.0 + POISSON))
}

/// A b × h rectangle: A, Iy = b h³/12 (h along z), Iz = h b³/12, and
/// J = β b h³ with the series of S. Timoshenko & J. N. Goodier, *Theory of
/// Elasticity*, §109 — only the value matters here, so any positive J does.
fn rectangle(width: f64, height: f64, shear: Option<f64>) -> BeamSection {
    let area = width * height;
    BeamSection::new(
        0,
        area,
        SecondMoments {
            iy: width * height.powi(3) / 12.0,
            iz: height * width.powi(3) / 12.0,
            iyz: 0.0,
        },
        0.140_577 * width.min(height).powi(3) * width.max(height),
        shear.map(|factor| [factor * area; 2]),
    )
    .expect("valid section")
}

/// Beam models built node by node: one section and one material for all.
struct Frame {
    vertices: Vec<[f64; 3]>,
    elements: Vec<[u32; 2]>,
    section_y: Vec<[f64; 3]>,
    section: BeamSection,
    fixed: Vec<u32>,
    values: Vec<f64>,
    forces: Vec<f64>,
}

impl Frame {
    fn new(section: BeamSection) -> Self {
        Self {
            vertices: Vec::new(),
            elements: Vec::new(),
            section_y: Vec::new(),
            section,
            fixed: Vec::new(),
            values: Vec::new(),
            forces: Vec::new(),
        }
    }

    fn node(&mut self, point: [f64; 3]) -> u32 {
        self.vertices.push(point);
        self.forces.extend([0.0; BEAM_NODE_DOFS]);
        (self.vertices.len() - 1) as u32
    }

    /// A straight member from `from` to the new point `to` in `count` equal
    /// elements; returns the end node.
    fn member(&mut self, from: u32, to: [f64; 3], count: usize, section_y: [f64; 3]) -> u32 {
        let start = self.vertices[from as usize];
        let mut previous = from;
        for step in 1..=count {
            let fraction = step as f64 / count as f64;
            let next = self.node(std::array::from_fn(|axis| {
                start[axis] + fraction * (to[axis] - start[axis])
            }));
            self.elements.push([previous, next]);
            self.section_y.push(section_y);
            previous = next;
        }
        previous
    }

    fn hold(&mut self, node: u32, components: &[usize]) {
        for &component in components {
            self.fixed
                .push(BEAM_NODE_DOFS as u32 * node + component as u32);
            self.values.push(0.0);
        }
    }

    fn load(&mut self, node: u32, component: usize, value: f64) {
        self.forces[BEAM_NODE_DOFS * node as usize + component] += value;
    }

    fn mesh(&self) -> BeamMesh {
        let vertices: Vec<f64> = self.vertices.iter().flatten().copied().collect();
        let elements: Vec<u32> = self.elements.iter().flatten().copied().collect();
        let section_y: Vec<f64> = self.section_y.iter().flatten().copied().collect();
        let zeros = vec![0; self.elements.len()];
        BeamMesh::new(
            &vertices,
            &elements,
            &section_y,
            &zeros,
            vec![self.section.clone()],
            &zeros,
            vec![steel()],
        )
        .expect("valid beam mesh")
    }

    fn solve(&self) -> Result<Vec<f64>, FemError> {
        let mesh = self.mesh();
        let stiffness = assemble_beam_stiffness(&mesh);
        solve_beam_static(
            &mesh,
            &stiffness,
            &self.fixed,
            &self.values,
            &self.forces,
            SETTINGS,
        )
        .map(|solution| solution.dofs)
    }

    fn dof(dofs: &[f64], node: u32, component: usize) -> f64 {
        dofs[BEAM_NODE_DOFS * node as usize + component]
    }
}

const ALL: [usize; 6] = [0, 1, 2, 3, 4, 5];

fn assert_relative(actual: f64, expected: f64, tolerance: f64, what: &str) {
    let error = ((actual - expected) / expected).abs();
    assert!(
        error <= tolerance,
        "{what}: got {actual}, expected {expected} (relative error {error:e})"
    );
}

/// A cantilever along x, clamped at x = 0, with `count` elements, a tip
/// force `force` (global components) and the section's y axis `section_y`.
fn cantilever(
    section: BeamSection,
    length: f64,
    count: usize,
    section_y: [f64; 3],
    tip: &[(usize, f64)],
) -> (Frame, u32) {
    let mut frame = Frame::new(section);
    let root = frame.node([0.0; 3]);
    let end = frame.member(root, [length, 0.0, 0.0], count, section_y);
    frame.hold(root, &ALL);
    for &(component, value) in tip {
        frame.load(end, component, value);
    }
    (frame, end)
}

#[test]
fn timoshenko_cantilever_tip_deflection_is_exact_on_one_and_ten_elements() {
    // F L³/(3 E I) + F L/(κ G A) with κ = 5/6.
    let (length, force): (f64, f64) = (100.0, 100.0);
    let inertia = 10.0_f64.powi(4) / 12.0;
    let expected = force * length.powi(3) / (3.0 * YOUNG * inertia)
        + force * length / (5.0 / 6.0 * shear_modulus() * 100.0);
    assert_relative(expected, 0.191_962, 1e-6, "the issue's reference value");
    for count in [1, 10] {
        for (component, rotation) in [(1, 5), (2, 4)] {
            let (frame, end) = cantilever(
                rectangle(10.0, 10.0, Some(5.0 / 6.0)),
                length,
                count,
                [0.0, 1.0, 0.0],
                &[(component, force)],
            );
            let dofs = frame.solve().expect("cantilever solves");
            assert_relative(
                Frame::dof(&dofs, end, component),
                expected,
                1e-9,
                &format!("tip deflection along {component}, {count} element(s)"),
            );
            // The tip slope is shear-free: F L²/(2 E I), turning the axis
            // towards the load.
            let slope = force * length.powi(2) / (2.0 * YOUNG * inertia);
            let sign = if rotation == 5 { 1.0 } else { -1.0 };
            assert_relative(
                Frame::dof(&dofs, end, rotation),
                sign * slope,
                1e-9,
                &format!("tip rotation {rotation}, {count} element(s)"),
            );
        }
    }
}

#[test]
fn without_shear_deformation_the_cantilever_is_bernoulli_euler() {
    let (length, force): (f64, f64) = (100.0, 100.0);
    let inertia = 10.0_f64.powi(4) / 12.0;
    let expected = force * length.powi(3) / (3.0 * YOUNG * inertia);
    assert_relative(expected, 0.190_476, 1e-5, "the issue's reference value");
    for count in [1, 10] {
        let (frame, end) = cantilever(
            rectangle(10.0, 10.0, None),
            length,
            count,
            [0.0, 1.0, 0.0],
            &[(1, force)],
        );
        let dofs = frame.solve().expect("cantilever solves");
        assert_relative(Frame::dof(&dofs, end, 1), expected, 1e-9, "tip deflection");
    }
}

#[test]
fn a_slender_timoshenko_beam_does_not_lock() {
    // L/h = 1000: the shear term is 3e-6 of the bending term, so the
    // Timoshenko element must land on Bernoulli–Euler, not stiffen.
    let (length, force): (f64, f64) = (10_000.0, 1.0);
    let inertia = 10.0_f64.powi(4) / 12.0;
    let bending = force * length.powi(3) / (3.0 * YOUNG * inertia);
    let shear = force * length / (5.0 / 6.0 * shear_modulus() * 100.0);
    for count in [1, 10] {
        let (frame, end) = cantilever(
            rectangle(10.0, 10.0, Some(5.0 / 6.0)),
            length,
            count,
            [0.0, 1.0, 0.0],
            &[(1, force)],
        );
        let dofs = frame.solve().expect("cantilever solves");
        let tip = Frame::dof(&dofs, end, 1);
        assert_relative(tip, bending + shear, 1e-9, "Timoshenko tip deflection");
        assert_relative(tip, bending, 1e-5, "Bernoulli–Euler limit");
    }
}

#[test]
fn a_computed_section_bends_with_its_own_inertias_and_shear_areas() {
    // A 20 × 10 rectangle (20 along y): Iz > Iy, so principal axis 1 is z,
    // and each load direction must find its own I and shear area.
    let (length, force): (f64, f64) = (120.0, 100.0);
    let properties = meshed_rectangle([0.0, 0.0], 20.0, 10.0, 24, 12).properties(POISSON);
    let section = BeamSection::from_properties(0, &properties).expect("valid section");
    let moments = properties.second_moments;
    let shear = shear_modulus();
    for (component, inertia, shear_area) in [
        (1, moments.iz, properties.shear_areas.along_y),
        (2, moments.iy, properties.shear_areas.along_z),
    ] {
        let expected = force * length.powi(3) / (3.0 * YOUNG * inertia)
            + force * length / (shear * shear_area);
        let (frame, end) = cantilever(
            section.clone(),
            length,
            3,
            [0.0, 1.0, 0.0],
            &[(component, force)],
        );
        let dofs = frame.solve().expect("cantilever solves");
        assert_relative(
            Frame::dof(&dofs, end, component),
            expected,
            1e-9,
            "tip deflection",
        );
        let other = 3 - component;
        assert!(
            Frame::dof(&dofs, end, other).abs() < 1e-9 * expected,
            "a principal section does not couple the planes"
        );
    }
}

#[test]
fn axial_bar_stretches_by_f_l_over_e_a() {
    let (length, force) = (250.0, 1_000.0);
    let (frame, end) = cantilever(
        rectangle(10.0, 20.0, Some(5.0 / 6.0)),
        length,
        4,
        [0.0, 0.0, 1.0],
        &[(0, force)],
    );
    let dofs = frame.solve().expect("bar solves");
    assert_relative(
        Frame::dof(&dofs, end, 0),
        force * length / (YOUNG * 200.0),
        1e-9,
        "δ",
    );
    for component in [1, 2, 3, 4, 5] {
        assert!(
            Frame::dof(&dofs, end, component).abs() < 1e-12,
            "no other motion"
        );
    }
}

#[test]
fn torsion_bar_twists_by_t_l_over_g_j() {
    let (length, torque) = (250.0, 5_000.0);
    let section = rectangle(10.0, 20.0, Some(5.0 / 6.0));
    let torsion_constant = section.torsion_constant();
    let (frame, end) = cantilever(section, length, 4, [0.0, 1.0, 0.0], &[(3, torque)]);
    let dofs = frame.solve().expect("bar solves");
    assert_relative(
        Frame::dof(&dofs, end, 3),
        torque * length / (shear_modulus() * torsion_constant),
        1e-9,
        "φ",
    );
}

/// The tip deflection of a Bernoulli–Euler cantilever along x under a tip
/// force (Fy, Fz): d = L³/(3E)·J⁻¹·F with J = ∫(y, z)⊗(y, z) dA =
/// [[Iz, Iyz], [Iyz, Iy]] in the axes the force is given in — the
/// unsymmetric-bending formula, which needs no principal axes.
fn unsymmetric_tip(length: f64, j: [[f64; 2]; 2], force: [f64; 2]) -> [f64; 2] {
    let det = j[0][0] * j[1][1] - j[0][1] * j[1][0];
    let scale = length.powi(3) / (3.0 * YOUNG * det);
    [
        scale * (j[1][1] * force[0] - j[0][1] * force[1]),
        scale * (-j[1][0] * force[0] + j[0][0] * force[1]),
    ]
}

#[test]
fn a_section_turned_about_the_axis_bends_about_its_principal_axes() {
    // A 10 × 30 rectangle with its y axis turned 30° from global y towards
    // global z: a force along global y also deflects the tip along z.
    let (length, force) = (200.0, 100.0);
    let section = rectangle(10.0, 30.0, None);
    let (iy, iz) = (section.second_moments().iy, section.second_moments().iz);
    let (sin, cos) = 30.0_f64.to_radians().sin_cos();
    // ∫r⊗r with r = y'·(cos, sin) + z'·(−sin, cos) in global (y, z).
    let j = [
        [cos * cos * iz + sin * sin * iy, sin * cos * (iz - iy)],
        [sin * cos * (iz - iy), sin * sin * iz + cos * cos * iy],
    ];
    let expected = unsymmetric_tip(length, j, [force, 0.0]);
    assert!(
        expected[1].abs() > 0.1 * expected[0].abs(),
        "the case couples the planes"
    );
    for count in [1, 5] {
        let (frame, end) = cantilever(
            section.clone(),
            length,
            count,
            [0.0, cos, sin],
            &[(1, force)],
        );
        let dofs = frame.solve().expect("cantilever solves");
        assert_relative(Frame::dof(&dofs, end, 1), expected[0], 1e-9, "tip y");
        assert_relative(Frame::dof(&dofs, end, 2), expected[1], 1e-9, "tip z");
    }
}

#[test]
fn an_unsymmetric_section_couples_the_two_bending_planes() {
    // Iyz ≠ 0 given directly, as an angle or Z section has it.
    let (length, force) = (150.0, 50.0);
    let moments = SecondMoments {
        iy: 4.0e4,
        iz: 1.5e4,
        iyz: -1.2e4,
    };
    let section =
        BeamSection::new(0, 300.0, moments, 2.0e3, None).expect("valid unsymmetric section");
    let j = [[moments.iz, moments.iyz], [moments.iyz, moments.iy]];
    for force_direction in [[force, 0.0], [0.0, force], [0.6 * force, -0.8 * force]] {
        let expected = unsymmetric_tip(length, j, force_direction);
        let (frame, end) = cantilever(
            section.clone(),
            length,
            3,
            [0.0, 1.0, 0.0],
            &[(1, force_direction[0]), (2, force_direction[1])],
        );
        let dofs = frame.solve().expect("cantilever solves");
        assert_relative(Frame::dof(&dofs, end, 1), expected[0], 1e-9, "tip y");
        assert_relative(Frame::dof(&dofs, end, 2), expected[1], 1e-9, "tip z");
    }
}

/// The out-of-plane DOFs of a frame in the x–y plane: w, θx, θy.
const OUT_OF_PLANE: [usize; 3] = [2, 3, 4];

#[test]
fn a_determinate_portal_frame_sways_as_the_unit_load_method_says() {
    // Columns of height h at x = 0 and x = L, a beam of span L on top. Pin
    // at A (bottom left), roller at D (bottom right, held vertically), a
    // horizontal force H at B (top left). Equilibrium: column AB carries
    // shear H and M = H·s; the beam M = H·h·(1 − x/L) and shear H·h/L; both
    // columns the axial force H·h/L; the beam no axial force. A unit load at
    // B gives the same distribution over H, so
    // Δ_B = H·[h³/(3EI) + h²L/(3EI) + 2h³/(L²EA) + h/(GA_s) + h²/(L·GA_s)].
    let (height, span, force): (f64, f64, f64) = (3_000.0, 4_000.0, 10_000.0);
    let section = rectangle(100.0, 200.0, Some(5.0 / 6.0));
    let area = section.area();
    let inertia = section.second_moments().iz;
    let shear_area = 5.0 / 6.0 * area;
    let shear = shear_modulus();
    let expected = force
        * (height.powi(3) / (3.0 * YOUNG * inertia)
            + height.powi(2) * span / (3.0 * YOUNG * inertia)
            + 2.0 * height.powi(3) / (span.powi(2) * YOUNG * area)
            + height / (shear * shear_area)
            + height.powi(2) / (span * shear * shear_area));

    let mut frame = Frame::new(section);
    // Section y in the frame's plane, so every member bends about Iz in it.
    let pin = frame.node([0.0; 3]);
    let top_left = frame.member(pin, [0.0, height, 0.0], 6, [-1.0, 0.0, 0.0]);
    let top_right = frame.member(top_left, [span, height, 0.0], 8, [0.0, 1.0, 0.0]);
    let roller = frame.member(top_right, [span, 0.0, 0.0], 6, [1.0, 0.0, 0.0]);
    frame.hold(pin, &[0, 1]);
    frame.hold(roller, &[1]);
    for node in 0..frame.vertices.len() as u32 {
        frame.hold(node, &OUT_OF_PLANE);
    }
    frame.load(top_left, 0, force);
    let dofs = frame.solve().expect("portal frame solves");
    assert_relative(Frame::dof(&dofs, top_left, 0), expected, 1e-9, "sway at B");
    // The roller column carries no moment, so C and D sway alike.
    assert_relative(
        Frame::dof(&dofs, top_right, 0),
        Frame::dof(&dofs, top_left, 0),
        1e-9,
        "beam stays as long",
    );
}

#[test]
fn a_3d_l_frame_deflects_by_bending_shear_and_torsion() {
    // Clamped at the origin, arm a along x to the corner, arm b along y to
    // the tip, a force P along z at the tip. Arm b is a cantilever; arm a
    // carries the bending P·(a − x) and the torque P·b. So
    // δ = P(a³ + b³)/(3EI) + P(a + b)/(GA_s) + P·a·b²/(GJ).
    let (arm_a, arm_b, force): (f64, f64, f64) = (400.0, 300.0, 200.0);
    let section = rectangle(20.0, 20.0, Some(5.0 / 6.0));
    let inertia = section.second_moments().iy;
    let shear_area = 5.0 / 6.0 * section.area();
    let torsion_constant = section.torsion_constant();
    let shear = shear_modulus();
    let expected = force * (arm_a.powi(3) + arm_b.powi(3)) / (3.0 * YOUNG * inertia)
        + force * (arm_a + arm_b) / (shear * shear_area)
        + force * arm_a * arm_b.powi(2) / (shear * torsion_constant);

    let mut frame = Frame::new(section);
    let root = frame.node([0.0; 3]);
    let corner = frame.member(root, [arm_a, 0.0, 0.0], 4, [0.0, 1.0, 0.0]);
    let tip = frame.member(corner, [arm_a, arm_b, 0.0], 3, [-1.0, 0.0, 0.0]);
    frame.hold(root, &ALL);
    frame.load(tip, 2, force);
    let dofs = frame.solve().expect("L-frame solves");
    assert_relative(Frame::dof(&dofs, tip, 2), expected, 1e-9, "tip deflection");
}

/// Eigenvalues of a symmetric matrix by cyclic Jacobi rotations (G. H. Golub
/// & C. F. Van Loan, *Matrix Computations*, 4th ed., §8.5).
fn symmetric_eigenvalues<const N: usize>(mut matrix: [[f64; N]; N]) -> [f64; N] {
    for _sweep in 0..100 {
        let off_diagonal: f64 = (0..N)
            .flat_map(|row| {
                (0..N)
                    .filter(move |&column| column != row)
                    .map(move |column| (row, column))
            })
            .map(|(row, column)| matrix[row][column] * matrix[row][column])
            .sum();
        if off_diagonal < 1e-30 {
            break;
        }
        for first in 0..N {
            for second in first + 1..N {
                if matrix[first][second] == 0.0 {
                    continue;
                }
                // The rotation that zeroes entry (first, second).
                let theta =
                    (matrix[second][second] - matrix[first][first]) / (2.0 * matrix[first][second]);
                let tangent = if theta == 0.0 {
                    1.0
                } else {
                    theta.signum() / (theta.abs() + theta.hypot(1.0))
                };
                let cos = 1.0 / tangent.hypot(1.0);
                let sin = tangent * cos;
                for row in &mut matrix {
                    let (at_first, at_second) = (row[first], row[second]);
                    row[first] = cos * at_first - sin * at_second;
                    row[second] = sin * at_first + cos * at_second;
                }
                let (first_row, second_row) = (matrix[first], matrix[second]);
                for column in 0..N {
                    matrix[first][column] = cos * first_row[column] - sin * second_row[column];
                    matrix[second][column] = sin * first_row[column] + cos * second_row[column];
                }
            }
        }
    }
    std::array::from_fn(|index| matrix[index][index])
}

#[test]
fn a_free_element_has_exactly_six_rigid_body_modes() {
    let section = BeamSection::new(
        0,
        300.0,
        SecondMoments {
            iy: 4.0e4,
            iz: 1.5e4,
            iyz: -1.2e4,
        },
        2.0e3,
        Some([220.0, 180.0]),
    )
    .expect("valid section");
    let ends = [[10.0, -20.0, 5.0], [60.0, 10.0, 45.0]];
    let stiffness =
        beam_stiffness(ends, [0.3, 1.0, -0.2], &section, &steel()).expect("a valid element");
    for row in 0..12 {
        for column in 0..12 {
            let (upper, lower) = (stiffness[row][column], stiffness[column][row]);
            assert!(
                (upper - lower).abs() <= 1e-9 * upper.abs().max(1.0),
                "symmetric at {row},{column}"
            );
        }
    }
    let mut eigenvalues = symmetric_eigenvalues(stiffness);
    eigenvalues.sort_by(f64::total_cmp);
    let largest = eigenvalues[11];
    let zero = eigenvalues
        .iter()
        .filter(|value| value.abs() < 1e-10 * largest)
        .count();
    assert_eq!(zero, 6, "eigenvalues {eigenvalues:?}");
    assert!(
        eigenvalues[6] > 1e-8 * largest,
        "the seventh mode is stiff: {eigenvalues:?}"
    );
}

#[test]
fn a_beam_model_free_to_move_is_refused_as_not_constrained() {
    // Held against translation only: the beam can still spin about its axis.
    let (mut frame, end) = cantilever(
        rectangle(10.0, 10.0, Some(5.0 / 6.0)),
        100.0,
        5,
        [0.0, 1.0, 0.0],
        &[(3, 1_000.0)],
    );
    frame.fixed.clear();
    frame.values.clear();
    frame.hold(0, &[0, 1, 2, 4, 5]);
    let error = frame.solve().expect_err("a beam free to spin is refused");
    assert_eq!(
        error.class(),
        FailureClass::Numerical(NumericalReason::SingularMatrix),
        "got {error}"
    );
    assert!(
        error.to_string().contains("not fully constrained"),
        "got {error}"
    );
    let _ = end;
}

#[test]
fn an_element_without_length_or_orientation_is_refused_directly() {
    // Called without a BeamMesh, the element checks its own geometry rather
    // than returning a matrix of NaN.
    let section = rectangle(10.0, 10.0, None);
    for (ends, section_y) in [
        ([[1.0, 2.0, 3.0], [1.0, 2.0, 3.0]], [0.0, 1.0, 0.0]),
        ([[0.0; 3], [100.0, 0.0, 0.0]], [-3.0, 0.0, 0.0]),
    ] {
        let error = beam_stiffness(ends, section_y, &section, &steel()).expect_err("refused");
        assert_eq!(error.class(), FailureClass::InvalidInput, "got {error}");
    }
}

#[test]
fn malformed_beam_models_are_refused() {
    let section = rectangle(10.0, 10.0, None);
    let build = |vertices: &[f64], elements: &[u32], section_y: &[f64]| {
        let zeros = vec![0; elements.len() / 2];
        BeamMesh::new(
            vertices,
            elements,
            section_y,
            &zeros,
            vec![section.clone()],
            &zeros,
            vec![steel()],
        )
    };
    let line = [0.0, 0.0, 0.0, 100.0, 0.0, 0.0];
    assert!(build(&line, &[0, 1], &[0.0, 1.0, 0.0]).is_ok());
    // An element of zero length, a vertex out of range, and a section axis
    // along the beam.
    for (vertices, elements, section_y) in [
        (
            &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0][..],
            &[0, 1][..],
            &[0.0, 1.0, 0.0][..],
        ),
        (&line[..], &[0, 2][..], &[0.0, 1.0, 0.0][..]),
        (&line[..], &[0, 1][..], &[2.0, 0.0, 0.0][..]),
        (&line[..], &[][..], &[][..]),
    ] {
        let error = build(vertices, elements, section_y).expect_err("refused");
        assert_eq!(error.class(), FailureClass::InvalidInput, "got {error}");
    }
    for (area, iy, iyz, torsion) in [
        (0.0, 1.0, 0.0, 1.0),
        (1.0, -1.0, 0.0, 1.0),
        (1.0, 1.0, 2.0, 1.0),
        (1.0, 1.0, 0.0, 0.0),
    ] {
        let error = BeamSection::new(3, area, SecondMoments { iy, iz: 1.0, iyz }, torsion, None)
            .expect_err("refused");
        assert!(error.to_string().contains("section 3"), "got {error}");
    }
}
