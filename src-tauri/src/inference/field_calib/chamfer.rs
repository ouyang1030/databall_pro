//! Chamfer line refinement — port of `auto_calibrate_lines.py`.
//!
//! Aligns the projected FIFA pitch-line template (boundary, halfway, boxes,
//! center circle, penalty arcs) onto the detected white markings by
//! Powell-minimizing a truncated, weighted chamfer cost over the four corner
//! pixels, then scores with the (unweighted) inlier ratio. The masks +
//! distance field are computed once per frame ([`FieldMasks`]) and shared by
//! every seed / caller — the Python code recomputed them per call.

use super::super::frame::BgrFrame;
use super::super::geometry::{apply_homography, canonical_pose, order_quad, pose_quad, Quad};
use super::mask::{
    bgr_to_gray, bgr_to_hsv, close_disk, dilate_disk, distance_transform, hsv_in_range,
    largest_component_filled, open_disk, otsu_binarize, tophat_disk, GrayImage,
};
use super::powell::{minimize, PowellOptions};
use super::CalibrationPolicy;
use crate::models::calibration::solve_homography;

// ─── FIFA pitch model (meters) — the one definition; the keypoint atlas and
// the circle construction read it from here ──────────────────────────────────
pub const FIELD_L: f64 = 105.0;
pub const FIELD_W: f64 = 68.0;
pub(crate) const PA_DEPTH: f64 = 16.5;
pub(crate) const PA_HALF: f64 = 20.16;
pub(crate) const GA_DEPTH: f64 = 5.5;
pub(crate) const GA_HALF: f64 = 9.16;
pub(crate) const PEN_SPOT: f64 = 11.0;
/// Centre-circle and penalty-arc radius.
pub(crate) const CENTER_CIRCLE: f64 = 9.15;

pub const FIFA_CORNERS: Quad = [
    [0.0, 0.0],
    [FIELD_L, 0.0],
    [FIELD_L, FIELD_W],
    [0.0, FIELD_W],
];

// ─── Tuning (mirrors the Python constants) ───────────────────────────────────
/// HSV range for "pitch green" (from `auto_calibrate_cv.py`).
pub const HSV_GREEN_LOWER: [u8; 3] = [32, 32, 32];
pub const HSV_GREEN_UPPER: [u8; 3] = [88, 255, 255];
const GREEN_MORPH_KERNEL: usize = 15;
const GREEN_MIN_AREA_RATIO: f64 = 0.10;
const WHITE_TOPHAT_KERNEL: usize = 17;
const LOW_SATURATION_MAX: u8 = 90;
const ROI_DILATE_KERNEL: usize = 9;
const MIN_WHITE_PIXELS: usize = 200;
const DT_CLIP: f32 = 40.0;
/// Robust truncation: an unobserved far-side line contributes at most this.
const COST_TRUNC: f64 = 8.0;
/// A projected template point this close to a detected line is an inlier.
const INLIER_TAU: f32 = 4.0;
pub const ACCEPT_INLIER_RATIO: f64 = 0.50;
const MIN_INFRAME_RATIO: f64 = 0.12;
/// How much of the seed's on-screen template a refined pose must keep before
/// it counts as a fit rather than a collapse (see [`collapsed`]).
const MIN_INFRAME_RETENTION: f64 = 0.5;
/// How far a refined corner may travel from its seed, as a share of the seed
/// quad's own extent.
const MAX_CORNER_DRIFT_FRAC: f64 = 0.75;
const MODEL_POINT_SPACING: f64 = 1.0;
const MAX_REFINE_ITERS: u32 = 800;
/// End markings (penalty/goal areas, arcs) get this weight so the optimizer
/// can't nail the busy center and let a visible box drift.
const PA_WEIGHT: f64 = 3.0;

/// Candidate pitch sub-rectangles (x0, y0, x1, y1 in meters) the visible
/// green region might correspond to, roughly most-common framing first.
const SEED_HYPOTHESES: [[f64; 4]; 6] = [
    [0.0, 0.0, FIELD_L, FIELD_W],
    [0.0, 0.0, 60.0, FIELD_W],
    [45.0, 0.0, FIELD_L, FIELD_W],
    [22.0, 0.0, 83.0, FIELD_W],
    [0.0, 0.0, 40.0, FIELD_W],
    [65.0, 0.0, FIELD_L, FIELD_W],
];

/// Per-frame products of the mask pipeline, shared by every calibration
/// strategy that runs on the frame.
pub struct FieldMasks {
    pub width: usize,
    pub height: usize,
    pub green: GrayImage,
    /// Raw pixel count of the largest green component (pre-fill) — the
    /// classical path's rectangularity confidence uses it.
    pub green_area: usize,
    pub white: GrayImage,
    /// Distance (px, clipped at 40) to the nearest white-line pixel.
    pub dt: Vec<f32>,
}

impl FieldMasks {
    /// [`Self::compute_with_policy`] with the production policy.
    pub fn compute(frame: &BgrFrame) -> Option<FieldMasks> {
        Self::compute_with_policy(frame, &CalibrationPolicy::default())
    }

    /// Compute green ROI + white-line mask + chamfer field. `None` when the
    /// frame has no usable pitch (no big green region / no painted lines) —
    /// the classical strategies can't run, though the keypoint model still can.
    pub fn compute_with_policy(frame: &BgrFrame, policy: &CalibrationPolicy) -> Option<FieldMasks> {
        let (w, h) = (frame.width, frame.height);
        let hsv = bgr_to_hsv(&frame.data, w, h);
        let raw_green = hsv_in_range(&hsv, HSV_GREEN_LOWER, HSV_GREEN_UPPER);
        let cleaned = open_disk(
            &close_disk(&raw_green, GREEN_MORPH_KERNEL),
            GREEN_MORPH_KERNEL,
        );
        let (green, green_area) = largest_component_filled(&cleaned)?;
        if (green_area as f64) < GREEN_MIN_AREA_RATIO * (w * h) as f64 {
            return None;
        }

        // White painted lines: thin bright structures (top-hat) that are also
        // low-saturation, inside the dilated pitch ROI.
        let gray = bgr_to_gray(&frame.data, w, h);
        let lines = otsu_binarize(&tophat_disk(&gray, WHITE_TOPHAT_KERNEL));
        let roi = dilate_disk(&green, ROI_DILATE_KERNEL);
        let mut white = GrayImage::zeros(w, h);
        for i in 0..w * h {
            if lines.data[i] != 0 && hsv.s.data[i] <= LOW_SATURATION_MAX && roi.data[i] != 0 {
                white.data[i] = 255;
            }
        }
        if policy.suppress_players {
            white = without_players(&white, &green, &cleaned, dilate_disk);
        }
        if white.count_nonzero() < MIN_WHITE_PIXELS {
            return None;
        }

        let dt = distance_transform(&white, DT_CLIP);
        Some(FieldMasks {
            width: w,
            height: h,
            green,
            green_area,
            white,
            dt,
        })
    }
}

