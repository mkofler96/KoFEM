// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for finding the CAD faces a joint or a bolt sits on
//! (`kofem_fem::round_faces`).

use kofem_fem::round_faces::{bolt_holes, faces_around, Bolt, RoundFace, RoundKind};
use wasm_bindgen::prelude::*;

use crate::to_js;

/// The round CAD faces of a part or an assembly.
#[wasm_bindgen]
#[derive(Default)]
pub struct RoundFaces {
    faces: Vec<RoundFace>,
}

/// What holds a bolt, and the bodies it goes through without being held.
#[wasm_bindgen]
pub struct BoltHoles {
    inner: kofem_fem::round_faces::BoltHoles,
}

fn point(values: &[f64], what: &str) -> Result<[f64; 3], JsError> {
    values
        .try_into()
        .map_err(|_| JsError::new(&format!("{what} has {} numbers, not 3", values.len())))
}

#[wasm_bindgen]
impl RoundFaces {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds CAD face `id`: the two points of its axis where it starts and ends
    /// (6 numbers), its radius at each, whether it is a hole, and the bodies it
    /// bounds.
    ///
    /// # Errors
    /// Ends or radii of the wrong length.
    pub fn add(
        &mut self,
        id: u32,
        cone: bool,
        ends: &[f64],
        radii: &[f64],
        hollow: bool,
        bodies: Vec<u32>,
    ) -> Result<(), JsError> {
        let (from, to) = ends.split_at(ends.len() / 2);
        self.faces.push(RoundFace {
            id,
            kind: if cone {
                RoundKind::Cone
            } else {
                RoundKind::Cylinder
            },
            from: point(from, "the start of a round face")?,
            to: point(to, "the end of a round face")?,
            radii: radii
                .try_into()
                .map_err(|_| JsError::new("a round face has a radius at each of its two ends"))?,
            hollow,
            bodies,
        });
        Ok(())
    }

    /// See `kofem_fem::round_faces::faces_around`.
    ///
    /// # Errors
    /// An axis without a direction.
    #[wasm_bindgen]
    pub fn around(&self, at: &[f64], axis: &[f64]) -> Result<Vec<u32>, JsError> {
        faces_around(
            &self.faces,
            point(at, "the joint")?,
            point(axis, "its axis")?,
        )
        .map_err(|error| to_js(&error))
    }

    /// See `kofem_fem::round_faces::bolt_holes`.
    ///
    /// # Errors
    /// A bolt without a length or a radius.
    #[wasm_bindgen(js_name = boltHoles)]
    pub fn bolt_holes(&self, from: &[f64], to: &[f64], radius: f64) -> Result<BoltHoles, JsError> {
        let bolt = Bolt {
            from: point(from, "the start of the bolt")?,
            to: point(to, "the end of the bolt")?,
            radius,
        };
        bolt_holes(&self.faces, &bolt)
            .map(|inner| BoltHoles { inner })
            .map_err(|error| to_js(&error))
    }
}

#[wasm_bindgen]
impl BoltHoles {
    /// The CAD faces that hold the bolt.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn faces(&self) -> Vec<u32> {
        self.inner.faces.clone()
    }

    /// The bodies it goes through without being held.
    #[wasm_bindgen(getter, js_name = looseBodies)]
    #[must_use]
    pub fn loose_bodies(&self) -> Vec<u32> {
        self.inner.loose.iter().map(|loose| loose.body).collect()
    }

    /// The radius (mm) of the hole in each of them.
    #[wasm_bindgen(getter, js_name = looseRadii)]
    #[must_use]
    pub fn loose_radii(&self) -> Vec<f64> {
        self.inner.loose.iter().map(|loose| loose.radius).collect()
    }
}
