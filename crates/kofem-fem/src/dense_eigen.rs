// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Eigenvalues and dominant invariant subspaces of small dense
//! non-symmetric matrices: the few-dozen-square least-squares matrices of
//! GMRES with deflated restarting ([`crate::gmres`]).
//!
//! The eigenvalues come from the practical QR algorithm. Householder
//! reflections reduce the matrix to upper Hessenberg form. Francis
//! double-shift steps then drive its subdiagonal to zero, in real
//! arithmetic for complex pairs. Each step chases a 3 × 3 Householder bulge
//! down the diagonal from the first column of (H − μ₁I)(H − μ₂I), with μ₁
//! and μ₂ the eigenvalues of the trailing 2 × 2 block. A subdiagonal entry
//! below the unit round-off times its two diagonal neighbours is set to
//! zero, splitting off a 1 × 1 or 2 × 2 block whose eigenvalues are read
//! off it. Every tenth step of one block takes an exceptional shift, from
//! the size of the trailing subdiagonal, which breaks the cycles that fixed
//! shifts can fall into.
//!
//! The invariant subspace of the largest eigenvalues is spanned by their
//! eigenvectors: from inverse iteration with the computed eigenvalue as
//! the shift, in complex arithmetic. A complex pair contributes the real
//! and imaginary parts of its eigenvector, both real vectors of the
//! subspace. The span is then made orthonormal.
//!
//! References: J. Lambers, CME 335 Lecture 5 Notes, "The Practical QR
//! Algorithm", Stanford University (2011), openly at
//! <https://web.stanford.edu/class/cme335/lecture5.pdf> (the Hessenberg
//! reduction, shifted QR steps, the implicit double shift and the Francis
//! step); Y. Saad, *Numerical Methods for Large Eigenvalue Problems*, 2nd
//! ed., SIAM 2011, §4.1.3 (inverse iteration), openly at
//! <https://www-users.cse.umn.edu/~saad/eig_book_2ndEd.pdf>.

use crate::count::count_as_f64;
use crate::error::FemError;

/// A dense square matrix, stored row by row.
#[derive(Debug, Clone, PartialEq)]
pub struct Square {
    size: usize,
    entries: Vec<f64>,
}

impl Square {
    /// # Errors
    /// [`FemError::InvalidSettings`] when `entries` does not hold
    /// `size` × `size` values.
    pub fn from_row_major(size: usize, entries: Vec<f64>) -> Result<Self, FemError> {
        if size.checked_mul(size) != Some(entries.len()) {
            return Err(FemError::InvalidSettings {
                reason: "a square matrix needs size × size entries",
            });
        }
        Ok(Self { size, entries })
    }

    #[must_use]
    pub fn size(&self) -> usize {
        self.size
    }

    #[must_use]
    pub fn get(&self, row: usize, column: usize) -> f64 {
        self.entries[row * self.size + column]
    }

    /// The product A·x.
    #[must_use]
    pub fn apply(&self, vector: &[f64]) -> Vec<f64> {
        self.entries
            .chunks_exact(self.size)
            .map(|row| {
                row.iter()
                    .zip(vector)
                    .map(|(entry, value)| entry * value)
                    .sum()
            })
            .collect()
    }

    fn rows(&self) -> Vec<Vec<f64>> {
        self.entries
            .chunks_exact(self.size)
            .map(<[f64]>::to_vec)
            .collect()
    }

    /// The largest absolute row sum, ‖A‖∞.
    fn norm(&self) -> f64 {
        self.entries
            .chunks_exact(self.size)
            .map(|row| row.iter().map(|value| value.abs()).sum::<f64>())
            .fold(0.0, f64::max)
    }
}

/// The eigenvalues (real part, imaginary part), complex ones in conjugate
/// pairs, in no particular order.
///
/// # Errors
/// [`FemError::NonFinite`] for a matrix with a non-finite entry;
/// [`FemError::EigenvaluesNotConverged`] when the QR steps do not split the
/// matrix within 30 steps per eigenvalue.
pub fn eigenvalues(matrix: &Square) -> Result<Vec<(f64, f64)>, FemError> {
    if let Some(&value) = matrix.entries.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "matrix entry",
            value,
        });
    }
    let mut hessenberg = matrix.rows();
    reduce_to_hessenberg(&mut hessenberg);
    francis_qr(&mut hessenberg, matrix.norm())
}

