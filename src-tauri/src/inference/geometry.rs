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
/// For unlabelled screen points only (a green blob's outline). Never apply it
/// to a quad that is already a pose — pitch corners projected through a
/// homography: sorting by screen position pairs the wrong field corner with a
/// pixel whenever the pitch length runs vertically (end-on views), and the
/// re-solved homography is then a different pose altogether. Poses go through
/// [`canonical_pose`].
pub fn order_quad(pts: &[[f64; 2]; 4]) -> Quad {
    let mut sorted = *pts;
    sorted.sort_by(|a, b| a[1].total_cmp(&b[1]));
    let (mut top, mut bottom) = ([sorted[0], sorted[1]], [sorted[2], sorted[3]]);
    top.sort_by(|a, b| a[0].total_cmp(&b[0]));
    bottom.sort_by(|a, b| a[0].total_cmp(&b[0]));
    [top[0], top[1], bottom[1], bottom[0]]
}

/// Relabellings of a rectangle's corners that are symmetries of the pitch —
/// identity, mirror along its length, mirror across it, half turn. `quad[i]`
/// is the pixel of field corner `i`; relabelling by one of these is the same
/// view of the same painted lines, just with the field axes renamed.
const PITCH_SYMMETRIES: [[usize; 4]; 4] = [[0, 1, 2, 3], [1, 0, 3, 2], [3, 2, 1, 0], [2, 3, 0, 1]];

/// A pose quad (`quad[i]` = the pixel of field corner `i`) in the screen
/// convention the rest of the app shares — field corner 0 top-left, 1
/// top-right — or `None` when it is not a pose of a whole pitch in front of the
/// camera.
///
/// The convention is reached by choosing among [`PITCH_SYMMETRIES`] only, so
/// the pose itself never changes: on a side-on view this is exactly what
/// [`order_quad`] returned, and on an end-on view it keeps the true pose where
/// `order_quad` would pair a touchline corner with a goal-line one.
///
/// A pitch rectangle that lies wholly in front of the camera projects to a
/// convex quad. One that does not — a corner behind the camera, as when a
/// broadcast camera pans towards a penalty area — projects that corner through
/// to the far side of the image, and four corners can no longer describe the
/// view: the app's own save path refuses such an outline, and interpolating or
/// smoothing its corners means nothing. Refusing it here lets the caller fall
/// back instead of emitting a pose thousands of pixels off.
pub fn canonical_pose(quad: &Quad) -> Option<Quad> {
    if !is_convex_quad(quad) {
        return None;
    }
    let screen = order_quad(quad);
    let distance = |q: &Quad| -> f64 {
        q.iter()
            .zip(screen.iter())
            .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
            .sum()
    };
    PITCH_SYMMETRIES
        .iter()
        .map(|p| -> Quad { std::array::from_fn(|i| quad[p[i]]) })
        .min_by(|a, b| distance(a).total_cmp(&distance(b)))
}

/// The pose of `h` (field → pixel) as a [`canonical_pose`] quad of the given
/// field `corners`; `None` when a corner has no finite projection or the pitch
/// is not wholly in front of the camera.
pub fn pose_quad(h: &[f64; 9], corners: &Quad) -> Option<Quad> {
    let mut quad = [[0.0f64; 2]; 4];
    for (out, corner) in quad.iter_mut().zip(corners.iter()) {
        *out = apply_homography(h, *corner)?;
    }
    canonical_pose(&quad)
}

