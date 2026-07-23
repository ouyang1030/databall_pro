//! RF-DETR football detector — port of the sidecar's `detector.py`.
//!
//! Model contract (`best_stg2.onnx`, RF-DETR fine-tuned on Roboflow's
//! football-players-detection export, rfdetr ≥ 1.7):
//!
//! ```text
//! Input   input   [1, 3, 1288, 1288] f32 — ImageNet-normalized, RGB, CHW
//! Output  dets    [1, 300, 4]  f32 — (cx, cy, w, h) normalized to [0, 1]
//! Output  labels  [1, 300, 6]  f32 — per-class logits (NOT sigmoided)
//! ```
//!
//! Class-logit indices follow the Roboflow dataset `category_id` (0 and 5 are
//! background/padding): 1=ball, 2=goalkeeper, 3=player, 4=referee.
//!
//! Post-process: sigmoid → argmax over **all** channels (including
//! background), confidence gate, cxcywh→xyxy in *source* pixels, ROI mask on
//! the bbox bottom-center, and the homography scale-prior. This began as a
//! parity port of the Python pipeline; it now **intentionally diverges on the
//! confidence gate** — the emit floor is lowered to 0.1 (see
//! [`DEFAULT_CONF_THRESHOLD`]) so ByteTrack's low-score second stage can hold
//! tracks through confidence dips (fixes player flicker). Everything else
//! still matches the Python behavior.

use std::sync::Arc;

use crate::models::calibration::solve_homography_n;
use crate::sidecar::protocol::CalibrationPayload;

use super::backend::LoadedModel;
use super::frame::BgrFrame;
use super::geometry::{apply_homography, expand_quad, lerp_quad, point_in_polygon, Quad};
use super::{InferenceError, InferenceResult};

/// Square model input side (pixels). MUST equal the exported ONNX's **fixed**
/// input dim exactly — the graph carries a static shape, so any mismatch is a
/// hard ort error at run time, not a silent slowdown. After every re-export,
/// verify with `onnx.load(model).graph.input` and update this constant.
///
/// This is the single switch point for a resolution change: RF-DETR's training
/// API is square-only, so a new checkpoint just changes this to its exported
/// side length — a multiple of that model's block size. The Medium checkpoint
/// (bundled since 2026-07) uses a 32-stride backbone → 1024 = 32 × 32; the older
/// Base checkpoint used a DINOv2 patch14 × 4-window backbone → 1288 = 56 × 23.
/// Verify against the exported ONNX after every swap.
pub const DEFAULT_INPUT_SIZE: usize = 1024;
/// Detection **emit floor**, NOT a display threshold. The detector hands
/// everything above this to ByteTrack, whose two-stage association keeps a
/// track alive through confidence dips by matching *low-score* boxes
/// (0.1–0.45) to existing tracks — the mechanism that stops players flickering
/// under occlusion / motion blur. Pre-filtering at 0.45 (the old value, kept
/// only for Python parity) starved that second stage, so tracks fragmented.
/// 0.1 matches ByteTrack's own low-score boundary; the ROI mask + scale-prior
/// still cull off-field noise, and only boxes ≥ det_threshold (0.55) can START
/// a track, so low-score boxes never spawn phantom IDs.
pub const DEFAULT_CONF_THRESHOLD: f32 = 0.1;
/// The "confident detection" bar used for the pipeline's sanity check and any
/// UI that wants only strong detections — distinct from the emit floor above.
pub const CONFIDENT_DETECTION_THRESHOLD: f32 = 0.45;
const ROI_BUFFER_PX: f64 = 50.0;
/// Boxes whose bottom-center projects farther than this many field diagonals
/// outside the field bounds are dropped (kills far-off false positives that
/// slip past the ROI polygon).
const FIELD_OUTLIER_MULTIPLIER: f64 = 1.5;
const MODEL_INPUT_NAME: &str = "input";
const MIN_BOX_SIDE_PX: f64 = 2.0;

/// Detection classes in ONNX logit-index order (index 1..=4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectionClass {
    Ball,
    Goalkeeper,
    Player,
    Referee,
}

