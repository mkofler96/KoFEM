// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The hook interlock of GitHub #654 (KOF-594), coarsely: a clip hung by two
//! hooks through the slots of an L-bracket's wall, held only by three
//! frictionless contacts across 0.2 mm gaps. Under its load it turns until
//! the upright bears on the wall's front and the hook tips on its back, a
//! body held by a handful of nodes whose every other active set leaves it
//! nearly free.
//!
//! The solve converges with the load carried to the clamp, no slave node
//! through its master surface and no closed node pulling. Before KOF-594 it
//! failed on this model as on the real one: an iterate under a passing
//! active set swung the clip into the bracket's base, the contacts grew
//! there, and the grown pair's faces, a millimetre apart on the undeformed
//! geometry, did not face each other.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use std::collections::BTreeMap;

use kofem_fem::contact::ContactCg;
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, AmgSettings, CgSettings, Isotropic, PreconditionerChoice, StoppingRule,
    TetMesh,
};

/// The clip's load, N.
const LOAD: f64 = 100.0;

/// Every gap between the clip and the bracket, mm.
const GAP: f64 = 0.2;

/// The solve's tolerance, as the app sets it (`RELATIVE_TOLERANCE` in
/// web/src/lib/solve/amg.ts).
const TOLERANCE: f64 = 1e-6;

/// A cube as six tetrahedra around its 0–7 diagonal (cube-corner bits: bit0
/// x, bit1 y, bit2 z).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

/// An axis-aligned box, its low and high corners.
type Cuboid = ([f64; 3], [f64; 3]);

/// A body as the cells of a rectilinear grid whose centres lie in one of
/// its boxes.
struct Body {
    lines: [Vec<f64>; 3],
    boxes: Vec<Cuboid>,
}

/// Grid lines from `from` to `to` through every one of `through`, none
/// further apart than `step`.
fn lines(from: f64, to: f64, through: &[f64], step: f64) -> Vec<f64> {
    let mut stops: Vec<f64> = [from, to]
        .into_iter()
        .chain(through.iter().copied())
        .collect();
    stops.sort_by(f64::total_cmp);
    stops.dedup();
    let mut lines = vec![stops[0]];
    for pair in stops.windows(2) {
        let pieces = ((pair[1] - pair[0]) / step).ceil().max(1.0) as usize;
        for piece in 1..=pieces {
            lines.push(pair[0] + (pair[1] - pair[0]) * piece as f64 / pieces as f64);
        }
    }
    lines
}

struct Interlock {
    mesh: TetMesh,
    vertices: Vec<[f64; 3]>,
    /// The first vertex of the clip; the bracket's come first.
    first_clip: usize,
}

/// The bracket and the clip, each meshed on its own grid.
fn interlock(step: f64) -> Interlock {
    let slots = [3.8, 6.2, -6.2, -3.8];
    let hooks = [4.0, 6.0, -6.0, -4.0];
    // The L-bracket: a 1 mm wall on a 1 mm base, two slots through the wall.
    let bracket = Body {
        lines: [
            lines(0.0, 8.0, &[1.0], step),
            lines(-7.0, 7.0, &slots, step),
            lines(0.0, 13.0, &[1.0, 10.0], step),
        ],
        boxes: vec![
            ([0.0, -7.0, 0.0], [8.0, 7.0, 1.0]),
            ([0.0, -7.0, 1.0], [1.0, -6.2, 13.0]),
            ([0.0, -3.8, 1.0], [1.0, 3.8, 13.0]),
            ([0.0, 6.2, 1.0], [1.0, 7.0, 13.0]),
            ([0.0, -6.2, 1.0], [1.0, 6.2, 10.0]),
        ],
    };
    // The clip: a plate, an upright in front of the wall, and two hooks over
    // the slot floors whose tips hang behind the wall.
    let clip = Body {
        lines: [
            lines(-1.2, 7.2, &[-0.2, 1.2, 2.2], step),
            lines(-6.0, 6.0, &hooks, step),
            lines(3.0, 11.2, &[4.0, 9.0, 10.2], step),
        ],
        boxes: vec![
            ([1.2, -6.0, 3.0], [7.2, 6.0, 4.0]),
            ([1.2, -6.0, 4.0], [2.2, 6.0, 11.2]),
            ([-1.2, 4.0, 10.2], [1.2, 6.0, 11.2]),
            ([-1.2, -6.0, 10.2], [1.2, -4.0, 11.2]),
            ([-1.2, 4.0, 9.0], [-0.2, 6.0, 10.2]),
            ([-1.2, -6.0, 9.0], [-0.2, -4.0, 10.2]),
        ],
    };
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut tets: Vec<u32> = Vec::new();
    let mut first_clip = 0;
    for (index, body) in [bracket, clip].iter().enumerate() {
        if index == 1 {
            first_clip = vertices.len();
        }
        let mut numbered: BTreeMap<[usize; 3], u32> = BTreeMap::new();
        let [xs, ys, zs] = &body.lines;
        for ix in 0..xs.len() - 1 {
            for iy in 0..ys.len() - 1 {
                for iz in 0..zs.len() - 1 {
                    let centre = [
                        f64::midpoint(xs[ix], xs[ix + 1]),
                        f64::midpoint(ys[iy], ys[iy + 1]),
                        f64::midpoint(zs[iz], zs[iz + 1]),
                    ];
                    let inside = body.boxes.iter().any(|(low, high)| {
                        (0..3).all(|axis| low[axis] < centre[axis] && centre[axis] < high[axis])
                    });
                    if !inside {
                        continue;
                    }
                    let mut corner = |bits: usize| {
                        let at = [
                            ix + (bits & 1),
                            iy + ((bits >> 1) & 1),
                            iz + ((bits >> 2) & 1),
                        ];
                        *numbered.entry(at).or_insert_with(|| {
                            vertices.push([xs[at[0]], ys[at[1]], zs[at[2]]]);
                            (vertices.len() - 1) as u32
                        })
                    };
                    for tet in KUHN {
                        tets.extend(tet.map(&mut corner));
                    }
                }
            }
        }
    }
    let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
    let steel = Isotropic::new(0, 210_000.0, 0.3).expect("valid material");
    let mesh =
        TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel]).expect("a valid mesh");
    Interlock {
        mesh,
        vertices,
        first_clip,
    }
}

