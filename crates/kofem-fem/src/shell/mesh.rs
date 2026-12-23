// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::count::index_as_u32;
use crate::error::{FemError, SectionError};
use crate::material::Isotropic;
use crate::mesh::{cross, dot, sub};
use crate::shell::element::{facet_stiffness, laminate_facet_stiffness, FacetFrame, FacetMatrix};
use crate::shell::laminate::{FacetLaminate, Laminate, ShellSection};

/// The smallest angle a laminate facet's reference direction may make with
/// the facet normal (KOF-435 decision 2): closer to the normal, its
/// projection onto the facet, and with it the fibre direction, is decided
/// by noise.
pub const MIN_REFERENCE_ANGLE_DEG: f64 = 10.0;

/// A section of [`ShellMesh::with_sections`] as stored: an index into the
/// mesh's materials or laminates. Its facets add their own material angle.
#[derive(Debug, Clone, Copy)]
enum StoredSection {
    Homogeneous { thickness: f64, material: u32 },
    Laminate(u32),
}

/// What one facet is made of.
#[derive(Debug, Clone, Copy)]
enum FacetSection {
    /// `materials[material]` at this thickness.
    Homogeneous { thickness: f64, material: u32 },
    /// `laminates[laminate]` with its material x axis at `angle` (radians)
    /// from the facet's e1, right-handed about the facet normal.
    Laminate { laminate: u32, angle: f64 },
}

/// Largest vertex count whose shell DOF numbers (6·vertex + component) fit in
/// `u32`, the index type of the sparse matrix columns and of the JS interface.
pub const MAX_SHELL_VERTICES: usize = (u32::MAX / 6) as usize;

/// Flat triangular shell mesh with a section per facet, either a thickness
/// and an isotropic material or a laminate oriented by a reference
/// direction, validated on construction: every index is in range, every
/// facet has area, every thickness is positive, every laminate facet has a
/// fibre direction in its plane.
#[derive(Debug, Clone)]
pub struct ShellMesh {
    vertices: Vec<[f64; 3]>,
    triangles: Vec<[u32; 3]>,
    sections: Vec<FacetSection>,
    materials: Vec<Isotropic>,
    laminates: Vec<Laminate>,
    used: Vec<bool>,
}

impl ShellMesh {
    /// Build from flat arrays: `vertices` as x,y,z triples, `triangles` as
    /// three vertex indices each, one thickness per triangle, and
    /// `material_of_triangle` as an index into `materials`. Shell bodies of
    /// different gauge or material share one mesh this way.
    ///
    /// # Errors
    /// A [`FemError`] naming the first malformed array, index, facet,
    /// thickness or material reference.
    pub fn new(
        vertices: &[f64],
        triangles: &[u32],
        thickness_of_triangle: &[f64],
        material_of_triangle: &[u32],
        materials: Vec<Isotropic>,
    ) -> Result<Self, FemError> {
        let (points, elements) = geometry(vertices, triangles)?;
        if thickness_of_triangle.len() != elements.len() {
            return Err(FemError::ThicknessCount {
                count: thickness_of_triangle.len(),
                triangles: elements.len(),
            });
        }
        if material_of_triangle.len() != elements.len() {
            return Err(FemError::ShellMaterialIdCount {
                count: material_of_triangle.len(),
                triangles: elements.len(),
            });
        }
        let mut sections = Vec::with_capacity(elements.len());
        for (triangle, ids) in elements.iter().enumerate() {
            check_vertices(triangle, ids, points.len())?;
            let thickness = thickness_of_triangle[triangle];
            if !(thickness.is_finite() && thickness > 0.0) {
                return Err(FemError::Thickness {
                    triangle,
                    value: thickness,
                });
            }
            let material = material_of_triangle[triangle];
            if material as usize >= materials.len() {
                return Err(FemError::ShellMaterialOutOfRange {
                    triangle,
                    material,
                    count: materials.len(),
                });
            }
            check_area(triangle, ids, &points)?;
            sections.push(FacetSection::Homogeneous {
                thickness,
                material,
            });
        }
        Ok(Self::assemble(
            points,
            elements,
            sections,
            materials,
            Vec::new(),
        ))
    }