impl DetectionClass {
    /// Map an ONNX class-logit index to a class. `None` for background /
    /// padding channels (0, 5), which are silently dropped.
    pub fn from_logit_index(index: usize) -> Option<Self> {
        match index {
            1 => Some(Self::Ball),
            2 => Some(Self::Goalkeeper),
            3 => Some(Self::Player),
            4 => Some(Self::Referee),
            _ => None,
        }
    }

    /// Wire name — matches the Python sidecar's strings exactly, since the
    /// DB rows and frontend switch on them.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ball => "ball",
            Self::Goalkeeper => "goalkeeper",
            Self::Player => "player",
            Self::Referee => "referee",
        }
    }
}

/// Pixel-space detection in the *original* (source-resolution) frame.
#[derive(Debug, Clone, PartialEq)]
pub struct Detection {
    pub cls: DetectionClass,
    /// (x, y, w, h) — top-left corner + size, source pixels.
    pub bbox_xywh: [f64; 4],
    pub conf: f32,
}

/// Runtime subset of a persisted field calibration, including the optional
/// time-keyed keyframes for a moving camera. Port of the Python `Calibration`
/// dataclass; constructed from the same wire payload.
#[derive(Debug, Clone)]
pub struct Calibration {
    pub points_pixel: Quad,
    /// Row-major pixel → field homography (static camera).
    pub homography: [f64; 9],
    /// 4 × [u, v] field corners in meters (usually FIFA 105×68).
    pub field_corners: Quad,
    /// (time_ms, corner quad) keyframes sorted by time. Empty or single ⇒
    /// static camera; ≥2 ⇒ interpolate per frame time.
    pub keyframes: Vec<(i64, Quad)>,
}

impl Calibration {
    pub fn from_payload(payload: &CalibrationPayload) -> Self {
        let mut keyframes: Vec<(i64, Quad)> = payload
            .keyframes
            .iter()
            .map(|kf| (kf.time_ms, kf.points_pixel))
            .collect();
        keyframes.sort_by_key(|(t, _)| *t);
        Self {
            points_pixel: payload.points_pixel,
            homography: payload.homography,
            field_corners: payload.field_corners,
            keyframes,
        }
    }

    fn is_moving_camera(&self) -> bool {
        self.keyframes.len() >= 2
    }

    /// Pitch-corner pixels at `ts_ms`: linear interpolation between the
    /// bracketing keyframes, clamped outside the keyframed range.
    pub fn corners_at(&self, ts_ms: i64) -> Quad {
        if !self.is_moving_camera() {
            return self.points_pixel;
        }
        let kf = &self.keyframes;
        if ts_ms <= kf[0].0 {
            return kf[0].1;
        }
        let last = kf.len() - 1;
        if ts_ms >= kf[last].0 {
            return kf[last].1;
        }
        // First keyframe at-or-after ts; the guards above ensure 1 ≤ i ≤ last.
        let i = kf.partition_point(|(t, _)| *t < ts_ms);
        let (t0, ref q0) = kf[i - 1];
        let (t1, ref q1) = kf[i];
        if t1 == t0 {
            return *q0;
        }
        lerp_quad(q0, q1, (ts_ms - t0) as f64 / (t1 - t0) as f64)
    }

    /// The corner quad of the keyframe closest in time to `ts_ms`. Used as the
    /// fallback when linear interpolation produces a degenerate quad — the
    /// stored keyframes are real calibrations, so they are always well-formed.
    fn nearest_keyframe_corners(&self, ts_ms: i64) -> Quad {
        self.keyframes
            .iter()
            .min_by_key(|(t, _)| (t - ts_ms).abs())
            .map(|(_, q)| *q)
            .unwrap_or(self.points_pixel)
    }

