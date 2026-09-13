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
pub mod conic;
pub mod mask;
pub mod powell;
pub mod track;

#[cfg(test)]
mod bench;

use super::frame::BgrFrame;
use super::geometry::{apply_homography, order_quad, ransac_homography, Quad};
use super::pitch_keypoints::{
    minor_axis_spread_frac, pitch_keypoints, score_keypoint_fit, DetectedKeypoint,
    PitchKeypointModel, FIFA_CORNERS, KP_PEAK_THRESHOLD, KP_SEED_THRESHOLD, MIN_KEYPOINTS,
    MIN_SPREAD_FRAC, RANSAC_ITERATIONS, RANSAC_REPROJ_PX,
};
use super::InferenceResult;
use crate::models::calibration::solve_homography;
use chamfer::{refine_seed_against_lines, FieldMasks};
use classical::passes_geometry;

/// Keep an atlas correspondence only when its projection lands within this
/// radius of an actually-detected keypoint — drops the phantom handles a
/// slightly-off pose would extrapolate into unobserved regions.
const SUPPORT_RADIUS_PX: f64 = 160.0;

/// How far the calibration ladder may reach. Production uses the defaults;
/// the ground-truth benchmark (`bench.rs`) switches them to compare variants.
#[derive(Debug, Clone, Copy)]
pub struct CalibrationPolicy {
    /// When every other strategy failed, let keypoints down to
    /// [`Self::seed_threshold`] seed a line fit (accepted only if it passes
    /// both line checks).
    pub lowtier_rescue: bool,
    pub seed_threshold: f32,
    /// Minimum share of the frame's detected line pixels a rescued pose must
    /// explain ([`chamfer::reverse_coverage`]). Tuned on the ground-truth
    /// benchmark (WSL broadcast): 0.30 let through rescues 15–23 px off,
    /// 0.35 kept every rescued keyframe within 15 px and all 45 rescued frames
    /// passed visual review, 0.45 rescued almost nothing.
    pub reverse_coverage_min: f64,
    /// Accept a raw keypoint fit even though the visible lines refused it (the
    /// chamfer refine declined). With no line mask at all it is always allowed.
    /// Kept on: refusing fixes two ~20 px tactical-camera frames but drops
    /// broadcast coverage from 49% to 20% of frames on the benchmark.
    pub raw_keypoints_against_lines: bool,
    /// Let the painted centre circle and halfway line seed a pose when every
    /// other strategy failed (`circle_rescue`).
    ///
    /// **On by default.** It is what calibrates midfield broadcast views: on
    /// the ground-truth benchmark it takes the WSL broadcast from 6 to 3
    /// uncalibrated keyframes of 14 and its hard clip from 42% to 74% of frames
    /// calibrated, at 16–28 px on the frames it rescues — coarse, but those
    /// frames had no pose at all. The tactical camera is untouched (no frame
    /// reaches this rung).
    pub circle_initialiser: bool,
    /// Cut players, officials, the ball and their shadows out of the line mask
    /// (`chamfer::without_players`).
    ///
    /// **Off by default, deliberately.** It makes *correct* poses pass the
    /// rescue's coverage gate far more often (4 → 10 of the 14 broadcast
    /// ground-truth keyframes), but on today's seeds wrong poses gain coverage
    /// just as much: alone it is a wash with worse tails (broadcast median
    /// 13.7 → 14.8, max 28 → 42), and *under the circle initialiser* it is
    /// worse still (median 15.2 → 17.2, max 28 → 34). Two independent
    /// measurements, so it stays off; the mask, its tests and its benchmark
    /// variant are kept for the seeds a retrained keypoint model would bring.
    pub suppress_players: bool,
}

impl Default for CalibrationPolicy {
    fn default() -> Self {
        Self {
            lowtier_rescue: true,
            seed_threshold: KP_SEED_THRESHOLD,
            reverse_coverage_min: 0.35,
            raw_keypoints_against_lines: true,
            circle_initialiser: true,
            suppress_players: false,
        }
    }
}

/// Rescued poses never report more than this: they rest on weak keypoints, so
/// on their own they must not lift a clip over the auto-tracking gate.
const LOWTIER_CONFIDENCE_CAP: f32 = 0.6;

