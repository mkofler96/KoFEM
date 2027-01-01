// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The results of a Shell body, carried from the mid-surface it was solved on
//! to the nodes and elements of the solid it is drawn on (KOF-637).
//!
//! **Displacement.** Each solid node x is carried rigidly by its nearest
//! mid-surface node m: u(x) = u(m) + θ(m) × (x − m). Across the thickness this
//! is the Kirchhoff section motion u₀ + z·θ × n the shell was solved with, so
//! the faces of a bent wall show ±θ·t/2. The offset is the whole x − m, not
//! its part along the normal alone: a face node rarely lies exactly over a
//! mid-surface node, and without the part along the wall a rigid turn of the
//! body would not show as one.
//!
//! **Stress.** An element the shells replaced shows the worst surface von
//! Mises stress of the facets around the mid-surface node nearest its
//! centroid, and at each corner the mean stress tensor of the facets around
//! the mid-surface node nearest that corner.
//!
//! What the solve kept as solid keeps its own results.

use std::collections::{BTreeSet, HashMap};

use kofem_fem::count_as_f64;
use kofem_fem::extremum::largest;

use crate::error::ShellizeError;
use crate::geometry::{add, checked_groups, checked_vertices, cross, scale, sub, Vec3};
use crate::locator::ShellNodeLocator;

/// Six components of a stress tensor: σxx, σyy, σzz, τxy, τyz, τzx.
type Tensor = [f64; 6];

/// The solid a Shell body belongs to and the model that was solved for it, as
/// flat arrays.
#[derive(Debug, Clone, Copy)]
pub struct ResultMapInput<'a> {
    /// x, y, z per node of the solid model.
    pub vertices: &'a [f64],
    /// Four nodes per tet of the solid model.
    pub tets: &'a [u32],
    /// The tets the shells replaced.
    pub wall_tets: &'a [u32],
    /// x, y, z per node of the solved model.
    pub solved_vertices: &'a [f64],
    /// Two values per solid node that was solved as itself: the node, and its
    /// node in the solved model.
    pub kept: &'a [u32],
    /// The solved node of each mid-surface node.
    pub shell_nodes: &'a [u32],
    /// Three mid-surface nodes per facet.
    pub facets: &'a [u32],
}

/// The solved node a solid node moves with, and its offset from it.
#[derive(Debug, Clone, Copy)]
struct Carrier {
    solved: usize,
    offset: Vec3,
}

/// Where an element of the solid model takes its stress from.
#[derive(Debug, Clone, Copy)]
enum StressSource {
    /// The next tet the solve kept as solid; they keep their order.
    Solid,
    /// The facets around the mid-surface node nearest the centroid, and
    /// around the one nearest each corner.
    Shell {
        centroid: usize,
        corners: [usize; 4],
    },
}

/// Carries the results of a shell or mixed solve to the solid model.
#[derive(Debug, Clone)]
pub struct ShellResultMap {
    carriers: Vec<Carrier>,
    sources: Vec<StressSource>,
    /// Mid-surface nodes per facet.
    facets: Vec<[usize; 3]>,
    shell_node_count: usize,
    solved_count: usize,
}

fn checked_indices(
    indices: &[u32],
    count: usize,
    what: &'static str,
) -> Result<Vec<usize>, ShellizeError> {
    Ok(checked_groups::<1>(indices, count, what)?
        .into_iter()
        .flatten()
        .collect())
}

fn check_count(what: &'static str, len: usize, expected: usize) -> Result<(), ShellizeError> {
    if len == expected {
        return Ok(());
    }
    Err(ShellizeError::ArrayCount {
        what,
        len,
        expected,
    })
}

/// The solved node of every solid node solved as itself.
fn kept_nodes(
    pairs: &[u32],
    node_count: usize,
    solved_count: usize,
) -> Result<HashMap<usize, usize>, ShellizeError> {
    const WHAT: &str = "kept node array";
    let mut kept = HashMap::new();
    for [node, solved] in checked_groups::<2>(pairs, usize::MAX, WHAT)? {
        for (vertex, count) in [(node, node_count), (solved, solved_count)] {
            if vertex >= count {
                return Err(ShellizeError::VertexOutOfRange {
                    what: WHAT,
                    vertex,
                    count,
                });
            }
        }
        if let Some(first) = kept.insert(node, solved).filter(|&first| first != solved) {
            return Err(ShellizeError::NodeKeptTwice {
                node,
                solved: [first, solved],
            });
        }
    }
    Ok(kept)
}

