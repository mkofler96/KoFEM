// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Linear equations that follow each other: unknowns xᵢ = Σⱼ aᵢⱼ xⱼ + bᵢ,
//! where most follow none or a few others, without cycles, and a few follow
//! each other round one. Each group that follows itself round a cycle is a
//! strongly connected component of the graph i → j (aᵢⱼ ≠ 0); in an order
//! where every component comes after those it follows, each is solved as
//! one small dense system once what it follows is known.
//!
//! The bases of a node's normals that the contact reduction and the contact
//! forces both use, [`orthonormal_span`] and [`dual_basis`], are here too, so
//! the two cannot disagree on them.
//!
//! The components are found by Tarjan's algorithm (R. Tarjan, "Depth-first
//! search and linear graph algorithms", SIAM J. Comput. 1 (1972) 146–160),
//! here without recursion.

/// The strongly connected components of the graph on `count` nodes whose
/// edges from node i are `edges(i)`, each component's nodes sorted, in an
/// order where every component comes after the components its edges reach.
pub(crate) fn strong_components<'a>(
    count: usize,
    edges: impl Fn(usize) -> &'a [usize],
) -> Vec<Vec<usize>> {
    const UNSEEN: usize = usize::MAX;
    let mut index_of = vec![UNSEEN; count];
    let mut low = vec![0; count];
    let mut on_stack = vec![false; count];
    let mut stack: Vec<usize> = Vec::new();
    let mut components = Vec::new();
    let mut next = 0;
    for root in 0..count {
        if index_of[root] != UNSEEN {
            continue;
        }
        // (node, how many of its edges have been followed)
        let mut path: Vec<(usize, usize)> = vec![(root, 0)];
        index_of[root] = next;
        low[root] = next;
        next += 1;
        stack.push(root);
        on_stack[root] = true;
        while let Some(&mut (node, ref mut followed)) = path.last_mut() {
            let out = edges(node);
            if let Some(&target) = out.get(*followed) {
                *followed += 1;
                if index_of[target] == UNSEEN {
                    index_of[target] = next;
                    low[target] = next;
                    next += 1;
                    stack.push(target);
                    on_stack[target] = true;
                    path.push((target, 0));
                } else if on_stack[target] {
                    low[node] = low[node].min(index_of[target]);
                }
                continue;
            }
            path.pop();
            if let Some(&(parent, _)) = path.last() {
                low[parent] = low[parent].min(low[node]);
            }
            if low[node] == index_of[node] {
                let mut component = Vec::new();
                while let Some(member) = stack.pop() {
                    on_stack[member] = false;
                    component.push(member);
                    if member == node {
                        break;
                    }
                }
                component.sort_unstable();
                components.push(component);
            }
        }
    }
    components
}

/// A value the equations of [`solve_components`] can be solved for: a number,
/// or a linear combination of other unknowns.
pub(crate) trait Combination: Clone {
    fn zero() -> Self;
    /// `self += factor · other`.
    fn add_scaled(&mut self, factor: f64, other: &Self);
}

impl Combination for f64 {
    fn zero() -> Self {
        0.0
    }

    fn add_scaled(&mut self, factor: f64, other: &Self) {
        *self += factor * other;
    }
}

/// Solve Σⱼ mᵢⱼ xⱼ = bᵢ, `rows[i]` the nonzero (j, mᵢⱼ) of row i, its
/// diagonal among them, `rhs[i]` = bᵢ: component by component, each once
/// those it follows are solved. Returns the unknowns of a component whose
/// matrix is singular as the error.
pub(crate) fn solve_components<T: Combination>(
    rows: &[Vec<(usize, f64)>],
    rhs: &[T],
) -> Result<Vec<T>, Vec<usize>> {
    let follows: Vec<Vec<usize>> = rows
        .iter()
        .enumerate()
        .map(|(row, entries)| {
            let mut followed: Vec<usize> = entries
                .iter()
                .filter(|&&(column, value)| column != row && value != 0.0)
                .map(|&(column, _)| column)
                .collect();
            followed.sort_unstable();
            followed.dedup();
            followed
        })
        .collect();
    let mut solved: Vec<Option<T>> = vec![None; rows.len()];
    for component in strong_components(rows.len(), |row| &follows[row]) {
        let size = component.len();
        let mut matrix = vec![vec![0.0; size]; size];
        let mut known: Vec<T> = Vec::with_capacity(size);
        for (local, &row) in component.iter().enumerate() {
            let mut value = rhs[row].clone();
            for &(column, entry) in &rows[row] {
                if entry == 0.0 {
                    continue;
                }
                if let Some(at) = component.iter().position(|&member| member == column) {
                    matrix[local][at] += entry;
                } else if let Some(other) = &solved[column] {
                    value.add_scaled(-entry, other);
                } else {
                    return Err(component);
                }
            }
            known.push(value);
        }
        let Some(inverse) = dense_inverse(&matrix) else {
            return Err(component);
        };
        for (local, &row) in component.iter().enumerate() {
            let mut value = T::zero();
            for (factor, part) in inverse[local].iter().zip(&known) {
                if *factor != 0.0 {
                    value.add_scaled(*factor, part);
                }
            }
            solved[row] = Some(value);
        }
    }
    solved
        .into_iter()
        .enumerate()
        .map(|(row, value)| value.ok_or_else(|| vec![row]))
        .collect()
}

/// A pivot below this fraction of the largest entry of its column's matrix
/// is round-off: the equations do not determine the unknowns.
const SINGULAR: f64 = 1e-12;

