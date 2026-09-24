//! Field calibration model + homography solver (Epic 4 Sprint 2, T11).
//!
//! `FieldCalibration` is the persisted artifact emitted by the manual 4-point
//! calibration UI: 4 pixel correspondences with the standard FIFA field
//! corners + the resulting 3x3 homography (row-major) and its inverse.
//!
//! The 3x3 homography is stored as `[f64; 9]` in row-major order — flat
//! arrays serialize as JSON arrays without extra ceremony, and that matches
//! what the Python sidecar already expects on the wire.

use nalgebra::{DMatrix, DVector, Matrix3, SMatrix, SVector};

type Matrix8 = SMatrix<f64, 8, 8>;
type Vector8 = SVector<f64, 8>;
use serde::{Deserialize, Serialize};
use specta::Type;
use thiserror::Error;

/// FIFA standard pitch corners (105 m × 68 m), top-left, top-right,
/// bottom-right, bottom-left — the canonical order the UI prompts the user
/// to click.
pub const FIFA_FIELD_CORNERS: [[f64; 2]; 4] =
    [[0.0, 0.0], [105.0, 0.0], [105.0, 68.0], [0.0, 68.0]];

/// One (pixel, field) correspondence the calibration was solved from.
/// `pixel_xy` is in source-frame pixels, `field_xy` is in meters (the same
/// field coordinate system the homography solver and `FIFA_FIELD_CORNERS`
/// share). Persisting these lets the inline editor redraw + drag the exact
/// reference points the user (or auto-map) placed, rather than re-deriving
/// only the four pitch corners.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationCorrespondence {
    pub pixel_xy: [f64; 2],
    pub field_xy: [f64; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FieldCalibration {
    pub id: String,
    pub project_id: String,
    pub video_id: String,
    pub segment_idx: i32,
    pub points_pixel: [[f64; 2]; 4],
    pub homography: [f64; 9],
    pub inverse_homography: [f64; 9],
    pub field_corners: [[f64; 2]; 4],
    /// The (pixel, field) pairs the homography was solved from. `None` for
    /// legacy rows / interpolated results; consumers synthesize the four
    /// `field_corners ↔ points_pixel` pairs as a fallback.
    pub correspondences: Option<Vec<CalibrationCorrespondence>>,
    pub created_at: String,
}

#[derive(Debug, Error)]
pub enum CalibrationError {
    #[error("Calibration points are collinear or degenerate (matrix is singular)")]
    Singular,
    #[error("Homography matrix is non-invertible (det ≈ 0)")]
    NonInvertible,
}

/// Solve the DLT (Direct Linear Transform) for a homography mapping the four
/// `pixel_pts` to the four `field_pts`. With h22 fixed at 1 the system is
/// 8 equations × 8 unknowns; we solve it with LU decomposition.
pub fn solve_homography(
    pixel_pts: [[f64; 2]; 4],
    field_pts: [[f64; 2]; 4],
) -> Result<[f64; 9], CalibrationError> {
    let mut a = Matrix8::zeros();
    let mut b = Vector8::zeros();

    for i in 0..4 {
        let [x, y] = pixel_pts[i];
        let [u, v] = field_pts[i];
        let r0 = 2 * i;
        let r1 = 2 * i + 1;

        // x-row: x y 1 0 0 0 -x*u -y*u  | u
        a[(r0, 0)] = x;
        a[(r0, 1)] = y;
        a[(r0, 2)] = 1.0;
        a[(r0, 6)] = -x * u;
        a[(r0, 7)] = -y * u;
        b[r0] = u;

        // y-row: 0 0 0 x y 1 -x*v -y*v  | v
        a[(r1, 3)] = x;
        a[(r1, 4)] = y;
        a[(r1, 5)] = 1.0;
        a[(r1, 6)] = -x * v;
        a[(r1, 7)] = -y * v;
        b[r1] = v;
    }

    let decomp = a.lu();
    let solution = decomp.solve(&b).ok_or(CalibrationError::Singular)?;

    let mut h = [0.0_f64; 9];
    for i in 0..8 {
        h[i] = solution[i];
    }
    h[8] = 1.0;
    Ok(h)
}

/// Hartley isotropic normalization for a 2D point set: translate to the
/// centroid and scale so the mean distance to the origin is √2. Returns the
/// 3×3 similarity transform `T` (raw → normalized) and the normalized points.
///
/// Conditioning the DLT this way is what keeps the solve stable when the
/// correspondences span large or off-screen pixel coordinates (a panning
/// broadcast camera pushes reference points to x ≈ −5000 / +8000). Without it
/// the design matrix mixes terms of magnitude 1 with terms of ~10⁵ and a tiny
/// change in one point swings the whole homography — the "drag one point and
/// the overlay flies everywhere" bug.
fn normalize_points(pts: &[[f64; 2]]) -> (Matrix3<f64>, Vec<[f64; 2]>) {
    let n = pts.len() as f64;
    let (mut cx, mut cy) = (0.0, 0.0);
    for p in pts {
        cx += p[0];
        cy += p[1];
    }
    cx /= n;
    cy /= n;
    let mut mean_d = 0.0;
    for p in pts {
        mean_d += ((p[0] - cx).powi(2) + (p[1] - cy).powi(2)).sqrt();
    }
    mean_d /= n;
    let s = if mean_d > 1e-12 {
        std::f64::consts::SQRT_2 / mean_d
    } else {
        1.0
    };
    #[rustfmt::skip]
    let t = Matrix3::new(
        s,   0.0, -s * cx,
        0.0, s,   -s * cy,
        0.0, 0.0, 1.0,
    );
    let norm = pts
        .iter()
        .map(|p| [s * (p[0] - cx), s * (p[1] - cy)])
        .collect();
    (t, norm)
}

/// Solve the DLT for a homography from `N ≥ 4` arbitrary (pixel, field)
/// correspondences via least-squares — the LiveTagPro / Hudl style dense
/// reference-point flow where the user marks any visible features (sideline
/// corners, penalty-box corners, center-circle tangents, penalty spots, ...)
/// instead of being forced to find all four pitch corners in a single frame.
///
/// Numerically:
///   • Hartley-normalize the pixel and field point sets independently
///   • build the 2N × 8 design matrix A and 2N RHS vector b (h22 ≡ 1) in the
///     normalized frame
///   • solve via SVD pseudo-inverse — robust to noisy / coplanar samples
///     in a way the LU solver in `solve_homography` is not
///   • denormalize: H = S⁻¹ · H_norm · T (T normalizes pixels, S the field)
///
/// Returns `Singular` if SVD reports a degenerate system (≥ 3 collinear pts,
/// degenerate ranks, etc.).
pub fn solve_homography_n(pairs: &[([f64; 2], [f64; 2])]) -> Result<[f64; 9], CalibrationError> {
    solve_homography_n_impl(pairs, None)
}

/// Weighted variant of [`solve_homography_n`]: each correspondence's two rows
/// are scaled by `√weight` so a high-weight pair dominates the least-squares
/// fit. Used by the inline editor so a hand-corrected point can outweigh the
/// many auto-seeded points (otherwise a single drag is averaged away). Falls
/// back to uniform weighting when `weights` is empty or mismatched in length.
pub fn solve_homography_n_weighted(
    pairs: &[([f64; 2], [f64; 2])],
    weights: &[f64],
) -> Result<[f64; 9], CalibrationError> {
    let w = if weights.len() == pairs.len() {
        Some(weights)
    } else {
        None
    };
    solve_homography_n_impl(pairs, w)
}

/// Shared core for the (optionally weighted) normalized N-point DLT.
fn solve_homography_n_impl(
    pairs: &[([f64; 2], [f64; 2])],
    weights: Option<&[f64]>,
) -> Result<[f64; 9], CalibrationError> {
    if pairs.len() < 4 {
        return Err(CalibrationError::Singular);
    }
    let pixels: Vec<[f64; 2]> = pairs.iter().map(|p| p.0).collect();
    let fields: Vec<[f64; 2]> = pairs.iter().map(|p| p.1).collect();
    let (t_pix, pn) = normalize_points(&pixels);
    let (s_fld, fnorm) = normalize_points(&fields);

    let rows = pairs.len() * 2;
    let mut a = DMatrix::<f64>::zeros(rows, 8);
    let mut b = DVector::<f64>::zeros(rows);
    for i in 0..pairs.len() {
        let [x, y] = pn[i];
        let [u, v] = fnorm[i];
        let w = weights.map_or(1.0, |ws| ws[i].max(0.0).sqrt());
        let r0 = 2 * i;
        let r1 = 2 * i + 1;
        // x-row: x y 1 0 0 0 -xu -yu | u   (all × w)
        a[(r0, 0)] = x * w;
        a[(r0, 1)] = y * w;
        a[(r0, 2)] = w;
        a[(r0, 6)] = -x * u * w;
        a[(r0, 7)] = -y * u * w;
        b[r0] = u * w;
        // y-row: 0 0 0 x y 1 -xv -yv | v   (all × w)
        a[(r1, 3)] = x * w;
        a[(r1, 4)] = y * w;
        a[(r1, 5)] = w;
        a[(r1, 6)] = -x * v * w;
        a[(r1, 7)] = -y * v * w;
        b[r1] = v * w;
    }

    let svd = a.svd(true, true);
    let solution = svd
        .solve(&b, 1e-10)
        .map_err(|_| CalibrationError::Singular)?;

    #[rustfmt::skip]
    let h_norm = Matrix3::new(
        solution[0], solution[1], solution[2],
        solution[3], solution[4], solution[5],
        solution[6], solution[7], 1.0,
    );
    // Denormalize back to raw pixel↔field space: field = S⁻¹ H_norm T · pixel.
    let s_inv = s_fld.try_inverse().ok_or(CalibrationError::Singular)?;
    let h_mat = s_inv * h_norm * t_pix;
    let scale = h_mat[(2, 2)];
    if scale.abs() < 1e-12 {
        return Err(CalibrationError::Singular);
    }
    let h_mat = h_mat / scale;
    Ok([
        h_mat[(0, 0)],
        h_mat[(0, 1)],
        h_mat[(0, 2)],
        h_mat[(1, 0)],
        h_mat[(1, 1)],
        h_mat[(1, 2)],
        h_mat[(2, 0)],
        h_mat[(2, 1)],
        h_mat[(2, 2)],
    ])
}

/// Invert a 3x3 row-major homography. Returns `NonInvertible` if the matrix
/// is singular within nalgebra's numerical threshold.
pub fn invert_3x3(h: [f64; 9]) -> Result<[f64; 9], CalibrationError> {
    let m = Matrix3::new(h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8]);
    let inv = m.try_inverse().ok_or(CalibrationError::NonInvertible)?;
    let mut out = [0.0_f64; 9];
    for r in 0..3 {
        for c in 0..3 {
            out[r * 3 + c] = inv[(r, c)];
        }
    }
    Ok(out)
}

