//! Field auto-calibration — the native port of the Python sidecar's
//! calibration stack (`auto_calibrate.py` + `auto_calibrate_tvcalib.py` +
//! `auto_calibrate_lines.py` + `auto_calibrate_cv.py`).
//!
//! Strategy ladder (mirrors `calibrate_frame`):
//!
//! 1. **Seed refine** — refine a caller-supplied quad (existing / manual
//!    calibration) against the white lines via the multi-seed chamfer fit.
//! 2. **Keypoint ML** — pitch-keypoint model cold-start: heatmap peaks →
//!    RANSAC homography → FIFA-corner quad → chamfer refine snaps it onto the
//!    painted lines; falls back to the spread-gated raw fit when the refine
//!    declines.
//! 3. **Classical** — green-blob quad as a chamfer seed; honest `None` on the
//!    hard views.
//!
//! `None` ⇒ the caller falls back to the manual dialog.

pub mod chamfer;
pub mod classical;
pub mod mask;
pub mod powell;
pub mod track;

use super::frame::BgrFrame;
use super::geometry::{apply_homography, order_quad, ransac_homography, Quad};
use super::pitch_keypoints::{
    minor_axis_spread_frac, pitch_keypoints, DetectedKeypoint, PitchKeypointModel, FIFA_CORNERS,
    MIN_KEYPOINTS, MIN_RAW_CONFIDENCE, MIN_SPREAD_FRAC, RANSAC_ITERATIONS, RANSAC_REPROJ_PX,
};
use super::InferenceResult;
use crate::models::calibration::solve_homography;
use chamfer::{refine_seed_against_lines, FieldMasks};
use classical::passes_geometry;

/// Keep an atlas correspondence only when its projection lands within this
/// radius of an actually-detected keypoint — drops the phantom handles a
/// slightly-off pose would extrapolate into unobserved regions.
const SUPPORT_RADIUS_PX: f64 = 160.0;

/// Best-effort calibration with a confidence in [0, 1] — the native
/// `AutoCalibResult`. The dispatcher / callers use `confidence` and
/// `correspondences` exactly like the Python wire payload.
#[derive(Debug, Clone)]
pub struct AutoCalibResult {
    /// TL, TR, BR, BL pitch-corner pixels (may extrapolate off-screen on
    /// partial views — that's expected; prefer the correspondences).
    pub points_pixel: Quad,
    pub confidence: f32,
    pub method: String,
    /// N × [px, py, fx, fy] pairs for the DLT N-point save path.
    pub correspondences: Option<Vec<[f64; 4]>>,
}

/// Run the calibration ladder on a decoded frame. `masks` may be precomputed
/// (the per-frame tracker shares them across strategies); `None` means
/// "compute here if possible".
pub fn calibrate_frame(
    frame: &BgrFrame,
    seed_quad: Option<&Quad>,
    keypoint_model: Option<&PitchKeypointModel>,
) -> InferenceResult<Option<AutoCalibResult>> {
    let masks = FieldMasks::compute(frame);
    calibrate_with_masks(frame, masks.as_ref(), seed_quad, keypoint_model)
}

pub fn calibrate_with_masks(
    frame: &BgrFrame,
    masks: Option<&FieldMasks>,
    seed_quad: Option<&Quad>,
    keypoint_model: Option<&PitchKeypointModel>,
) -> InferenceResult<Option<AutoCalibResult>> {
    // 1. Reliable path: refine the caller's seed against the white lines.
    if let (Some(seed), Some(masks)) = (seed_quad, masks) {
        if let Some(result) = auto_calibrate_lines(masks, Some(seed)) {
            log::info!(
                "native calibrate: refined existing seed (conf={:.2})",
                result.confidence
            );
            return Ok(Some(result));
        }
    }

    // 2. Keypoint ML cold-start (with chamfer refine when lines are visible).
    if let Some(model) = keypoint_model {
        let keypoints = model.detect_keypoints(frame)?;
        if let Some(result) =
            keypoint_calibrate(&keypoints, masks, frame.width as f64, frame.height as f64)
        {
            log::info!(
                "native calibrate: {} (conf={:.2})",
                result.method,
                result.confidence
            );
            return Ok(Some(result));
        }
    }

    // 3. Classical cold-start: green-blob quad as a chamfer seed.
    if let Some(masks) = masks {
        let cv_seed = classical::auto_calibrate_cv(masks);
        if let Some(result) = auto_calibrate_lines(masks, cv_seed.as_ref().map(|r| &r.points_pixel))
        {
            log::info!(
                "native calibrate: classical line-fit (conf={:.2})",
                result.confidence
            );
            return Ok(Some(result));
        }
    }

    log::info!("native calibrate: all strategies failed; manual fallback expected");
    Ok(None)
}

