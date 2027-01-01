// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam that ends on a plate. The plate bends within the beam's outline,
//! which the walls of a solid beam would hold, so the model is too soft;
//! `plate_behind_joint` finds such a joint before the solve.
//!
//! The model is a square steel tube or bar, 250 mm long, standing on a
//! 200 × 200 mm plate clamped at its edges and pulled at its far end: the
//! first 150 mm a beam, against the same part solid throughout. Quadratic
//! tetrahedra.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod cross_section_support;
#[path = "support/kuhn.rs"]
mod kuhn;

use std::collections::HashMap;

use kofem_fem::beam::{
    assemble_beam_stiffness, plate_behind_joint, BeamMesh, BeamSection, JointFace,
};
use kofem_fem::{
    assemble_stiffness, solve_mixed_static, AmgSettings, BeamPart, CgSettings, Coupling,
    CouplingKind, ElementOrder, Isotropic, MixedParts, MixedPreconditioner, PreconditionerChoice,
    StoppingRule, TetMesh, DOFS_PER_NODE,
};
use kuhn::KUHN;

const POISSON: f64 = 0.3;
const SIDE: f64 = 50.0;
const PLATE_SIDE: f64 = 200.0;
const BEAM: f64 = 150.0;
const BEAM_ELEMENTS: usize = 10;
const LENGTH: f64 = 250.0;

fn steel() -> Isotropic {
    Isotropic::new(0, 210_000.0, POISSON).expect("valid material")
}

/// A 50 × 50 mm section: a tube of this wall, or a bar.
#[derive(Clone, Copy)]
enum Profile {
    Tube(f64),
    Bar,
}

impl Profile {
    fn holds(self, across: f64, up: f64) -> bool {
        let outer = across.abs().max(up.abs());
        outer < SIDE / 2.0
            && match self {
                Profile::Tube(wall) => outer > SIDE / 2.0 - wall,
                Profile::Bar => true,
            }
    }

    fn area(self) -> f64 {
        match self {
            Profile::Tube(wall) => SIDE.powi(2) - (SIDE - 2.0 * wall).powi(2),
            Profile::Bar => SIDE.powi(2),
        }
    }

    /// Grid lines over the section: its corners and walls, four cells between.
    fn lines(self) -> Vec<f64> {
        self.divided(4)
    }

    /// As [`Self::lines`], with this many cells between the walls.
    fn divided(self, cells: u32) -> Vec<f64> {
        let inner = match self {
            Profile::Tube(wall) => SIDE / 2.0 - wall,
            Profile::Bar => SIDE / 2.0,
        };
        let mut lines: Vec<f64> = (0..=cells)
            .map(|column| inner * (2.0 * f64::from(column) / f64::from(cells) - 1.0))
            .collect();
        if inner < SIDE / 2.0 {
            lines.insert(0, -SIDE / 2.0);
            lines.push(SIDE / 2.0);
        }
        lines
    }
}

/// A solid of grid cells, each split into six tetrahedra.
#[derive(Default)]
struct Solid {
    points: Vec<[f64; 3]>,
    tets: Vec<[u32; 4]>,
}

impl Solid {
    /// Append the cells of the grid whose centre `kept` holds, on vertices of
    /// their own.
    fn add(&mut self, lines: [&[f64]; 3], kept: impl Fn([f64; 3]) -> bool) {
        let mut vertex = HashMap::new();
        for slice in 1..lines[0].len() {
            for row in 1..lines[1].len() {
                for column in 1..lines[2].len() {
                    let cell = [slice, row, column];
                    let centre: [f64; 3] = std::array::from_fn(|axis| {
                        f64::midpoint(lines[axis][cell[axis] - 1], lines[axis][cell[axis]])
                    });
                    if !kept(centre) {
                        continue;
                    }
                    let corners: [u32; 8] = std::array::from_fn(|bits| {
                        let at: [usize; 3] =
                            std::array::from_fn(|axis| cell[axis] - 1 + ((bits >> axis) & 1));
                        *vertex.entry(at).or_insert_with(|| {
                            self.points
                                .push(std::array::from_fn(|axis| lines[axis][at[axis]]));
                            (self.points.len() - 1) as u32
                        })
                    });
                    self.tets
                        .extend(KUHN.map(|tet| tet.map(|corner| corners[corner])));
                }
            }
        }
    }