/// Apply a row-major 3x3 homography to a 2D point.
pub fn apply_homography(h: &[f64; 9], pt: [f64; 2]) -> [f64; 2] {
    let [x, y] = pt;
    let denom = h[6] * x + h[7] * y + h[8];
    [
        (h[0] * x + h[1] * y + h[2]) / denom,
        (h[3] * x + h[4] * y + h[5]) / denom,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64, eps: f64) -> bool {
        (a - b).abs() < eps
    }

    #[test]
    fn solve_homography_recovers_identity_on_square() {
        // Pixel points form a unit square; field corners scale to a 2x2
        // square — the recovered homography should send pixel pts to field
        // pts within numerical tolerance.
        let pixel = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        let field = [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];

        let h = solve_homography(pixel, field).unwrap();

        for i in 0..4 {
            let mapped = apply_homography(&h, pixel[i]);
            assert!(
                approx(mapped[0], field[i][0], 1e-9) && approx(mapped[1], field[i][1], 1e-9),
                "point {} mismatch: got {:?}, want {:?}",
                i,
                mapped,
                field[i]
            );
        }
    }

    #[test]
    fn solve_homography_realistic_camera() {
        // Pixel coords from a hypothetical broadcast camera, mapped to FIFA
        // field corners. Round-trip via homography + inverse should be
        // identity at the input points.
        let pixel = [
            [120.0, 80.0],
            [1800.0, 95.0],
            [1900.0, 1000.0],
            [60.0, 980.0],
        ];
        let h = solve_homography(pixel, FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();

        for px in pixel {
            let field = apply_homography(&h, px);
            let back = apply_homography(&inv, field);
            assert!(approx(back[0], px[0], 1e-6));
            assert!(approx(back[1], px[1], 1e-6));
        }
    }

    #[test]
    fn solve_homography_collinear_points_errors() {
        let collinear = [[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [3.0, 0.0]];
        let result = solve_homography(collinear, FIFA_FIELD_CORNERS);
        assert!(matches!(result, Err(CalibrationError::Singular)));
    }

    /// Why the read paths keep the 4-point LU solver.
    ///
    /// `normalize_points` warns that a broadcast pan pushes reference points to
    /// x ≈ −5000 / +8000 and that an unnormalized design matrix then "swings the
    /// whole homography" when one point moves. That is a least-squares problem:
    /// it applies to the N-point path, which is why that path is normalized.
    ///
    /// With exactly four correspondences the system is square and exactly
    /// determined — there is no residual for normalization to redistribute, so
    /// both solvers land on the same answer. Measured over quads from tactical
    /// (all corners on screen) to extreme (corners at x = −18000 / +31000):
    /// round-trip error stays at 1e-13..1e-11 px for both, and a 1 px drag of
    /// one corner moves the far goal mouth by an identical amount to six
    /// decimals. Switching the read paths to the normalized DLT would cost a
    /// little accuracy and buy nothing.
    #[test]
    fn four_point_solvers_agree_even_on_extreme_broadcast_quads() {
        let apply = |h: &[f64; 9], p: [f64; 2]| {
            let w = h[6] * p[0] + h[7] * p[1] + h[8];
            [
                (h[0] * p[0] + h[1] * p[1] + h[2]) / w,
                (h[3] * p[0] + h[4] * p[1] + h[5]) / w,
            ]
        };
        let quads = [
            [
                [100.0, 80.0],
                [1820.0, 80.0],
                [1820.0, 1000.0],
                [100.0, 1000.0],
            ],
            [
                [-5000.0, 220.0],
                [8000.0, 260.0],
                [9800.0, 1040.0],
                [-6600.0, 1010.0],
            ],
            [
                [-18000.0, 300.0],
                [26000.0, 305.0],
                [31000.0, 1060.0],
                [-22000.0, 1055.0],
            ],
        ];
        for quad in quads {
            let pairs: Vec<_> = quad
                .iter()
                .zip(FIFA_FIELD_CORNERS.iter())
                .map(|(p, f)| (*p, *f))
                .collect();
            let lu = solve_homography(quad, FIFA_FIELD_CORNERS).unwrap();
            let dlt = solve_homography_n(&pairs).unwrap();

            // Both reproduce the picked pixels from the field corners.
            for (solver, h) in [("lu", lu), ("dlt", dlt)] {
                let inv = invert_3x3(h).unwrap();
                for i in 0..4 {
                    let px = apply(&inv, FIFA_FIELD_CORNERS[i]);
                    let d = ((px[0] - quad[i][0]).powi(2) + (px[1] - quad[i][1]).powi(2)).sqrt();
                    assert!(d < 1e-6, "{solver} corner {i} round-trip off by {d} px");
                }
            }

            // And they react identically to a 1 px hand-drag, which is the
            // sensitivity the normalization comment is about.
            let mut nudged = quad;
            nudged[0][0] += 1.0;
            let nudged_pairs: Vec<_> = nudged
                .iter()
                .zip(FIFA_FIELD_CORNERS.iter())
                .map(|(p, f)| (*p, *f))
                .collect();
            let probe = [52.5, 0.0]; // far goal mouth, not the centroid
            let moved = |before: [f64; 9], after: [f64; 9]| {
                let a = apply(&invert_3x3(before).unwrap(), probe);
                let b = apply(&invert_3x3(after).unwrap(), probe);
                ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
            };
            let lu_move = moved(lu, solve_homography(nudged, FIFA_FIELD_CORNERS).unwrap());
            let dlt_move = moved(dlt, solve_homography_n(&nudged_pairs).unwrap());
            assert!(
                (lu_move - dlt_move).abs() < 1e-6,
                "solvers differ in sensitivity: lu={lu_move} dlt={dlt_move}"
            );
        }
    }

    #[test]
    fn solve_homography_n_matches_4pt_solver_on_clean_data() {
        // With exactly 4 noise-free correspondences the SVD-LSQ solver
        // should reproduce the same homography as the LU 4-pt solver.
        let pixel = [
            [120.0, 80.0],
            [1800.0, 95.0],
            [1900.0, 1000.0],
            [60.0, 980.0],
        ];
        let h4 = solve_homography(pixel, FIFA_FIELD_CORNERS).unwrap();
        let pairs: Vec<_> = pixel
            .iter()
            .zip(FIFA_FIELD_CORNERS.iter())
            .map(|(p, f)| (*p, *f))
            .collect();
        let hn = solve_homography_n(&pairs).unwrap();
        for i in 0..9 {
            assert!(
                approx(h4[i], hn[i], 1e-6),
                "H[{i}] divergence: 4pt={} npt={}",
                h4[i],
                hn[i]
            );
        }
    }

    #[test]
    fn solve_homography_n_lsq_averages_noisy_samples() {
        // 8 broadcast-frame correspondences, each perturbed by uniform
        // sub-pixel noise — LSQ should recover the underlying H with much
        // less residual error than a worst-case 4-pt fit on the same data.
        let truth = [
            [120.0, 80.0],
            [1800.0, 95.0],
            [1900.0, 1000.0],
            [60.0, 980.0],
        ];
        let h_truth = solve_homography(truth, FIFA_FIELD_CORNERS).unwrap();

        // 8 extra reference points sampled at known field locations,
        // projected back to pixel space via the truth H, then jittered by
        // ≤ 0.5 px to simulate measurement noise.
        let extra_field = [
            [52.5, 0.0],   // halfway line, top sideline
            [52.5, 68.0],  // halfway line, bottom sideline
            [52.5, 34.0],  // center spot
            [11.0, 34.0],  // left penalty spot
            [94.0, 34.0],  // right penalty spot
            [16.5, 13.84], // left penalty area corner (top)
            [88.5, 13.84], // right penalty area corner (top)
            [0.0, 34.0],   // left goal-line midpoint
        ];
        let inv = invert_3x3(h_truth).unwrap();
        let mut pairs: Vec<([f64; 2], [f64; 2])> = truth
            .iter()
            .zip(FIFA_FIELD_CORNERS.iter())
            .map(|(p, f)| (*p, *f))
            .collect();
        for (i, f) in extra_field.iter().enumerate() {
            let px_clean = apply_homography(&inv, *f);
            // deterministic ±0.5 px jitter
            let jx = ((i * 13) % 7) as f64 / 7.0 - 0.5;
            let jy = ((i * 31) % 11) as f64 / 11.0 - 0.5;
            pairs.push(([px_clean[0] + jx, px_clean[1] + jy], *f));
        }

        let h_lsq = solve_homography_n(&pairs).unwrap();
        // Round-trip: project a held-out field point through both H matrices
        // and compare. Sub-pixel agreement confirms the LSQ averaged out noise.
        let probe_field = [30.0, 50.0];
        let inv_truth = invert_3x3(h_truth).unwrap();
        let inv_lsq = invert_3x3(h_lsq).unwrap();
        let px_truth = apply_homography(&inv_truth, probe_field);
        let px_lsq = apply_homography(&inv_lsq, probe_field);
        assert!(
            (px_truth[0] - px_lsq[0]).abs() < 2.0,
            "x diverged: truth {} vs lsq {}",
            px_truth[0],
            px_lsq[0]
        );
        assert!(
            (px_truth[1] - px_lsq[1]).abs() < 2.0,
            "y diverged: truth {} vs lsq {}",
            px_truth[1],
            px_lsq[1]
        );
    }

    #[test]
    fn weighted_solve_honors_heavy_points_over_an_outlier() {
        // Truth homography from a realistic broadcast quad.
        let truth = [
            [120.0, 80.0],
            [1800.0, 95.0],
            [1900.0, 1000.0],
            [60.0, 980.0],
        ];
        // 4 clean corner correspondences + 1 gross outlier (correct field, but
        // pixel yanked 300 px away — like a mis-dropped handle).
        let mut pairs: Vec<([f64; 2], [f64; 2])> = truth
            .iter()
            .zip(FIFA_FIELD_CORNERS.iter())
            .map(|(p, f)| (*p, *f))
            .collect();
        pairs.push(([960.0 + 300.0, 540.0 + 300.0], [52.5, 34.0]));

        // Uniform weights: the outlier drags the fit. Heavy weights on the 4
        // good points (the "manual" emphasis) should pin the fit to them.
        let uniform = solve_homography_n_weighted(&pairs, &[]).unwrap();
        let heavy =
            solve_homography_n_weighted(&pairs, &[100.0, 100.0, 100.0, 100.0, 1.0]).unwrap();

        // Reproject the first true corner pixel through each; the heavy fit
        // should land far closer to its true field coord (0,0).
        let err = |h: &[f64; 9]| {
            let f = apply_homography(h, truth[0]);
            f[0].hypot(f[1])
        };
        let heavy_err = err(&heavy);
        let uniform_err = err(&uniform);
        assert!(
            heavy_err < uniform_err,
            "weighting should reduce error on the heavy point: heavy={heavy_err} uniform={uniform_err}"
        );
        assert!(heavy_err < 1.0, "heavy point not honored: err={heavy_err}");

        // Empty / mismatched weights == the unweighted solver.
        let plain = solve_homography_n(&pairs).unwrap();
        for i in 0..9 {
            assert!(approx(plain[i], uniform[i], 1e-9));
        }
    }

    #[test]
    fn solve_homography_n_rejects_too_few_points() {
        let pairs = vec![([0.0, 0.0], [0.0, 0.0]), ([1.0, 0.0], [1.0, 0.0])];
        assert!(matches!(
            solve_homography_n(&pairs),
            Err(CalibrationError::Singular)
        ));
    }

    #[test]
    fn invert_3x3_identity() {
        let identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let inv = invert_3x3(identity).unwrap();
        for i in 0..9 {
            assert!(approx(inv[i], identity[i], 1e-12));
        }
    }
}
