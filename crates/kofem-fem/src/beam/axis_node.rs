// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A coupling's reference point on a beam's axis is a node of that beam
//! (KOF-658): a bolt modelled as a beam, through a bore or an open slot, is
//! tied to the surface it bears on at the bolt's own node there. The beam's
//! elements are split to pass through the point: the run between the nodes
//! that must stay (the beam's ends and other couplings' nodes) is meshed
//! again either side of it ([`beam_axis_points`]) at the run's own element
//! size, so no element is left much shorter than the others.
//!
//! Tolerances are a fraction of the beam's length, the one the app finds a
//! beam's end nodes to.

use crate::beam::element::beam_error;
use crate::beam::face_section::beam_axis_points;
use crate::FemError;

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|k| lhs[k] - rhs[k])
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

fn norm(vector: [f64; 3]) -> f64 {
    dot(vector, vector).sqrt()
}

/// An axis from `start` to `end`, and where a point lies against it.
struct Axis {
    start: [f64; 3],
    direction: [f64; 3],
    length: f64,
}

impl Axis {
    fn new(start: [f64; 3], end: [f64; 3]) -> Result<Self, FemError> {
        let span = sub(end, start);
        let length = norm(span);
        if !(length.is_finite() && length > 0.0) {
            return Err(beam_error(format!(
                "the beam axis from {start:?} to {end:?} has no length"
            )));
        }
        Ok(Self {
            start,
            direction: span.map(|value| value / length),
            length,
        })
    }

    /// The distance along the axis of `point`'s foot, and the foot.
    fn foot(&self, point: [f64; 3]) -> (f64, [f64; 3]) {
        let along = dot(sub(point, self.start), self.direction);
        (
            along,
            std::array::from_fn(|k| self.start[k] + along * self.direction[k]),
        )
    }

    /// `along` lies strictly between the ends, by more than `slack`.
    fn inside(&self, along: f64, slack: f64) -> bool {
        along > slack && along < self.length - slack
    }
}

/// Where `point` lies on the axis from `start` to `end`: its distance along
/// the axis from `start`, when it lies on the axis strictly between the ends,
/// both within `tolerance` of the axis's length. A point at an end is that
/// end's joint to its face, not a point inside the beam.
///
/// # Errors
/// [`FemError::Beam`] for an axis of no length.
pub fn axis_station(
    start: [f64; 3],
    end: [f64; 3],
    point: [f64; 3],
    tolerance: f64,
) -> Result<Option<f64>, FemError> {
    let axis = Axis::new(start, end)?;
    let slack = tolerance * axis.length;
    let (along, foot) = axis.foot(point);
    Ok((norm(sub(point, foot)) <= slack && axis.inside(along, slack)).then_some(along))
}

/// The point of the axis from `start` to `end` nearest `point`, when it lies
/// strictly between the ends (within `tolerance` of the axis's length) and
/// no farther than `reach` from `point`: where a coupling on a surface whose
/// centroid is `point` and whose extent is `reach` may tie into the beam.
///
/// # Errors
/// [`FemError::Beam`] for an axis of no length.
pub fn nearest_axis_point(
    start: [f64; 3],
    end: [f64; 3],
    point: [f64; 3],
    reach: f64,
    tolerance: f64,
) -> Result<Option<[f64; 3]>, FemError> {
    let axis = Axis::new(start, end)?;
    let (along, foot) = axis.foot(point);
    Ok(
        (axis.inside(along, tolerance * axis.length) && norm(sub(point, foot)) <= reach)
            .then_some(foot),
    )
}

/// How a beam changes to pass through a reference point ([`thread_axis_node`]).
/// Nodes are numbered as the call gave them, then the reference point, then
/// [`AxisNode::new_nodes`] in order.
#[derive(Debug, Clone, PartialEq)]
pub struct AxisNode {
    /// The beam's nodes no element uses any more, from start to end.
    pub removed_nodes: Vec<usize>,
    /// The beam's elements replaced, by index, ascending.
    pub removed_elements: Vec<usize>,
    /// The nodes added, from start to end.
    pub new_nodes: Vec<[f64; 3]>,
    /// The elements that replace them, from start to end, each oriented
    /// from start to end.
    pub new_elements: Vec<[usize; 2]>,
}