/// Player islands are dilated by this before being cut out — a body's edge sits
/// a pixel or two outside the green hole it makes.
const PLAYER_ISLAND_DILATE: usize = 5;

/// Take players, officials, the ball and their shadows out of the line mask.
///
/// They are the non-green islands inside the pitch — exactly what hole-filling
/// added to the green component, so they cost nothing to find. A painted line
/// survives the close/open that built `cleaned` (it is thinner than the 15 px
/// kernel and bridged by it), so subtracting the islands removes bodies and
/// leaves the paint. `dilate` is a parameter so the reference pipeline can pass
/// its own morphology.
///
/// Why it matters (benchmark, 2026-09-12): with players in the mask only 17 %
/// of the WSL broadcast's "white" pixels are paint (29 % on the tactical
/// camera), which is what makes [`reverse_coverage`] reject *correct* poses —
/// 4 of 14 broadcast keyframes passed the rescue gate with their true pose, 10
/// of 14 once the bodies are gone. Template recall costs about a point.
///
/// Falls back to the unfiltered mask when the cut would leave too little to fit
/// against: a nearly empty mask is worse than one with players in it.
fn without_players(
    white: &GrayImage,
    green_filled: &GrayImage,
    cleaned_green: &GrayImage,
    dilate: fn(&GrayImage, usize) -> GrayImage,
) -> GrayImage {
    let mut islands = GrayImage::zeros(white.width, white.height);
    for (i, px) in islands.data.iter_mut().enumerate() {
        if green_filled.data[i] != 0 && cleaned_green.data[i] == 0 {
            *px = 255;
        }
    }
    let islands = dilate(&islands, PLAYER_ISLAND_DILATE);
    let mut out = white.clone();
    for (i, px) in out.data.iter_mut().enumerate() {
        if islands.data[i] != 0 {
            *px = 0;
        }
    }
    if out.count_nonzero() < MIN_WHITE_PIXELS {
        return white.clone();
    }
    out
}