    /// Build from flat arrays with a section per facet: `vertices` and
    /// `triangles` as for [`ShellMesh::new`], `section_of_triangle` as an
    /// index into `sections`, and `reference_directions` as one x,y,z
    /// material reference direction per triangle. A laminate facet's
    /// material x axis is that direction projected onto the facet, and its
    /// plies are turned from there about the facet normal (the right-hand
    /// normal of its corner order); its first ply is on the side opposite
    /// that normal. A homogeneous facet is isotropic in its plane and does
    /// not read its direction.
    ///
    /// # Errors
    /// A [`FemError`] naming the first malformed array, index, facet,
    /// thickness or section reference, or the first laminate facet whose
    /// reference direction is not a finite non-zero vector at least
    /// [`MIN_REFERENCE_ANGLE_DEG`] from its normal.
    pub fn with_sections(
        vertices: &[f64],
        triangles: &[u32],
        section_of_triangle: &[u32],
        sections: Vec<ShellSection>,
        reference_directions: &[f64],
    ) -> Result<Self, FemError> {
        let (points, elements) = geometry(vertices, triangles)?;
        if section_of_triangle.len() != elements.len() {
            return Err(FemError::ShellSectionIdCount {
                count: section_of_triangle.len(),
                triangles: elements.len(),
            });
        }
        if reference_directions.len() != 3 * elements.len() {
            return Err(FemError::ReferenceDirectionCount {
                count: reference_directions.len(),
                triangles: elements.len(),
            });
        }
        // Each section becomes a material or a laminate, kept in its own
        // list, so a homogeneous facet is exactly what `new` builds.
        let mut materials = Vec::new();
        let mut laminates = Vec::new();
        let stored: Vec<StoredSection> = sections
            .into_iter()
            .map(|section| match section {
                ShellSection::Homogeneous {
                    thickness,
                    material,
                } => {
                    materials.push(material);
                    StoredSection::Homogeneous {
                        thickness,
                        material: index_as_u32(materials.len() - 1),
                    }
                }
                ShellSection::Laminate(laminate) => {
                    laminates.push(laminate);
                    StoredSection::Laminate(index_as_u32(laminates.len() - 1))
                }
            })
            .collect();
        let directions = reference_directions.as_chunks::<3>().0;
        let mut facet_sections = Vec::with_capacity(elements.len());
        for (triangle, ids) in elements.iter().enumerate() {
            check_vertices(triangle, ids, points.len())?;
            let section = section_of_triangle[triangle];
            let Some(&stored_section) = stored.get(section as usize) else {
                return Err(FemError::ShellSectionOutOfRange {
                    triangle,
                    section,
                    count: stored.len(),
                });
            };
            if let StoredSection::Homogeneous { thickness, .. } = stored_section {
                if !(thickness.is_finite() && thickness > 0.0) {
                    return Err(FemError::Thickness {
                        triangle,
                        value: thickness,
                    });
                }
            }
            check_area(triangle, ids, &points)?;
            facet_sections.push(match stored_section {
                StoredSection::Homogeneous {
                    thickness,
                    material,
                } => FacetSection::Homogeneous {
                    thickness,
                    material,
                },
                StoredSection::Laminate(laminate) => FacetSection::Laminate {
                    laminate,
                    angle: material_angle(
                        triangle,
                        section,
                        &ids.map(|vertex| points[vertex as usize]),
                        directions[triangle],
                    )?,
                },
            });
        }
        Ok(Self::assemble(
            points,
            elements,
            facet_sections,
            materials,
            laminates,
        ))
    }

    fn assemble(
        vertices: Vec<[f64; 3]>,
        triangles: Vec<[u32; 3]>,
        sections: Vec<FacetSection>,
        materials: Vec<Isotropic>,
        laminates: Vec<Laminate>,
    ) -> Self {
        // A vertex no facet uses carries no stiffness, so the solve holds it.
        let mut used = vec![false; vertices.len()];
        for ids in &triangles {
            for &vertex in ids {
                used[vertex as usize] = true;
            }
        }
        Self {
            vertices,
            triangles,
            sections,
            materials,
            laminates,
            used,
        }
    }

    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.vertices.len()
    }

    #[must_use]
    pub fn vertices(&self) -> &[[f64; 3]] {
        &self.vertices
    }

    /// Whether any facet uses `vertex`.
    #[must_use]
    pub fn is_used(&self, vertex: usize) -> bool {
        self.used[vertex]
    }

    /// Per vertex, whether any facet uses it.
    #[must_use]
    pub fn used_vertices(&self) -> &[bool] {
        &self.used
    }

    /// Vertices that no facet uses.
    #[must_use]
    pub fn unused_vertex_count(&self) -> usize {
        self.used.iter().filter(|&&used| !used).count()
    }

    #[must_use]
    pub fn triangles(&self) -> &[[u32; 3]] {
        &self.triangles
    }

    /// Corner coordinates of facet `triangle`.
    #[must_use]
    pub fn corners(&self, triangle: usize) -> [[f64; 3]; 3] {
        self.triangles[triangle].map(|vertex| self.vertices[vertex as usize])
    }

    /// The facet's thickness: its homogeneous section's, or the sum of its
    /// laminate's plies.
    #[must_use]
    pub fn thickness(&self, triangle: usize) -> f64 {
        match self.sections[triangle] {
            FacetSection::Homogeneous { thickness, .. } => thickness,
            FacetSection::Laminate { laminate, .. } => {
                self.laminates[laminate as usize].thickness()
            }
        }
    }

    /// The isotropic material of a homogeneous facet; a laminate facet has
    /// none.
    #[must_use]
    pub fn material(&self, triangle: usize) -> Option<&Isotropic> {
        match self.sections[triangle] {
            FacetSection::Homogeneous { material, .. } => Some(&self.materials[material as usize]),
            FacetSection::Laminate { .. } => None,
        }
    }

    /// The laminate of a laminate facet with its material angle: the
    /// laminate's x axis at that angle (radians) from the facet's e1,
    /// right-handed about the facet normal. A homogeneous facet has none.
    #[must_use]
    pub fn laminate(&self, triangle: usize) -> Option<(&Laminate, f64)> {
        match self.sections[triangle] {
            FacetSection::Homogeneous { .. } => None,
            FacetSection::Laminate { laminate, angle } => {
                Some((&self.laminates[laminate as usize], angle))
            }
        }
    }

    /// Whether any facet carries a laminate.
    #[must_use]
    pub fn has_laminates(&self) -> bool {
        !self.laminates.is_empty()
    }

    /// The facet's 18×18 global stiffness for its section, with
    /// `drilling_axes` as in [`facet_stiffness`]. A homogeneous facet's is
    /// exactly [`facet_stiffness`]'s.
    #[must_use]
    pub fn facet_stiffness(&self, triangle: usize, drilling_axes: &[[f64; 3]; 3]) -> FacetMatrix {
        let corners = self.corners(triangle);
        match self.sections[triangle] {
            FacetSection::Homogeneous {
                thickness,
                material,
            } => facet_stiffness(
                &corners,
                drilling_axes,
                thickness,
                &self.materials[material as usize],
            ),
            FacetSection::Laminate { laminate, angle } => laminate_facet_stiffness(
                &corners,
                drilling_axes,
                &FacetLaminate::new(&self.laminates[laminate as usize], angle),
            ),
        }
    }
}

