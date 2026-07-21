//! Chamfer line refinement — port of `auto_calibrate_lines.py`.
//!
//! Aligns the projected FIFA pitch-line template (boundary, halfway, boxes,
//! center circle, penalty arcs) onto the detected white markings by
//! Powell-minimizing a truncated, weighted chamfer cost over the four corner
//! pixels, then scores with the (unweighted) inlier ratio. The masks +
//! distance field are computed once per frame ([`FieldMasks`]) and shared by
//! every seed / caller — the Python code recomputed them per call.

use super::super::frame::BgrFrame;
use super::super::geometry::{apply_homography, order_quad, Quad};
use super::mask::{
    bgr_to_gray, bgr_to_hsv, close_disk, dilate_disk, distance_transform, hsv_in_range,
    largest_component_filled, open_disk, otsu_binarize, tophat_disk, GrayImage,
};
use super::powell::{minimize, PowellOptions};
use crate::models::calibration::solve_homography;

// ─── FIFA pitch model (meters) — keep in sync with pitch_keypoints.rs ───────
pub const FIELD_L: f64 = 105.0;
pub const FIELD_W: f64 = 68.0;
const PA_DEPTH: f64 = 16.5;
const PA_HALF: f64 = 20.16;
const GA_DEPTH: f64 = 5.5;
const GA_HALF: f64 = 9.16;
const PEN_SPOT: f64 = 11.0;
const CENTER_CIRCLE: f64 = 9.15;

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
    /// Compute green ROI + white-line mask + chamfer field. `None` when the
    /// frame has no usable pitch (no big green region / no painted lines) —
    /// the classical strategies can't run, though the keypoint model still can.
    pub fn compute(frame: &BgrFrame) -> Option<FieldMasks> {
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

/// Powell-refine one seed against the chamfer field; returns
/// `(inlier_ratio, refined_quad)`.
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
    let quad = order_quad(&[
        [result.x[0], result.x[1]],
        [result.x[2], result.x[3]],
        [result.x[4], result.x[5]],
        [result.x[6], result.x[7]],
    ]);
    (inlier_ratio(masks, &quad), quad)
}

/// Refine ONE seed with acceptance by inlier ratio only (no full-pitch
/// geometry gate) — the partial-view / center-circle companion used by the
/// keypoint path and by the field tracker's jump verification.
pub fn refine_seed_against_lines(masks: &FieldMasks, seed: &Quad) -> Option<(Quad, f64)> {
    let ordered = order_quad(seed);
    let (ratio, quad) = refine(masks, &ordered);
    if ratio < ACCEPT_INLIER_RATIO {
        return None;
    }
    Some((quad, ratio))
}

/// Build the multi-hypothesis seed list: the caller's seed (if any), plus the
/// green ROI's min-area rectangle mapped through every pitch-sub-rectangle
/// hypothesis × 4 corner rotations (covers end-on framings).
pub fn candidate_seeds(masks: &FieldMasks, seed: Option<&Quad>) -> Vec<Quad> {
    let mut seeds: Vec<Quad> = Vec::new();
    if let Some(s) = seed {
        seeds.push(order_quad(s));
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
            let mut full = [[0.0f64; 2]; 4];
            let mut valid = true;
            for (out, corner) in full.iter_mut().zip(FIFA_CORNERS.iter()) {
                match apply_homography(&h_sub, *corner) {
                    Some(p) => *out = p,
                    None => {
                        valid = false;
                        break;
                    }
                }
            }
            if valid {
                seeds.push(order_quad(&full));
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(seeds[0], order_quad(&caller));
        // 6 hypotheses × 4 rotations, minus any degenerate solves.
        assert!(seeds.len() > 12, "got {} seeds", seeds.len());
    }
}
