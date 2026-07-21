//! Minimum-cost linear assignment (Hungarian / Jonker-Volgenant style),
//! matching `scipy.optimize.linear_sum_assignment` semantics for the
//! rectangular float matrices ByteTrack produces (≤ ~30×30 per frame, so the
//! O(n²·m) shortest-augmenting-path implementation below is more than fast
//! enough).
//!
//! Also provides the ByteTrack-flavored wrapper [`gated_assignment`], which
//! reproduces `supervision.tracker.byte_tracker.matching.linear_assignment`:
//! costs above the gate are softly capped before solving, and matches whose
//! cost still exceeds the gate are discarded afterwards.

/// Solve min-cost assignment on an `n_rows × n_cols` cost matrix (row-major).
/// Returns `assigned[row] = Some(col)` covering `min(n_rows, n_cols)` pairs.
pub fn linear_sum_assignment(cost: &[f64], n_rows: usize, n_cols: usize) -> Vec<Option<usize>> {
    assert_eq!(cost.len(), n_rows * n_cols, "cost matrix shape mismatch");
    if n_rows == 0 || n_cols == 0 {
        return vec![None; n_rows];
    }
    // The augmenting-path formulation below needs rows ≤ cols; transpose if not.
    if n_rows > n_cols {
        let mut transposed = vec![0.0; n_rows * n_cols];
        for r in 0..n_rows {
            for c in 0..n_cols {
                transposed[c * n_rows + r] = cost[r * n_cols + c];
            }
        }
        let col_to_row = linear_sum_assignment(&transposed, n_cols, n_rows);
        let mut assigned = vec![None; n_rows];
        for (col, row) in col_to_row.iter().enumerate() {
            if let Some(row) = row {
                assigned[*row] = Some(col);
            }
        }
        return assigned;
    }

    // Shortest-augmenting-path with dual potentials (the classic O(n²·m)
    // "e-maxx" formulation, 1-indexed internally with a virtual row/col 0).
    let (n, m) = (n_rows, n_cols);
    let mut u = vec![0.0f64; n + 1]; // row potentials
    let mut v = vec![0.0f64; m + 1]; // col potentials
    let mut way = vec![0usize; m + 1]; // predecessor col on the aug path
    let mut match_col = vec![0usize; m + 1]; // col → row (0 = unmatched)

    for i in 1..=n {
        let mut min_v = vec![f64::INFINITY; m + 1];
        let mut used = vec![false; m + 1];
        let mut j0 = 0usize; // current col (0 = virtual start)
        match_col[0] = i;
        loop {
            used[j0] = true;
            let i0 = match_col[j0];
            let mut delta = f64::INFINITY;
            let mut j1 = 0usize;
            for j in 1..=m {
                if used[j] {
                    continue;
                }
                let cur = cost[(i0 - 1) * m + (j - 1)] - u[i0] - v[j];
                if cur < min_v[j] {
                    min_v[j] = cur;
                    way[j] = j0;
                }
                if min_v[j] < delta {
                    delta = min_v[j];
                    j1 = j;
                }
            }
            for j in 0..=m {
                if used[j] {
                    u[match_col[j]] += delta;
                    v[j] -= delta;
                } else {
                    min_v[j] -= delta;
                }
            }
            j0 = j1;
            if match_col[j0] == 0 {
                break;
            }
        }
        // Unwind the augmenting path.
        while j0 != 0 {
            let j1 = way[j0];
            match_col[j0] = match_col[j1];
            j0 = j1;
        }
    }

    let mut assigned = vec![None; n_rows];
    for j in 1..=m {
        if match_col[j] != 0 {
            assigned[match_col[j] - 1] = Some(j - 1);
        }
    }
    assigned
}

/// One (row, col) match plus the leftover indices on each side.
pub struct GatedMatches {
    pub matches: Vec<(usize, usize)>,
    pub unmatched_rows: Vec<usize>,
    pub unmatched_cols: Vec<usize>,
}