/// Whether four points, taken in order, make a convex non-self-intersecting
/// quad: every turn has the same sign. A collinear triple is skipped rather
/// than failed; four points on one line are not a quad at all.
pub fn is_convex_quad(pts: &Quad) -> bool {
    if pts.iter().any(|p| !p[0].is_finite() || !p[1].is_finite()) {
        return false;
    }
    let mut last_sign = 0.0;
    for i in 0..4 {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % 4];
        let p2 = pts[(i + 2) % 4];
        let cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
        if cross.abs() < 1e-9 {
            continue;
        }
        if last_sign != 0.0 && cross.signum() != last_sign {
            return false;
        }
        last_sign = cross.signum();
    }
    last_sign != 0.0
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

    const PITCH: Quad = [[0.0, 0.0], [105.0, 0.0], [105.0, 68.0], [0.0, 68.0]];

    /// Field → pixel homography of a 1920×1080 pinhole camera (f = 1500 px)
    /// standing at `pos` (metres, z up) and looking at `look` on the pitch.
    fn camera(pos: [f64; 3], look: [f64; 3]) -> [f64; 9] {
        let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ]
        };
        let unit = |a: [f64; 3]| {
            let n = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
            [a[0] / n, a[1] / n, a[2] / n]
        };
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let z = unit(sub(look, pos));
        let x = unit(cross(z, [0.0, 0.0, 1.0]));
        let y = cross(z, x);
        let (f, cx, cy) = (1500.0, 960.0, 540.0);
        // P = K [R | t] restricted to the ground plane: columns r1, r2, t.
        let row = |r: [f64; 3]| [r[0], r[1], -dot(r, pos)];
        let (rx, ry, rz) = (row(x), row(y), row(z));
        let mut h = [0.0; 9];
        for c in 0..3 {
            h[c] = f * rx[c] + cx * rz[c];
            h[3 + c] = f * ry[c] + cy * rz[c];
            h[6 + c] = rz[c];
        }
        h
    }

    /// Worst pixel disagreement between two poses over the field points `truth`
    /// shows on screen, allowing for the pitch's own symmetries.
    fn pose_error(truth: &[f64; 9], quad: &Quad) -> f64 {
        let got = solve_homography(PITCH, *quad).unwrap();
        let mut best = f64::INFINITY;
        for (mx, my) in [(false, false), (true, false), (false, true), (true, true)] {
            let mut worst: f64 = 0.0;
            for i in 0..=21 {
                for j in 0..=17 {
                    let (x, y) = (i as f64 * 5.0, j as f64 * 4.0);
                    let denom = truth[6] * x + truth[7] * y + truth[8];
                    let Some(want) = apply_homography(truth, [x, y]) else {
                        continue;
                    };
                    if denom <= 0.0
                        || !(0.0..1920.0).contains(&want[0])
                        || !(0.0..1080.0).contains(&want[1])
                    {
                        continue;
                    }
                    let field = [
                        if mx { 105.0 - x } else { x },
                        if my { 68.0 - y } else { y },
                    ];
                    let p = apply_homography(&got, field).unwrap();
                    worst = worst.max((p[0] - want[0]).hypot(p[1] - want[1]));
                }
            }
            best = best.min(worst);
        }
        best
    }

    #[test]
    fn canonical_pose_matches_screen_order_on_a_side_on_view() {
        let h = camera([52.5, -40.0, 20.0], [52.5, 34.0, 0.0]);
        let mut raw = [[0.0; 2]; 4];
        for (out, c) in raw.iter_mut().zip(PITCH.iter()) {
            *out = apply_homography(&h, *c).unwrap();
        }
        let pose = pose_quad(&h, &PITCH).unwrap();
        assert_eq!(pose, order_quad(&raw));
        assert!(pose_error(&h, &pose) < 1e-6);
    }

    /// Screen sorting pairs a touchline corner with a goal-line one here and
    /// the re-solved pose lands ~2 000 px off; the symmetry choice keeps it.
    #[test]
    fn canonical_pose_keeps_an_end_on_pose() {
        let h = camera([-20.0, 34.0, 15.0], [40.0, 34.0, 0.0]);
        let mut raw = [[0.0; 2]; 4];
        for (out, c) in raw.iter_mut().zip(PITCH.iter()) {
            *out = apply_homography(&h, *c).unwrap();
        }
        assert!(pose_error(&h, &order_quad(&raw)) > 500.0);
        let pose = pose_quad(&h, &PITCH).unwrap();
        assert!(pose_error(&h, &pose) < 1e-6);
    }

    /// A broadcast camera panned to the penalty area puts the near corner
    /// behind itself; four corners cannot tell that view, so no pose at all.
    #[test]
    fn pose_quad_refuses_a_corner_behind_the_camera() {
        let h = camera([52.5, -25.0, 18.0], [95.0, 34.0, 0.0]);
        let mut raw = [[0.0; 2]; 4];
        for (out, c) in raw.iter_mut().zip(PITCH.iter()) {
            *out = apply_homography(&h, *c).unwrap();
        }
        assert!(pose_error(&h, &order_quad(&raw)) > 1000.0);
        assert!(pose_quad(&h, &PITCH).is_none());
    }

    #[test]
    fn convexity_rejects_bowties_and_lines() {
        assert!(is_convex_quad(&PITCH));
        assert!(!is_convex_quad(&[
            [0.0, 0.0],
            [10.0, 10.0],
            [10.0, 0.0],
            [0.0, 10.0]
        ]));
        assert!(!is_convex_quad(&[
            [0.0, 0.0],
            [1.0, 0.0],
            [2.0, 0.0],
            [3.0, 0.0]
        ]));
        assert!(!is_convex_quad(&[
            [0.0, 0.0],
            [f64::NAN, 0.0],
            [1.0, 1.0],
            [0.0, 1.0]
        ]));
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