/// Multi-seed chamfer line fit with the full-pitch geometry gate — port of
/// `auto_calibrate_lines()`. Best inlier ratio across all candidate seeds wins.
pub fn auto_calibrate_lines(masks: &FieldMasks, seed: Option<&Quad>) -> Option<AutoCalibResult> {
    let seeds = chamfer::candidate_seeds(masks, seed);
    if seeds.is_empty() {
        return None;
    }
    let mut best_ratio = -1.0f64;
    let mut best_quad: Option<Quad> = None;
    for candidate in &seeds {
        let (ratio, quad) = chamfer::refine(masks, candidate);
        if ratio > best_ratio {
            best_ratio = ratio;
            best_quad = Some(quad);
        }
    }
    let quad = best_quad?;
    if !passes_geometry(&quad) || best_ratio < chamfer::ACCEPT_INLIER_RATIO {
        return None;
    }
    Some(AutoCalibResult {
        points_pixel: quad,
        confidence: best_ratio.clamp(0.0, 1.0) as f32,
        method: "opencv-linefit".into(),
        correspondences: None,
    })
}

/// Keypoint-ML calibration — port of `auto_calibrate_tvcalib()` including the
/// chamfer-refine integration and both acceptance paths.
pub fn keypoint_calibrate(
    keypoints: &[DetectedKeypoint],
    masks: Option<&FieldMasks>,
    src_w: f64,
    src_h: f64,
) -> Option<AutoCalibResult> {
    if keypoints.len() < MIN_KEYPOINTS {
        return None;
    }
    let field: Vec<[f64; 2]> = keypoints.iter().map(|k| k.field).collect();
    let pixel: Vec<[f64; 2]> = keypoints.iter().map(|k| k.pixel).collect();
    let fit = ransac_homography(&field, &pixel, RANSAC_REPROJ_PX, RANSAC_ITERATIONS).ok()?;

    // Few inliers are acceptable only on a narrow-spread (center-circle) view,
    // where the chamfer refine is the real accuracy gate.
    if fit.inlier_count < MIN_KEYPOINTS {
        let spread = minor_axis_spread_frac(&pixel, &fit.inliers, src_w, src_h);
        if fit.inlier_count < 3 || spread >= MIN_SPREAD_FRAC {
            return None;
        }
    }

    let mut quad = [[0.0f64; 2]; 4];
    for (out, corner) in quad.iter_mut().zip(FIFA_CORNERS.iter()) {
        *out = apply_homography(&fit.homography, *corner)?;
    }
    let quad = order_quad(&quad);

    // Snap the pose onto the ACTUAL white lines + circle. On success this is
    // the most accurate result we have; emit atlas correspondences so the
    // save uses the well-conditioned N-point DLT path.
    if let Some(masks) = masks {
        if let Some((refined, ratio)) = refine_seed_against_lines(masks, &quad) {
            let correspondences = atlas_correspondences(&refined, src_w, src_h, Some(&pixel));
            return Some(AutoCalibResult {
                points_pixel: refined,
                confidence: ratio as f32,
                method: "tvcalib+linefit".into(),
                correspondences: correspondences.filter(|c| c.len() >= MIN_KEYPOINTS),
            });
        }
    }

    // Refine declined (few markings) → the raw keypoint fit, with confidence
    // down-weighted on ill-conditioned clusters so they surface for review.
    if fit.inlier_count < MIN_KEYPOINTS {
        return None; // narrow-spread 3-inlier case was only worth a refine try
    }
    let inlier_confs: Vec<f32> = keypoints
        .iter()
        .zip(fit.inliers.iter())
        .filter(|(_, &keep)| keep)
        .map(|(k, _)| k.conf)
        .collect();
    let inlier_conf = inlier_confs.iter().sum::<f32>() / inlier_confs.len() as f32;
    let spread = minor_axis_spread_frac(&pixel, &fit.inliers, src_w, src_h);
    let cond_factor = (spread / MIN_SPREAD_FRAC).min(1.0) as f32;
    let confidence = (inlier_conf * (fit.inlier_count as f32 / 8.0)).min(1.0) * cond_factor;
    if confidence < MIN_RAW_CONFIDENCE {
        return None;
    }
    let correspondences: Vec<[f64; 4]> = keypoints
        .iter()
        .zip(fit.inliers.iter())
        .filter(|(_, &keep)| keep)
        .map(|(k, _)| [k.pixel[0], k.pixel[1], k.field[0], k.field[1]])
        .collect();
    Some(AutoCalibResult {
        points_pixel: quad,
        confidence,
        method: "tvcalib-keypoints".into(),
        correspondences: Some(correspondences),
    })
}