impl Interlock {
    /// The vertices of the bracket (`clip` false) or the clip on the plane
    /// `axis` = `at`, inside `within` along the other two axes.
    fn on_plane(&self, clip: bool, axis: usize, at: f64, within: [[f64; 2]; 3]) -> Vec<u32> {
        let range = if clip {
            self.first_clip..self.vertices.len()
        } else {
            0..self.first_clip
        };
        range
            .filter(|&vertex| {
                let point = self.vertices[vertex];
                (point[axis] - at).abs() < 1e-9
                    && (0..3).all(|other| {
                        other == axis
                            || (within[other][0] - 1e-9 <= point[other]
                                && point[other] <= within[other][1] + 1e-9)
                    })
            })
            .map(|vertex| vertex as u32)
            .collect()
    }

    /// The three contacts the app picks: the hooks' undersides on the slot
    /// floors, the upright on the wall's front, the hook tips on its back.
    fn contacts(&self) -> Vec<(Vec<u32>, Vec<u32>)> {
        let all = [-100.0, 100.0];
        let hook = |low: f64, high: f64| [[-0.2, 1.2], [low, high], all];
        let slot = |low: f64, high: f64| [[0.0, 1.0], [low, high], all];
        let join = |first: Vec<u32>, second: Vec<u32>| [first, second].concat();
        vec![
            (
                join(
                    self.on_plane(true, 2, 10.2, hook(4.0, 6.0)),
                    self.on_plane(true, 2, 10.2, hook(-6.0, -4.0)),
                ),
                join(
                    self.on_plane(false, 2, 10.0, slot(3.8, 6.2)),
                    self.on_plane(false, 2, 10.0, slot(-6.2, -3.8)),
                ),
            ),
            (
                self.on_plane(true, 0, 1.2, [all, [-6.0, 6.0], [4.0, 10.2]]),
                self.on_plane(false, 0, 1.0, [all, [-7.0, 7.0], [1.0, 13.0]]),
            ),
            (
                join(
                    self.on_plane(true, 0, -0.2, [all, [4.0, 6.0], [9.0, 10.2]]),
                    self.on_plane(true, 0, -0.2, [all, [-6.0, -4.0], [9.0, 10.2]]),
                ),
                self.on_plane(false, 0, 0.0, [all, [-7.0, 7.0], [0.0, 13.0]]),
            ),
        ]
    }

    /// The bracket's base clamped on its underside.
    fn clamp(&self) -> (Vec<u32>, Vec<f64>) {
        let dofs: Vec<u32> = (0..self.first_clip)
            .filter(|&vertex| self.vertices[vertex][2].abs() < 1e-9)
            .flat_map(|vertex| (0..3).map(move |axis| (3 * vertex + axis) as u32))
            .collect();
        let values = vec![0.0; dofs.len()];
        (dofs, values)
    }

