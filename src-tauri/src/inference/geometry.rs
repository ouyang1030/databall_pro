//! Planar geometry shared by the detector and the pitch-keypoint fit:
//! quad ordering, point-in-polygon, homography application, and a
//! deterministic RANSAC homography (the cv2.findHomography replacement).
//!
//! All homographies are row-major `[f64; 9]` mapping *source* points to
//! *destination* points — the same convention as
//! [`crate::models::calibration::solve_homography`], which this module reuses
//! rather than reimplementing.

use crate::models::calibration::{solve_homography, solve_homography_n};

use super::{InferenceError, InferenceResult};

/// Four `[x, y]` points. Order is TL, TR, BR, BL unless stated otherwise.
pub type Quad = [[f64; 2]; 4];

/// Apply a row-major 3×3 homography to one point. `None` when the point maps
/// through the plane at infinity (denominator ≈ 0) — callers must treat that
/// as "reject", never as a real coordinate. (The Python port returned
/// `(0.0, 0.0)` here, which silently placed degenerate points at the field
/// origin; returning `None` makes the failure impossible to ignore.)
pub fn apply_homography(h: &[f64; 9], pt: [f64; 2]) -> Option<[f64; 2]> {
    let [x, y] = pt;
    let denom = h[6] * x + h[7] * y + h[8];
    if denom.abs() < 1e-12 {
        return None;
    }
    let u = (h[0] * x + h[1] * y + h[2]) / denom;
    let v = (h[3] * x + h[4] * y + h[5]) / denom;
    if u.is_finite() && v.is_finite() {
        Some([u, v])
    } else {
        None
    }
}

/// Order four points as TL, TR, BR, BL by screen position (sort by y, then x
/// within the top/bottom pair) — the manual-picker convention the Rust DLT
/// solver and the wire payloads share.
///
/// Caveat (kept for parity with the Python `_order_quad`): the screen-position
/// heuristic assumes a roughly side-on framing. On end-on views where the
/// pitch length runs vertically it can pair the wrong field corner with a
/// screen corner; see the migration notes in [`super`].
pub fn order_quad(pts: &[[f64; 2]; 4]) -> Quad {
    let mut sorted = *pts;
    sorted.sort_by(|a, b| a[1].total_cmp(&b[1]));
    let (mut top, mut bottom) = ([sorted[0], sorted[1]], [sorted[2], sorted[3]]);
    top.sort_by(|a, b| a[0].total_cmp(&b[0]));
    bottom.sort_by(|a, b| a[0].total_cmp(&b[0]));
    [top[0], top[1], bottom[1], bottom[0]]
}

/// Expand a convex quad outward by `buffer_px` along each centroid→vertex
/// direction. Cheap ROI padding — not a Minkowski sum, but visually identical
/// for the ~50 px buffers the detector uses.
pub fn expand_quad(quad: &Quad, buffer_px: f64) -> Quad {
    let cx = quad.iter().map(|p| p[0]).sum::<f64>() / 4.0;
    let cy = quad.iter().map(|p| p[1]).sum::<f64>() / 4.0;
    let mut out = *quad;
    for (o, p) in out.iter_mut().zip(quad.iter()) {
        let (dx, dy) = (p[0] - cx, p[1] - cy);
        let norm = (dx * dx + dy * dy).sqrt();
        if norm >= 1e-6 {
            let f = (norm + buffer_px) / norm;
            *o = [cx + dx * f, cy + dy * f];
        }
    }
    out
}