    fn nodes(&self, on: impl Fn([f64; 3]) -> bool) -> Vec<usize> {
        (0..self.points.len())
            .filter(|&node| on(self.points[node]))
            .collect()
    }
}

/// The plane x = 0 is the plate's face; the plate lies at x < 0.
struct Case {
    profile: Profile,
    plate: f64,
    /// The profile kept solid on the plate before the beam begins.
    stub: f64,
    /// Grid cells between the profile's walls.
    cells: u32,
}

fn close(first: f64, second: f64) -> bool {
    (first - second).abs() < 1e-9
}

fn spaced(from: f64, to: f64, step: f64) -> Vec<f64> {
    let count = ((to - from) / step).ceil().max(1.0) as usize;
    (0..=count)
        .map(|column| from + (to - from) * column as f64 / count as f64)
        .collect()
}

impl Case {
    fn lines(&self) -> Vec<f64> {
        let half = PLATE_SIDE / 2.0;
        let mut lines = vec![-half, -62.5, -37.5];
        lines.extend(self.profile.divided(self.cells));
        lines.extend([37.5, 62.5, half]);
        lines
    }

    /// The plate with the stub on it, and the rest of the profile on vertices
    /// of its own beyond the beam, or joined to the stub without one.
    fn solid(&self, with_beam: bool) -> Solid {
        let lines = self.lines();
        let profile = self.profile;
        let kept = |[axial, across, up]: [f64; 3]| axial < 0.0 || profile.holds(across, up);
        let mut near = spaced(-self.plate, 0.0, self.plate / 2.0);
        if self.stub > 0.0 {
            near.extend_from_slice(&spaced(0.0, self.stub, 12.5)[1..]);
        }
        let far = spaced(self.stub + BEAM, self.stub + LENGTH, 20.0);
        let mut solid = Solid::default();
        if with_beam {
            solid.add([&near, &lines, &lines], kept);
            solid.add([&far, &lines, &lines], kept);
        } else {
            near.extend_from_slice(&spaced(self.stub, self.stub + BEAM, 20.0)[1..]);
            near.extend_from_slice(&far[1..]);
            solid.add([&near, &lines, &lines], kept);
        }
        solid
    }

    fn in_profile(&self, [_, across, up]: [f64; 3]) -> bool {
        let inside = 1.0 - 1e-9;
        let outward = 1.0 + 1e-9;
        across.abs().max(up.abs()) <= SIDE / 2.0 * outward
            && (self.profile.holds(across * inside, up * inside)
                || self.profile.holds(across * outward, up * outward))
    }

