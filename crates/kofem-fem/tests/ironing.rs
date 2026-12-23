// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The frictionless 2D ironing benchmark of Duong, De Lorenzis & Sauer,
//! "A segmentation-free isogeometric extended mortar contact method",
//! Comput. Mech. 63 (2019) 383–407, §8.2, Figs. 10–11, openly at
//! <https://arxiv.org/abs/1712.01179>: a half-cylinder of radius 1 (E = 3)
//! is pressed 0.6 into a 10 × 2 slab (E = 1), both compressible Neo-Hookean
//! with ν = 0.3 in plane strain, then slid along it.
//!
//! Plane strain is one layer of tetrahedra with every out-of-plane
//! displacement held. The die keeps a small hole at its centre, as
//! Fahrendorf & De Lorenzis model it (arXiv:2204.00338, Fig. 16); its flat
//! top is moved. The slab's bottom is held; its ends are on rollers, where
//! the paper has periodic ends. Periodic ends hold less than rollers and
//! more than free ends: at the full depth this mesh gives 0.6125 with
//! rollers and 0.5918 with free ends, the paper 0.604.
//!
//! The reference is the paper's GPFP-RBQ curve (Fig. 11), digitised from
//! the figure: the vertical reaction per unit thickness at depths 0.1 … 0.6
//! while pressing, and its band 0.5978 … 0.6075 while sliding. The paper's
//! curves come from a penalty method on NURBS-enriched surfaces; ours from
//! exact (Lagrange-multiplier) mortar contact on linear tetrahedra and
//! rollers at the ends, so they agree to that difference: within 3 % while
//! pressing (from a depth of 0.2, where the force is large enough to
//! compare), and within 2 % of the band's mean while sliding.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "test fixtures: structured meshes whose indices fit any integer type, and a fixture \
              that fails to build should abort the test"
)]