/// The inverse of the small dense square `matrix` (Gauss–Jordan with partial
/// pivoting), or `None` where it is singular.
pub(crate) fn dense_inverse(matrix: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let size = matrix.len();
    let scale = matrix
        .iter()
        .flatten()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    let mut work: Vec<Vec<f64>> = matrix
        .iter()
        .enumerate()
        .map(|(row, values)| {
            let mut extended = values.clone();
            extended.extend((0..size).map(|column| if row == column { 1.0 } else { 0.0 }));
            extended
        })
        .collect();
    for column in 0..size {
        let pivot = (column..size).max_by(|&first, &second| {
            work[first][column]
                .abs()
                .total_cmp(&work[second][column].abs())
        })?;
        work.swap(column, pivot);
        let lead = work[column][column];
        if !lead.is_finite() || lead.abs() <= SINGULAR * scale {
            return None;
        }
        for value in &mut work[column] {
            *value /= lead;
        }
        let pivot_row = work[column].clone();
        for (row, values) in work.iter_mut().enumerate() {
            if row == column {
                continue;
            }
            let factor = values[column];
            if factor == 0.0 {
                continue;
            }
            for (value, &lead_value) in values.iter_mut().zip(&pivot_row) {
                *value -= factor * lead_value;
            }
        }
    }
    Some(work.into_iter().map(|row| row[size..].to_vec()).collect())
}

/// The orthonormal basis of the span of `vectors` (Gram–Schmidt, in order),
/// or `None` where one of them lies within `least` (a fraction of its own
/// length) of the span of those before it.
pub(crate) fn orthonormal_span(vectors: &[[f64; 3]], least: f64) -> Option<Vec<[f64; 3]>> {
    let mut span: Vec<[f64; 3]> = Vec::with_capacity(vectors.len());
    for vector in vectors {
        let length = dot(*vector, *vector).sqrt();
        let mut rest = *vector;
        for axis in &span {
            let along = dot(rest, *axis);
            rest = std::array::from_fn(|component| rest[component] - along * axis[component]);
        }
        let size = dot(rest, rest).sqrt();
        if size.is_nan() || size <= least * length {
            return None;
        }
        span.push(rest.map(|component| component / size));
    }
    Some(span)
}

/// The dual basis of `vectors` in their span: the bₐ with v꜀ · bₐ = 1 for
/// c = a and 0 otherwise, bₐ = Σ꜀ (G⁻¹)ₐ꜀ v꜀ with G the Gram matrix; `None`
/// where G is singular.
pub(crate) fn dual_basis(vectors: &[[f64; 3]]) -> Option<Vec<[f64; 3]>> {
    let gram: Vec<Vec<f64>> = vectors
        .iter()
        .map(|first| vectors.iter().map(|second| dot(*first, *second)).collect())
        .collect();
    Some(
        dense_inverse(&gram)?
            .iter()
            .map(|row| {
                let mut dual = [0.0; 3];
                for (factor, vector) in row.iter().zip(vectors) {
                    for (value, component) in dual.iter_mut().zip(vector) {
                        *value += factor * component;
                    }
                }
                dual
            })
            .collect(),
    )
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn components_come_after_those_they_reach() {
        // 0 → 1 ⇄ 2 → 3, 4 alone.
        let edges: Vec<Vec<usize>> = vec![vec![1], vec![2], vec![1, 3], vec![], vec![]];
        let components = strong_components(5, |node| &edges[node]);
        assert_eq!(components, vec![vec![3], vec![1, 2], vec![0], vec![4]]);
    }

    #[test]
    fn equations_that_follow_each_other_solve_together() {
        // x0 = 1 + x1 / 2 and x1 = 1 + x0 / 2 round a cycle, x2 = x0 + 1.
        let rows = vec![
            vec![(0, 1.0), (1, -0.5)],
            vec![(1, 1.0), (0, -0.5)],
            vec![(2, 1.0), (0, -1.0)],
        ];
        let solved = solve_components(&rows, &[1.0, 1.0, 1.0]).expect("regular");
        for (value, expected) in solved.iter().zip([2.0, 2.0, 3.0]) {
            assert!((value - expected).abs() < 1e-12, "{solved:?}");
        }
        let singular = vec![vec![(0, 1.0), (1, -1.0)], vec![(1, 1.0), (0, -1.0)]];
        assert_eq!(solve_components(&singular, &[0.0, 0.0]), Err(vec![0, 1]));
    }

    #[test]
    fn normals_at_an_angle_have_a_dual_basis_and_parallel_ones_no_span() {
        let normals = [[0.0, 0.0, 1.0], [1.0, 0.0, 1.0]];
        let duals = dual_basis(&normals).expect("independent");
        for (index, dual) in duals.iter().enumerate() {
            for (other, normal) in normals.iter().enumerate() {
                let expected = if index == other { 1.0 } else { 0.0 };
                assert!((dot(*dual, *normal) - expected).abs() < 1e-12);
            }
        }
        assert!(orthonormal_span(&normals, 0.5).is_some());
        assert!(orthonormal_span(&[[0.0, 0.0, 1.0], [0.0, 0.0, -2.0]], 1e-9).is_none());
    }

    #[test]
    fn a_singular_matrix_has_no_inverse() {
        assert!(dense_inverse(&[vec![1.0, 1.0], vec![1.0, 1.0]]).is_none());
        let inverse = dense_inverse(&[vec![2.0, 1.0], vec![1.0, 1.0]]).expect("regular");
        assert_eq!(inverse, vec![vec![1.0, -1.0], vec![-1.0, 2.0]]);
    }
}
