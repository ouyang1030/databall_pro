//! Pitch-keypoint auto-calibration — port of the ML half of the sidecar's
//! `auto_calibrate_tvcalib.py`.
//!
//! Model contract (`pitch_keypoints.onnx`, see
//! `resources/models/PITCH_KEYPOINTS_MODEL_CARD.md`):
//!
//! ```text
//! Input   input     [1, 3, 540, 960]  f32 — ImageNet-normalized, RGB, CHW
//! Output  heatmaps  [1, K, 135, 240]  f32 — per-keypoint probability [0, 1],
//!                                            channel order == PITCH_KEYPOINTS
//! ```
//!
//! Flow: heatmap peak-pick (with soft-argmax sub-cell refinement) → (pixel,
//! field-meter) correspondences → deterministic RANSAC homography → FIFA
//! corner reprojection + confidence gating.
//!
//! **Boundary note:** the Python pipeline follows this fit with a chamfer
//! line/circle refinement (`refine_seed_against_lines`) that snaps the pose
//! onto the painted markings — that step needs a Powell optimizer and stays in
//! Python until a later phase. Consequently this native fit corresponds to the
//! Python "tvcalib-keypoints" (raw) path, including its narrow-spread
//! confidence down-weighting; the refine-rescued acceptance branch (3 inliers
//! on a center-circle view) is intentionally NOT ported, because without the
//! refine there is nothing to rescue the ill-conditioned fit.

use std::sync::Arc;

use super::backend::LoadedModel;
use super::field_calib::chamfer;
use super::frame::BgrFrame;
use super::geometry::{apply_homography, order_quad, ransac_homography, Quad};
use super::{InferenceError, InferenceResult};

pub const INPUT_W: usize = 960;
pub const INPUT_H: usize = 540;
const MODEL_INPUT_NAME: &str = "input";

/// Heatmap peak below this ⇒ the keypoint is not visible in the frame.
pub(crate) const KP_PEAK_THRESHOLD: f32 = 0.45;
/// Lowest peak still worth using as a *seed* for the line fit when everything
/// else failed. On centre-circle broadcast views the points that break the
/// halfway-line degeneracy (circle extremes, circle bounding-box corners) come
/// out at roughly the right place but at 0.2–0.4.
pub(crate) const KP_SEED_THRESHOLD: f32 = 0.25;
/// A homography needs ≥4 correspondences (and ≥4 RANSAC inliers).
pub(crate) const MIN_KEYPOINTS: usize = 4;
/// RANSAC reprojection inlier threshold in source pixels.
pub(crate) const RANSAC_REPROJ_PX: f64 = 12.0;
pub(crate) const RANSAC_ITERATIONS: u32 = 500;
/// Accept the raw keypoint fit only above this confidence.
pub(crate) const MIN_RAW_CONFIDENCE: f32 = 0.45;
/// Soft-argmax half-window (heatmap cells) around the integer peak.
const SUBPIXEL_RADIUS: usize = 2;
/// Below this minor-axis spread (fraction of frame diagonal) the inliers are
/// near-collinear / clustered → the homography is ill-conditioned and its
/// confidence is scaled down proportionally.
pub(crate) const MIN_SPREAD_FRAC: f64 = 0.06;

/// FIFA pitch dimensions in meters.
const L: f64 = 105.0;
const W: f64 = 68.0;
const PA_DEPTH: f64 = 16.5;
const PA_HALF: f64 = 20.16;
const GA_DEPTH: f64 = 5.5;
const GA_HALF: f64 = 9.16;
const PEN_SPOT: f64 = 11.0;
const CC: f64 = 9.15; // center-circle / penalty-arc radius

pub const FIFA_CORNERS: Quad = [[0.0, 0.0], [L, 0.0], [L, W], [0.0, W]];

pub const NUM_KEYPOINTS: usize = 41;