/// An orthonormal basis of the invariant subspace of the `count`
/// eigenvalues of largest modulus. A complex pair is kept whole: where the
/// `count`-th eigenvalue is the first of a pair, the pair is left out and
/// the basis has `count` − 1 vectors.
///
/// # Errors
/// As [`eigenvalues`]; [`FemError::EigenvaluesNotConverged`] also when
/// inverse iteration does not reach an eigenvector to round-off.
pub fn dominant_subspace(matrix: &Square, count: usize) -> Result<Vec<Vec<f64>>, FemError> {
    let values = eigenvalues(matrix)?;
    // A complex pair is represented by its member with positive imaginary
    // part; its conjugate comes from the same 2 × 2 block, so is exact.
    let mut groups: Vec<(f64, f64)> = values.into_iter().filter(|value| value.1 >= 0.0).collect();
    groups.sort_by(|first, second| modulus(*second).total_cmp(&modulus(*first)));
    let scale = matrix.norm();
    let mut columns: Vec<Vec<f64>> = Vec::new();
    let mut taken = 0;
    for value in groups {
        let width = if value.1 > 0.0 { 2 } else { 1 };
        if taken + width > count {
            break;
        }
        taken += width;
        let vector = eigenvector(matrix, value, scale)?;
        columns.push(vector.iter().map(|entry| entry.0).collect());
        if width == 2 {
            columns.push(vector.iter().map(|entry| entry.1).collect());
        }
    }
    Ok(orthonormal(columns))
}

/// Householder reduction to upper Hessenberg form, Q ᵀ·A·Q in place.
fn reduce_to_hessenberg(matrix: &mut [Vec<f64>]) {
    let size = matrix.len();
    for column in 0..size.saturating_sub(2) {
        let below: Vec<f64> = (column + 1..size).map(|row| matrix[row][column]).collect();
        let Some(reflector) = Reflector::zeroing(&below) else {
            continue;
        };
        let first = column + 1;
        for target in column..size {
            let mut values: Vec<f64> = (first..size).map(|row| matrix[row][target]).collect();
            reflector.apply(&mut values);
            for (row, value) in (first..size).zip(values) {
                matrix[row][target] = value;
            }
        }
        for row in matrix.iter_mut() {
            reflector.apply(&mut row[first..size]);
        }
        for row in matrix.iter_mut().skip(column + 2) {
            row[column] = 0.0;
        }
    }
}

/// A Householder reflection I − 2·v·vᵀ / (vᵀ·v).
struct Reflector {
    vector: Vec<f64>,
    scale: f64,
}

impl Reflector {
    /// The reflection that maps `values` onto a multiple of e₁, `None` where
    /// it already is one.
    fn zeroing(values: &[f64]) -> Option<Self> {
        let rest: f64 = values[1..].iter().map(|value| value * value).sum();
        if rest == 0.0 {
            return None;
        }
        let length = (values[0] * values[0] + rest).sqrt();
        let mut vector = values.to_vec();
        vector[0] += length.copysign(values[0]);
        let squared: f64 = vector.iter().map(|value| value * value).sum();
        Some(Self {
            vector,
            scale: 2.0 / squared,
        })
    }

    fn apply(&self, values: &mut [f64]) {
        let projection: f64 = self
            .vector
            .iter()
            .zip(&*values)
            .map(|(component, value)| component * value)
            .sum();
        let factor = self.scale * projection;
        for (value, component) in values.iter_mut().zip(&self.vector) {
            *value -= factor * component;
        }
    }
}

