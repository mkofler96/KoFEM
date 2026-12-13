// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The element count the Mesh panel shows before meshing, and the one the app
//! asks about above a threshold (KOF-618): measured on the display
//! tessellation, body by body, at each body's own size.

use kofem_fem::mesh_estimate::{estimate_elements, BodyMeshing, BodySize, Tessellation};
use kofem_fem::{index_as_u32, FemError};

/// A box's twelve triangles by local corner: four bottom, then four top.
const TRIANGLES: [[u32; 3]; 12] = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [3, 7, 6],
    [3, 6, 2],
    [0, 4, 7],
    [0, 7, 3],
    [1, 2, 6],
    [1, 6, 5],
];

/// A box from `start` along the x axis as the engine tessellates one: outward
/// triangles, two per face, face ids counted on from `first_face`.
struct Boxes {
    points: Vec<f64>,
    triangles: Vec<u32>,
    bodies: Vec<u32>,
    faces: Vec<u32>,
}

impl Boxes {
    fn new() -> Self {
        Self {
            points: Vec::new(),
            triangles: Vec::new(),
            bodies: Vec::new(),
            faces: Vec::new(),
        }
    }

    fn add(mut self, start: f64, [sx, sy, sz]: [f64; 3], body: u32, first_face: u32) -> Self {
        let base = index_as_u32(self.points.len() / 3);
        for height in [0.0, sz] {
            for [px, py] in [
                [start, 0.0],
                [start + sx, 0.0],
                [start + sx, sy],
                [start, sy],
            ] {
                self.points.extend([px, py, height]);
            }
        }
        for (triangle, corners) in (0u32..).zip(TRIANGLES) {
            self.triangles.extend(corners.map(|corner| base + corner));
            self.bodies.push(body);
            self.faces.push(first_face + triangle / 2);
        }
        self
    }

    fn tessellation(&self) -> Tessellation<'_> {
        Tessellation {
            points: &self.points,
            triangles: &self.triangles,
            bodies: &self.bodies,
            faces: &self.faces,
        }
    }
}

fn volume(body: u32, size: f64) -> BodySize {
    BodySize {
        body,
        size,
        meshing: BodyMeshing::Volume,
    }
}

/// 6·V/h³ + 2·A/h²: the calibration of web/src/lib/meshSizing.ts.
fn count(volume: f64, area: f64, size: f64) -> f64 {
    6.0 * volume / size.powi(3) + 2.0 * area / size.powi(2)
}

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-9 * expected.abs().max(1.0),
        "{actual} != {expected}"
    );
}

// The 1000 × 100 × 100 mm beam: faces 1 (bottom, 1000 × 100) to 6.
fn beam() -> Boxes {
    Boxes::new().add(0.0, [1000.0, 100.0, 100.0], 1, 1)
}
const BEAM_VOLUME: f64 = 1e7;
const BEAM_AREA: f64 = 420_000.0;

// Two 100 mm cubes, bodies 1 (faces 1–6) and 2 (faces 7–12).
fn pair() -> Boxes {
    Boxes::new()
        .add(0.0, [100.0, 100.0, 100.0], 1, 1)
        .add(200.0, [100.0, 100.0, 100.0], 2, 7)
}
const CUBE_VOLUME: f64 = 1e6;
const CUBE_AREA: f64 = 60_000.0;

#[test]
fn one_body_at_one_size() {
    let beam = beam();
    let n = estimate_elements(&beam.tessellation(), &[volume(1, 10.0)], &[]).unwrap();
    close(n, count(BEAM_VOLUME, BEAM_AREA, 10.0));
}

#[test]
fn each_body_is_meshed_at_its_own_size() {
    let pair = pair();
    let n = estimate_elements(
        &pair.tessellation(),
        &[volume(1, 20.0), volume(2, 1.0)],
        &[],
    )
    .unwrap();
    close(
        n,
        count(CUBE_VOLUME, CUBE_AREA, 20.0) + count(CUBE_VOLUME, CUBE_AREA, 1.0),
    );
}

// The caller lists the bodies that get a volume or 2D mesh: a suppressed
// body or a beam is left out, and its triangles count for nothing.
#[test]
fn only_the_listed_bodies_count() {
    let pair = pair();
    let n = estimate_elements(&pair.tessellation(), &[volume(2, 10.0)], &[]).unwrap();
    close(n, count(CUBE_VOLUME, CUBE_AREA, 10.0));
}

#[test]
fn a_finer_face_size_adds_the_triangles_of_that_face() {
    let beam = beam();
    // Face 1, the 1000 × 100 mm bottom, at 0.5 mm.
    let n = estimate_elements(&beam.tessellation(), &[volume(1, 20.0)], &[(1, 0.5)]).unwrap();
    let rest = count(BEAM_VOLUME, BEAM_AREA - 1e5, 20.0);
    close(n, rest + 2.0 * 1e5 / 0.25);
}