impl ShellResultMap {
    /// Find, for every node and element of the solid model, where its result
    /// comes from.
    ///
    /// # Errors
    /// A malformed or non-finite array, an index out of range, a solid node
    /// kept as two different solved nodes, a mid-surface
    /// without nodes or facets, or a solid node or element whose nearest
    /// mid-surface node no facet uses: it has no result to give, and a zero
    /// would read as a real one (KOF-463).
    pub fn new(input: &ResultMapInput) -> Result<Self, ShellizeError> {
        let vertices = checked_vertices(input.vertices)?;
        let solved = checked_vertices(input.solved_vertices)?;
        let tets = checked_groups::<4>(input.tets, vertices.len(), "tetrahedron array")?;
        let wall_tets: BTreeSet<usize> =
            checked_indices(input.wall_tets, tets.len(), "shelled tetrahedron array")?
                .into_iter()
                .collect();
        let shell_nodes = checked_indices(input.shell_nodes, solved.len(), "shell node array")?;
        let facets = checked_groups::<3>(input.facets, shell_nodes.len(), "shell triangle array")?;
        let kept = kept_nodes(input.kept, vertices.len(), solved.len())?;

        let locator = ShellNodeLocator::new(
            shell_nodes.iter().map(|&node| solved[node]).collect(),
            &facets,
        )?;
        let mut in_facet = vec![false; shell_nodes.len()];
        for &node in facets.iter().flatten() {
            in_facet[node] = true;
        }
        let nearest = |what: &'static str, index: usize, point: Vec3| {
            let node = locator.nearest(point)?;
            if in_facet[node] {
                Ok(node)
            } else {
                Err(ShellizeError::NodeWithoutFacet { what, index, node })
            }
        };