/// Francis double-shift QR on the upper Hessenberg `matrix`, destroyed in
/// the process; `scale` is the norm of the matrix it came from.
fn francis_qr(matrix: &mut [Vec<f64>], scale: f64) -> Result<Vec<(f64, f64)>, FemError> {
    let size = matrix.len();
    let mut values = vec![(0.0, 0.0); size];
    let limit = 30 * size.max(1);
    let mut steps = 0;
    let mut since_split = 0;
    let mut end = size;
    while end > 0 {
        let start = split_point(matrix, end, scale);
        if start + 1 == end {
            values[end - 1] = (matrix[end - 1][end - 1], 0.0);
            end -= 1;
            since_split = 0;
            continue;
        }
        if start + 2 == end {
            let (first, second) = block_eigenvalues(matrix, end - 2);
            values[end - 2] = first;
            values[end - 1] = second;
            end -= 2;
            since_split = 0;
            continue;
        }
        if steps == limit {
            return Err(FemError::EigenvaluesNotConverged { size, steps });
        }
        steps += 1;
        since_split += 1;
        francis_step(matrix, start, end, since_split % 10 == 0);
    }
    Ok(values)
}

/// The first row of the trailing unreduced block that ends before `end`:
/// a subdiagonal entry negligible beside its diagonal neighbours is set to
/// zero and splits the matrix there.
fn split_point(matrix: &mut [Vec<f64>], end: usize, scale: f64) -> usize {
    let mut row = end - 1;
    while row > 0 {
        let neighbours = matrix[row - 1][row - 1].abs() + matrix[row][row].abs();
        let reference = if neighbours == 0.0 { scale } else { neighbours };
        if matrix[row][row - 1].abs() <= f64::EPSILON * reference {
            matrix[row][row - 1] = 0.0;
            return row;
        }
        row -= 1;
    }
    0
}

/// The eigenvalues of the 2 × 2 block whose top-left entry is at
/// (`row`, `row`).
fn block_eigenvalues(matrix: &[Vec<f64>], row: usize) -> ((f64, f64), (f64, f64)) {
    let (top_left, top_right) = (matrix[row][row], matrix[row][row + 1]);
    let (bottom_left, bottom_right) = (matrix[row + 1][row], matrix[row + 1][row + 1]);
    let mean = top_left.midpoint(bottom_right);
    let half_difference = 0.5 * (top_left - bottom_right);
    let off_diagonal = top_right * bottom_left;
    let discriminant = half_difference * half_difference + off_diagonal;
    if discriminant >= 0.0 {
        // The root of larger modulus directly, the other from the
        // determinant, which avoids cancellation.
        let larger = mean + discriminant.sqrt().copysign(mean);
        let determinant = top_left * bottom_right - off_diagonal;
        let smaller = if larger == 0.0 {
            0.0
        } else {
            determinant / larger
        };
        ((larger, 0.0), (smaller, 0.0))
    } else {
        let imaginary = (-discriminant).sqrt();
        ((mean, imaginary), (mean, -imaginary))
    }
}

/// One Francis double-shift step on the unreduced block of rows and
/// columns `start` to `end` (exclusive); only the block's eigenvalues are
/// wanted, so the transformations are not applied outside it.
fn francis_step(matrix: &mut [Vec<f64>], start: usize, end: usize, exceptional: bool) {
    let last = end - 1;
    let (sum, product) = if exceptional {
        let below = if last >= start + 2 {
            matrix[last - 1][last - 2].abs()
        } else {
            0.0
        };
        let size = matrix[last][last - 1].abs() + below;
        (1.5 * size, size * size)
    } else {
        (
            matrix[last - 1][last - 1] + matrix[last][last],
            matrix[last - 1][last - 1] * matrix[last][last]
                - matrix[last - 1][last] * matrix[last][last - 1],
        )
    };
    // The first column of (H − μ₁I)(H − μ₂I) = H² − (μ₁ + μ₂)H + μ₁μ₂I,
    // nonzero in its first three rows only.
    let entry = |row: usize, column: usize| matrix[row][column];
    let mut bulge = [
        entry(start, start) * entry(start, start)
            + entry(start, start + 1) * entry(start + 1, start)
            - sum * entry(start, start)
            + product,
        entry(start + 1, start) * (entry(start, start) + entry(start + 1, start + 1) - sum),
        entry(start + 1, start) * entry(start + 2, start + 1),
    ];
    for corner in start..end - 2 {
        if let Some(reflector) = Reflector::zeroing(&bulge) {
            let from = if corner > start { corner - 1 } else { start };
            for column in from..end {
                let mut values = [
                    matrix[corner][column],
                    matrix[corner + 1][column],
                    matrix[corner + 2][column],
                ];
                reflector.apply(&mut values);
                for (offset, value) in values.into_iter().enumerate() {
                    matrix[corner + offset][column] = value;
                }
            }
            for row in matrix.iter_mut().take((corner + 4).min(end)).skip(start) {
                reflector.apply(&mut row[corner..corner + 3]);
            }
            if corner > start {
                matrix[corner + 1][corner - 1] = 0.0;
                matrix[corner + 2][corner - 1] = 0.0;
            }
        }
        bulge[0] = matrix[corner + 1][corner];
        bulge[1] = matrix[corner + 2][corner];
        if corner + 3 < end {
            bulge[2] = matrix[corner + 3][corner];
        }
    }
    if let Some(reflector) = Reflector::zeroing(&bulge[..2]) {
        let corner = end - 2;
        for column in corner - 1..end {
            let mut values = [matrix[corner][column], matrix[corner + 1][column]];
            reflector.apply(&mut values);
            matrix[corner][column] = values[0];
            matrix[corner + 1][column] = values[1];
        }
        for row in matrix.iter_mut().take(end).skip(start) {
            reflector.apply(&mut row[corner..corner + 2]);
        }
        matrix[corner + 1][corner - 1] = 0.0;
    }
}