/// How far a circle-seeded candidate may put the keypoints from where the
/// model saw them, as a fraction of the imaged circle's radius. Loose enough
/// for weak keypoints (~10 px on the benchmark), tight enough to refuse a
/// mirrored pitch.
const CIRCLE_ORIENTATION_TOLERANCE: f64 = 0.45;

/// Two candidate poses count as the same when no corner moves further than
/// this share of the imaged circle's radius.
const CIRCLE_DISTINCT_FRAC: f64 = 0.1;

/// How many circle-seeded candidates are refined. The construction leaves one
/// free parameter, so the candidates differ only in how flat the view is; the
/// forward line check ranks them well enough that refining the best few is
/// enough, and each refine is the expensive part of the rung.
const CIRCLE_REFINE_CANDIDATES: usize = 3;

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
    calibrate_with_policy(
        frame,
        masks,
        seed_quad,
        keypoint_model,
        &CalibrationPolicy::default(),
    )
}

pub fn calibrate_with_policy(
    frame: &BgrFrame,
    masks: Option<&FieldMasks>,
    seed_quad: Option<&Quad>,
    keypoint_model: Option<&PitchKeypointModel>,
    policy: &CalibrationPolicy,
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
    //    One forward pass serves both tiers; the low one waits for step 4.
    let (w, h) = (frame.width as f64, frame.height as f64);
    let all_keypoints = match keypoint_model {
        Some(model) => {
            let floor = if policy.lowtier_rescue {
                policy.seed_threshold.min(KP_PEAK_THRESHOLD)
            } else {
                KP_PEAK_THRESHOLD
            };
            model.detect_keypoints_down_to(frame, floor)?
        }
        None => Vec::new(),
    };
    if keypoint_model.is_some() {
        let confident: Vec<DetectedKeypoint> = all_keypoints
            .iter()
            .filter(|k| k.conf >= KP_PEAK_THRESHOLD)
            .cloned()
            .collect();
        let refused_by_lines = |r: &AutoCalibResult| {
            r.method == "tvcalib-keypoints"
                && masks.is_some()
                && !policy.raw_keypoints_against_lines
        };
        if let Some(result) =
            keypoint_calibrate(&confident, masks, w, h).filter(|r| !refused_by_lines(r))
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

    // 4. Rescue: weak keypoints may seed a line fit that the lines confirm
    //    from both sides (centre-circle broadcast views, where the confident
    //    keypoints all sit on two lines and leave the homography degenerate).
    if let (true, Some(masks)) = (policy.lowtier_rescue, masks) {
        if let Some(result) = lowtier_rescue(&all_keypoints, masks, w, h, policy) {
            log::info!(
                "native calibrate: {} (conf={:.2})",
                result.method,
                result.confidence
            );
            return Ok(Some(result));
        }
    }

    // 5. Last resort: the painted centre circle and halfway line carry a pose
    //    even when no keypoint set does.
    if let (true, Some(masks)) = (policy.circle_initialiser, masks) {
        if let Some(result) = circle_rescue(&all_keypoints, masks, w, h, policy) {
            log::info!(
                "native calibrate: {} (conf={:.2})",
                result.method,
                result.confidence
            );
            return Ok(Some(result));
        }
    }

    log::info!("native calibrate: all strategies failed; manual fallback expected");
    Ok(None)
}

/// Low-tier rescue: RANSAC over every keypoint down to the seed threshold,
/// then the chamfer refine; accepted only when the refined pose puts its
/// template on the lines (forward, inside the refine) *and* explains enough
/// of the painted lines (reverse coverage). The raw keypoint fit is never
/// accepted here.
fn lowtier_rescue(
    keypoints: &[DetectedKeypoint],
    masks: &FieldMasks,
    src_w: f64,
    src_h: f64,
    policy: &CalibrationPolicy,
) -> Option<AutoCalibResult> {
    if keypoints.len() < MIN_KEYPOINTS {
        return None;
    }
    let field: Vec<[f64; 2]> = keypoints.iter().map(|k| k.field).collect();
    let pixel: Vec<[f64; 2]> = keypoints.iter().map(|k| k.pixel).collect();
    let fit = ransac_homography(&field, &pixel, RANSAC_REPROJ_PX, RANSAC_ITERATIONS).ok()?;
    let mut quad = [[0.0f64; 2]; 4];
    for (out, corner) in quad.iter_mut().zip(FIFA_CORNERS.iter()) {
        *out = apply_homography(&fit.homography, *corner)?;
    }
    let (refined, ratio) = refine_seed_against_lines(masks, &order_quad(&quad))?;
    if chamfer::reverse_coverage(masks, &refined) < policy.reverse_coverage_min {
        return None;
    }
    let correspondences = atlas_correspondences(&refined, src_w, src_h, Some(&pixel));
    Some(AutoCalibResult {
        points_pixel: refined,
        confidence: (ratio as f32).min(LOWTIER_CONFIDENCE_CAP),
        method: "tvcalib-lowtier+linefit".into(),
        correspondences: correspondences.filter(|c| c.len() >= MIN_KEYPOINTS),
    })
}

/// Circle-seeded rescue: fit the painted centre circle and halfway line, turn
/// them into four correspondences (see [`conic`]) and let the line fit choose
/// between the candidates they leave open.
///
/// This is the rung for midfield broadcast views, where the model finds two or
/// three keypoints on a single line — too degenerate for a homography, but
/// enough to say where the circle is. Ranking is by the forward line check,
/// which is cheap; only the best few are refined, and the same two-sided
/// acceptance as every other rescue decides.
fn circle_rescue(
    keypoints: &[DetectedKeypoint],
    masks: &FieldMasks,
    src_w: f64,
    src_h: f64,
    policy: &CalibrationPolicy,
) -> Option<AutoCalibResult> {
    let fit = conic::fit_circle_and_halfway(masks, keypoints)?;
    // The construction leaves one free parameter, and the paint cannot rank it:
    // on a view of nothing but the circle and the halfway line, a pose and its
    // mirror put the same template on the same pixels, and neighbouring
    // perspectives score within a hair of each other (measured: the forward
    // line check put a 9 px candidate above a 1 px one). The keypoints are too
    // weak to calibrate from but perfectly able to say which way round the
    // pitch is and roughly how flat, so they rank; the paint still decides
    // acceptance.
    let keypoint_error = |h: &[f64; 9]| -> Option<f64> {
        let mut errors: Vec<f64> = keypoints
            .iter()
            .filter_map(|k| {
                let p = apply_homography(h, k.field)?;
                Some((p[0] - k.pixel[0]).hypot(p[1] - k.pixel[1]))
            })
            .collect();
        if errors.is_empty() {
            return None;
        }
        errors.sort_by(f64::total_cmp);
        Some(errors[errors.len() / 2])
    };
    let mut ranked: Vec<(f64, Quad)> = fit
        .candidates()
        .iter()
        .filter_map(|pairs| {
            let h = solve_homography(pairs.map(|p| p.0), pairs.map(|p| p.1)).ok()?;
            let error = keypoint_error(&h)?;
            if error > CIRCLE_ORIENTATION_TOLERANCE * fit.radius {
                return None;
            }
            let mut quad = [[0.0f64; 2]; 4];
            for (out, corner) in quad.iter_mut().zip(FIFA_CORNERS.iter()) {
                *out = apply_homography(&h, *corner)?;
            }
            Some((error, order_quad(&quad)))
        })
        .collect();
    ranked.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Neighbouring samples of the free parameter give near-identical poses;
    // refining several of them would just spend the budget twice.
    let mut distinct: Vec<Quad> = Vec::new();
    for (_, quad) in &ranked {
        let apart = |other: &Quad| {
            quad.iter()
                .zip(other.iter())
                .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
                .fold(0.0, f64::max)
                > CIRCLE_DISTINCT_FRAC * fit.radius
        };
        if distinct.iter().all(apart) {
            distinct.push(*quad);
        }
        if distinct.len() == CIRCLE_REFINE_CANDIDATES {
            break;
        }
    }

    // The forward check picks the winner and the coverage check vetoes it —
    // scoring on the sum instead was measured worse (broadcast median 15.2 →
    // 17.4 px), as was refining six candidates instead of three.
    let mut best: Option<(f64, Quad)> = None;
    for seed in &distinct {
        let Some((refined, ratio)) = refine_seed_against_lines(masks, seed) else {
            continue;
        };
        if chamfer::reverse_coverage(masks, &refined) < policy.reverse_coverage_min {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|(best_ratio, _)| ratio > *best_ratio)
        {
            best = Some((ratio, refined));
        }
    }
    let (ratio, refined) = best?;
    let pixels: Vec<[f64; 2]> = keypoints.iter().map(|k| k.pixel).collect();
    let correspondences = atlas_correspondences(&refined, src_w, src_h, Some(&pixels));
    Some(AutoCalibResult {
        points_pixel: refined,
        confidence: (ratio as f32).min(LOWTIER_CONFIDENCE_CAP),
        method: "circle-conic+linefit".into(),
        correspondences: correspondences.filter(|c| c.len() >= MIN_KEYPOINTS),
    })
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

    // Refine declined (few markings) → the raw keypoint fit, but only if it
    // still shows a pitch: this path emitted ~11 000 px poses on 2 of the 14
    // broadcast benchmark keyframes, which today only the tracker's jump check
    // happens to hide.
    if !chamfer::shows_pitch(&quad, src_w as usize, src_h as usize) {
        return None;
    }

    // Confidence is down-weighted on ill-conditioned clusters so they surface
    // for review.
    // Shared with `fit_from_keypoints`: the same score decides what the user
    // is shown and what gates auto-calibration, whichever strategy in the
    // ladder answered. (The narrow-spread 3-inlier case reaching here was
    // only ever worth a refine attempt; `score_keypoint_fit` rejects it on
    // the same `MIN_KEYPOINTS` floor.)
    let (confidence, correspondences) = score_keypoint_fit(keypoints, &fit, src_w, src_h)?;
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

    /// A zoomed centre-circle broadcast view: halfway line and circle fill the
    /// 960×540 frame, no touchline corner in sight.
    const CENTRE_VIEW: Quad = [
        [-1400.0, 60.0],
        [2360.0, 60.0],
        [4200.0, 1500.0],
        [-3240.0, 1500.0],
    ];

    fn with_conf(mut kps: Vec<DetectedKeypoint>, conf: f32) -> Vec<DetectedKeypoint> {
        for (i, k) in kps.iter_mut().enumerate() {
            k.conf = conf;
            // A pixel or so of detector noise, deterministic.
            k.pixel[0] += if i % 2 == 0 { 1.2 } else { -0.8 };
            k.pixel[1] += if i % 3 == 0 { -1.0 } else { 0.7 };
        }
        kps
    }

    #[test]
    fn weak_keypoints_rescue_a_degenerate_centre_view() {
        let frame = chamfer::test_frames::synthetic_pitch_frame(&CENTRE_VIEW, 960, 540, 11);
        let masks = FieldMasks::compute(&frame).expect("masks");
        let (w, h) = (960.0, 540.0);
        // Confident: all on the halfway line (halfway-top/bot, circle-top/bot)
        // — collinear, so no homography.
        let confident = with_conf(keypoints_from_pose(&CENTRE_VIEW, &[4, 5, 11, 12]), 0.8);
        assert!(keypoint_calibrate(&confident, Some(&masks), w, h).is_none());

        // Weak: circle left/right and the spot break the degeneracy.
        let mut all = confident.clone();
        all.extend(with_conf(
            keypoints_from_pose(&CENTRE_VIEW, &[10, 13, 14]),
            0.3,
        ));
        let rescued =
            lowtier_rescue(&all, &masks, w, h, &CalibrationPolicy::default()).expect("rescued");
        assert_eq!(rescued.method, "tvcalib-lowtier+linefit");
        assert!(rescued.confidence <= LOWTIER_CONFIDENCE_CAP);
        let truth = solve_homography(FIFA_CORNERS, CENTRE_VIEW).unwrap();
        let got = solve_homography(FIFA_CORNERS, rescued.points_pixel).unwrap();
        for field in [
            [52.5, 34.0],
            [61.65, 34.0],
            [43.35, 34.0],
            [52.5, 24.85],
            [52.5, 43.15],
        ] {
            let (a, b) = (
                apply_homography(&truth, field).unwrap(),
                apply_homography(&got, field).unwrap(),
            );
            let d = (a[0] - b[0]).hypot(a[1] - b[1]);
            assert!(d < 4.0, "{field:?}: {d:.1} px off");
        }
    }

    #[test]
    fn rescue_needs_line_support() {
        // The same weak keypoints, but the frame shows a different pose: the
        // refine cannot land on lines that explain the paint, so no rescue.
        let elsewhere: Quad = [[60.0, 140.0], [900.0, 150.0], [940.0, 520.0], [20.0, 500.0]];
        let frame = chamfer::test_frames::synthetic_pitch_frame(&elsewhere, 960, 540, 12);
        let masks = FieldMasks::compute(&frame).expect("masks");
        let kps = with_conf(
            keypoints_from_pose(&CENTRE_VIEW, &[4, 5, 10, 11, 12, 13, 14]),
            0.3,
        );
        assert!(
            lowtier_rescue(&kps, &masks, 960.0, 540.0, &CalibrationPolicy::default()).is_none()
        );
    }

    fn with_circle() -> CalibrationPolicy {
        CalibrationPolicy {
            circle_initialiser: true,
            suppress_players: true,
            ..CalibrationPolicy::default()
        }
    }

    /// The rung's own case: the circle is painted and a couple of weak
    /// keypoints say roughly where it is — nothing like enough for a
    /// homography, but enough to start the fit.
    #[test]
    fn the_painted_circle_rescues_a_centre_view() {
        let frame = chamfer::test_frames::synthetic_pitch_frame(&CENTRE_VIEW, 960, 540, 17);
        let masks = FieldMasks::compute(&frame).expect("masks");
        // Circle cardinals + the spot + one halfway point, all weak.
        let kps = with_conf(
            keypoints_from_pose(&CENTRE_VIEW, &[4, 10, 11, 12, 13, 14]),
            0.3,
        );
        let rescued = circle_rescue(&kps, &masks, 960.0, 540.0, &with_circle()).expect("rescued");
        assert_eq!(rescued.method, "circle-conic+linefit");
        assert!(rescued.confidence <= LOWTIER_CONFIDENCE_CAP);
        let truth = solve_homography(FIFA_CORNERS, CENTRE_VIEW).unwrap();
        let got = solve_homography(FIFA_CORNERS, rescued.points_pixel).unwrap();
        for field in [
            [52.5, 34.0],
            [61.65, 34.0],
            [43.35, 34.0],
            [52.5, 24.85],
            [52.5, 43.15],
        ] {
            let (a, b) = (
                apply_homography(&truth, field).unwrap(),
                apply_homography(&got, field).unwrap(),
            );
            let d = (a[0] - b[0]).hypot(a[1] - b[1]);
            assert!(d < 6.0, "{field:?}: {d:.1} px off");
        }
    }

    #[test]
    fn the_circle_rung_needs_a_circle() {
        // A frame whose paint is somewhere else entirely: the fit either finds
        // no ellipse or the line checks refuse what it finds.
        let elsewhere: Quad = [[60.0, 140.0], [900.0, 150.0], [940.0, 520.0], [20.0, 500.0]];
        let frame = chamfer::test_frames::synthetic_pitch_frame(&elsewhere, 960, 540, 18);
        let masks = FieldMasks::compute(&frame).expect("masks");
        let kps = with_conf(
            keypoints_from_pose(&CENTRE_VIEW, &[4, 10, 11, 12, 13, 14]),
            0.3,
        );
        assert!(circle_rescue(&kps, &masks, 960.0, 540.0, &with_circle()).is_none());
    }

    /// The rung is the last rung: a frame the keypoint path solves must come
    /// out identical whether it is enabled or not.
    #[test]
    fn frames_the_ladder_solves_ignore_the_circle_rung() {
        let pose: Quad = [[60.0, 140.0], [900.0, 150.0], [940.0, 520.0], [20.0, 500.0]];
        let frame = chamfer::test_frames::synthetic_pitch_frame(&pose, 960, 540, 19);
        let masks = FieldMasks::compute(&frame).expect("masks");
        // A slightly-off seed: the first rung refines it and answers.
        let seed: Quad = [[72.0, 132.0], [890.0, 161.0], [951.0, 508.0], [31.0, 511.0]];
        let solve = |policy: &CalibrationPolicy| {
            calibrate_with_policy(&frame, Some(&masks), Some(&seed), None, policy)
                .unwrap()
                .map(|r| (r.method, r.points_pixel))
        };
        let plain = solve(&CalibrationPolicy::default()).expect("the ladder solves this");
        let with_rung = solve(&with_circle()).expect("still solved");
        assert_eq!(plain.0, "opencv-linefit");
        assert_eq!(plain, with_rung);
    }
}