    /// How far the free end moves along the axis under a unit pull.
    fn pulled(&self, with_beam: bool) -> f64 {
        let mut solid = self.solid(with_beam);
        let clamp = solid.nodes(|[axial, across, up]| {
            axial <= 0.0 && close(across.abs().max(up.abs()), PLATE_SIDE / 2.0)
        });
        let section_at =
            |axial: f64| solid.nodes(|point| close(point[0], axial) && self.in_profile(point));
        let end = section_at(self.stub + LENGTH);
        let [near, far] = [0.0, BEAM].map(|axial| {
            let triangles = face_at(&solid, self.profile, self.stub + axial);
            triangles
                .into_flattened()
                .into_iter()
                .map(|node| node as usize)
                .collect()
        });
        let tip = solid.points.len();
        solid.points.push([self.stub + LENGTH, 0.0, 0.0]);
        let axis = solid.points.len();
        if with_beam {
            solid.points.extend(
                spaced(self.stub, self.stub + BEAM, BEAM / 10.0)
                    .iter()
                    .map(|&axial| [axial, 0.0, 0.0]),
            );
        }
        let coupling = |reference, nodes, kind| Coupling {
            reference,
            nodes,
            weights: Vec::new(),
            kind,
        };
        let mut couplings = vec![coupling(tip, end, CouplingKind::DistributingSurface)];
        let mesh = TetMesh::new(
            solid.points.as_flattened(),
            solid.tets.as_flattened(),
            &vec![0; solid.tets.len()],
            vec![steel()],
        )
        .and_then(|mesh| mesh.with_order(ElementOrder::Quadratic))
        .expect("valid solid mesh");
        let beam = with_beam.then(|| {
            couplings.push(coupling(axis, near, CouplingKind::BeamSection));
            couplings.push(coupling(
                axis + BEAM_ELEMENTS,
                far,
                CouplingKind::BeamSection,
            ));
            let elements: Vec<u32> = (0..BEAM_ELEMENTS)
                .flat_map(|column| [axis + column, axis + column + 1])
                .map(|node| node as u32)
                .collect();
            let mesh = BeamMesh::new(
                mesh.node_coordinates().as_flattened(),
                &elements,
                &[0.0, 1.0, 0.0].repeat(BEAM_ELEMENTS),
                &[0; BEAM_ELEMENTS],
                vec![self.section()],
                &[0; BEAM_ELEMENTS],
                vec![steel()],
            )
            .expect("valid beam mesh");
            let stiffness = assemble_beam_stiffness(&mesh);
            (mesh, stiffness)
        });
        let fixed: Vec<u32> = clamp
            .iter()
            .flat_map(|&node| (0..3).map(move |axis| (DOFS_PER_NODE * node + axis) as u32))
            .collect();
        let mut forces = vec![0.0; DOFS_PER_NODE * mesh.node_count()];
        forces[DOFS_PER_NODE * tip] = 1.0;
        solve_mixed_static(
            &mesh,
            &assemble_stiffness(&mesh),
            MixedParts {
                shell: None,
                beam: beam
                    .as_ref()
                    .map(|(mesh, stiffness)| BeamPart { mesh, stiffness }),
            },
            &couplings,
            &fixed,
            &vec![0.0; fixed.len()],
            &forces,
            CgSettings {
                relative_tolerance: 1e-7,
                max_iterations: 20_000,
                stopping: StoppingRule::ResidualNorm,
            },
            MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(
                AmgSettings::default(),
            )),
        )
        .expect("the model solves")
        .dofs[DOFS_PER_NODE * tip]
    }

    fn section(&self) -> BeamSection {
        let lines = self.profile.lines();
        let count = lines.len();
        let points = lines
            .iter()
            .flat_map(|&across| lines.iter().flat_map(move |&up| [across, up]))
            .collect::<Vec<_>>();
        let mut triangles = Vec::new();
        for row in 1..count {
            for column in 1..count {
                let [across, up] = [row, column].map(|at| f64::midpoint(lines[at - 1], lines[at]));
                if self.profile.holds(across, up) {
                    let [first, second, third, fourth] = [
                        [row - 1, column - 1],
                        [row, column - 1],
                        [row, column],
                        [row - 1, column],
                    ]
                    .map(|[row, column]| (row * count + column) as u32);
                    triangles.extend([first, second, third, first, third, fourth]);
                }
            }
        }
        let used: Vec<u32> = {
            let mut used = triangles.clone();
            used.sort_unstable();
            used.dedup();
            used
        };
        let section = cross_section_support::Section {
            points: used
                .iter()
                .flat_map(|&node| [points[2 * node as usize], points[2 * node as usize + 1]])
                .collect(),
            triangles: triangles
                .iter()
                .map(|node| used.binary_search(node).expect("a used node") as u32)
                .collect(),
        };
        BeamSection::from_properties(0, &section.properties(POISSON)).expect("valid section")
    }

    fn too_soft(&self) -> f64 {
        self.pulled(true) / self.pulled(false) - 1.0
    }

    fn found(&self) -> Option<f64> {
        find(&self.solid(true), self.profile, self.stub, &[])
    }
}

/// What the check says of the beam that leaves the solid's face at `x`.
fn find(solid: &Solid, profile: Profile, axial: f64, fixed: &[u32]) -> Option<f64> {
    let triangles = face_at(solid, profile, axial);
    plate_behind_joint(
        &solid.points,
        &solid.tets,
        JointFace {
            triangles: &triangles,
            inward: [-1.0, 0.0, 0.0],
            section_size: SIDE,
        },
        fixed,
    )
    .expect("a valid joint")
}