/// The beam's nodes from its start to its end: its elements, each oriented
/// from start to end as the beam mesher makes them, must form one open chain.
fn chain(node_count: usize, elements: &[[usize; 2]]) -> Result<Vec<usize>, FemError> {
    let mut next = vec![None; node_count];
    let mut has_previous = vec![false; node_count];
    for &[from, to] in elements {
        if from >= node_count || to >= node_count {
            return Err(beam_error(format!(
                "the beam element ({from}, {to}) names a node past its {node_count} nodes"
            )));
        }
        if next[from].is_some() || has_previous[to] {
            return Err(beam_error(format!(
                "the beam's element ({from}, {to}) joins a node that more than two of its \
                 elements join — the beam is not one chain"
            )));
        }
        next[from] = Some(to);
        has_previous[to] = true;
    }
    let starts: Vec<usize> = (0..node_count)
        .filter(|&node| next[node].is_some() && !has_previous[node])
        .collect();
    let [first] = starts[..] else {
        return Err(beam_error(format!(
            "the beam's elements form {} chains, not one",
            starts.len()
        )));
    };
    let mut nodes = vec![first];
    let mut current = first;
    while let Some(following) = next[current] {
        nodes.push(following);
        current = following;
    }
    if nodes.len() != elements.len() + 1 {
        return Err(beam_error(
            "the beam's elements close a loop — the beam is not one chain".to_owned(),
        ));
    }
    Ok(nodes)
}

/// Split a beam to pass through `point` on its axis strictly between its
/// ends. `nodes` and `elements` are the beam's (elements as pairs of node
/// indices); `pinned` are the nodes that stay where they are besides the
/// beam's ends (other couplings' reference nodes). A plain node at the point
/// gives its place to the point; otherwise the run between the pinned nodes
/// either side is meshed again at its longest element's length, from the run's
/// start to the point and from the point to the run's end.
///
/// # Errors
/// [`FemError::Beam`] when the elements are not one open chain, the point is
/// not on the axis between the ends, or it lies at a node that stays.
pub fn thread_axis_node(
    nodes: &[[f64; 3]],
    elements: &[[usize; 2]],
    point: [f64; 3],
    pinned: &[usize],
    tolerance: f64,
) -> Result<AxisNode, FemError> {
    let chain = chain(nodes.len(), elements)?;
    let (first, last) = (chain[0], chain[chain.len() - 1]);
    let axis = Axis::new(nodes[first], nodes[last])?;
    let slack = tolerance * axis.length;
    let Some(along) = axis_station(nodes[first], nodes[last], point, tolerance)? else {
        return Err(beam_error(format!(
            "the point {point:?} is not on the beam's axis between its ends"
        )));
    };
    let station: Vec<f64> = chain.iter().map(|&node| axis.foot(nodes[node]).0).collect();
    let stays = |k: usize| k == 0 || k == chain.len() - 1 || pinned.contains(&chain[k]);
    let reference = nodes.len();

    if let Some(same) = station
        .iter()
        .position(|value| (value - along).abs() <= slack)
    {
        let taken = chain[same];
        if stays(same) {
            return Err(beam_error(format!(
                "the point {point:?} lies at the beam's node {taken}, which stays where it is"
            )));
        }
        let removed_elements: Vec<usize> = (0..elements.len())
            .filter(|&index| elements[index].contains(&taken))
            .collect();
        let new_elements = removed_elements
            .iter()
            .map(|&index| elements[index].map(|node| if node == taken { reference } else { node }))
            .collect();
        return Ok(AxisNode {
            removed_nodes: vec![taken],
            removed_elements,
            new_nodes: Vec::new(),
            new_elements,
        });
    }

    let from = (1..chain.len())
        .take_while(|&k| station[k] < along)
        .fold(0, |from, k| if stays(k) { k } else { from });
    // The beam's last node stays, so the run ends at or before it.
    let mut to = from + 1;
    while !stays(to) {
        to += 1;
    }
    let run = &chain[from..=to];
    let removed_elements: Vec<usize> = (0..elements.len())
        .filter(|&index| elements[index].iter().all(|node| run.contains(node)))
        .collect();
    let size = removed_elements
        .iter()
        .map(|&index| {
            let [start, end] = elements[index];
            norm(sub(nodes[end], nodes[start]))
        })
        .fold(0.0, f64::max);

    let before = beam_axis_points(nodes[chain[from]], point, size)?;
    let after = beam_axis_points(point, nodes[chain[to]], size)?;
    let new_nodes: Vec<[f64; 3]> = before[1..before.len() - 1]
        .iter()
        .chain(&after[1..after.len() - 1])
        .copied()
        .collect();
    // The added nodes follow the reference point: those before it, then
    // those after it.
    let first_after = reference + before.len() - 1;
    let path: Vec<usize> = std::iter::once(chain[from])
        .chain(reference + 1..first_after)
        .chain(std::iter::once(reference))
        .chain(first_after..reference + 1 + new_nodes.len())
        .chain(std::iter::once(chain[to]))
        .collect();
    Ok(AxisNode {
        removed_nodes: chain[from + 1..to].to_vec(),
        removed_elements,
        new_nodes,
        new_elements: path.windows(2).map(|pair| [pair[0], pair[1]]).collect(),
    })
}
