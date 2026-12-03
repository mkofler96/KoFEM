// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::beam::element::{length, BeamSection};
use crate::error::FemError;
use crate::material::Isotropic;
use crate::mesh::{cross, dot, sub};

/// Largest vertex count whose beam DOF numbers (6·vertex + component) fit in
/// `u32`, the index type of the sparse matrix columns and of the JS interface.
pub const MAX_BEAM_VERTICES: usize = (u32::MAX / 6) as usize;

/// A mesh of two-node beam elements, each with a section, a material and
/// the direction of its section's y axis, validated on construction: every
/// index is in range, every element has length and its section's y axis
/// leaves the beam axis.
#[derive(Debug, Clone)]
pub struct BeamMesh {
    vertices: Vec<[f64; 3]>,
    elements: Vec<[u32; 2]>,
    section_y: Vec<[f64; 3]>,
    section_of_element: Vec<u32>,
    sections: Vec<BeamSection>,
    material_of_element: Vec<u32>,
    materials: Vec<Isotropic>,
    used: Vec<bool>,
}

fn beam_error(reason: String) -> FemError {
    FemError::Beam { reason }
}

/// Whether `element` has length and its section's y `direction` leaves its
/// axis by a relative margin, so the section's orientation does not hang on
/// rounding.
fn check_axis(element: usize, ends: [[f64; 3]; 2], direction: [f64; 3]) -> Result<(), FemError> {
    let span = length(ends);
    // The coordinates are finite, so the length is a number.
    if span <= 0.0 {
        return Err(beam_error(format!("element {element} has zero length")));
    }
    let across = cross(sub(ends[1], ends[0]), direction);
    if dot(across, across).sqrt() <= 1e-6 * span * dot(direction, direction).sqrt() {
        return Err(beam_error(format!(
            "element {element}: the section's y direction {direction:?} lies along the beam \
             axis, so it does not orient the section"
        )));
    }
    Ok(())
}

impl BeamMesh {
    /// Build from flat arrays: `vertices` as x,y,z triples, `elements` as
    /// two vertex indices each, `section_y` as one direction per element
    /// (x,y,z; its part across the beam axis is the section's y axis), and
    /// per element an index into `sections` and one into `materials`.
    ///
    /// # Errors
    /// [`FemError::Beam`] naming the first malformed array, index, element
    /// or section direction.
    pub fn new(
        vertices: &[f64],
        elements: &[u32],
        section_y: &[f64],
        section_of_element: &[u32],
        sections: Vec<BeamSection>,
        material_of_element: &[u32],
        materials: Vec<Isotropic>,
    ) -> Result<Self, FemError> {
        if !vertices.len().is_multiple_of(3) {
            return Err(FemError::VertexArrayLength {
                len: vertices.len(),
            });
        }
        if !elements.len().is_multiple_of(2) {
            return Err(beam_error(format!(
                "the element array has {} indices, which is not a multiple of 2",
                elements.len()
            )));
        }
        if elements.is_empty() {
            return Err(beam_error("the model has no beam elements".to_owned()));
        }
        if vertices.len() / 3 > MAX_BEAM_VERTICES {
            return Err(FemError::TooManyNodes {
                count: vertices.len() / 3,
                max: MAX_BEAM_VERTICES,
            });
        }
        if let Some(&value) = vertices
            .iter()
            .chain(section_y)
            .find(|value| !value.is_finite())
        {
            return Err(FemError::NonFinite {
                what: "a vertex coordinate or section direction",
                value,
            });
        }
        // The lengths were checked above, so there is no remainder to drop.
        let points: Vec<[f64; 3]> = vertices.as_chunks::<3>().0.to_vec();
        let pairs: Vec<[u32; 2]> = elements.as_chunks::<2>().0.to_vec();
        let count = pairs.len();
        for (what, len, per) in [
            ("section direction", section_y.len(), 3),
            ("section index", section_of_element.len(), 1),
            ("material index", material_of_element.len(), 1),
        ] {
            if len != per * count {
                return Err(beam_error(format!(
                    "{len} {what} values given for {count} elements ({per} each)"
                )));
            }
        }
        let directions: Vec<[f64; 3]> = section_y.as_chunks::<3>().0.to_vec();

        for (element, ids) in pairs.iter().enumerate() {
            for &vertex in ids {
                if vertex as usize >= points.len() {
                    return Err(beam_error(format!(
                        "element {element} references vertex {vertex}, but the mesh has {} \
                         vertices",
                        points.len()
                    )));
                }
            }
            check_axis(
                element,
                ids.map(|vertex| points[vertex as usize]),
                directions[element],
            )?;
            let section = section_of_element[element];
            if section as usize >= sections.len() {
                return Err(beam_error(format!(
                    "element {element} uses section {section}, but only {} sections are defined",
                    sections.len()
                )));
            }
            let material = material_of_element[element];
            if material as usize >= materials.len() {
                return Err(beam_error(format!(
                    "element {element} uses material {material}, but only {} materials are \
                     defined",
                    materials.len()
                )));
            }
        }

        // A vertex no element uses carries no stiffness, so the solve holds it.
        let mut used = vec![false; points.len()];
        for ids in &pairs {
            for &vertex in ids {
                used[vertex as usize] = true;
            }
        }

        Ok(Self {
            vertices: points,
            elements: pairs,
            section_y: directions,
            section_of_element: section_of_element.to_vec(),
            sections,
            material_of_element: material_of_element.to_vec(),
            materials,
            used,
        })
    }

    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.vertices.len()
    }

    #[must_use]
    pub fn vertices(&self) -> &[[f64; 3]] {
        &self.vertices
    }

    #[must_use]
    pub fn elements(&self) -> &[[u32; 2]] {
        &self.elements
    }

    /// Per vertex, whether any element uses it.
    #[must_use]
    pub fn used_vertices(&self) -> &[bool] {
        &self.used
    }

    /// Vertices that no element uses.
    #[must_use]
    pub fn unused_vertex_count(&self) -> usize {
        self.used.iter().filter(|&&used| !used).count()
    }

    /// End coordinates of `element`.
    #[must_use]
    pub fn ends(&self, element: usize) -> [[f64; 3]; 2] {
        self.elements[element].map(|vertex| self.vertices[vertex as usize])
    }

    /// The direction given for the section's y axis of `element`.
    #[must_use]
    pub fn section_y(&self, element: usize) -> [f64; 3] {
        self.section_y[element]
    }

    #[must_use]
    pub fn section(&self, element: usize) -> &BeamSection {
        &self.sections[self.section_of_element[element] as usize]
    }

    #[must_use]
    pub fn material(&self, element: usize) -> &Isotropic {
        &self.materials[self.material_of_element[element] as usize]
    }
}