        // The nearest mid-surface node of each node that needs one.
        let mut shell_node_of: Vec<Option<usize>> = vec![None; vertices.len()];
        let mut carriers = Vec::with_capacity(vertices.len());
        for (index, &point) in vertices.iter().enumerate() {
            carriers.push(if let Some(&node) = kept.get(&index) {
                Carrier {
                    solved: node,
                    offset: [0.0; 3],
                }
            } else {
                let node = nearest("node", index, point)?;
                shell_node_of[index] = Some(node);
                Carrier {
                    solved: shell_nodes[node],
                    offset: sub(point, solved[shell_nodes[node]]),
                }
            });
        }
        let mut sources = Vec::with_capacity(tets.len());
        for (element, tet) in tets.iter().enumerate() {
            if !wall_tets.contains(&element) {
                sources.push(StressSource::Solid);
                continue;
            }
            let mut corners = [0; 4];
            for (corner, &vertex) in corners.iter_mut().zip(tet) {
                *corner = match shell_node_of[vertex] {
                    Some(node) => node,
                    // A node the retained solid shares moves with the solid,
                    // but this element still shows the shells' stress.
                    None => nearest("node", vertex, vertices[vertex])?,
                };
            }
            let sum = tet
                .iter()
                .fold([0.0; 3], |sum, &vertex| add(sum, vertices[vertex]));
            sources.push(StressSource::Shell {
                centroid: nearest("element", element, scale(sum, 0.25))?,
                corners,
            });
        }
        Ok(Self {
            carriers,
            sources,
            facets,
            shell_node_count: shell_nodes.len(),
            solved_count: solved.len(),
        })
    }

    /// The solved node each solid node moves with: itself where the solve
    /// kept it, otherwise its nearest mid-surface node. Supports and loads go
    /// to the same node.
    pub fn solved_nodes(&self) -> impl Iterator<Item = usize> + '_ {
        self.carriers.iter().map(|carrier| carrier.solved)
    }

    /// The displacement of every solid node, from the three translations and
    /// three rotations of every solved node.
    ///
    /// # Errors
    /// An array that is not three values per solved node.
    pub fn displacements(
        &self,
        translations: &[f64],
        rotations: &[f64],
    ) -> Result<Vec<f64>, ShellizeError> {
        check_count(
            "translation array",
            translations.len(),
            3 * self.solved_count,
        )?;
        check_count("rotation array", rotations.len(), 3 * self.solved_count)?;
        let translations = translations.as_chunks::<3>().0;
        let rotations = rotations.as_chunks::<3>().0;
        Ok(self
            .carriers
            .iter()
            .flat_map(|&Carrier { solved, offset }| {
                add(translations[solved], cross(rotations[solved], offset))
            })
            .collect())
    }

    /// The von Mises stress of every element, from that of every tet the
    /// solve kept and every facet (the worse of its two surfaces).
    ///
    /// # Errors
    /// An array that is not one value per kept tet, or per facet.
    pub fn von_mises(&self, solid: &[f64], facets: &[f64]) -> Result<Vec<f64>, ShellizeError> {
        check_count("facet stress array", facets.len(), self.facets.len())?;
        let mut worst = vec![0.0; self.shell_node_count];
        for (facet, &stress) in self.facets.iter().zip(facets) {
            for &node in facet {
                worst[node] = largest(worst[node], [stress]);
            }
        }
        self.per_element("solid stress array", solid, |centroid, _| worst[centroid])
    }

    /// The stress tensors at the four corners of every element, six values
    /// each, from the corner tensors of the kept tets and of the facets on
    /// one surface.
    ///
    /// The facets around a mid-surface node are averaged, as the result plot
    /// averages elements at a node: a tensor has no "worst" facet, as von
    /// Mises does.
    ///
    /// # Errors
    /// An array that is not four tensors per kept tet, or three per facet.
    pub fn corner_tensors(&self, solid: &[f64], facets: &[f64]) -> Result<Vec<f64>, ShellizeError> {
        check_count("facet tensor array", facets.len(), 18 * self.facets.len())?;
        let mut sums: Vec<(Tensor, usize)> = vec![([0.0; 6], 0); self.shell_node_count];
        for (&node, tensor) in self.facets.iter().flatten().zip(facets.as_chunks::<6>().0) {
            let (sum, count) = &mut sums[node];
            for (total, value) in sum.iter_mut().zip(tensor) {
                *total += value;
            }
            *count += 1;
        }
        // `new` refuses a corner whose node no facet uses, so every count
        // read below is positive.
        let mean = |node: usize| {
            let (sum, count) = sums[node];
            sum.map(|total| total / count_as_f64(count))
        };
        let (solid_tets, rest) = solid.as_chunks::<24>();
        if !rest.is_empty() {
            return Err(ShellizeError::ArrayLength {
                what: "solid tensor array",
                len: solid.len(),
                stride: 24,
            });
        }
        let corners = self.per_element("solid tensor array", solid_tets, |_, corners| {
            let mut out = [0.0; 24];
            for (at, &node) in out.as_chunks_mut::<6>().0.iter_mut().zip(corners) {
                *at = mean(node);
            }
            out
        })?;
        Ok(corners.into_iter().flatten().collect())
    }

    /// One value per element: the kept tets' own from `solid`, in order, and
    /// `shell` of the nearest mid-surface nodes for the others.
    fn per_element<T: Copy>(
        &self,
        what: &'static str,
        solid: &[T],
        shell: impl Fn(usize, &[usize; 4]) -> T,
    ) -> Result<Vec<T>, ShellizeError> {
        let kept = self
            .sources
            .iter()
            .filter(|source| matches!(source, StressSource::Solid))
            .count();
        check_count(what, solid.len(), kept)?;
        let mut own = solid.iter();
        Ok(self
            .sources
            .iter()
            .filter_map(|source| match source {
                StressSource::Solid => own.next().copied(),
                StressSource::Shell { centroid, corners } => Some(shell(*centroid, corners)),
            })
            .collect())
    }
}