use kofem_fem::contact::ContactPair;
use kofem_fem::finite_contact::FiniteContact;
use kofem_fem::gmres::GmresSettings;
use kofem_fem::hyperelastic::TotalLagrangian;
use kofem_fem::nonlinear::{NewtonOrigin, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{AmgSettings, Isotropic, MaterialLaw, MortarFace, PreconditionerChoice, TetMesh};

/// Depth and vertical reaction per unit thickness (E₀·L₀) of the reference
/// while pressing (Fig. 11a, GPFP-RBQ).
const PRESSING: [(f64, f64); 6] = [
    (0.1, 0.058),
    (0.2, 0.132),
    (0.3, 0.226),
    (0.4, 0.337),
    (0.5, 0.464),
    (0.6, 0.604),
];

/// The band of the reference's vertical reaction while sliding (Fig. 11b,
/// GPFP-RBQ).
const SLIDING: (f64, f64) = (0.5978, 0.6075);

/// A cube as six tetrahedra around its 0–7 diagonal (corner bits x, y, z).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

const THICKNESS: f64 = 0.1;
const DIE_CENTRE: [f64; 2] = [2.0, 3.0];
const DIE_HOLE: f64 = 0.1;

/// Mesh density: slab cells along x and y, die cells around and across.
#[derive(Clone, Copy)]
struct Density {
    slab: [usize; 2],
    die: [usize; 2],
}

struct Ironing {
    mesh: TetMesh,
    points: Vec<[f64; 3]>,
    /// The die's curved surface (slave) and the slab's top (master).
    pair: ContactPair,
    first_die: usize,
}

/// One layer of hexahedral cells, `cells` = [along, across], mapped by
/// `place(along, across)` in the plane, as Kuhn tetrahedra of `material`.
fn layer(
    cells: [usize; 2],
    place: impl Fn(usize, usize) -> [f64; 2],
    material: u32,
    points: &mut Vec<[f64; 3]>,
    tets: &mut Vec<u32>,
    materials: &mut Vec<u32>,
) {
    let first = points.len();
    let [along, across] = cells;
    for depth in 0..2 {
        for row in 0..=across {
            for column in 0..=along {
                let [along_x, along_y] = place(column, row);
                points.push([along_x, along_y, THICKNESS * f64::from(depth)]);
            }
        }
    }
    let index = |column: usize, row: usize, depth: usize| {
        (first + column + (along + 1) * (row + (across + 1) * depth)) as u32
    };
    for row in 0..across {
        for column in 0..along {
            let corner =
                |bits: usize| index(column + (bits & 1), row + ((bits >> 1) & 1), bits >> 2);
            for tet in KUHN {
                tets.extend(tet.map(corner));
                materials.push(material);
            }
        }
    }
}

fn ironing(density: Density) -> Ironing {
    let mut points = Vec::new();
    let mut tets = Vec::new();
    let mut materials = Vec::new();
    let [slab_x, slab_y] = density.slab;
    layer(
        density.slab,
        |column, row| {
            [
                10.0 * column as f64 / slab_x as f64,
                2.0 * row as f64 / slab_y as f64,
            ]
        },
        0,
        &mut points,
        &mut tets,
        &mut materials,
    );
    let first_die = points.len();
    let [around, across] = density.die;
    // Along: the radius from the hole out; across: the angle from π to 2π,
    // so (radial, angular, z) is right-handed.
    layer(
        [across, around],
        |radial, angular| {
            // Geometric spacing: the cells keep their shape from the hole out.
            let radius = DIE_HOLE * DIE_HOLE.powf(-(radial as f64) / across as f64);
            let angle = std::f64::consts::PI * (1.0 + angular as f64 / around as f64);
            [
                DIE_CENTRE[0] + radius * angle.cos(),
                DIE_CENTRE[1] + radius * angle.sin(),
            ]
        },
        1,
        &mut points,
        &mut tets,
        &mut materials,
    );
    let flat: Vec<f64> = points.iter().flatten().copied().collect();
    let mut mesh = TetMesh::new(
        &flat,
        &tets,
        &materials,
        vec![
            Isotropic::new(0, 1.0, 0.3).expect("slab material"),
            Isotropic::new(1, 3.0, 0.3).expect("die material"),
        ],
    )
    .expect("a valid mesh");
    mesh.set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    let on_die_surface = |node: usize| {
        node >= first_die
            && ((points[node][0] - DIE_CENTRE[0]).hypot(points[node][1] - DIE_CENTRE[1]) - 1.0)
                .abs()
                < 1e-9
    };
    let on_slab_top = |node: usize| node < first_die && (points[node][1] - 2.0).abs() < 1e-12;
    let pair = ContactPair {
        slave: faces_on(&points, &tets, on_die_surface),
        master: faces_on(&points, &tets, on_slab_top),
    };
    Ironing {
        mesh,
        points,
        pair,
        first_die,
    }
}

/// The tetrahedron faces whose corners all satisfy `on`.
fn faces_on(points: &[[f64; 3]], tets: &[u32], on: impl Fn(usize) -> bool) -> Vec<MortarFace> {
    let mut faces = Vec::new();
    for tet in tets.chunks(4) {
        for skip in 0..4 {
            let nodes: Vec<usize> = (0..4)
                .filter(|&corner| corner != skip)
                .map(|corner| tet[corner] as usize)
                .collect();
            if nodes.iter().all(|&node| on(node)) {
                let element_centroid: [f64; 3] = std::array::from_fn(|axis| {
                    tet.iter()
                        .map(|&node| points[node as usize][axis])
                        .sum::<f64>()
                        / 4.0
                });
                faces.push(MortarFace::linear(
                    nodes.clone(),
                    nodes.iter().map(|&node| points[node]).collect(),
                    element_centroid,
                ));
            }
        }
    }
    faces
}

impl Ironing {
    /// The supports with the die's top moved by (`slide`, −`press`): the
    /// slab's bottom held, its ends on rollers (or free), every node held
    /// out of plane.
    fn supports(&self, press: f64, slide: f64, rollers: bool) -> (Vec<u32>, Vec<f64>) {
        let mut held: Vec<(u32, f64)> = Vec::new();
        for (node, point) in self.points.iter().enumerate() {
            let dof = |axis: usize| (3 * node + axis) as u32;
            held.push((dof(2), 0.0));
            if node < self.first_die {
                if point[1] == 0.0 {
                    held.push((dof(0), 0.0));
                    held.push((dof(1), 0.0));
                } else if rollers && (point[0] == 0.0 || (point[0] - 10.0).abs() < 1e-12) {
                    held.push((dof(0), 0.0));
                }
            } else if (point[1] - DIE_CENTRE[1]).abs() < 1e-12 {
                held.push((dof(0), slide));
                held.push((dof(1), -press));
            }
        }
        held.into_iter().unzip()
    }

    /// The vertical force per unit thickness the die's top takes, from the
    /// internal force there.
    fn vertical_reaction(&self, internal_force: &[f64]) -> f64 {
        -(self.first_die..self.points.len())
            .filter(|&node| (self.points[node][1] - DIE_CENTRE[1]).abs() < 1e-12)
            .map(|node| internal_force[3 * node + 1])
            .sum::<f64>()
            / THICKNESS
    }
}

/// One load step from `origin` to the supports (`press`, `slide`): the
/// displacements and the vertical reaction it converges to, its Newton
/// iterations and its GMRES iterations per correction.
struct Step {
    displacements: Vec<f64>,
    reaction: f64,
    newton: usize,
    gmres: Vec<usize>,
}

/// The contact solve the load path starts with; each step hands it to the
/// next, with its active set.
fn contact(model: &Ironing) -> FiniteContact {
    FiniteContact::new(
        &model.mesh,
        std::slice::from_ref(&model.pair),
        GmresSettings {
            relative_tolerance: 1e-10,
            restart: 30,
            deflation: 10,
            max_iterations: 3_000,
        },
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
        // The share the app allows its springs.
        1e-3,
    )
    .expect("a valid contact")
}

fn step(
    model: &Ironing,
    (origin, solver): (&[f64], FiniteContact),
    press: f64,
    slide: f64,
    rollers: bool,
) -> (Step, FiniteContact) {
    let (dofs, values) = model.supports(press, slide, rollers);
    let zero = vec![0.0; model.mesh.dof_count()];
    let mut run = NewtonRun::start_from(
        TotalLagrangian::new(&model.mesh),
        solver,
        &model.mesh,
        (&dofs, &values, &zero),
        NewtonSettings {
            increments: 1,
            max_iterations: 40,
            tolerance: 1e-9,
        },
        NewtonOrigin {
            displacements: origin,
            forces: &zero,
        },
    )
    .expect("starts");
    let mut gmres = Vec::new();
    loop {
        let status = run
            .advance(usize::MAX)
            .map_err(|error| format!("press {press}, slide {slide}: {error}"))
            .expect("every step converges");
        match status {
            NewtonStatus::Converged => break,
            NewtonStatus::Iterated { .. } => gmres.push(run.solver().last_gmres_iterations()),
            NewtonStatus::Solving { .. }
            | NewtonStatus::Checking { .. }
            | NewtonStatus::Travelled { .. } => {}
        }
    }
    let (solution, _, solver) = run.into_parts().expect("converged");
    (
        Step {
            reaction: model.vertical_reaction(&solution.internal_force),
            newton: solution.increments[0].iterations,
            displacements: solution.displacements,
            gmres,
        },
        solver,
    )
}

/// (displacement, vertical reaction) along a load path.
type Curve = Vec<(f64, f64)>;

/// Press to 0.6 in `press_steps` equal steps, then slide by `slide_to` in
/// `slide_steps` equal steps; the reactions while pressing (by depth) and while sliding.
fn iron(
    density: Density,
    rollers: bool,
    press_steps: u32,
    (slide_to, slide_steps): (f64, u32),
) -> (Curve, Curve) {
    let model = ironing(density);
    let mut displacements = vec![0.0; model.mesh.dof_count()];
    let mut solver = contact(&model);
    let mut pressing = Vec::new();
    for index in 1..=press_steps {
        let press = 0.6 * f64::from(index) / f64::from(press_steps);
        let (done, carried) = step(&model, (&displacements, solver), press, 0.0, rollers);
        solver = carried;
        println!(
            "press {press:.2}: reaction {:.4}, {} Newton iterations, GMRES {:?}",
            done.reaction, done.newton, done.gmres
        );
        pressing.push((press, done.reaction));
        displacements = done.displacements;
    }
    let mut sliding = Vec::new();
    for index in 1..=slide_steps {
        let slide = slide_to * f64::from(index) / f64::from(slide_steps);
        let (done, carried) = step(&model, (&displacements, solver), 0.6, slide, rollers);
        solver = carried;
        println!(
            "slide {slide:.3}: reaction {:.4}, {} Newton iterations, GMRES {:?}",
            done.reaction, done.newton, done.gmres
        );
        sliding.push((slide, done.reaction));
        displacements = done.displacements;
    }
    (pressing, sliding)
}

const DENSITY: Density = Density {
    slab: [50, 10],
    die: [32, 12],
};

#[test]
fn ironing_matches_the_published_reaction_force_curves() {
    let (pressing, sliding) = iron(DENSITY, true, 24, (1.0, 20));
    for &(depth, reference) in &PRESSING {
        let (_, reaction) = pressing
            .iter()
            .find(|(press, _)| (press - depth).abs() < 1e-9)
            .copied()
            .expect("a step at every reference depth");
        let error = (reaction - reference) / reference;
        println!(
            "depth {depth}: {reaction:.4} vs {reference} ({:+.1} %)",
            100.0 * error
        );
        if depth >= 0.2 {
            assert!(
                error.abs() <= 0.03,
                "depth {depth}: {reaction:.4}, reference {reference}"
            );
        }
    }
    let mean_reference = f64::midpoint(SLIDING.0, SLIDING.1);
    let mean = sliding.iter().map(|(_, reaction)| reaction).sum::<f64>() / sliding.len() as f64;
    let low = sliding
        .iter()
        .map(|(_, reaction)| *reaction)
        .fold(f64::INFINITY, f64::min);
    let high = sliding
        .iter()
        .map(|(_, reaction)| *reaction)
        .fold(0.0, f64::max);
    println!(
        "sliding: mean {mean:.4} (reference {mean_reference:.4}), range {low:.4} … {high:.4} \
         (reference {} … {})",
        SLIDING.0, SLIDING.1
    );
    assert!((mean - mean_reference).abs() <= 0.02 * mean_reference);
    assert!(low >= 0.97 * SLIDING.0 && high <= 1.03 * SLIDING.1);
}