/// ByteTrack's gated assignment: cap costs above `gate` at `gate + 1e-4`
/// (so the solver still prefers real matches without exploding), solve, then
/// drop matches whose cost exceeds `gate`. Mirrors supervision's
/// `matching.linear_assignment(cost, thresh)`.
pub fn gated_assignment(cost: &[f64], n_rows: usize, n_cols: usize, gate: f64) -> GatedMatches {
    if n_rows == 0 || n_cols == 0 {
        return GatedMatches {
            matches: Vec::new(),
            unmatched_rows: (0..n_rows).collect(),
            unmatched_cols: (0..n_cols).collect(),
        };
    }
    let capped: Vec<f64> = cost
        .iter()
        .map(|&c| if c > gate { gate + 1e-4 } else { c })
        .collect();
    let assigned = linear_sum_assignment(&capped, n_rows, n_cols);

    let mut matches = Vec::new();
    let mut matched_cols = vec![false; n_cols];
    let mut unmatched_rows = Vec::new();
    for (row, col) in assigned.iter().enumerate() {
        match col {
            Some(col) if capped[row * n_cols + col] <= gate => {
                matches.push((row, *col));
                matched_cols[*col] = true;
            }
            _ => unmatched_rows.push(row),
        }
    }
    let unmatched_cols = (0..n_cols).filter(|&c| !matched_cols[c]).collect();
    GatedMatches {
        matches,
        unmatched_rows,
        unmatched_cols,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn total_cost(cost: &[f64], n_cols: usize, assigned: &[Option<usize>]) -> f64 {
        assigned
            .iter()
            .enumerate()
            .filter_map(|(r, c)| c.map(|c| cost[r * n_cols + c]))
            .sum()
    }

    /// Brute-force optimum over all row→col injections (small sizes only).
    fn brute_force(cost: &[f64], n_rows: usize, n_cols: usize) -> f64 {
        fn recurse(
            cost: &[f64],
            n_cols: usize,
            row: usize,
            n_rows: usize,
            used: &mut Vec<bool>,
        ) -> f64 {
            let used_count = used.iter().filter(|&&u| u).count();
            // scipy semantics: exactly min(n_rows, n_cols) assignments.
            if used_count == n_cols.min(n_rows) {
                return 0.0;
            }
            if row == n_rows {
                return f64::INFINITY; // ran out of rows before filling
            }
            let mut best = f64::INFINITY;
            for c in 0..n_cols {
                if !used[c] {
                    used[c] = true;
                    let v = cost[row * n_cols + c] + recurse(cost, n_cols, row + 1, n_rows, used);
                    used[c] = false;
                    best = best.min(v);
                }
            }
            // Leaving this row unmatched is only legal when the remaining
            // rows can still cover every required column.
            if n_rows - row > n_cols.min(n_rows) - used_count {
                best = best.min(recurse(cost, n_cols, row + 1, n_rows, used));
            }
            best
        }
        recurse(cost, n_cols, 0, n_rows, &mut vec![false; n_cols])
    }

    /// Deterministic pseudo-random matrix entries.
    fn lcg_matrix(seed: u64, len: usize) -> Vec<f64> {
        let mut s = seed;
        (0..len)
            .map(|_| {
                s = s
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((s >> 33) % 1000) as f64 / 100.0
            })
            .collect()
    }

    #[test]
    fn matches_brute_force_on_square_and_rectangular() {
        for seed in 0..30u64 {
            for (n, m) in [
                (3, 3),
                (4, 4),
                (3, 5),
                (5, 3),
                (2, 6),
                (6, 2),
                (1, 4),
                (4, 1),
            ] {
                let cost = lcg_matrix(seed * 31 + (n * 10 + m) as u64, n * m);
                let assigned = linear_sum_assignment(&cost, n, m);
                let got = total_cost(&cost, m, &assigned);
                let want = brute_force(&cost, n, m);
                assert!(
                    (got - want).abs() < 1e-9,
                    "seed {seed} {n}x{m}: got {got}, brute force {want}"
                );
                // Exactly min(n, m) assignments, all cols distinct.
                let cols: Vec<usize> = assigned.iter().filter_map(|c| *c).collect();
                assert_eq!(cols.len(), n.min(m));
                let mut dedup = cols.clone();
                dedup.sort_unstable();
                dedup.dedup();
                assert_eq!(dedup.len(), cols.len());
            }
        }
    }

    #[test]
    fn gate_discards_expensive_matches() {
        // Row 0 has a cheap col, row 1 only expensive ones.
        let cost = vec![0.2, 0.9, 0.95, 0.99];
        let gm = gated_assignment(&cost, 2, 2, 0.5);
        assert_eq!(gm.matches, vec![(0, 0)]);
        assert_eq!(gm.unmatched_rows, vec![1]);
        assert_eq!(gm.unmatched_cols, vec![1]);
    }

    #[test]
    fn empty_sides_are_all_unmatched() {
        let gm = gated_assignment(&[], 0, 3, 0.8);
        assert!(gm.matches.is_empty());
        assert_eq!(gm.unmatched_cols, vec![0, 1, 2]);
        let gm = gated_assignment(&[], 2, 0, 0.8);
        assert_eq!(gm.unmatched_rows, vec![0, 1]);
    }
}