/// Vertex coordinates and triangle vertex ids.
type Geometry = (Vec<[f64; 3]>, Vec<[u32; 3]>);

/// The vertices and triangles of flat arrays, checked for length, size and
/// finite coordinates.
fn geometry(vertices: &[f64], triangles: &[u32]) -> Result<Geometry, FemError> {
    if !vertices.len().is_multiple_of(3) {
        return Err(FemError::VertexArrayLength {
            len: vertices.len(),
        });
    }
    if !triangles.len().is_multiple_of(3) {
        return Err(FemError::TriangleArrayLength {
            len: triangles.len(),
        });
    }
    if triangles.is_empty() {
        return Err(FemError::EmptyShellMesh);
    }
    if vertices.len() / 3 > MAX_SHELL_VERTICES {
        return Err(FemError::TooManyNodes {
            count: vertices.len() / 3,
            max: MAX_SHELL_VERTICES,
        });
    }
    if let Some(&value) = vertices.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "a vertex coordinate",
            value,
        });
    }
    // The lengths were checked above, so there is no remainder to drop.
    Ok((
        vertices.as_chunks::<3>().0.to_vec(),
        triangles.as_chunks::<3>().0.to_vec(),
    ))
}

fn check_vertices(triangle: usize, ids: &[u32; 3], count: usize) -> Result<(), FemError> {
    match ids.iter().find(|&&vertex| vertex as usize >= count) {
        Some(&vertex) => Err(FemError::TriangleVertexOutOfRange {
            triangle,
            vertex,
            count,
        }),
        None => Ok(()),
    }
}

fn check_area(triangle: usize, ids: &[u32; 3], points: &[[f64; 3]]) -> Result<(), FemError> {
    if is_degenerate(&ids.map(|vertex| points[vertex as usize])) {
        Err(FemError::DegenerateTriangle { triangle })
    } else {
        Ok(())
    }
}

/// The angle (radians) from a facet's e1 to its reference direction
/// projected onto the facet, right-handed about the facet normal.
fn material_angle(
    triangle: usize,
    section: u32,
    corners: &[[f64; 3]; 3],
    direction: [f64; 3],
) -> Result<f64, FemError> {
    let length = dot(direction, direction).sqrt();
    if !(length.is_finite() && length > 0.0) {
        return Err(SectionError::ReferenceDirection {
            triangle,
            section,
            direction,
        }
        .into());
    }
    let [e1, e2, normal] = FacetFrame::new(corners).axes;
    let along = dot(direction, normal) / length;
    // The angle to the normal line, 0° to 90°, either side of the facet.
    let angle = along.abs().min(1.0).acos().to_degrees();
    if angle < MIN_REFERENCE_ANGLE_DEG {
        return Err(SectionError::ReferenceAlongNormal {
            triangle,
            section,
            angle,
            limit: MIN_REFERENCE_ANGLE_DEG,
        }
        .into());
    }
    // The in-plane part of the direction is (d·e1, d·e2).
    Ok(dot(direction, e2).atan2(dot(direction, e1)))
}

/// Whether a facet's area is negligible against the square of its longest
/// edge — a relative test, so it does not depend on the model's units.
fn is_degenerate(corners: &[[f64; 3]; 3]) -> bool {
    let first = sub(corners[1], corners[0]);
    let second = sub(corners[2], corners[0]);
    let third = sub(corners[2], corners[1]);
    let normal = cross(first, second);
    let twice_area = dot(normal, normal).sqrt();
    let longest = dot(first, first)
        .max(dot(second, second))
        .max(dot(third, third));
    // A NaN area counts as degenerate too.
    twice_area.partial_cmp(&(1e-12 * longest)) != Some(std::cmp::Ordering::Greater)
}