/// A complex number (real part, imaginary part).
type Complex = (f64, f64);

fn multiply(left: Complex, right: Complex) -> Complex {
    (
        left.0 * right.0 - left.1 * right.1,
        left.0 * right.1 + left.1 * right.0,
    )
}

fn divide(numerator: Complex, denominator: Complex) -> Complex {
    let squared = denominator.0 * denominator.0 + denominator.1 * denominator.1;
    (
        (numerator.0 * denominator.0 + numerator.1 * denominator.1) / squared,
        (numerator.1 * denominator.0 - numerator.0 * denominator.1) / squared,
    )
}

fn modulus(value: Complex) -> f64 {
    value.0.hypot(value.1)
}

/// The eigenvector of `value` by inverse iteration on A − λI, factored once
/// with partial pivoting; a pivot that vanishes, as at an eigenvalue
/// computed exactly, is replaced by the round-off of `scale`. Iterated until
/// its [`residual`] is within [`residual_bound`].
///
/// # Errors
/// [`FemError::EigenvaluesNotConverged`] when [`INVERSE_STEPS`] steps leave
/// the residual above the bound: `value` is no eigenvalue of `matrix`.
fn eigenvector(matrix: &Square, value: Complex, scale: f64) -> Result<Vec<Complex>, FemError> {
    let size = matrix.size;
    let mut lu: Vec<Vec<Complex>> = (0..size)
        .map(|row| {
            (0..size)
                .map(|column| {
                    let entry = matrix.get(row, column);
                    if row == column {
                        (entry - value.0, -value.1)
                    } else {
                        (entry, 0.0)
                    }
                })
                .collect()
        })
        .collect();
    let floor = f64::EPSILON * scale.max(f64::MIN_POSITIVE);
    let mut pivots = Vec::with_capacity(size);
    for column in 0..size {
        let pivot_row = (column..size)
            .max_by(|&first, &second| {
                modulus(lu[first][column]).total_cmp(&modulus(lu[second][column]))
            })
            .unwrap_or(column);
        lu.swap(column, pivot_row);
        pivots.push(pivot_row);
        if modulus(lu[column][column]) < floor {
            lu[column][column] = (floor, 0.0);
        }
        let pivot = lu[column][column];
        for row in column + 1..size {
            let factor = divide(lu[row][column], pivot);
            lu[row][column] = factor;
            for next in column + 1..size {
                let product = multiply(factor, lu[column][next]);
                lu[row][next].0 -= product.0;
                lu[row][next].1 -= product.1;
            }
        }
    }
    // A start vector with no special relation to the matrix's structure.
    let mut vector: Vec<Complex> = (0..size)
        .map(|index| (1.0 + 0.1 * count_as_f64(index % 7), 0.0))
        .collect();
    let bound = residual_bound(matrix);
    for _ in 0..INVERSE_STEPS {
        for (column, &pivot_row) in pivots.iter().enumerate() {
            vector.swap(column, pivot_row);
        }
        for row in 0..size {
            for column in 0..row {
                let product = multiply(lu[row][column], vector[column]);
                vector[row].0 -= product.0;
                vector[row].1 -= product.1;
            }
        }
        for row in (0..size).rev() {
            for column in row + 1..size {
                let product = multiply(lu[row][column], vector[column]);
                vector[row].0 -= product.0;
                vector[row].1 -= product.1;
            }
            vector[row] = divide(vector[row], lu[row][row]);
        }
        let length = vector
            .iter()
            .map(|entry| entry.0 * entry.0 + entry.1 * entry.1)
            .sum::<f64>()
            .sqrt();
        for entry in &mut vector {
            entry.0 /= length;
            entry.1 /= length;
        }
        if residual(matrix, value, &vector) <= bound {
            return Ok(vector);
        }
    }
    Err(FemError::EigenvaluesNotConverged {
        size: matrix.size,
        steps: INVERSE_STEPS,
    })
}