    /// Pixel → field homography at `ts_ms`. Static calibrations return the
    /// persisted matrix; moving cameras re-solve from the interpolated corners.
    ///
    /// Two robustness measures over a naïve 4-point solve:
    ///   1. A linearly-interpolated quad can self-intersect or collapse
    ///      mid-interval between sparse keyframes; solving a homography from a
    ///      crossed/degenerate quad yields a *silently wrong* projection (the
    ///      DLT still has a solution). We gate on convexity and fall back to the
    ///      nearest real keyframe's corners in that case.
    ///   2. We solve via the Hartley-normalized DLT (`solve_homography_n`), not
    ///      the raw 4-point LU: a panning/zooming broadcast camera pushes pitch
    ///      corners far off-screen (x ≈ −5000 / +8000 px), where the un-normal-
    ///      ized solve is ill-conditioned. On the four exact corner
    ///      correspondences the normalized solve matches the 4-point solver.
    pub fn homography_at(&self, ts_ms: i64) -> InferenceResult<[f64; 9]> {
        if !self.is_moving_camera() {
            return Ok(self.homography);
        }
        let interpolated = self.corners_at(ts_ms);
        let corners = if is_convex_quad(&interpolated) {
            interpolated
        } else {
            self.nearest_keyframe_corners(ts_ms)
        };
        let pairs = [
            (corners[0], self.field_corners[0]),
            (corners[1], self.field_corners[1]),
            (corners[2], self.field_corners[2]),
            (corners[3], self.field_corners[3]),
        ];
        solve_homography_n(&pairs).map_err(|e| {
            InferenceError::Geometry(format!("keyframe homography at {ts_ms} ms: {e}"))
        })
    }
}

/// Is a 4-vertex polygon convex and simple (non-self-intersecting)? True iff
/// the cross product of consecutive edges keeps a consistent sign all the way
/// round. A near-zero cross (collinear/collapsed vertex) counts as degenerate,
/// so a crossed "bow-tie" or flattened quad — which would solve to a bad
/// homography — is rejected. Vertices are assumed to be in boundary order.
fn is_convex_quad(q: &Quad) -> bool {
    let mut sign = 0.0_f64;
    for i in 0..4 {
        let a = q[i];
        let b = q[(i + 1) % 4];
        let c = q[(i + 2) % 4];
        let cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if cross.abs() < 1e-9 {
            return false;
        }
        if sign == 0.0 {
            sign = cross;
        } else if (cross > 0.0) != (sign > 0.0) {
            return false;
        }
    }
    true
}

/// Everything the pure post-process step needs. Split from the session so the
/// numeric pipeline is unit-testable with synthetic tensors.
struct FilterContext {
    source_w: f64,
    source_h: f64,
    conf_threshold: f32,
    /// Buffered ROI polygon in source pixels (pitch quad + 50 px).
    roi_polygon: Quad,
    /// Active pixel → field homography for the frame being processed.
    homography: [f64; 9],
    /// Field bounding box (min_x, min_y, max_x, max_y) in meters.
    field_bounds: [f64; 4],
    field_diagonal: f64,
}

/// RF-DETR ONNX detector. Holds the warmed session + calibration so per-frame
/// `detect()` is pure math around one forward pass.
pub struct FootballDetector {
    model: Arc<LoadedModel>,
    calibration: Calibration,
    input_size: usize,
    conf_threshold: f32,
    field_bounds: [f64; 4],
    field_diagonal: f64,
}

impl FootballDetector {
    pub fn new(model: Arc<LoadedModel>, calibration: Calibration) -> Self {
        let field_bounds = bounds_of(&calibration.field_corners);
        let field_diagonal = ((field_bounds[2] - field_bounds[0]).powi(2)
            + (field_bounds[3] - field_bounds[1]).powi(2))
        .sqrt();
        Self {
            model,
            calibration,
            input_size: DEFAULT_INPUT_SIZE,
            conf_threshold: DEFAULT_CONF_THRESHOLD,
            field_bounds,
            field_diagonal,
        }
    }