/// The solid's boundary triangles at `x` that lie in the profile.
fn face_at(solid: &Solid, profile: Profile, axial: f64) -> Vec<[u32; 3]> {
    let mut triangles = Vec::new();
    for tet in &solid.tets {
        for skipped in 0..4 {
            let corners: Vec<u32> = (0..4)
                .filter(|&column| column != skipped)
                .map(|column| tet[column])
                .collect();
            let points = [0, 1, 2].map(|column| solid.points[corners[column] as usize]);
            let mean = |axis: usize| points.iter().map(|point| point[axis]).sum::<f64>() / 3.0;
            if points.iter().all(|point| close(point[0], axial)) && profile.holds(mean(1), mean(2))
            {
                triangles.push([corners[0], corners[1], corners[2]]);
            }
        }
    }
    triangles
}

fn on_plate(profile: Profile, plate: f64) -> Case {
    Case {
        profile,
        plate,
        stub: 0.0,
        cells: 4,
    }
}

const TUBE: Profile = Profile::Tube(3.0);
const PROFILES: [Profile; 3] = [TUBE, Profile::Tube(6.0), Profile::Bar];

fn expect_plate(found: Option<f64>, thickness: f64) {
    let found = found.expect("the plate is found");
    assert!(close(found, thickness), "{found} mm, not {thickness} mm");
}

/// Why the limit is √A: over thin tubes and a solid bar alike, a joint on a
/// plate as deep as that is within 5 %, and one the check passes is never
/// worse.
#[test]
fn a_joint_is_within_five_percent_once_the_plate_is_as_deep_as_the_root_of_the_area() {
    for profile in PROFILES {
        let case = on_plate(profile, profile.area().sqrt());
        let error = case.too_soft();
        println!("plate {:.1} mm: {:+.2} %", case.plate, 100.0 * error);
        assert!(error < 0.05, "{:.2} % too soft", 100.0 * error);
        assert_eq!(case.found(), None);
    }
}

#[test]
fn a_joint_on_a_thin_plate_is_far_too_soft_and_found() {
    for profile in PROFILES {
        let case = on_plate(profile, 3.0);
        let error = case.too_soft();
        println!("plate 3 mm: {:+.2} %", 100.0 * error);
        assert!(error > 0.5, "only {:.2} % too soft", 100.0 * error);
        expect_plate(case.found(), 3.0);
    }
}

/// What the app tells the user to do.
#[test]
fn half_a_width_of_the_beam_kept_solid_on_the_plate_puts_it_right() {
    for profile in PROFILES {
        let case = Case {
            profile,
            plate: 3.0,
            stub: SIDE / 2.0,
            cells: 4,
        };
        let error = case.too_soft();
        println!("stub {} mm: {:+.2} %", case.stub, 100.0 * error);
        assert!(error.abs() < 0.01, "{:.2} % off", 100.0 * error);
        assert_eq!(case.found(), None);
    }
}

/// A triangle inside the hollow can have all its corners on the tube's rim;
/// it is the plate's, not the joint's.
#[test]
fn a_joint_takes_only_the_faces_own_triangles() {
    let coarse = Case {
        cells: 1,
        ..on_plate(TUBE, 25.0)
    };
    let error = coarse.too_soft();
    println!("one cell across the hollow: {:+.2} %", 100.0 * error);
    assert!(error < 0.05, "{:.2} % too soft", 100.0 * error);
}

#[test]
fn a_shorter_stub_is_still_found_with_all_that_lies_behind_the_joint() {
    let case = Case {
        profile: TUBE,
        plate: 3.0,
        stub: 12.5,
        cells: 4,
    };
    expect_plate(case.found(), 15.5);
}

/// The far end of the beam goes on as its own section, however short.
#[test]
fn a_beam_that_goes_on_as_its_own_section_ends_on_no_plate() {
    let lines = TUBE.lines();
    let mut solid = Solid::default();
    solid.add([&[-10.0, 0.0], &lines, &lines], |[_, across, up]| {
        TUBE.holds(across, up)
    });
    assert_eq!(find(&solid, TUBE, 0.0, &[]), None);
}

/// A flat cap on the tube's end bends inside the tube.
#[test]
fn a_cap_no_wider_than_the_tube_is_a_plate() {
    let lines = TUBE.lines();
    let mut solid = Solid::default();
    solid.add([&[-3.0, 0.0], &lines, &lines], |_| true);
    expect_plate(find(&solid, TUBE, 0.0, &[]), 3.0);
}