/// Inverse iteration's steps. One step from a shift within round-off of an
/// eigenvalue grows that eigenvector's component over any other by the ratio
/// of their distances to the shift, so it reaches [`residual_bound`] unless
/// eigenvalues lie within round-off of each other; any vector of such a
/// cluster's subspace has a residual within the bound too, which a second
/// step reaches (Saad, §4.1.3, cited in the module notes). A third step
/// covers a start vector with almost no component along the eigenvector.
const INVERSE_STEPS: usize = 3;

/// ‖(A − λI)·v‖₂ for a unit `vector` v.
fn residual(matrix: &Square, value: Complex, vector: &[Complex]) -> f64 {
    (0..matrix.size)
        .map(|row| {
            let mut entry = (0.0, 0.0);
            for (column, &component) in vector.iter().enumerate() {
                let product = multiply((matrix.get(row, column), 0.0), component);
                entry.0 += product.0;
                entry.1 += product.1;
            }
            let shifted = multiply(value, vector[row]);
            (entry.0 - shifted.0).hypot(entry.1 - shifted.1)
        })
        .map(|entry| entry * entry)
        .sum::<f64>()
        .sqrt()
}

/// The residual a backward-stable eigenpair has: an eigenvector of A + E
/// with ‖E‖ of the order n·ε·‖A‖, as the QR steps' eigenvalues and the
/// pivoted factorisation of A − λI give.
fn residual_bound(matrix: &Square) -> f64 {
    count_as_f64(matrix.size) * f64::EPSILON * matrix.norm()
}

/// The columns made orthonormal by Gram–Schmidt run twice; a column that
/// lies in the span of those before it is left out.
fn orthonormal(columns: Vec<Vec<f64>>) -> Vec<Vec<f64>> {
    let mut basis: Vec<Vec<f64>> = Vec::with_capacity(columns.len());
    for mut column in columns {
        let original = column.iter().map(|value| value * value).sum::<f64>().sqrt();
        for _ in 0..2 {
            for vector in &basis {
                let projection: f64 = column
                    .iter()
                    .zip(vector)
                    .map(|(value, component)| value * component)
                    .sum();
                for (value, component) in column.iter_mut().zip(vector) {
                    *value -= projection * component;
                }
            }
        }
        let length = column.iter().map(|value| value * value).sum::<f64>().sqrt();
        if length > f64::EPSILON.sqrt() * original {
            for value in &mut column {
                *value /= length;
            }
            basis.push(column);
        }
    }
    basis
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Inverse iteration returns a vector only once it is an eigenvector to
    /// round-off: a shift that is no eigenvalue leaves the nearest
    /// eigenvector a residual of the shift's distance, and is refused.
    #[test]
    fn inverse_iteration_refuses_a_shift_that_is_no_eigenvalue() {
        let matrix = Square::from_row_major(3, vec![1.0, 1.0, 0.0, 0.0, 2.0, 1.0, 0.0, 0.0, 3.0])
            .expect("3 × 3");
        let scale = matrix.norm();
        let vector = eigenvector(&matrix, (2.0, 0.0), scale).expect("2 is an eigenvalue");
        assert!(residual(&matrix, (2.0, 0.0), &vector) <= residual_bound(&matrix));
        assert!(matches!(
            eigenvector(&matrix, (1.5, 0.0), scale),
            Err(FemError::EigenvaluesNotConverged { size: 3, .. })
        ));
    }
}