/// Densely-sampled template points (meters) along every standard marking,
/// with per-point weights (end markings up-weighted).
pub fn model_points() -> &'static (Vec<[f64; 2]>, Vec<f64>) {
    static MODEL: std::sync::OnceLock<(Vec<[f64; 2]>, Vec<f64>)> = std::sync::OnceLock::new();
    MODEL.get_or_init(|| {
        let mut pts: Vec<[f64; 2]> = Vec::new();
        let mut wts: Vec<f64> = Vec::new();
        let line = |x1: f64,
                    y1: f64,
                    x2: f64,
                    y2: f64,
                    weight: f64,
                    pts: &mut Vec<[f64; 2]>,
                    wts: &mut Vec<f64>| {
            let n = (((x2 - x1).hypot(y2 - y1) / MODEL_POINT_SPACING).round() as usize).max(2);
            for i in 0..=n {
                let t = i as f64 / n as f64;
                pts.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
                wts.push(weight);
            }
        };
        let arc = |cx: f64,
                   cy: f64,
                   r: f64,
                   a0: f64,
                   a1: f64,
                   weight: f64,
                   pts: &mut Vec<[f64; 2]>,
                   wts: &mut Vec<f64>| {
            let n = ((((a1 - a0).abs() * r) / MODEL_POINT_SPACING).round() as usize).max(2);
            for i in 0..=n {
                let a = a0 + (a1 - a0) * i as f64 / n as f64;
                pts.push([cx + r * a.cos(), cy + r * a.sin()]);
                wts.push(weight);
            }
        };

        let (l, w) = (FIELD_L, FIELD_W);
        // Boundary + halfway.
        line(0.0, 0.0, l, 0.0, 1.0, &mut pts, &mut wts);
        line(l, 0.0, l, w, 1.0, &mut pts, &mut wts);
        line(l, w, 0.0, w, 1.0, &mut pts, &mut wts);
        line(0.0, w, 0.0, 0.0, 1.0, &mut pts, &mut wts);
        line(l / 2.0, 0.0, l / 2.0, w, 1.0, &mut pts, &mut wts);
        // Penalty + goal areas (up-weighted).
        for (sx, sign) in [(0.0, 1.0), (l, -1.0)] {
            let d = sign * PA_DEPTH;
            line(
                sx,
                w / 2.0 - PA_HALF,
                sx + d,
                w / 2.0 - PA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
            line(
                sx + d,
                w / 2.0 - PA_HALF,
                sx + d,
                w / 2.0 + PA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
            line(
                sx + d,
                w / 2.0 + PA_HALF,
                sx,
                w / 2.0 + PA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
            let dg = sign * GA_DEPTH;
            line(
                sx,
                w / 2.0 - GA_HALF,
                sx + dg,
                w / 2.0 - GA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
            line(
                sx + dg,
                w / 2.0 - GA_HALF,
                sx + dg,
                w / 2.0 + GA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
            line(
                sx + dg,
                w / 2.0 + GA_HALF,
                sx,
                w / 2.0 + GA_HALF,
                PA_WEIGHT,
                &mut pts,
                &mut wts,
            );
        }
        // Center circle.
        arc(
            l / 2.0,
            w / 2.0,
            CENTER_CIRCLE,
            0.0,
            std::f64::consts::TAU,
            1.0,
            &mut pts,
            &mut wts,
        );
        // Penalty arcs (only the part outside the box; up-weighted).
        let half = ((PA_DEPTH - PEN_SPOT) / CENTER_CIRCLE).acos();
        arc(
            PEN_SPOT,
            w / 2.0,
            CENTER_CIRCLE,
            -half,
            half,
            PA_WEIGHT,
            &mut pts,
            &mut wts,
        );
        arc(
            l - PEN_SPOT,
            w / 2.0,
            CENTER_CIRCLE,
            std::f64::consts::PI - half,
            std::f64::consts::PI + half,
            PA_WEIGHT,
            &mut pts,
            &mut wts,
        );
        (pts, wts)
    })
}

/// Project template points through a field→pixel homography solved from a
/// corner quad. `None` on degenerate quads or non-finite projections.
fn project_template(quad: &Quad, model: &[[f64; 2]]) -> Option<Vec<[f64; 2]>> {
    let h = solve_homography(FIFA_CORNERS, *quad).ok()?;
    let mut out = Vec::with_capacity(model.len());
    for pt in model {
        out.push(apply_homography(&h, *pt)?);
    }
    Some(out)
}

/// Weighted truncated mean chamfer of the projected template. `1e6` sentinel
/// for degenerate poses / too little of the template on-screen.
fn chamfer_cost(masks: &FieldMasks, params: &[f64]) -> f64 {
    let quad: Quad = [
        [params[0], params[1]],
        [params[2], params[3]],
        [params[4], params[5]],
        [params[6], params[7]],
    ];
    let (model, weights) = model_points();
    let Some(projected) = project_template(&quad, model) else {
        return 1e6;
    };
    let (w, h) = (masks.width as f64, masks.height as f64);
    let mut inside = 0usize;
    let mut acc = 0.0f64;
    let mut weight_sum = 0.0f64;
    for (p, wt) in projected.iter().zip(weights.iter()) {
        if p[0] >= 0.0 && p[0] < w && p[1] >= 0.0 && p[1] < h {
            inside += 1;
            let idx = (p[1] as usize) * masks.width + p[0] as usize;
            acc += (masks.dt[idx] as f64).min(COST_TRUNC) * wt;
            weight_sum += wt;
        }
    }
    if (inside as f64) < MIN_INFRAME_RATIO * model.len() as f64 || weight_sum <= 0.0 {
        return 1e6;
    }
    acc / weight_sum
}

/// Fraction of *in-frame* template points within [`INLIER_TAU`] px of a
/// detected line — the selection/acceptance score.
pub fn inlier_ratio(masks: &FieldMasks, quad: &Quad) -> f64 {
    let (model, _) = model_points();
    let Some(projected) = project_template(quad, model) else {
        return 0.0;
    };
    let (w, h) = (masks.width as f64, masks.height as f64);
    let mut inside = 0usize;
    let mut inliers = 0usize;
    for p in &projected {
        if p[0] >= 0.0 && p[0] < w && p[1] >= 0.0 && p[1] < h {
            inside += 1;
            let idx = (p[1] as usize) * masks.width + p[0] as usize;
            if masks.dt[idx] < INLIER_TAU {
                inliers += 1;
            }
        }
    }
    if (inside as f64) < MIN_INFRAME_RATIO * model.len() as f64 {
        return 0.0;
    }
    inliers as f64 / inside as f64
}

/// Share of the frame's detected line pixels lying within [`INLIER_TAU`] px of
/// the pose's projected template — the converse of [`inlier_ratio`]. A pose
/// can put most of its own template on *some* painted line and still be wrong
/// (on a halfway-line-and-circle view, a circle fitted too small still lands
/// on the halfway line and part of the arc); what gives it away is the paint
/// it leaves unexplained. White kits and advertising inside the pitch ROI keep
/// this below 1 even for a perfect pose, so it is compared to a threshold, not
/// to 1.
pub fn reverse_coverage(masks: &FieldMasks, quad: &Quad) -> f64 {
    let (w, h) = (masks.width, masks.height);
    let (model, _) = model_points();
    let Some(projected) = project_template(quad, model) else {
        return 0.0;
    };
    // Rasterise the template: consecutive samples of one marking (≤ 1.5 m
    // apart in the field) are joined, so a zoomed view has no gaps between
    // the 1 m samples.
    let mut canvas = GrayImage::zeros(w, h);
    let (fw, fh) = (w as f64, h as f64);
    let near_frame = |p: &[f64; 2]| p[0] > -fw && p[0] < 2.0 * fw && p[1] > -fh && p[1] < 2.0 * fh;
    let mut plot = |x: f64, y: f64| {
        if x >= 0.0 && y >= 0.0 && x < fw && y < fh {
            canvas.data[y as usize * w + x as usize] = 255;
        }
    };
    for i in 0..projected.len() {
        let p = projected[i];
        if !near_frame(&p) {
            continue;
        }
        plot(p[0], p[1]);
        let Some(q) = projected.get(i + 1) else {
            continue;
        };
        let joined = (model[i][0] - model[i + 1][0]).hypot(model[i][1] - model[i + 1][1])
            <= 1.5 * MODEL_POINT_SPACING;
        if !joined || !near_frame(q) {
            continue;
        }
        let steps = (q[0] - p[0]).abs().max((q[1] - p[1]).abs()).ceil() as usize;
        for k in 1..=steps {
            let t = k as f64 / steps as f64;
            plot(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t);
        }
    }
    let template_dt = distance_transform(&canvas, DT_CLIP);
    let (mut lines, mut explained) = (0usize, 0usize);
    for (white, d) in masks.white.data.iter().zip(&template_dt) {
        if *white != 0 {
            lines += 1;
            if *d < INLIER_TAU {
                explained += 1;
            }
        }
    }
    if lines == 0 {
        0.0
    } else {
        explained as f64 / lines as f64
    }
}

/// Share of the pitch template a pose puts inside the frame — how much of the
/// pitch it claims to see. Both scores above judge a pose on its *in-frame*
/// points only, so this is what says whether there is a pose left to judge.
pub fn inframe_ratio(quad: &Quad, width: usize, height: usize) -> f64 {
    let (model, _) = model_points();
    let Some(projected) = project_template(quad, model) else {
        return 0.0;
    };
    let (w, h) = (width as f64, height as f64);
    let inside = projected
        .iter()
        .filter(|p| p[0] >= 0.0 && p[0] < w && p[1] >= 0.0 && p[1] < h)
        .count();
    inside as f64 / model.len() as f64
}

/// Does the pose show enough of the pitch to be a pose at all? A homography
/// fitted through a handful of clustered keypoints can put the pitch thousands
/// of px away with nothing of it on screen; such a fit is not a partial view,
/// it is a failure that happens to have a number attached.
pub fn shows_pitch(quad: &Quad, width: usize, height: usize) -> bool {
    inframe_ratio(quad, width, height) >= MIN_INFRAME_RATIO
}

/// Longest side-to-side distance across a quad — its own scale, used to judge
/// how far the refine is allowed to move it. Absolute px would mean something
/// different on a zoomed view (where the pitch corners are far off-screen and
/// legitimately move hundreds of px) than on a wide one.
fn quad_extent(quad: &Quad) -> f64 {
    let mut extent: f64 = 0.0;
    for i in 0..4 {
        for j in (i + 1)..4 {
            extent = extent.max((quad[i][0] - quad[j][0]).hypot(quad[i][1] - quad[j][1]));
        }
    }
    extent
}

/// Has the refine destroyed the pose it was given?
///
/// The chamfer cost is a mean over the template points *currently on screen*,
/// so a pose that pushes the pitch off-frame is scored on the sliver that is
/// left and can come back with a respectable inlier ratio: refining from a
/// ground-truth pose diverged to 3 000 and 11 800 px on 2 of the 14 broadcast
/// benchmark keyframes. [`MIN_INFRAME_RATIO`] alone does not catch it, because
/// the sliver clears it. Two guards, both relative to the seed so they mean the
/// same thing on a zoomed and a wide view:
///
/// * the on-screen template must not shrink to a fraction of what the seed
///   showed (only when the seed showed enough to be worth keeping — a poor seed
///   the refine pulls *into* frame is the point of the refine), and
/// * no corner may run further than [`MAX_CORNER_DRIFT_FRAC`] of the seed's own
///   extent, which is a long way for a local optimiser and nowhere near the
///   collapses above.
fn collapsed(masks: &FieldMasks, seed: &Quad, refined: &Quad) -> bool {
    let seed_in = inframe_ratio(seed, masks.width, masks.height);
    if seed_in >= MIN_INFRAME_RATIO
        && inframe_ratio(refined, masks.width, masks.height) < MIN_INFRAME_RETENTION * seed_in
    {
        return true;
    }
    let extent = quad_extent(seed);
    if extent <= 0.0 {
        return true;
    }
    let drift = seed
        .iter()
        .zip(refined.iter())
        .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
        .fold(0.0, f64::max);
    drift > MAX_CORNER_DRIFT_FRAC * extent
}

/// Powell-refine one seed against the chamfer field; returns
/// `(inlier_ratio, refined_quad)`. A result that collapsed away from the seed
/// (see [`collapsed`]) or is no longer a pose of the whole pitch in front of
/// the camera (see [`canonical_pose`]) scores `0.0`, which every caller's
/// acceptance refuses — the guard holds wherever the refine is used,
/// independently of the frame tracker's own jump check.
///
/// The optimiser moves each corner in place, so the result keeps the seed's
/// corner labelling; it is never re-sorted by screen position, which would
/// hand back a different pose from the one that scored.
pub fn refine(masks: &FieldMasks, seed: &Quad) -> (f64, Quad) {
    let x0: Vec<f64> = seed.iter().flatten().copied().collect();
    let mut cost = |params: &[f64]| chamfer_cost(masks, params);
    let result = minimize(
        &mut cost,
        &x0,
        &PowellOptions {
            xtol: 0.5,
            ftol: 1e-3,
            max_iter: MAX_REFINE_ITERS,
        },
    );
    let quad: Quad = [
        [result.x[0], result.x[1]],
        [result.x[2], result.x[3]],
        [result.x[4], result.x[5]],
        [result.x[6], result.x[7]],
    ];
    if collapsed(masks, seed, &quad) {
        log::debug!("chamfer refine collapsed away from its seed; refused");
        return (0.0, quad);
    }
    let Some(quad) = canonical_pose(&quad) else {
        log::debug!("chamfer refine folded the pitch behind the camera; refused");
        return (0.0, quad);
    };
    (inlier_ratio(masks, &quad), quad)
}

/// Refine ONE seed with acceptance by inlier ratio only (no full-pitch
/// geometry gate) — the partial-view / center-circle companion used by the
/// keypoint path and by the field tracker's jump verification.
pub fn refine_seed_against_lines(masks: &FieldMasks, seed: &Quad) -> Option<(Quad, f64)> {
    let (ratio, quad) = refine(masks, &canonical_pose(seed)?);
    if ratio < ACCEPT_INLIER_RATIO {
        return None;
    }
    Some((quad, ratio))
}

/// Build the multi-hypothesis seed list: the caller's seed (if any), plus the
/// green ROI's min-area rectangle mapped through every pitch-sub-rectangle
/// hypothesis × 4 corner rotations. The quarter turns are the end-on framings;
/// the half turns are the same pose relabelled and fold into their twin.
pub fn candidate_seeds(masks: &FieldMasks, seed: Option<&Quad>) -> Vec<Quad> {
    let mut seeds: Vec<Quad> = Vec::new();
    if let Some(s) = seed.and_then(canonical_pose) {
        seeds.push(s);
    }
    let Some(roi_quad) = green_min_area_rect(&masks.green) else {
        return seeds;
    };
    let roi = order_quad(&roi_quad);
    for hyp in SEED_HYPOTHESES {
        let [x0, y0, x1, y1] = hyp;
        let base = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        for rot in 0..4 {
            let sub: Quad = std::array::from_fn(|i| base[(i + rot) % 4]);
            // field-sub-rect → green ROI pixels, then push the FULL pitch
            // corners out through that mapping.
            let Ok(h_sub) = solve_homography(sub, roi) else {
                continue;
            };
            let Some(full) = pose_quad(&h_sub, &FIFA_CORNERS) else {
                continue;
            };
            let same = |other: &Quad| {
                full.iter()
                    .zip(other.iter())
                    .all(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]) < 1.0)
            };
            if !seeds.iter().any(same) {
                seeds.push(full);
            }
        }
    }
    seeds
}

/// Min-area rectangle of the green ROI: convex hull of per-row extremal
/// pixels + rotating calipers. Returns the 4 corners (unordered rotationally).
pub fn green_min_area_rect(green: &GrayImage) -> Option<Quad> {
    // Per-row min/max x — enough support for the hull, tiny point count.
    let mut pts: Vec<[f64; 2]> = Vec::new();
    for y in 0..green.height {
        let row = &green.data[y * green.width..(y + 1) * green.width];
        let first = row.iter().position(|&v| v != 0);
        let last = row.iter().rposition(|&v| v != 0);
        if let (Some(a), Some(b)) = (first, last) {
            pts.push([a as f64, y as f64]);
            if b != a {
                pts.push([b as f64, y as f64]);
            }
        }
    }
    if pts.len() < 3 {
        return None;
    }
    let hull = convex_hull(&mut pts);
    if hull.len() < 3 {
        return None;
    }

    // Rotating calipers: for each hull edge direction, the bounding box in
    // that rotated frame; keep the smallest area.
    let mut best_area = f64::INFINITY;
    let mut best: Quad = [[0.0; 2]; 4];
    for i in 0..hull.len() {
        let a = hull[i];
        let b = hull[(i + 1) % hull.len()];
        let (ex, ey) = (b[0] - a[0], b[1] - a[1]);
        let len = (ex * ex + ey * ey).sqrt();
        if len < 1e-9 {
            continue;
        }
        let (ux, uy) = (ex / len, ey / len); // edge dir
        let (nx, ny) = (-uy, ux); // normal
        let (mut min_u, mut max_u) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_n, mut max_n) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in &hull {
            let u = p[0] * ux + p[1] * uy;
            let n = p[0] * nx + p[1] * ny;
            min_u = min_u.min(u);
            max_u = max_u.max(u);
            min_n = min_n.min(n);
            max_n = max_n.max(n);
        }
        let area = (max_u - min_u) * (max_n - min_n);
        if area < best_area {
            best_area = area;
            best = [
                [ux * min_u + nx * min_n, uy * min_u + ny * min_n],
                [ux * max_u + nx * min_n, uy * max_u + ny * min_n],
                [ux * max_u + nx * max_n, uy * max_u + ny * max_n],
                [ux * min_u + nx * max_n, uy * min_u + ny * max_n],
            ];
        }
    }
    (best_area.is_finite()).then_some(best)
}

/// Andrew monotone-chain convex hull (counterclockwise, no duplicates).
pub fn convex_hull(pts: &mut Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    pts.dedup_by(|a, b| a[0] == b[0] && a[1] == b[1]);
    let n = pts.len();
    if n < 3 {
        return pts.clone();
    }
    let cross = |o: &[f64; 2], a: &[f64; 2], b: &[f64; 2]| {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };
    let mut hull: Vec<[f64; 2]> = Vec::with_capacity(2 * n);
    for p in pts.iter() {
        while hull.len() >= 2 && cross(&hull[hull.len() - 2], &hull[hull.len() - 1], p) <= 0.0 {
            hull.pop();
        }
        hull.push(*p);
    }
    let lower_len = hull.len() + 1;
    for p in pts.iter().rev() {
        while hull.len() >= lower_len
            && cross(&hull[hull.len() - 2], &hull[hull.len() - 1], p) <= 0.0
        {
            hull.pop();
        }
        hull.push(*p);
    }
    hull.pop();
    hull
}

/// `FieldMasks::compute`, step for step, on the reference morphology — the
/// oracle the production pipeline must match byte for byte. Any intended
/// change to the mask pipeline has to be made here too, deliberately.
#[cfg(test)]
pub(super) mod reference {
    use super::super::mask::reference::{close_disk, dilate_disk, open_disk, tophat_disk};
    use super::*;

    pub fn field_masks(frame: &BgrFrame) -> Option<FieldMasks> {
        field_masks_with_policy(frame, &CalibrationPolicy::default())
    }

    pub fn field_masks_with_policy(
        frame: &BgrFrame,
        policy: &CalibrationPolicy,
    ) -> Option<FieldMasks> {
        let (w, h) = (frame.width, frame.height);
        let hsv = bgr_to_hsv(&frame.data, w, h);
        let raw_green = hsv_in_range(&hsv, HSV_GREEN_LOWER, HSV_GREEN_UPPER);
        let cleaned = open_disk(
            &close_disk(&raw_green, GREEN_MORPH_KERNEL),
            GREEN_MORPH_KERNEL,
        );
        let (green, green_area) = largest_component_filled(&cleaned)?;
        if (green_area as f64) < GREEN_MIN_AREA_RATIO * (w * h) as f64 {
            return None;
        }
        let gray = bgr_to_gray(&frame.data, w, h);
        let lines = otsu_binarize(&tophat_disk(&gray, WHITE_TOPHAT_KERNEL));
        let roi = dilate_disk(&green, ROI_DILATE_KERNEL);
        let mut white = GrayImage::zeros(w, h);
        for i in 0..w * h {
            if lines.data[i] != 0 && hsv.s.data[i] <= LOW_SATURATION_MAX && roi.data[i] != 0 {
                white.data[i] = 255;
            }
        }
        if policy.suppress_players {
            white = without_players(&white, &green, &cleaned, dilate_disk);
        }
        if white.count_nonzero() < MIN_WHITE_PIXELS {
            return None;
        }
        let dt = distance_transform(&white, DT_CLIP);
        Some(FieldMasks {
            width: w,
            height: h,
            green,
            green_area,
            white,
            dt,
        })
    }

    /// Byte-compare two mask sets; `Err` names the first differing product.
    pub fn compare(fast: Option<&FieldMasks>, slow: Option<&FieldMasks>) -> Result<(), String> {
        match (fast, slow) {
            (None, None) => Ok(()),
            (Some(a), Some(b)) => {
                if (a.width, a.height) != (b.width, b.height) {
                    return Err("shape".into());
                }
                if a.green.data != b.green.data {
                    return Err("green".into());
                }
                if a.green_area != b.green_area {
                    return Err(format!("green_area {} vs {}", a.green_area, b.green_area));
                }
                if a.white.data != b.white.data {
                    return Err("white".into());
                }
                // Bitwise, not approximate: the distance field feeds the fit.
                if a.dt
                    .iter()
                    .zip(&b.dt)
                    .any(|(x, y)| x.to_bits() != y.to_bits())
                {
                    return Err("dt".into());
                }
                Ok(())
            }
            (a, b) => Err(format!(
                "presence: fast {} vs reference {}",
                a.is_some(),
                b.is_some()
            )),
        }
    }
}

/// Synthetic frames for tests in this module and its siblings.
#[cfg(test)]
pub(super) mod test_frames {
    use super::super::mask::test_images::XorShift;
    use super::*;

    /// A broadcast-like BGR frame: crowd across the top, striped noisy grass,
    /// the painted template under `quad` (3 px strokes), and dark player blobs.
    pub fn synthetic_pitch_frame(quad: &Quad, w: usize, h: usize, seed: u64) -> BgrFrame {
        let mut rng = XorShift::new(seed);
        let mut data = vec![0u8; w * h * 3];
        let crowd_rows = h / 5;
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 3;
                let px = if y < crowd_rows {
                    // A red-shirted stand: busy, saturated, never pitch-green
                    // or line-white.
                    let v = rng.next_u64();
                    [
                        (v as u8) / 3,
                        (v >> 8) as u8 / 3,
                        120 + ((v >> 16) as u8) / 2,
                    ]
                } else {
                    let stripe: i32 = if (x / 64) % 2 == 0 { 12 } else { -12 };
                    let noise = rng.below(17) as i32 - 8;
                    let g = (140 + stripe + noise).clamp(0, 255) as u8;
                    [40, g, (60 + noise).clamp(0, 255) as u8]
                };
                data[i..i + 3].copy_from_slice(&px);
            }
        }
        let (model, _) = model_points();
        let projected = project_template(quad, model).unwrap();
        let mut paint = |cx: f64, cy: f64| {
            for dy in -1i64..=1 {
                for dx in -1i64..=1 {
                    let (x, y) = (cx as i64 + dx, cy as i64 + dy);
                    if x >= 0 && y >= crowd_rows as i64 && (x as usize) < w && (y as usize) < h {
                        let i = (y as usize * w + x as usize) * 3;
                        data[i..i + 3].copy_from_slice(&[225, 230, 228]);
                    }
                }
            }
        };
        // Join consecutive samples of one marking (≤ 1.5 m apart on the pitch)
        // with a solid stroke, whatever the zoom.
        for i in 0..projected.len() {
            let a = projected[i];
            paint(a[0], a[1]);
            let Some(b) = projected.get(i + 1) else {
                continue;
            };
            let same_marking =
                (model[i][0] - model[i + 1][0]).hypot(model[i][1] - model[i + 1][1]) <= 1.5;
            let len = (b[0] - a[0]).hypot(b[1] - a[1]);
            if !same_marking || len > 4.0 * (w + h) as f64 {
                continue;
            }
            let steps = len.ceil().max(1.0) as usize;
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                paint(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
            }
        }
        for _ in 0..12 {
            let (x0, y0) = (rng.below(w), crowd_rows + rng.below(h - crowd_rows));
            for y in y0..(y0 + 24).min(h) {
                for x in x0..(x0 + 8).min(w) {
                    let i = (y * w + x) * 3;
                    data[i..i + 3].copy_from_slice(&[30, 25, 28]);
                }
            }
        }
        BgrFrame {
            width: w,
            height: h,
            data,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::mask::test_images::XorShift;
    use super::test_frames::synthetic_pitch_frame;
    use super::*;

    /// The line mask as it ships today: players included.
    fn plain_mask() -> CalibrationPolicy {
        CalibrationPolicy::default()
    }

    /// The opt-in mask with players cut out.
    fn players_out() -> CalibrationPolicy {
        CalibrationPolicy {
            suppress_players: true,
            ..CalibrationPolicy::default()
        }
    }

    /// Paint a player centred on `at`: a body wide enough to be a green hole,
    /// carrying thin bright folds — which is what the top-hat picks up as
    /// "line" on real footage.
    fn paint_player(frame: &mut BgrFrame, at: [f64; 2], w: usize, h: usize) {
        for dy in 0..h {
            for dx in 0..w {
                let x = at[0] as i64 - (w / 2) as i64 + dx as i64;
                let y = at[1] as i64 - (h / 2) as i64 + dy as i64;
                if x < 0 || y < 0 || x as usize >= frame.width || y as usize >= frame.height {
                    continue;
                }
                let fold = dx % 10 < 4;
                let bgr = if fold { [238, 240, 236] } else { [95, 98, 96] };
                let i = (y as usize * frame.width + x as usize) * 3;
                frame.data[i..i + 3].copy_from_slice(&bgr);
            }
        }
    }

    /// A white-shirted player standing on a line puts his whole body in the
    /// line mask; the paint beside him must survive his removal.
    #[test]
    fn a_player_leaves_the_line_mask_and_the_line_stays() {
        let pose: Quad = [[60.0, 140.0], [900.0, 150.0], [940.0, 520.0], [20.0, 500.0]];
        let mut frame = synthetic_pitch_frame(&pose, 960, 540, 31);
        let h = solve_homography(FIFA_CORNERS, pose).unwrap();
        let on_halfway = apply_homography(&h, [52.5, 40.0]).unwrap();
        paint_player(&mut frame, on_halfway, 40, 80);

        let plain = FieldMasks::compute_with_policy(&frame, &plain_mask()).unwrap();
        let cleaned = FieldMasks::compute_with_policy(&frame, &players_out()).unwrap();

        let in_shirt = |m: &FieldMasks| {
            let mut n = 0;
            for dy in -30i64..=30 {
                for dx in -12i64..=12 {
                    let (x, y) = (on_halfway[0] as i64 + dx, on_halfway[1] as i64 + dy);
                    if m.white.at(x as usize, y as usize) != 0 {
                        n += 1;
                    }
                }
            }
            n
        };
        assert!(
            in_shirt(&plain) > 100,
            "the shirt should pollute the plain mask: {}",
            in_shirt(&plain)
        );
        assert_eq!(in_shirt(&cleaned), 0, "the shirt must be gone");

        // The halfway line away from the player is unaffected.
        let kept = |m: &FieldMasks| {
            let (mut on, mut total) = (0, 0);
            for i in 0..=68 {
                let p = apply_homography(&h, [52.5, i as f64]).unwrap();
                if (p[1] - on_halfway[1]).abs() < 60.0 {
                    continue;
                }
                total += 1;
                if m.dt[p[1] as usize * m.width + p[0] as usize] < INLIER_TAU {
                    on += 1;
                }
            }
            (on, total)
        };
        let (kept_clean, total) = kept(&cleaned);
        let (kept_plain, _) = kept(&plain);
        assert!(total > 20, "expected a visible halfway line");
        assert!(
            kept_clean >= kept_plain,
            "line detection dropped: {kept_clean} vs {kept_plain} of {total}"
        );
    }

    /// Nothing to cut ⇒ byte-identical to the unfiltered mask.
    #[test]
    fn a_pitch_without_islands_is_untouched() {
        let mut white = GrayImage::zeros(64, 64);
        for x in 0..64 {
            for y in 20..24 {
                white.data[y * 64 + x] = 255;
            }
        }
        let green = GrayImage {
            width: 64,
            height: 64,
            data: vec![255; 64 * 64],
        };
        let out = without_players(&white, &green, &green, dilate_disk);
        assert_eq!(out.data, white.data);
    }

    /// Cutting must never leave a mask too thin to fit against.
    #[test]
    fn suppression_backs_off_when_it_would_empty_the_mask() {
        let mut white = GrayImage::zeros(64, 64);
        let mut cleaned = GrayImage {
            width: 64,
            height: 64,
            data: vec![255; 64 * 64],
        };
        // Every white pixel sits inside the one island.
        for y in 20..40 {
            for x in 20..40 {
                white.data[y * 64 + x] = 255;
                cleaned.data[y * 64 + x] = 0;
            }
        }
        let filled = GrayImage {
            width: 64,
            height: 64,
            data: vec![255; 64 * 64],
        };
        let out = without_players(&white, &filled, &cleaned, dilate_disk);
        assert_eq!(out.data, white.data, "should fall back to the plain mask");
    }

    #[test]
    fn field_masks_match_the_reference_pipeline() {
        let poses: [Quad; 2] = [
            // Wide: the whole pitch in view.
            [[60.0, 140.0], [900.0, 150.0], [940.0, 520.0], [20.0, 500.0]],
            // Zoomed on one half: most of the template off-screen.
            [
                [-300.0, 120.0],
                [1500.0, 110.0],
                [1900.0, 900.0],
                [-700.0, 880.0],
            ],
        ];
        for (k, pose) in poses.iter().enumerate() {
            let frame = synthetic_pitch_frame(pose, 960, 540, 7 + k as u64);
            // Both mask variants: players suppressed (production) and not.
            for policy in [plain_mask(), players_out()] {
                let fast = FieldMasks::compute_with_policy(&frame, &policy);
                assert!(fast.is_some(), "pose {k}: synthetic frame must yield masks");
                let slow = reference::field_masks_with_policy(&frame, &policy);
                if let Err(what) = reference::compare(fast.as_ref(), slow.as_ref()) {
                    panic!(
                        "pose {k} (suppress_players={}): {what} differs from the reference pipeline",
                        policy.suppress_players
                    );
                }
            }
        }
    }

    #[test]
    fn reverse_coverage_exposes_a_pose_that_leaves_paint_unexplained() {
        // Centre-circle view; the wrong pose shrinks the pitch about the centre
        // spot, so its halfway line still lies on the paint but its circle is
        // too small — the misfit a forward inlier check alone lets through.
        let truth: Quad = [
            [-1400.0, 60.0],
            [2360.0, 60.0],
            [4200.0, 1500.0],
            [-3240.0, 1500.0],
        ];
        let frame = synthetic_pitch_frame(&truth, 960, 540, 21);
        let masks = FieldMasks::compute(&frame).expect("masks");
        let h = solve_homography(FIFA_CORNERS, truth).unwrap();
        let spot = apply_homography(&h, [52.5, 34.0]).unwrap();
        let shrunk: Quad = truth.map(|p| {
            [
                spot[0] + (p[0] - spot[0]) * 0.8,
                spot[1] + (p[1] - spot[1]) * 0.8,
            ]
        });
        let (good, bad) = (
            reverse_coverage(&masks, &truth),
            reverse_coverage(&masks, &shrunk),
        );
        assert!(good > 0.8, "true pose explains the paint: {good:.2}");
        assert!(bad < 0.35, "shrunk pose is under the rescue gate: {bad:.2}");
    }

    #[test]
    fn frame_without_pitch_is_rejected_by_both() {
        let mut rng = XorShift::new(99);
        let data = (0..320 * 180 * 3).map(|_| rng.next_u64() as u8).collect();
        let frame = BgrFrame {
            width: 320,
            height: 180,
            data,
        };
        let fast = FieldMasks::compute(&frame);
        let slow = reference::field_masks(&frame);
        assert!(reference::compare(fast.as_ref(), slow.as_ref()).is_ok());
    }

    /// Render a synthetic white-line mask of the pitch template under a known
    /// pose, wrap it in FieldMasks, and check that refine() recovers the pose
    /// from a perturbed seed.
    fn synthetic_masks(quad: &Quad, w: usize, h: usize) -> FieldMasks {
        let mut white = GrayImage::zeros(w, h);
        let (model, _) = model_points();
        let projected = project_template(quad, model).unwrap();
        for p in projected {
            if p[0] >= 0.0 && p[0] < w as f64 && p[1] >= 0.0 && p[1] < h as f64 {
                white.data[(p[1] as usize) * w + p[0] as usize] = 255;
            }
        }
        let dt = distance_transform(&white, 40.0);
        FieldMasks {
            width: w,
            height: h,
            green: GrayImage::zeros(w, h),
            green_area: 0,
            white,
            dt,
        }
    }

    #[test]
    fn refine_recovers_pose_from_perturbed_seed() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        let masks = synthetic_masks(&truth, 960, 540);
        // Perturb every corner by up to ~12 px.
        let seed: Quad = [[72.0, 32.0], [890.0, 61.0], [951.0, 508.0], [31.0, 511.0]];
        let (ratio, refined) = refine(&masks, &seed);
        assert!(ratio > 0.85, "inlier ratio {ratio}");
        for (got, want) in refined.iter().zip(order_quad(&truth).iter()) {
            let d = ((got[0] - want[0]).powi(2) + (got[1] - want[1]).powi(2)).sqrt();
            assert!(d < 6.0, "corner {got:?} vs {want:?} (d={d:.1})");
        }
    }

    /// The probe's first collapse case: refining a pose that is already right
    /// must not walk off with it. (Measured on the broadcast benchmark before
    /// the guard: 3 000 and 11 800 px from a ground-truth seed.)
    #[test]
    fn refine_does_not_diverge_from_a_perfect_seed() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        let masks = synthetic_masks(&truth, 960, 540);
        let (ratio, refined) = refine(&masks, &truth);
        assert!(ratio > 0.85, "inlier ratio {ratio}");
        let drift = order_quad(&truth)
            .iter()
            .zip(refined.iter())
            .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
            .fold(0.0, f64::max);
        assert!(drift < 6.0, "corner drift {drift:.1} px");
    }

    /// The probe's second case: a refine whose template has left the frame is
    /// refused outright, not scored on the sliver that is left.
    #[test]
    fn refine_refuses_a_pose_that_collapsed_off_frame() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        let masks = synthetic_masks(&truth, 960, 540);
        // Hand `refine` a "result" by seeding it where it cannot move: a pose
        // shifted three frame-widths away keeps its shape (so the drift band
        // alone would not fire on the refine's own step) but shows nothing.
        let far: Quad = std::array::from_fn(|i| [truth[i][0] + 2900.0, truth[i][1]]);
        assert!(collapsed(&masks, &truth, &order_quad(&far)));
        let (ratio, _) = refine(&masks, &far);
        assert_eq!(ratio, 0.0, "an off-frame pose must score nothing");
    }

    /// The guard must not fire on the refine's real job: a poor seed pulled
    /// onto the lines.
    #[test]
    fn collapse_guard_allows_a_seed_being_pulled_into_frame() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        let masks = synthetic_masks(&truth, 960, 540);
        let seed: Quad = [[72.0, 32.0], [890.0, 61.0], [951.0, 508.0], [31.0, 511.0]];
        assert!(!collapsed(&masks, &seed, &order_quad(&truth)));
    }

    #[test]
    fn shows_pitch_refuses_a_pose_thousands_of_px_away() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        assert!(shows_pitch(&truth, 960, 540));
        let away: Quad = std::array::from_fn(|i| [truth[i][0] + 11000.0, truth[i][1]]);
        assert!(!shows_pitch(&order_quad(&away), 960, 540));
    }

    #[test]
    fn refine_seed_rejects_when_no_lines_match() {
        let truth: Quad = [[60.0, 40.0], [900.0, 50.0], [940.0, 520.0], [20.0, 500.0]];
        let masks = synthetic_masks(&truth, 960, 540);
        // A seed pose far away from the rendered lines: even after refine the
        // inlier gate must reject.
        let far: Quad = [
            [-4000.0, -3000.0],
            [-3000.0, -3000.0],
            [-3000.0, -2500.0],
            [-4000.0, -2500.0],
        ];
        assert!(refine_seed_against_lines(&masks, &far).is_none());
    }

    #[test]
    fn model_points_weight_end_markings() {
        let (pts, wts) = model_points();
        assert_eq!(pts.len(), wts.len());
        assert!(wts.contains(&PA_WEIGHT));
        assert!(wts.contains(&1.0));
        // All template points lie on or inside the pitch (arcs included).
        for p in pts {
            assert!((-0.1..=FIELD_L + 0.1).contains(&p[0]));
            assert!((-0.1..=FIELD_W + 0.1).contains(&p[1]));
        }
    }

    #[test]
    fn min_area_rect_of_axis_aligned_blob() {
        let mut green = GrayImage::zeros(100, 60);
        for y in 10..50 {
            for x in 20..80 {
                green.data[y * 100 + x] = 255;
            }
        }
        let rect = green_min_area_rect(&green).unwrap();
        let ordered = order_quad(&rect);
        assert!((ordered[0][0] - 20.0).abs() < 2.0);
        assert!((ordered[0][1] - 10.0).abs() < 2.0);
        assert!((ordered[2][0] - 79.0).abs() < 2.0);
        assert!((ordered[2][1] - 49.0).abs() < 2.0);
    }

    #[test]
    fn candidate_seeds_include_caller_seed_and_hypotheses() {
        let mut green = GrayImage::zeros(100, 60);
        for y in 10..50 {
            for x in 20..80 {
                green.data[y * 100 + x] = 255;
            }
        }
        let masks = FieldMasks {
            width: 100,
            height: 60,
            green,
            green_area: 2400,
            white: GrayImage::zeros(100, 60),
            dt: vec![40.0; 6000],
        };
        let caller: Quad = [[1.0, 1.0], [99.0, 1.0], [99.0, 59.0], [1.0, 59.0]];
        let seeds = candidate_seeds(&masks, Some(&caller));
        assert_eq!(seeds[0], caller);
        // 6 hypotheses × {side-on, end-on}: the half turns are the same poses.
        assert!(seeds.len() > 6, "got {} seeds", seeds.len());
        for (i, a) in seeds.iter().enumerate() {
            assert!(!seeds[i + 1..].contains(a), "seed {i} repeated");
        }
    }
}