/// A tube that stands on the wall of another as wide: half its walls stand on
/// the other's sides, half on its 3 mm wall, 8 % too soft in shear.
#[test]
fn the_wall_of_a_hollow_part_is_a_plate() {
    let across = TUBE.lines();
    let chord = [-SIDE, -47.0, -25.0, -3.0, 0.0];
    let along = [-100.0, -50.0, -25.0, -22.0, 0.0, 22.0, 25.0, 50.0, 100.0];
    let mut solid = Solid::default();
    solid.add([&chord, &along, &across], |[axial, _, up]| {
        TUBE.holds(axial + SIDE / 2.0, up)
    });
    expect_plate(find(&solid, TUBE, 0.0, &[]), 3.0);
}

/// Held across its back the plate cannot bend: under 1 % too soft in pull.
#[test]
fn a_plate_held_from_behind_along_the_beam_is_none() {
    let solid = on_plate(TUBE, 3.0).solid(true);
    let back = solid.nodes(|[axial, _, _]| close(axial, -3.0));
    let held =
        |axis: usize| -> Vec<u32> { back.iter().map(|&node| (3 * node + axis) as u32).collect() };
    assert_eq!(find(&solid, TUBE, 0.0, &held(0)), None);
    expect_plate(find(&solid, TUBE, 0.0, &held(1)), 3.0);
}

/// Another body against the plate's back backs it, on vertices of its own.
#[test]
fn a_plate_on_a_thick_body_is_none() {
    let mut solid = on_plate(TUBE, 3.0).solid(true);
    let wide = [-90.0, -30.0, 30.0, 90.0];
    solid.add([&[-40.0, -3.0], &wide, &wide], |_| true);
    assert_eq!(find(&solid, TUBE, 0.0, &[]), None);
}

#[test]
fn a_beam_along_no_axis_gives_the_same_answer() {
    let mut solid = on_plate(TUBE, 3.0).solid(true);
    let triangles = face_at(&solid, TUBE, 0.0);
    let back = solid.nodes(|[axial, _, _]| close(axial, -3.0));
    let (sin, cos) = 0.7_f64.sin_cos();
    let turn = |[axial, across, up]: [f64; 3]| {
        [cos * axial - sin * across, sin * axial + cos * across, up]
    };
    for point in &mut solid.points {
        *point = turn(*point);
    }
    let found = |fixed: &[u32]| {
        let face = JointFace {
            triangles: &triangles,
            inward: turn([-1.0, 0.0, 0.0]),
            section_size: SIDE,
        };
        plate_behind_joint(&solid.points, &solid.tets, face, fixed).expect("a valid joint")
    };
    expect_plate(found(&[]), 3.0);
    // Held along x alone, the plate still moves along the beam.
    let held = |axes: &[usize]| -> Vec<u32> {
        back.iter()
            .flat_map(|&node| axes.iter().map(move |axis| (3 * node + axis) as u32))
            .collect()
    };
    expect_plate(found(&held(&[0])), 3.0);
    assert_eq!(found(&held(&[0, 1])), None);
}

#[test]
fn a_joint_that_is_no_face_of_the_solid_is_refused() {
    let solid = on_plate(TUBE, 3.0).solid(true);
    let triangles = face_at(&solid, TUBE, 0.0);
    let refused = |triangles: &[[u32; 3]], inward, section_size, fixed: &[u32]| {
        plate_behind_joint(
            &solid.points,
            &solid.tets,
            JointFace {
                triangles,
                inward,
                section_size,
            },
            fixed,
        )
        .expect_err("refused")
        .to_string()
    };
    let inward = [-1.0, 0.0, 0.0];
    assert!(refused(&[], inward, SIDE, &[]).contains("no triangles"));
    assert!(refused(&triangles, [0.0; 3], SIDE, &[]).contains("direction"));
    assert!(refused(&triangles, inward, 0.0, &[]).contains("section size"));
    assert!(refused(&[[0, 1, u32::MAX]], inward, SIDE, &[]).contains("vertex"));
    assert!(refused(&triangles, inward, SIDE, &[u32::MAX]).contains("vertex"));
    // Away from the solid.
    assert!(refused(&triangles, [1.0, 0.0, 0.0], SIDE, &[]).contains("no solid"));
}