    /// Run the full pipeline on one processed-resolution frame.
    ///
    /// `scale = source_dim / processed_dim` (the decoder's downscale factor).
    /// The model emits normalized coords; boxes are denormalized by **source**
    /// dimensions so all downstream consumers (ROI mask, homography, wire
    /// payload, frontend) share the calibration's pixel space.
    pub fn detect(
        &self,
        frame: &BgrFrame,
        scale: f64,
        ts_ms: i64,
    ) -> InferenceResult<Vec<Detection>> {
        let source_w = (frame.width as f64 * scale).round();
        let source_h = (frame.height as f64 * scale).round();

        let corners = self.calibration.corners_at(ts_ms);
        let ctx = FilterContext {
            source_w,
            source_h,
            conf_threshold: self.conf_threshold,
            roi_polygon: expand_quad(&corners, ROI_BUFFER_PX),
            homography: self.calibration.homography_at(ts_ms)?,
            field_bounds: self.field_bounds,
            field_diagonal: self.field_diagonal,
        };

        let tensor = frame.to_imagenet_nchw(self.input_size, self.input_size);
        let outputs = self.model.run(
            MODEL_INPUT_NAME,
            [1, 3, self.input_size, self.input_size],
            tensor,
        )?;

        // Identify (dets, logits) by trailing dimension: dets is [1, Q, 4],
        // logits [1, Q, C] with C ≠ 4 (6 for this export). Matching by shape
        // instead of name survives re-exports that rename outputs.
        let dets = outputs
            .iter()
            .find(|o| o.shape.last() == Some(&4))
            .ok_or_else(|| InferenceError::ModelContract("no [1, Q, 4] box output found".into()))?;
        let logits = outputs
            .iter()
            .find(|o| o.shape.last() != Some(&4) && o.shape.len() == 3)
            .ok_or_else(|| {
                InferenceError::ModelContract("no [1, Q, C] logit output found".into())
            })?;
        let num_queries = dets.shape.get(1).copied().unwrap_or(0) as usize;
        let num_classes = logits.shape.last().copied().unwrap_or(0) as usize;
        if num_queries == 0
            || num_classes == 0
            || logits.shape.get(1).copied().unwrap_or(0) as usize != num_queries
        {
            return Err(InferenceError::ModelContract(format!(
                "inconsistent output shapes: dets {:?}, logits {:?}",
                dets.shape, logits.shape
            )));
        }

        Ok(postprocess(
            &dets.data,
            &logits.data,
            num_queries,
            num_classes,
            &ctx,
        ))
    }
}

/// Sigmoid clipped exactly like the Python port: logits beyond ±30 are
/// saturated (sigmoid(±30) is within 1e-13 of the asymptote anyway).
fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x.clamp(-30.0, 30.0)).exp())
}

/// Pure RF-DETR post-process: per-query argmax over sigmoided class logits,
/// confidence gate, cxcywh→xyxy denormalization into source pixels, ROI mask
/// and field scale-prior on the bbox bottom-center.
fn postprocess(
    dets: &[f32],
    logits: &[f32],
    num_queries: usize,
    num_classes: usize,
    ctx: &FilterContext,
) -> Vec<Detection> {
    let mut detections = Vec::new();
    for q in 0..num_queries {
        // argmax over ALL channels including background — parity with the
        // Python pipeline (see module docs before "fixing" this).
        let row = &logits[q * num_classes..(q + 1) * num_classes];
        let (best_cls, best_logit) = row
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .expect("num_classes > 0 checked by caller");
        let conf = sigmoid(*best_logit);
        if conf < ctx.conf_threshold {
            continue;
        }
        let Some(cls) = DetectionClass::from_logit_index(best_cls) else {
            continue; // background / padding channel
        };

        let [cx, cy, bw, bh] = [
            dets[q * 4] as f64,
            dets[q * 4 + 1] as f64,
            dets[q * 4 + 2] as f64,
            dets[q * 4 + 3] as f64,
        ];
        let clamp_x = |v: f64| v.clamp(0.0, ctx.source_w - 1.0);
        let clamp_y = |v: f64| v.clamp(0.0, ctx.source_h - 1.0);
        let x1 = clamp_x((cx - bw / 2.0) * ctx.source_w);
        let y1 = clamp_y((cy - bh / 2.0) * ctx.source_h);
        let x2 = clamp_x((cx + bw / 2.0) * ctx.source_w);
        let y2 = clamp_y((cy + bh / 2.0) * ctx.source_h);
        let (w, h) = ((x2 - x1).max(0.0), (y2 - y1).max(0.0));
        if w < MIN_BOX_SIDE_PX || h < MIN_BOX_SIDE_PX {
            continue;
        }

        let bottom_center = [x1 + w / 2.0, y2];
        if !point_in_polygon(bottom_center, &ctx.roi_polygon) {
            continue;
        }
        if !scale_prior_ok(bottom_center, ctx) {
            continue;
        }

        detections.push(Detection {
            cls,
            bbox_xywh: [x1, y1, w, h],
            conf,
        });
    }
    detections
}