#[test]
fn a_coarser_face_size_or_one_on_another_body_changes_nothing() {
    let pair = pair();
    let bodies = [volume(1, 10.0)];
    let plain = estimate_elements(&pair.tessellation(), &bodies, &[]).unwrap();
    let coarser = estimate_elements(&pair.tessellation(), &bodies, &[(1, 50.0)]).unwrap();
    let elsewhere = estimate_elements(&pair.tessellation(), &bodies, &[(7, 0.5)]).unwrap();
    close(coarser, plain);
    close(elsewhere, plain);
}

// A cut through a closed body is at most half its surface: from both sides
// the surface covers it once.
#[test]
fn a_section_on_a_cut_plane_is_at_most_half_the_surface() {
    let plate = Boxes::new().add(0.0, [200.0, 100.0, 10.0], 1, 1);
    let cut = BodySize {
        body: 1,
        size: 0.5,
        meshing: BodyMeshing::Section { basis_face: None },
    };
    let n = estimate_elements(&plate.tessellation(), &[cut], &[]).unwrap();
    close(n, 2.0 * (46_000.0 / 2.0) / 0.25);
}

// A section on a basis face is that face.
#[test]
fn a_section_on_a_face_is_the_triangles_of_that_face() {
    let plate = Boxes::new().add(0.0, [200.0, 100.0, 10.0], 1, 1);
    let on_face = |size| BodySize {
        body: 1,
        size,
        meshing: BodyMeshing::Section {
            basis_face: Some(2),
        },
    };
    let n = estimate_elements(&plate.tessellation(), &[on_face(2.0)], &[]).unwrap();
    close(n, 2.0 * 20_000.0 / 4.0);
    // The engine meshes the section at the basis face's own size where that
    // is finer (domain_sizes in engine/cpp/plane_basis.cpp).
    let refined = estimate_elements(&plate.tessellation(), &[on_face(10.0)], &[(2, 0.5)]).unwrap();
    close(refined, 2.0 * 20_000.0 / 0.25);
    let coarser = estimate_elements(&plate.tessellation(), &[on_face(2.0)], &[(2, 5.0)]).unwrap();
    close(coarser, n);
}

/// Whether the estimate refuses its input with a reason that names `about`.
fn refused(
    tessellation: &Tessellation,
    bodies: &[BodySize],
    faces: &[(u32, f64)],
    about: &str,
) -> bool {
    matches!(
        estimate_elements(tessellation, bodies, faces),
        Err(FemError::MeshEstimateInput { reason }) if reason.contains(about)
    )
}

#[test]
fn malformed_input_is_refused() {
    let beam = beam();
    let whole = beam.tessellation();
    assert!(refused(&whole, &[volume(2, 10.0)], &[], "no triangles"));
    assert!(refused(&whole, &[volume(1, 0.0)], &[], "size"));
    assert!(refused(&whole, &[volume(1, f64::NAN)], &[], "size"));
    assert!(refused(&whole, &[volume(1, 10.0)], &[(1, -1.0)], "size"));
    assert!(refused(
        &whole,
        &[volume(1, 10.0), volume(1, 5.0)],
        &[],
        "twice"
    ));
    let section_on = |face| BodySize {
        body: 1,
        size: 1.0,
        meshing: BodyMeshing::Section {
            basis_face: Some(face),
        },
    };
    assert!(refused(&whole, &[section_on(99)], &[], "face 99"));
    assert!(refused(
        &Tessellation {
            bodies: &beam.bodies[1..],
            ..whole
        },
        &[volume(1, 10.0)],
        &[],
        "bodies"
    ));
    assert!(refused(
        &Tessellation {
            faces: &beam.faces[1..],
            ..whole
        },
        &[volume(1, 10.0)],
        &[],
        "faces"
    ));
    let mut far = beam.triangles.clone();
    far[0] = 1000;
    assert!(refused(
        &Tessellation {
            triangles: &far,
            ..whole
        },
        &[volume(1, 10.0)],
        &[],
        "point"
    ));
    assert!(refused(
        &Tessellation {
            points: &beam.points[1..],
            ..whole
        },
        &[volume(1, 10.0)],
        &[],
        "x, y, z"
    ));
}

// A tessellation saved before face ids has none: it can still be estimated,
// but a face size or a basis face cannot be placed on it.
#[test]
fn without_face_ids_only_face_sizes_are_refused() {
    let beam = beam();
    let faceless = Tessellation {
        faces: &[],
        ..beam.tessellation()
    };
    close(
        estimate_elements(&faceless, &[volume(1, 10.0)], &[]).unwrap(),
        count(BEAM_VOLUME, BEAM_AREA, 10.0),
    );
    assert!(refused(
        &faceless,
        &[volume(1, 10.0)],
        &[(1, 0.5)],
        "face ids"
    ));
}