/// Project every canonical atlas keypoint through the quad's pose; keep the
/// ones that land in-frame AND within [`SUPPORT_RADIUS_PX`] of a real
/// detection (evidence, not extrapolation).
pub fn atlas_correspondences(
    quad: &Quad,
    src_w: f64,
    src_h: f64,
    support: Option<&[[f64; 2]]>,
) -> Option<Vec<[f64; 4]>> {
    let h_inv = solve_homography(FIFA_CORNERS, *quad).ok()?;
    let mut out = Vec::new();
    for (_name, fx, fy) in pitch_keypoints().iter() {
        let Some([x, y]) = apply_homography(&h_inv, [*fx, *fy]) else {
            continue;
        };
        if !(x >= 0.0 && x < src_w && y >= 0.0 && y < src_h) {
            continue;
        }
        if let Some(support) = support {
            let near = support
                .iter()
                .any(|p| (p[0] - x).hypot(p[1] - y) <= SUPPORT_RADIUS_PX);
            if !near {
                continue;
            }
        }
        out.push([x, y, *fx, *fy]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keypoints_from_pose(quad: &Quad, indices: &[usize]) -> Vec<DetectedKeypoint> {
        let h = solve_homography(FIFA_CORNERS, *quad).unwrap();
        let atlas = pitch_keypoints();
        indices
            .iter()
            .map(|&i| {
                let (_n, fx, fy) = atlas[i];
                DetectedKeypoint {
                    field: [fx, fy],
                    pixel: apply_homography(&h, [fx, fy]).unwrap(),
                    conf: 0.9,
                }
            })
            .collect()
    }

    #[test]
    fn keypoint_calibrate_raw_path_without_masks() {
        let quad: Quad = [
            [180.0, 90.0],
            [1750.0, 110.0],
            [1880.0, 1000.0],
            [60.0, 970.0],
        ];
        let kps = keypoints_from_pose(&quad, &[0, 1, 2, 3, 4, 5, 20, 21, 24, 25]);
        let result = keypoint_calibrate(&kps, None, 1920.0, 1080.0).expect("raw fit");
        assert_eq!(result.method, "tvcalib-keypoints");
        assert!(result.confidence > 0.8);
        assert_eq!(result.correspondences.as_ref().unwrap().len(), 10);
    }

    #[test]
    fn atlas_correspondences_respect_support_radius() {
        let quad: Quad = [
            [180.0, 90.0],
            [1750.0, 110.0],
            [1880.0, 1000.0],
            [60.0, 970.0],
        ];
        // Support only around the top-left corner's pixel.
        let h = solve_homography(FIFA_CORNERS, quad).unwrap();
        let tl = apply_homography(&h, [0.0, 0.0]).unwrap();
        let supported = atlas_correspondences(&quad, 1920.0, 1080.0, Some(&[tl])).unwrap();
        let unsupported = atlas_correspondences(&quad, 1920.0, 1080.0, None).unwrap();
        assert!(
            supported.len() < unsupported.len(),
            "{} vs {}",
            supported.len(),
            unsupported.len()
        );
        assert!(!supported.is_empty());
        // Every supported point is genuinely near the support pixel.
        for c in &supported {
            assert!((c[0] - tl[0]).hypot(c[1] - tl[1]) <= SUPPORT_RADIUS_PX);
        }
    }

    #[test]
    fn keypoint_calibrate_needs_enough_keypoints() {
        let quad: Quad = [
            [180.0, 90.0],
            [1750.0, 110.0],
            [1880.0, 1000.0],
            [60.0, 970.0],
        ];
        let kps = keypoints_from_pose(&quad, &[0, 1, 2]);
        assert!(keypoint_calibrate(&kps, None, 1920.0, 1080.0).is_none());
    }
}