/// Canonical pitch-keypoint atlas (meters on a 105×68 pitch).
///
/// CHANNEL ORDER IS THE CONTRACT: the trained model emits heatmaps in exactly
/// this order. Mirrors the Python `PITCH_KEYPOINTS` and the frontend
/// `FIELD_REFERENCES` atlas — all three must stay in sync.
pub fn pitch_keypoints() -> &'static [(&'static str, f64, f64); NUM_KEYPOINTS] {
    static ATLAS: std::sync::OnceLock<[(&'static str, f64, f64); NUM_KEYPOINTS]> =
        std::sync::OnceLock::new();
    ATLAS.get_or_init(|| {
        // y-offset where the penalty arc meets the box edge.
        let arc_dy = (CC * CC - (PA_DEPTH - PEN_SPOT).powi(2)).max(0.0).sqrt();
        [
            // Corners (4)
            ("corner-tl", 0.0, 0.0),
            ("corner-tr", L, 0.0),
            ("corner-br", L, W),
            ("corner-bl", 0.0, W),
            // Halfway-line touchline endpoints (2)
            ("halfway-top", L / 2.0, 0.0),
            ("halfway-bot", L / 2.0, W),
            // Center-circle tangent columns on the touchlines (4)
            ("halfway-top-l", L / 2.0 - CC, 0.0),
            ("halfway-top-r", L / 2.0 + CC, 0.0),
            ("halfway-bot-l", L / 2.0 - CC, W),
            ("halfway-bot-r", L / 2.0 + CC, W),
            // Center spot (1)
            ("center-spot", L / 2.0, W / 2.0),
            // Center-circle cardinal points (4)
            ("center-circle-top", L / 2.0, W / 2.0 - CC),
            ("center-circle-bot", L / 2.0, W / 2.0 + CC),
            ("center-circle-l", L / 2.0 - CC, W / 2.0),
            ("center-circle-r", L / 2.0 + CC, W / 2.0),
            // Center-circle bounding-box corners (4)
            ("center-grid-tl", L / 2.0 - CC, W / 2.0 - CC),
            ("center-grid-tr", L / 2.0 + CC, W / 2.0 - CC),
            ("center-grid-bl", L / 2.0 - CC, W / 2.0 + CC),
            ("center-grid-br", L / 2.0 + CC, W / 2.0 + CC),
            // Penalty areas (8)
            ("pa-l-top-out", 0.0, W / 2.0 - PA_HALF),
            ("pa-l-top-in", PA_DEPTH, W / 2.0 - PA_HALF),
            ("pa-l-bot-in", PA_DEPTH, W / 2.0 + PA_HALF),
            ("pa-l-bot-out", 0.0, W / 2.0 + PA_HALF),
            ("pa-r-top-out", L, W / 2.0 - PA_HALF),
            ("pa-r-top-in", L - PA_DEPTH, W / 2.0 - PA_HALF),
            ("pa-r-bot-in", L - PA_DEPTH, W / 2.0 + PA_HALF),
            ("pa-r-bot-out", L, W / 2.0 + PA_HALF),
            // Goal areas (8)
            ("ga-l-top-out", 0.0, W / 2.0 - GA_HALF),
            ("ga-l-top-in", GA_DEPTH, W / 2.0 - GA_HALF),
            ("ga-l-bot-in", GA_DEPTH, W / 2.0 + GA_HALF),
            ("ga-l-bot-out", 0.0, W / 2.0 + GA_HALF),
            ("ga-r-top-out", L, W / 2.0 - GA_HALF),
            ("ga-r-top-in", L - GA_DEPTH, W / 2.0 - GA_HALF),
            ("ga-r-bot-in", L - GA_DEPTH, W / 2.0 + GA_HALF),
            ("ga-r-bot-out", L, W / 2.0 + GA_HALF),
            // Penalty spots (2) + arc/box intersections (4)
            ("pen-spot-l", PEN_SPOT, W / 2.0),
            ("pen-spot-r", L - PEN_SPOT, W / 2.0),
            ("pa-arc-l-top", PA_DEPTH, W / 2.0 - arc_dy),
            ("pa-arc-l-bot", PA_DEPTH, W / 2.0 + arc_dy),
            ("pa-arc-r-top", L - PA_DEPTH, W / 2.0 - arc_dy),
            ("pa-arc-r-bot", L - PA_DEPTH, W / 2.0 + arc_dy),
        ]
    })
}

/// Old 35-channel export → new 41-channel atlas. `None` = dropped channel
/// (the goalline midpoints); atlas channels with no source stay zero-filled.
const OLD_35_TO_NEW_41: [Option<usize>; 35] = [
    Some(0),
    Some(1),
    Some(2),
    Some(3),
    Some(4),
    Some(5), // corners + halfway
    None,
    None,     // goalline-l/r-mid → dropped
    Some(10), // center-spot
    Some(11),
    Some(12),
    Some(13),
    Some(14), // center-circle cardinals
    Some(19),
    Some(20),
    Some(21),
    Some(22), // pa-l
    Some(23),
    Some(24),
    Some(25),
    Some(26), // pa-r
    Some(27),
    Some(28),
    Some(29),
    Some(30), // ga-l
    Some(31),
    Some(32),
    Some(33),
    Some(34), // ga-r
    Some(35),
    Some(36), // pen-spots
    Some(37),
    Some(38),
    Some(39),
    Some(40), // pa-arcs
];

/// One detected keypoint: canonical field position, source-pixel position,
/// and the heatmap peak value as confidence.
#[derive(Debug, Clone, PartialEq)]
pub struct DetectedKeypoint {
    pub field: [f64; 2],
    pub pixel: [f64; 2],
    pub conf: f32,
}

/// A successful keypoint calibration fit.
#[derive(Debug, Clone)]
pub struct KeypointFit {
    /// Reprojected FIFA corner quad in source pixels (TL, TR, BR, BL). On
    /// partial views these can land far off-screen — that's expected; the
    /// correspondences are the well-conditioned artifact to persist.
    pub points_pixel: Quad,
    pub confidence: f32,
    /// RANSAC-inlier (px, py, fx, fy) pairs for the N-point DLT save path.
    pub correspondences: Vec<[f64; 4]>,
    /// Diagnostic strategy tag on the wire.
    pub method: &'static str,
}

/// Pitch-keypoint model wrapper. `fit` returns `Ok(None)` for "the model ran
/// but nothing confident enough was found" — that's a normal outcome on hard
/// frames (the caller falls back to other strategies / manual), not an error.
pub struct PitchKeypointModel {
    model: Arc<LoadedModel>,
}

impl PitchKeypointModel {
    pub fn new(model: Arc<LoadedModel>) -> Self {
        Self { model }
    }

    pub fn fit(&self, frame: &BgrFrame) -> InferenceResult<Option<KeypointFit>> {
        let keypoints = self.detect_keypoints(frame)?;
        Ok(fit_from_keypoints(
            &keypoints,
            frame.width as f64,
            frame.height as f64,
        ))
    }

    /// The pre-RANSAC stage on its own: forward pass + peak-pick. Exposed so
    /// diagnostics (e.g. the A/B parity harness `tools/ab_native_parity.py`)
    /// can compare intermediate keypoints, not just the final fit.
    pub fn detect_keypoints(&self, frame: &BgrFrame) -> InferenceResult<Vec<DetectedKeypoint>> {
        self.detect_keypoints_down_to(frame, KP_PEAK_THRESHOLD)
    }

    /// [`Self::detect_keypoints`] with a caller-chosen peak threshold, so one
    /// forward pass can serve both the normal tier and the low seed tier
    /// (split them by [`DetectedKeypoint::conf`]).
    pub fn detect_keypoints_down_to(
        &self,
        frame: &BgrFrame,
        threshold: f32,
    ) -> InferenceResult<Vec<DetectedKeypoint>> {
        let tensor = frame.to_imagenet_nchw(INPUT_W, INPUT_H);
        let outputs = self
            .model
            .run(MODEL_INPUT_NAME, [1, 3, INPUT_H, INPUT_W], tensor)?;
        let heatmaps = outputs.first().ok_or_else(|| {
            InferenceError::ModelContract("pitch keypoint model produced no outputs".into())
        })?;

        // Accept [1, K, h, w] or [K, h, w].
        let dims: Vec<usize> = heatmaps.shape.iter().map(|&d| d.max(0) as usize).collect();
        let (k, hm_h, hm_w) = match dims.as_slice() {
            [1, k, h, w] | [k, h, w] => (*k, *h, *w),
            other => {
                return Err(InferenceError::ModelContract(format!(
                    "unexpected heatmap shape {other:?}"
                )))
            }
        };

        let data: Vec<f32>;
        let (channels, plane_data) = if k == 35 {
            data = remap_35_to_41(&heatmaps.data, hm_h, hm_w);
            (NUM_KEYPOINTS, data.as_slice())
        } else if k == NUM_KEYPOINTS {
            (k, heatmaps.data.as_slice())
        } else {
            return Err(InferenceError::ModelContract(format!(
                "expected {NUM_KEYPOINTS} (or legacy 35) heatmap channels, got {k}"
            )));
        };

        Ok(extract_keypoints(
            plane_data,
            channels,
            hm_h,
            hm_w,
            frame.width as f64,
            frame.height as f64,
            threshold,
        ))
    }
}

/// Remap a legacy 35-channel heatmap block onto the 41-channel atlas layout.
fn remap_35_to_41(heatmaps: &[f32], hm_h: usize, hm_w: usize) -> Vec<f32> {
    let plane = hm_h * hm_w;
    let mut out = vec![0.0f32; NUM_KEYPOINTS * plane];
    for (old_ch, target) in OLD_35_TO_NEW_41.iter().enumerate() {
        if let Some(new_ch) = target {
            out[new_ch * plane..(new_ch + 1) * plane]
                .copy_from_slice(&heatmaps[old_ch * plane..(old_ch + 1) * plane]);
        }
    }
    out
}

/// Peak-pick every heatmap channel; keep channels whose peak clears
/// `threshold` (normally [`KP_PEAK_THRESHOLD`]), with soft-argmax sub-cell
/// refinement.
///
/// The heatmap is stride-4 at 540p (≈8 source px per cell at 1080p), so an
/// integer argmax alone injects several pixels of quantization noise per
/// keypoint — enough to visibly warp a homography fitted from a tight
/// center-circle cluster. The probability-weighted window centroid recovers
/// the fractional position.
fn extract_keypoints(
    heatmaps: &[f32],
    channels: usize,
    hm_h: usize,
    hm_w: usize,
    src_w: f64,
    src_h: f64,
    threshold: f32,
) -> Vec<DetectedKeypoint> {
    let atlas = pitch_keypoints();
    let plane = hm_h * hm_w;
    let mut out = Vec::new();
    for ch in 0..channels.min(NUM_KEYPOINTS) {
        let hm = &heatmaps[ch * plane..(ch + 1) * plane];
        let (peak_idx, peak_val) = hm
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .expect("heatmap plane is non-empty");
        if *peak_val < threshold {
            continue;
        }
        let (py, px) = (peak_idx / hm_w, peak_idx % hm_w);
        let (cx, cy) = soft_argmax(hm, hm_w, hm_h, px, py);
        // Heatmap cell → source pixel, center-of-cell convention.
        let sx = (cx + 0.5) / hm_w as f64 * src_w;
        let sy = (cy + 0.5) / hm_h as f64 * src_h;
        let (_name, fx, fy) = atlas[ch];
        out.push(DetectedKeypoint {
            field: [fx, fy],
            pixel: [sx, sy],
            conf: *peak_val,
        });
    }
    out
}

/// Probability-weighted centroid over a `(2r+1)²` window around the integer
/// peak; falls back to the integer peak when the window mass is degenerate.
fn soft_argmax(hm: &[f32], hm_w: usize, hm_h: usize, px: usize, py: usize) -> (f64, f64) {
    let r = SUBPIXEL_RADIUS;
    let x0 = px.saturating_sub(r);
    let x1 = (px + r + 1).min(hm_w);
    let y0 = py.saturating_sub(r);
    let y1 = (py + r + 1).min(hm_h);
    let (mut total, mut sx, mut sy) = (0.0f64, 0.0f64, 0.0f64);
    for y in y0..y1 {
        for x in x0..x1 {
            let v = hm[y * hm_w + x] as f64;
            total += v;
            sx += v * x as f64;
            sy += v * y as f64;
        }
    }
    if total <= 1e-9 {
        return (px as f64, py as f64);
    }
    (sx / total, sy / total)
}

/// Confidence and inlier correspondences for a RANSAC keypoint fit.
///
/// One implementation for both callers — `fit_from_keypoints` here and the
/// refine-declined path in `field_calib` — because this number is shown to
/// the user as calibration confidence *and* gates auto-calibration. The two
/// copies were identical for 22 lines, so retuning the `/ 8.0` divisor or the
/// spread factor in one of them would have produced two different
/// confidences for the same frame depending on which strategy in the ladder
/// answered.
///
/// `None` when the fit has too few inliers to trust, or when the score falls
/// under [`MIN_RAW_CONFIDENCE`].
pub(crate) fn score_keypoint_fit(
    keypoints: &[DetectedKeypoint],
    fit: &crate::inference::geometry::RansacFit,
    src_w: f64,
    src_h: f64,
) -> Option<(f32, Vec<[f64; 4]>)> {
    if fit.inlier_count < MIN_KEYPOINTS {
        return None;
    }

    // Mean inlier heatmap peak, scaled by inlier count (8 ⇒ full weight) and
    // by the conditioning factor: narrow-spread clusters — a
    // centre-circle-only view — are ill-conditioned and get down-weighted so
    // they surface as "review me" instead of silently wrong.
    let inlier_confs: Vec<f32> = keypoints
        .iter()
        .zip(fit.inliers.iter())
        .filter(|(_, &keep)| keep)
        .map(|(k, _)| k.conf)
        .collect();
    let inlier_conf = inlier_confs.iter().sum::<f32>() / inlier_confs.len() as f32;

    let pixel: Vec<[f64; 2]> = keypoints.iter().map(|k| k.pixel).collect();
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

    Some((confidence, correspondences))
}

/// RANSAC + confidence gating from detected keypoints. Pure — unit-testable
/// without a model.
fn fit_from_keypoints(
    keypoints: &[DetectedKeypoint],
    src_w: f64,
    src_h: f64,
) -> Option<KeypointFit> {
    if keypoints.len() < MIN_KEYPOINTS {
        return None;
    }
    let field: Vec<[f64; 2]> = keypoints.iter().map(|k| k.field).collect();
    let pixel: Vec<[f64; 2]> = keypoints.iter().map(|k| k.pixel).collect();

    // field → pixel, so the FIFA corners reproject directly into the frame.
    let fit = ransac_homography(&field, &pixel, RANSAC_REPROJ_PX, RANSAC_ITERATIONS).ok()?;
    if fit.inlier_count < MIN_KEYPOINTS {
        return None;
    }

    let mut quad = [[0.0f64; 2]; 4];
    for (corner, out) in FIFA_CORNERS.iter().zip(quad.iter_mut()) {
        *out = apply_homography(&fit.homography, *corner)?;
    }
    let quad = order_quad(&quad);
    // A homography through clustered keypoints can put the pitch thousands of
    // px away; the same refusal as the ladder's raw path.
    if !chamfer::shows_pitch(&quad, src_w as usize, src_h as usize) {
        return None;
    }

    let (confidence, correspondences) = score_keypoint_fit(keypoints, &fit, src_w, src_h)?;

    Some(KeypointFit {
        points_pixel: quad,
        confidence,
        correspondences,
        method: "tvcalib-keypoints-native",
    })
}

/// Standard deviation of the inlier pixels along their minor principal axis,
/// as a fraction of the frame diagonal. Near 0 ⇒ near-collinear / clustered
/// (ill-conditioned homography). Closed-form 2×2 eigenvalues — no linear
/// algebra crate needed.
pub(crate) fn minor_axis_spread_frac(
    pixel: &[[f64; 2]],
    inliers: &[bool],
    src_w: f64,
    src_h: f64,
) -> f64 {
    let pts: Vec<[f64; 2]> = pixel
        .iter()
        .zip(inliers.iter())
        .filter(|(_, &keep)| keep)
        .map(|(p, _)| *p)
        .collect();
    if pts.len() < 2 {
        return 0.0;
    }
    let n = pts.len() as f64;
    let mx = pts.iter().map(|p| p[0]).sum::<f64>() / n;
    let my = pts.iter().map(|p| p[1]).sum::<f64>() / n;
    let (mut sxx, mut syy, mut sxy) = (0.0, 0.0, 0.0);
    for p in &pts {
        let (dx, dy) = (p[0] - mx, p[1] - my);
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
    }
    sxx /= n;
    syy /= n;
    sxy /= n;
    let trace = sxx + syy;
    let det = sxx * syy - sxy * sxy;
    let disc = (trace * trace / 4.0 - det).max(0.0).sqrt();
    let minor_eval = (trace / 2.0 - disc).max(0.0);
    let diag = (src_w * src_w + src_h * src_h).sqrt();
    if diag > 0.0 {
        minor_eval.sqrt() / diag
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::geometry::apply_homography;
    use crate::models::calibration::solve_homography;

    /// The scorer both calibration strategies now share.
    ///
    /// The number it returns is shown to the user as calibration confidence
    /// and gates auto-calibration, so it has to mean the same thing whichever
    /// strategy in the ladder produced the fit. These pin the two decisions
    /// that make it a shared concern rather than a shared line count: the
    /// inlier floor and the ill-conditioning penalty.
    fn keypoint(field: [f64; 2], pixel: [f64; 2], conf: f32) -> DetectedKeypoint {
        DetectedKeypoint { field, pixel, conf }
    }

    fn ransac_fit(inliers: Vec<bool>) -> crate::inference::geometry::RansacFit {
        let inlier_count = inliers.iter().filter(|keep| **keep).count();
        crate::inference::geometry::RansacFit {
            homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            inliers,
            inlier_count,
        }
    }

    #[test]
    fn scoring_rejects_a_fit_below_the_inlier_floor() {
        let keypoints: Vec<DetectedKeypoint> = (0..4)
            .map(|i| {
                let v = i as f64 * 200.0;
                keypoint([v, v], [v, v], 0.95)
            })
            .collect();
        // Three inliers, one short of MIN_KEYPOINTS.
        let fit = ransac_fit(vec![true, true, true, false]);
        assert!(score_keypoint_fit(&keypoints, &fit, 1920.0, 1080.0).is_none());
    }

    #[test]
    fn a_clustered_fit_scores_below_a_well_spread_one() {
        // The conditioning factor is the reason this scorer exists rather
        // than a plain mean: a centre-circle-only view can have four
        // confident keypoints and still be an ill-conditioned homography, and
        // it has to surface as "review me" rather than as a good fit.
        let spread: Vec<DetectedKeypoint> = [
            ([0.0, 0.0], [100.0, 100.0]),
            ([105.0, 0.0], [1800.0, 120.0]),
            ([105.0, 68.0], [1780.0, 980.0]),
            ([0.0, 68.0], [120.0, 960.0]),
        ]
        .into_iter()
        .map(|(field, pixel)| keypoint(field, pixel, 0.95))
        .collect();
        let clustered: Vec<DetectedKeypoint> = [
            ([52.0, 34.0], [950.0, 540.0]),
            ([53.0, 34.0], [962.0, 541.0]),
            ([53.0, 35.0], [961.0, 553.0]),
            ([52.0, 35.0], [949.0, 552.0]),
        ]
        .into_iter()
        .map(|(field, pixel)| keypoint(field, pixel, 0.95))
        .collect();
        let fit = ransac_fit(vec![true; 4]);

        let (spread_conf, correspondences) =
            score_keypoint_fit(&spread, &fit, 1920.0, 1080.0).expect("well-spread fit scores");
        assert_eq!(correspondences.len(), 4, "every inlier is carried through");

        match score_keypoint_fit(&clustered, &fit, 1920.0, 1080.0) {
            // Either rejected outright or scored strictly lower — both are the
            // penalty working; what must not happen is scoring the same.
            None => {}
            Some((clustered_conf, _)) => assert!(
                clustered_conf < spread_conf,
                "a clustered fit scored {clustered_conf}, no lower than the \
                 well-spread {spread_conf}"
            ),
        }
    }

    #[test]
    fn atlas_has_41_unique_named_points_inside_the_pitch() {
        let atlas = pitch_keypoints();
        assert_eq!(atlas.len(), 41);
        for (name, x, y) in atlas.iter() {
            assert!((0.0..=L).contains(x), "{name} x out of range");
            assert!((0.0..=W).contains(y), "{name} y out of range");
        }
        let mut names: Vec<&str> = atlas.iter().map(|(n, _, _)| *n).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), 41, "duplicate keypoint names");
    }

    #[test]
    fn remap_35_to_41_moves_and_zero_fills() {
        let (hm_h, hm_w) = (2, 3);
        let plane = hm_h * hm_w;
        let mut old = vec![0.0f32; 35 * plane];
        // Old channel 8 (center-spot) → new channel 10.
        old[8 * plane] = 0.9;
        // Old channel 6 (goalline-l-mid) is dropped.
        old[6 * plane] = 0.7;
        let new = remap_35_to_41(&old, hm_h, hm_w);
        assert_eq!(new.len(), 41 * plane);
        assert_eq!(new[10 * plane], 0.9);
        // Channels 6..10 (new tangent columns) are zero-filled; the dropped
        // goalline value must not appear anywhere.
        assert!(new.iter().all(|&v| v != 0.7));
    }

    /// Synthetic heatmap: a Gaussian-ish blob whose true center sits between
    /// cells; soft-argmax must recover the fractional position.
    #[test]
    fn extract_keypoints_recovers_subcell_peaks() {
        let (hm_h, hm_w) = (135, 240);
        let plane = hm_h * hm_w;
        let mut heatmaps = vec![0.0f32; NUM_KEYPOINTS * plane];
        // Channel 0 (corner-tl): blob centered at (60.4, 30.7).
        let (true_x, true_y) = (60.4f64, 30.7f64);
        for y in 25..37 {
            for x in 55..67 {
                let d2 = (x as f64 - true_x).powi(2) + (y as f64 - true_y).powi(2);
                heatmaps[y * hm_w + x] = (0.95 * (-d2 / 4.0).exp()) as f32;
            }
        }
        // Channel 1: peak below threshold — must be skipped.
        heatmaps[plane + 100] = 0.3;

        let kps = extract_keypoints(
            &heatmaps,
            NUM_KEYPOINTS,
            hm_h,
            hm_w,
            1920.0,
            1080.0,
            KP_PEAK_THRESHOLD,
        );
        assert_eq!(kps.len(), 1);
        assert_eq!(kps[0].field, [0.0, 0.0]); // corner-tl
                                              // Cell → source-pixel mapping with sub-cell accuracy: better than
                                              // half a cell (one cell = 8 px horizontally at 1920).
        let expect_x = (true_x + 0.5) / hm_w as f64 * 1920.0;
        let expect_y = (true_y + 0.5) / hm_h as f64 * 1080.0;
        assert!((kps[0].pixel[0] - expect_x).abs() < 4.0);
        assert!((kps[0].pixel[1] - expect_y).abs() < 4.0);
    }

    /// Well-spread keypoints from a known camera pose: the fit must recover
    /// the pose (corner quad) and pass the confidence gate.
    #[test]
    fn fit_recovers_known_pose_from_spread_keypoints() {
        // Ground-truth field→pixel homography from a plausible side-on pose.
        let quad: Quad = [
            [180.0, 90.0],
            [1750.0, 110.0],
            [1880.0, 1000.0],
            [60.0, 970.0],
        ];
        let h_true = solve_homography(FIFA_CORNERS, quad).unwrap();
        let atlas = pitch_keypoints();
        // Use a well-spread subset: corners, halfway ends, box corners.
        let indices = [0usize, 1, 2, 3, 4, 5, 20, 21, 24, 25];
        let keypoints: Vec<DetectedKeypoint> = indices
            .iter()
            .map(|&i| {
                let (_n, fx, fy) = atlas[i];
                DetectedKeypoint {
                    field: [fx, fy],
                    pixel: apply_homography(&h_true, [fx, fy]).unwrap(),
                    conf: 0.9,
                }
            })
            .collect();

        let fit = fit_from_keypoints(&keypoints, 1920.0, 1080.0).expect("fit should succeed");
        assert!(fit.confidence > 0.8, "confidence {}", fit.confidence);
        assert_eq!(fit.correspondences.len(), indices.len());
        for (got, want) in fit.points_pixel.iter().zip(order_quad(&quad).iter()) {
            assert!(
                (got[0] - want[0]).abs() < 1.0 && (got[1] - want[1]).abs() < 1.0,
                "corner {got:?} vs {want:?}"
            );
        }
    }

    /// A tight center-circle-only cluster is ill-conditioned: the conditioning
    /// factor must push confidence below the acceptance gate.
    #[test]
    fn fit_rejects_clustered_center_circle_only_view() {
        let quad: Quad = [
            [180.0, 90.0],
            [1750.0, 110.0],
            [1880.0, 1000.0],
            [60.0, 970.0],
        ];
        let h_true = solve_homography(FIFA_CORNERS, quad).unwrap();
        let atlas = pitch_keypoints();
        // Center spot + circle cardinals only (indices 10..=14) — tightly
        // clustered in pixel space.
        let keypoints: Vec<DetectedKeypoint> = (10..=14)
            .map(|i| {
                let (_n, fx, fy) = atlas[i];
                DetectedKeypoint {
                    field: [fx, fy],
                    pixel: apply_homography(&h_true, [fx, fy]).unwrap(),
                    conf: 0.9,
                }
            })
            .collect();
        // The cluster spans ~1/6 of the pitch → small pixel footprint; the
        // spread factor must reject it (this is exactly the case the Python
        // pipeline only accepts after the chamfer refine rescues it).
        assert!(fit_from_keypoints(&keypoints, 1920.0, 1080.0).is_none());
    }

    #[test]
    fn fit_needs_at_least_four_keypoints() {
        let kps: Vec<DetectedKeypoint> = (0..3)
            .map(|i| DetectedKeypoint {
                field: [i as f64 * 10.0, 0.0],
                pixel: [i as f64 * 100.0, 50.0],
                conf: 0.9,
            })
            .collect();
        assert!(fit_from_keypoints(&kps, 1920.0, 1080.0).is_none());
    }

    #[test]
    fn minor_spread_is_small_for_collinear_points() {
        let pts: Vec<[f64; 2]> = (0..10).map(|i| [i as f64 * 50.0, 500.0]).collect();
        let inliers = vec![true; 10];
        let spread = minor_axis_spread_frac(&pts, &inliers, 1920.0, 1080.0);
        assert!(spread < 1e-9, "collinear spread should be ~0, got {spread}");
    }
}