/// Ray-casting point-in-polygon. The polygon closes implicitly (last → first).
/// An empty polygon accepts everything (parity with the Python detector, where
/// "no ROI" means "no filtering").
pub fn point_in_polygon(pt: [f64; 2], polygon: &[[f64; 2]]) -> bool {
    if polygon.is_empty() {
        return true;
    }
    let [x, y] = pt;
    let mut inside = false;
    let mut j = polygon.len() - 1;
    for i in 0..polygon.len() {
        let [xi, yi] = polygon[i];
        let [xj, yj] = polygon[j];
        if ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Linear interpolation between two corner quads at `t ∈ [0, 1]`.
pub fn lerp_quad(a: &Quad, b: &Quad, t: f64) -> Quad {
    let mut out = [[0.0; 2]; 4];
    for i in 0..4 {
        out[i][0] = a[i][0] * (1.0 - t) + b[i][0] * t;
        out[i][1] = a[i][1] * (1.0 - t) + b[i][1] * t;
    }
    out
}

/// Result of [`ransac_homography`]: the best-fit `src → dst` homography plus
/// the per-correspondence inlier mask it was consensus-scored with.
pub struct RansacFit {
    pub homography: [f64; 9],
    pub inliers: Vec<bool>,
    pub inlier_count: usize,
}

/// RANSAC homography from `N ≥ 4` (src, dst) correspondences — the
/// deterministic replacement for `cv2.findHomography(..., RANSAC)`.
///
/// Minimal 4-point samples are drawn with a fixed-seed LCG so the same input
/// always yields the same fit (cv2's RNG made calibration results
/// unreproducible run-to-run); the final model is re-solved from all inliers
/// with the normalized least-squares DLT.
pub fn ransac_homography(
    src: &[[f64; 2]],
    dst: &[[f64; 2]],
    reproj_threshold: f64,
    iterations: u32,
) -> InferenceResult<RansacFit> {
    let n = src.len();
    if n != dst.len() || n < 4 {
        return Err(InferenceError::Geometry(format!(
            "RANSAC needs ≥4 matched correspondences, got {n} src / {} dst",
            dst.len()
        )));
    }

    // Deterministic 64-bit LCG (Knuth MMIX constants). Cryptographic quality
    // is irrelevant here; reproducibility is the point.
    let mut rng_state: u64 = 0x5DEECE66D;
    let mut next_index = |bound: usize| -> usize {
        rng_state = rng_state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((rng_state >> 33) as usize) % bound
    };

    let threshold_sq = reproj_threshold * reproj_threshold;
    let mut best_inliers: Vec<bool> = Vec::new();
    let mut best_count = 0usize;

    for _ in 0..iterations {
        // Draw 4 distinct indices.
        let mut idx = [0usize; 4];
        let mut filled = 0;
        while filled < 4 {
            let candidate = next_index(n);
            if !idx[..filled].contains(&candidate) {
                idx[filled] = candidate;
                filled += 1;
            }
        }
        let sample_src = [src[idx[0]], src[idx[1]], src[idx[2]], src[idx[3]]];
        let sample_dst = [dst[idx[0]], dst[idx[1]], dst[idx[2]], dst[idx[3]]];
        let Ok(h) = solve_homography(sample_src, sample_dst) else {
            continue; // degenerate (collinear) sample — draw again
        };

        let inliers: Vec<bool> = src
            .iter()
            .zip(dst.iter())
            .map(|(s, d)| {
                apply_homography(&h, *s).is_some_and(|p| {
                    let (ex, ey) = (p[0] - d[0], p[1] - d[1]);
                    ex * ex + ey * ey <= threshold_sq
                })
            })
            .collect();
        let count = inliers.iter().filter(|&&keep| keep).count();
        if count > best_count {
            best_count = count;
            best_inliers = inliers;
            if best_count == n {
                break; // every correspondence already agrees
            }
        }
    }

    if best_count < 4 {
        return Err(InferenceError::Geometry(format!(
            "RANSAC found only {best_count} consensus inliers (needs ≥4)"
        )));
    }

    // Refit on the full consensus set for the final model.
    let pairs: Vec<([f64; 2], [f64; 2])> = src
        .iter()
        .zip(dst.iter())
        .zip(best_inliers.iter())
        .filter(|(_, &keep)| keep)
        .map(|((s, d), _)| (*s, *d))
        .collect();
    let homography = solve_homography_n(&pairs)
        .map_err(|e| InferenceError::Geometry(format!("inlier refit failed: {e}")))?;

    Ok(RansacFit {
        homography,
        inliers: best_inliers,
        inlier_count: best_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(a: [f64; 2], b: [f64; 2], tol: f64) {
        assert!(
            (a[0] - b[0]).abs() < tol && (a[1] - b[1]).abs() < tol,
            "{a:?} vs {b:?}"
        );
    }

    #[test]
    fn apply_homography_identity() {
        let h = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        assert_close(
            apply_homography(&h, [3.5, -2.0]).unwrap(),
            [3.5, -2.0],
            1e-12,
        );
    }

    #[test]
    fn apply_homography_rejects_degenerate_denominator() {
        // Bottom row maps y=1 to the plane at infinity.
        let h = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, -1.0];
        assert!(apply_homography(&h, [0.0, 1.0]).is_none());
    }

    #[test]
    fn order_quad_sorts_screen_positions() {
        let shuffled = [[900.0, 700.0], [100.0, 50.0], [80.0, 720.0], [950.0, 60.0]];
        let q = order_quad(&shuffled);
        assert_eq!(q[0], [100.0, 50.0]); // TL
        assert_eq!(q[1], [950.0, 60.0]); // TR
        assert_eq!(q[2], [900.0, 700.0]); // BR
        assert_eq!(q[3], [80.0, 720.0]); // BL
    }

    #[test]
    fn expand_quad_grows_outward() {
        let quad = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let grown = expand_quad(&quad, 5.0);
        // Every vertex moves away from the centroid (5, 5).
        for (g, q) in grown.iter().zip(quad.iter()) {
            let before = ((q[0] - 5.0).powi(2) + (q[1] - 5.0).powi(2)).sqrt();
            let after = ((g[0] - 5.0).powi(2) + (g[1] - 5.0).powi(2)).sqrt();
            assert!((after - before - 5.0).abs() < 1e-9);
        }
    }

    #[test]
    fn point_in_polygon_basic() {
        let square = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        assert!(point_in_polygon([5.0, 5.0], &square));
        assert!(!point_in_polygon([15.0, 5.0], &square));
        assert!(point_in_polygon([1.0, 1.0], &square));
    }

    #[test]
    fn empty_polygon_accepts_everything() {
        assert!(point_in_polygon([123.0, 456.0], &[]));
    }

    #[test]
    fn lerp_quad_midpoint() {
        let a = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let b = [[2.0, 2.0], [12.0, 2.0], [12.0, 12.0], [2.0, 12.0]];
        let mid = lerp_quad(&a, &b, 0.5);
        assert_eq!(mid[0], [1.0, 1.0]);
        assert_eq!(mid[2], [11.0, 11.0]);
    }

    /// Ground truth: a known projective map; 12 clean correspondences + 3
    /// gross outliers. RANSAC must find the 12 and reject the 3.
    #[test]
    fn ransac_recovers_homography_with_outliers() {
        let h_true = [2.0, 0.1, 30.0, -0.05, 1.8, 12.0, 1e-4, -2e-4, 1.0];
        let src: Vec<[f64; 2]> = (0..12)
            .map(|i| [((i % 4) as f64) * 25.0, ((i / 4) as f64) * 30.0 + 5.0])
            .collect();
        let mut dst: Vec<[f64; 2]> = src
            .iter()
            .map(|p| apply_homography(&h_true, *p).unwrap())
            .collect();
        let mut src = src;
        // Outliers: wildly wrong destinations.
        for (dx, dy) in [(500.0, -300.0), (-200.0, 900.0), (777.0, 777.0)] {
            src.push([50.0, 50.0]);
            dst.push([dx, dy]);
        }

        let fit = ransac_homography(&src, &dst, 2.0, 200).unwrap();
        assert_eq!(fit.inlier_count, 12);
        assert!(!fit.inliers[12] && !fit.inliers[13] && !fit.inliers[14]);
        for p in &src[..12] {
            let projected = apply_homography(&fit.homography, *p).unwrap();
            let expected = apply_homography(&h_true, *p).unwrap();
            assert_close(projected, expected, 1e-6);
        }
    }

    #[test]
    fn ransac_is_deterministic() {
        let src: Vec<[f64; 2]> = (0..8)
            .map(|i| [(i as f64) * 13.0 % 97.0, (i as f64) * 29.0 % 83.0])
            .collect();
        let dst: Vec<[f64; 2]> = src.iter().map(|p| [p[0] * 2.0 + 1.0, p[1] * 0.5]).collect();
        let a = ransac_homography(&src, &dst, 3.0, 100).unwrap();
        let b = ransac_homography(&src, &dst, 3.0, 100).unwrap();
        assert_eq!(a.homography, b.homography);
        assert_eq!(a.inliers, b.inliers);
    }

    #[test]
    fn ransac_rejects_too_few_points() {
        let pts = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]];
        assert!(ransac_homography(&pts, &pts, 3.0, 10).is_err());
    }
}