    /// `LOAD` along −z, spread over the clip plate's top by area.
    fn load(&self) -> Vec<f64> {
        let top: Vec<usize> = self
            .on_plane(true, 2, 4.0, [[2.2, 7.2], [-6.0, 6.0], [0.0, 0.0]])
            .into_iter()
            .map(|vertex| vertex as usize)
            .collect();
        let mut forces = vec![0.0; 3 * self.vertices.len()];
        // Each vertex carries the area of the grid cells around it, a
        // quarter of each.
        let mut area = BTreeMap::new();
        let xs: Vec<f64> = sorted(top.iter().map(|&vertex| self.vertices[vertex][0]));
        let ys: Vec<f64> = sorted(top.iter().map(|&vertex| self.vertices[vertex][1]));
        let half = |values: &[f64], value: f64| {
            let at = values
                .iter()
                .position(|&line| (line - value).abs() < 1e-9)
                .expect("a grid line");
            let below = if at > 0 { value - values[at - 1] } else { 0.0 };
            let above = values.get(at + 1).map_or(0.0, |&line| line - value);
            f64::midpoint(below, above)
        };
        for &vertex in &top {
            let [along_x, along_y, _] = self.vertices[vertex];
            area.insert(vertex, half(&xs, along_x) * half(&ys, along_y));
        }
        let total: f64 = area.values().sum();
        for (vertex, share) in area {
            forces[3 * vertex + 2] = -LOAD * share / total;
        }
        forces
    }
}

fn sorted(values: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut values: Vec<f64> = values.collect();
    values.sort_by(f64::total_cmp);
    values.dedup_by(|first, second| (*first - *second).abs() < 1e-9);
    values
}

/// The interlock on a grid no coarser than `step` mm: solved to
/// convergence, the load carried to the clamp, no slave node through its
/// master surface and no closed node pulling.
fn turns_onto_its_contacts(step: f64) {
    let model = interlock(step);
    let (dofs, values) = model.clamp();
    let forces = model.load();
    let solver = ContactCg::from_picked_surfaces(
        &model.mesh,
        &model.contacts(),
        None,
        CgSettings {
            relative_tolerance: TOLERANCE,
            max_iterations: 20_000,
            stopping: StoppingRule::ResidualNorm,
        },
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the picked surfaces make contacts");
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &forces,
        NewtonSettings {
            increments: 1,
            // The app's limit (ACTIVE_SET_LIMIT in web/src/lib/solve/contactRun.ts).
            max_iterations: 50,
            tolerance: TOLERANCE,
        },
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let (solution, _, solver) = run.into_parts().expect("converged");
    let state = solver.state().expect("settled");
    println!(
        "interlock on {step} mm: {:?} active-set iterations, {} of {} slave nodes touching, contact force \
         {:.3}, {} faces grown",
        solution
            .increments
            .iter()
            .map(|increment| increment.iterations)
            .collect::<Vec<_>>(),
        state.closed.iter().filter(|&&closed| closed).count(),
        state.nodes.len(),
        state.force(),
        state.grown_faces
    );

    // The clip is held by contact alone, so the clamp's reaction is the
    // load: the bodies' stiffness sums to zero over a rigid translation, so
    // the internal force on the clamped DOFs is what every other DOF's
    // load and contact force leaves, and the contact forces cancel between
    // the bodies. The springs that hold a loose body left the balance at
    // convergence and carry none of it.
    let mut reaction = [0.0; 3];
    for &dof in &dofs {
        reaction[dof as usize % 3] += solution.internal_force[dof as usize];
    }
    for (axis, expected) in [0.0, 0.0, LOAD].into_iter().enumerate() {
        assert!(
            (reaction[axis] - expected).abs() <= 1e-4 * LOAD,
            "clamp reaction {reaction:?} for a {LOAD} N load"
        );
    }

    // No slave node is through its master surface, beyond the solve's
    // tolerance on the displacement, and no closed node pulls.
    let reach = solution
        .displacements
        .iter()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    let deepest = state.gap.iter().copied().fold(f64::INFINITY, f64::min);
    assert!(
        deepest >= -TOLERANCE * reach,
        "a slave node {:.3e} mm behind its master surface",
        -deepest
    );
    assert!(
        state.pressure.iter().all(|&pressure| pressure >= 0.0),
        "a closed node pulls"
    );
    assert!(deepest < GAP, "the clip came to rest on its contacts");
}

/// Before KOF-594, an iterate under a passing active set swung the clip a
/// millimetre into the bracket's base, the contacts grew there, and the
/// solve failed: "contact pair 4: no node of either surface lies opposite
/// the other — the two surfaces do not face each other".
#[test]
fn the_hook_interlock_does_not_grow_a_contact_whose_faces_do_not_face() {
    turns_onto_its_contacts(0.8);
}

/// Before KOF-594, the active set on this grid settled after swings that
/// grew the contacts over 927 faces where the bodies never meet, with a
/// contact force of 6.6e7 N for the 100 N load.
#[test]
fn the_hook_interlock_carries_its_load_without_contacts_grown_by_a_swing() {
    turns_onto_its_contacts(1.0);
}