/// Project the bbox bottom-center to field meters; reject when it lands
/// absurdly far outside the pitch. A degenerate projection (plane at
/// infinity) is a rejection, not a pass — stricter than the Python port,
/// which mapped those to (0, 0) and accidentally kept them.
fn scale_prior_ok(point: [f64; 2], ctx: &FilterContext) -> bool {
    let Some([fx, fy]) = apply_homography(&ctx.homography, point) else {
        return false;
    };
    let margin = ctx.field_diagonal * FIELD_OUTLIER_MULTIPLIER;
    let [min_x, min_y, max_x, max_y] = ctx.field_bounds;
    fx >= min_x - margin && fx <= max_x + margin && fy >= min_y - margin && fy <= max_y + margin
}

fn bounds_of(corners: &Quad) -> [f64; 4] {
    let xs = corners.map(|c| c[0]);
    let ys = corners.map(|c| c[1]);
    [
        xs.iter().copied().fold(f64::INFINITY, f64::min),
        ys.iter().copied().fold(f64::INFINITY, f64::min),
        xs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        ys.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::calibration::{solve_homography, FIFA_FIELD_CORNERS};

    /// Identity-ish test rig: source frame is 1000×600, pitch quad covers
    /// most of it, homography maps that quad onto the FIFA field.
    fn test_context() -> FilterContext {
        let quad: Quad = [[100.0, 50.0], [900.0, 50.0], [950.0, 550.0], [50.0, 550.0]];
        let homography = solve_homography(quad, FIFA_FIELD_CORNERS).unwrap();
        FilterContext {
            source_w: 1000.0,
            source_h: 600.0,
            conf_threshold: DEFAULT_CONF_THRESHOLD,
            roi_polygon: expand_quad(&quad, ROI_BUFFER_PX),
            homography,
            field_bounds: [0.0, 0.0, 105.0, 68.0],
            field_diagonal: (105.0f64.powi(2) + 68.0f64.powi(2)).sqrt(),
        }
    }

    /// One synthetic query: bbox (cxcywh, normalized) + per-class logits.
    fn build_tensors(queries: &[([f32; 4], [f32; 6])]) -> (Vec<f32>, Vec<f32>) {
        let mut dets = Vec::new();
        let mut logits = Vec::new();
        for (bbox, row) in queries {
            dets.extend_from_slice(bbox);
            logits.extend_from_slice(row);
        }
        (dets, logits)
    }

    const LOW: f32 = -10.0; // sigmoid ≈ 0
    const HIGH: f32 = 5.0; // sigmoid ≈ 0.993

    #[test]
    fn keeps_confident_player_inside_roi() {
        let ctx = test_context();
        // Center of frame, player logit high.
        let (dets, logits) =
            build_tensors(&[([0.5, 0.5, 0.05, 0.1], [LOW, LOW, LOW, HIGH, LOW, LOW])]);
        let out = postprocess(&dets, &logits, 1, 6, &ctx);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].cls, DetectionClass::Player);
        assert!(out[0].conf > 0.99);
        // bbox denormalized into source pixels: cx=500, w=50 ⇒ x1=475.
        assert!((out[0].bbox_xywh[0] - 475.0).abs() < 1e-6);
        assert!((out[0].bbox_xywh[2] - 50.0).abs() < 1e-6);
    }

    #[test]
    fn drops_below_emit_floor_and_background() {
        let ctx = test_context();
        let (dets, logits) = build_tensors(&[
            // Below the 0.1 emit floor everywhere (sigmoid(-3) ≈ 0.047).
            ([0.5, 0.5, 0.05, 0.1], [LOW, -3.0, LOW, -3.5, LOW, LOW]),
            // Confident, but argmax lands on background channel 0.
            ([0.5, 0.5, 0.05, 0.1], [HIGH, LOW, LOW, LOW, LOW, LOW]),
        ]);
        assert!(postprocess(&dets, &logits, 2, 6, &ctx).is_empty());
    }

    #[test]
    fn keeps_mid_confidence_for_bytetrack_second_stage() {
        // A 0.1–0.45 detection (sigmoid(-0.5) ≈ 0.38) must now be EMITTED so
        // ByteTrack's low-score association can hold a track through a dip —
        // it used to be dropped at the old 0.45 pre-filter.
        let ctx = test_context();
        let (dets, logits) =
            build_tensors(&[([0.5, 0.5, 0.05, 0.1], [LOW, LOW, LOW, -0.5, LOW, LOW])]);
        let out = postprocess(&dets, &logits, 1, 6, &ctx);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].cls, DetectionClass::Player);
        assert!(
            out[0].conf > 0.1 && out[0].conf < 0.45,
            "conf {}",
            out[0].conf
        );
    }

    #[test]
    fn roi_mask_drops_detections_outside_pitch() {
        let ctx = test_context();
        // Confident player whose bottom-center is at the very top-left corner
        // of the frame — outside the buffered pitch quad.
        let (dets, logits) =
            build_tensors(&[([0.01, 0.01, 0.02, 0.02], [LOW, LOW, LOW, HIGH, LOW, LOW])]);
        assert!(postprocess(&dets, &logits, 1, 6, &ctx).is_empty());
    }

    #[test]
    fn tiny_boxes_are_dropped() {
        let ctx = test_context();
        let (dets, logits) =
            build_tensors(&[([0.5, 0.5, 0.0005, 0.0005], [LOW, HIGH, LOW, LOW, LOW, LOW])]);
        assert!(postprocess(&dets, &logits, 1, 6, &ctx).is_empty());
    }

    #[test]
    fn ball_class_maps_from_logit_index_1() {
        let ctx = test_context();
        let (dets, logits) =
            build_tensors(&[([0.5, 0.8, 0.01, 0.01], [LOW, HIGH, LOW, LOW, LOW, LOW])]);
        let out = postprocess(&dets, &logits, 1, 6, &ctx);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].cls, DetectionClass::Ball);
        assert_eq!(out[0].cls.as_str(), "ball");
    }

    #[test]
    fn static_calibration_interpolation_is_identity() {
        let payload = CalibrationPayload {
            calibration_id: "c".into(),
            points_pixel: [[0.0, 0.0], [100.0, 0.0], [100.0, 50.0], [0.0, 50.0]],
            homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            inverse_homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![],
        };
        let cal = Calibration::from_payload(&payload);
        assert_eq!(cal.corners_at(0), payload.points_pixel);
        assert_eq!(cal.corners_at(99_999), payload.points_pixel);
        assert_eq!(cal.homography_at(1234).unwrap(), payload.homography);
    }

    #[test]
    fn keyframed_calibration_lerps_and_clamps() {
        use crate::sidecar::protocol::CalibrationKeyframePayload;
        let q0: Quad = [[0.0, 0.0], [100.0, 0.0], [100.0, 50.0], [0.0, 50.0]];
        let q1: Quad = [[10.0, 0.0], [110.0, 0.0], [110.0, 50.0], [10.0, 50.0]];
        let payload = CalibrationPayload {
            calibration_id: "c".into(),
            points_pixel: q0,
            homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            inverse_homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![
                CalibrationKeyframePayload {
                    time_ms: 1000,
                    points_pixel: q0,
                },
                CalibrationKeyframePayload {
                    time_ms: 2000,
                    points_pixel: q1,
                },
            ],
        };
        let cal = Calibration::from_payload(&payload);
        // Clamped below / above the keyframed range.
        assert_eq!(cal.corners_at(0), q0);
        assert_eq!(cal.corners_at(5000), q1);
        // Midpoint lerps.
        let mid = cal.corners_at(1500);
        assert!((mid[0][0] - 5.0).abs() < 1e-9);
        assert!((mid[1][0] - 105.0).abs() < 1e-9);
        // Moving camera re-solves H from the interpolated corners: a corner
        // pixel must land exactly on its field corner.
        let h = cal.homography_at(1500).unwrap();
        let projected = apply_homography(&h, mid[0]).unwrap();
        assert!((projected[0] - 0.0).abs() < 1e-6 && (projected[1] - 0.0).abs() < 1e-6);
    }

    #[test]
    fn is_convex_quad_detects_degenerate_quads() {
        // A proper convex quad.
        let convex: Quad = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        assert!(is_convex_quad(&convex));
        // A self-intersecting "bow-tie" (corners 2 & 3 swapped).
        let bowtie: Quad = [[0.0, 0.0], [10.0, 0.0], [0.0, 10.0], [10.0, 10.0]];
        assert!(!is_convex_quad(&bowtie));
        // Collinear / collapsed.
        let collinear: Quad = [[0.0, 0.0], [5.0, 0.0], [10.0, 0.0], [15.0, 0.0]];
        assert!(!is_convex_quad(&collinear));
    }

    #[test]
    fn moving_camera_homography_reprojects_offscreen_corners() {
        use crate::sidecar::protocol::CalibrationKeyframePayload;
        // A panning camera pushes pitch corners thousands of px off-screen —
        // the regime where the un-normalized 4-point LU is ill-conditioned.
        let q0: Quad = [
            [-5000.0, -2000.0],
            [8000.0, -1500.0],
            [9000.0, 4000.0],
            [-4000.0, 3500.0],
        ];
        // Second keyframe is a pure pan (+300, +80), so the midpoint quad is
        // still convex and the interpolated corners are used (not the fallback).
        let q1: Quad = [
            [q0[0][0] + 300.0, q0[0][1] + 80.0],
            [q0[1][0] + 300.0, q0[1][1] + 80.0],
            [q0[2][0] + 300.0, q0[2][1] + 80.0],
            [q0[3][0] + 300.0, q0[3][1] + 80.0],
        ];
        let payload = CalibrationPayload {
            calibration_id: "c".into(),
            points_pixel: q0,
            homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            inverse_homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![
                CalibrationKeyframePayload {
                    time_ms: 1000,
                    points_pixel: q0,
                },
                CalibrationKeyframePayload {
                    time_ms: 2000,
                    points_pixel: q1,
                },
            ],
        };
        let cal = Calibration::from_payload(&payload);
        let mid = cal.corners_at(1500);
        assert!(is_convex_quad(&mid));
        let h = cal.homography_at(1500).unwrap();
        // Every interpolated corner must reproject onto its field corner: the
        // normalized DLT stays accurate despite the huge pixel magnitudes.
        for i in 0..4 {
            let p = apply_homography(&h, mid[i]).unwrap();
            assert!(
                (p[0] - FIFA_FIELD_CORNERS[i][0]).abs() < 1e-4
                    && (p[1] - FIFA_FIELD_CORNERS[i][1]).abs() < 1e-4,
                "corner {i} reprojected to {p:?}, want {:?}",
                FIFA_FIELD_CORNERS[i]
            );
        }
    }

    #[test]
    fn degenerate_interpolation_falls_back_to_nearest_keyframe() {
        use crate::sidecar::protocol::CalibrationKeyframePayload;
        let q0: Quad = [[100.0, 50.0], [900.0, 50.0], [950.0, 550.0], [50.0, 550.0]];
        // Opposite winding (corners 1 & 3 swapped): the vertex-wise lerp
        // collapses c1 and c3 onto each other at the midpoint → degenerate.
        let q1: Quad = [q0[0], q0[3], q0[2], q0[1]];
        let payload = CalibrationPayload {
            calibration_id: "c".into(),
            points_pixel: q0,
            homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            inverse_homography: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![
                CalibrationKeyframePayload {
                    time_ms: 1000,
                    points_pixel: q0,
                },
                CalibrationKeyframePayload {
                    time_ms: 2000,
                    points_pixel: q1,
                },
            ],
        };
        let cal = Calibration::from_payload(&payload);
        // The raw interpolation at the midpoint is degenerate (c1 == c3)...
        let mid = cal.corners_at(1500);
        assert!((mid[1][0] - mid[3][0]).abs() < 1e-9 && (mid[1][1] - mid[3][1]).abs() < 1e-9);
        assert!(!is_convex_quad(&mid));
        // ...so homography_at falls back to the nearest keyframe (q0 at the
        // tie) and still returns a valid map: q0[0] reprojects to field[0].
        let h = cal.homography_at(1500).unwrap();
        let projected = apply_homography(&h, q0[0]).unwrap();
        assert!(
            (projected[0] - FIFA_FIELD_CORNERS[0][0]).abs() < 1e-6
                && (projected[1] - FIFA_FIELD_CORNERS[0][1]).abs() < 1e-6
        );
    }

    #[test]
    fn scale_prior_rejects_degenerate_projection() {
        let mut ctx = test_context();
        // Homography whose bottom row zeroes the denominator everywhere.
        ctx.homography = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
        assert!(!scale_prior_ok([500.0, 300.0], &ctx));
    }
}
