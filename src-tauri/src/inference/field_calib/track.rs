//! Per-frame field tracking — port of `auto_calibrate.iter_clip_calibrations`
//! + `field_tracking.py`, with the **verification-echo bug fixed**.
//!
//! The Python loop verified a suspicious cold-start jump by calling the full
//! `calibrate_frame(seed=last_good)` ladder — which, when the seed refine
//! declined (few lines / partial view), fell through to the *same keypoint
//! cold-start being verified*. The "verification" then trivially agreed with
//! the outlier and the catastrophic pose was accepted. Here verification is a
//! **seed-only chamfer refine** (`refine_seed_against_lines` from the last
//! good pose) passed in as a closure: it either produces line-anchored
//! evidence or `None` → freeze. It is structurally unable to echo the
//! cold-start. [`ClipTracker::step`] is pure over those inputs, so the fix is
//! unit-tested directly.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::sidecar::protocol::{FieldTrackFrame, SidecarMessage};

use super::super::backend::load_model_cached;
use super::super::geometry::{apply_homography, Quad};
use super::super::pitch_keypoints::PitchKeypointModel;
use super::super::video::FrameStream;
use super::chamfer::{refine_seed_against_lines, FieldMasks, FIFA_CORNERS};
use super::{calibrate_with_masks, AutoCalibResult};
use crate::models::calibration::solve_homography;

/// Frames per streamed batch (matches `field_tracking._BATCH`).
const BATCH_SIZE: usize = 12;

// One-Euro tunables (pixel units at source resolution; cutoffs in Hz).
const OE_MIN_CUTOFF: f64 = 1.0;
const OE_BETA: f64 = 0.05;
const OE_DCUTOFF: f64 = 1.0;

// Max plausible visible-field motion (fraction of frame diagonal) per second
// of pan; converted to a per-frame budget via the inter-frame dt.
const MOTION_BUDGET_PER_SEC: f64 = 1.5;
const MOTION_BUDGET_MIN: f64 = 0.08;
const MOTION_BUDGET_MAX: f64 = 0.45;

/// Coarse on-pitch measurement grid (meters) for visible-field displacement.
fn field_grid() -> &'static Vec<[f64; 2]> {
    static GRID: std::sync::OnceLock<Vec<[f64; 2]>> = std::sync::OnceLock::new();
    GRID.get_or_init(|| {
        let mut pts = Vec::new();
        for x in [0.0, 17.5, 35.0, 52.5, 70.0, 87.5, 105.0] {
            for y in [0.0, 17.0, 34.0, 51.0, 68.0] {
                pts.push([x, y]);
            }
        }
        pts
    })
}

fn motion_budget(dt_sec: f64) -> f64 {
    if dt_sec <= 0.0 {
        return MOTION_BUDGET_MIN;
    }
    (MOTION_BUDGET_PER_SEC * dt_sec).clamp(MOTION_BUDGET_MIN, MOTION_BUDGET_MAX)
}

/// Mean pixel displacement of the field grid between two poses, measured only
/// where the grid lands on-screen under `quad_a` (the reference pose), as a
/// fraction of the frame diagonal. `inf` for degenerate poses.
pub fn pose_disp_frac(quad_a: &Quad, quad_b: &Quad, w: f64, h: f64) -> f64 {
    let diag = w.hypot(h);
    if diag <= 0.0 {
        return 0.0;
    }
    let (Ok(ha), Ok(hb)) = (
        solve_homography(FIFA_CORNERS, *quad_a),
        solve_homography(FIFA_CORNERS, *quad_b),
    ) else {
        return f64::INFINITY;
    };
    let grid = field_grid();
    let mut on_screen: Vec<(usize, [f64; 2])> = Vec::new();
    let mut pa_all: Vec<[f64; 2]> = Vec::with_capacity(grid.len());
    for (i, g) in grid.iter().enumerate() {
        let Some(pa) = apply_homography(&ha, *g) else {
            return f64::INFINITY;
        };
        if pa[0] >= 0.0 && pa[0] < w && pa[1] >= 0.0 && pa[1] < h {
            on_screen.push((i, pa));
        }
        pa_all.push(pa);
    }
    let use_all = on_screen.len() < 3;
    let mut acc = 0.0;
    let mut count = 0usize;
    for (i, pa) in pa_all.iter().enumerate() {
        if !use_all && !on_screen.iter().any(|(j, _)| *j == i) {
            continue;
        }
        let Some(pb) = apply_homography(&hb, grid[i]) else {
            return f64::INFINITY;
        };
        acc += (pa[0] - pb[0]).hypot(pa[1] - pb[1]);
        count += 1;
    }
    if count == 0 {
        return f64::INFINITY;
    }
    (acc / count as f64) / diag
}

/// One-Euro filter over a 4×[x, y] corner quad (8 scalar channels): smooths
/// hard when the camera is near-static, relaxes on fast pans.
pub struct OneEuroQuad {
    t_ms: Option<f64>,
    x: Option<[f64; 8]>,
    dx: [f64; 8],
}

impl Default for OneEuroQuad {
    fn default() -> Self {
        Self::new()
    }
}

impl OneEuroQuad {
    pub fn new() -> Self {
        Self {
            t_ms: None,
            x: None,
            dx: [0.0; 8],
        }
    }

    pub fn reset(&mut self) {
        self.t_ms = None;
        self.x = None;
        self.dx = [0.0; 8];
    }

    fn alpha(cutoff: f64, dt: f64) -> f64 {
        let tau = 1.0 / (2.0 * std::f64::consts::PI * cutoff);
        1.0 / (1.0 + tau / dt)
    }

    pub fn filter(&mut self, quad: &Quad, t_ms: f64) -> Quad {
        let flat: [f64; 8] = [
            quad[0][0], quad[0][1], quad[1][0], quad[1][1], quad[2][0], quad[2][1], quad[3][0],
            quad[3][1],
        ];
        let (Some(prev), Some(prev_t)) = (self.x, self.t_ms) else {
            self.x = Some(flat);
            self.t_ms = Some(t_ms);
            self.dx = [0.0; 8];
            return *quad;
        };
        let mut dt = (t_ms - prev_t) / 1000.0;
        if dt <= 0.0 {
            dt = 1.0 / 30.0;
        }
        let mut out = [0.0f64; 8];
        for i in 0..8 {
            let dx = (flat[i] - prev[i]) / dt;
            let a_d = Self::alpha(OE_DCUTOFF, dt);
            let dx_hat = a_d * dx + (1.0 - a_d) * self.dx[i];
            let cutoff = OE_MIN_CUTOFF + OE_BETA * dx_hat.abs();
            let a = Self::alpha(cutoff, dt);
            out[i] = a * flat[i] + (1.0 - a) * prev[i];
            self.dx[i] = dx_hat;
        }
        self.x = Some(out);
        self.t_ms = Some(t_ms);
        [
            [out[0], out[1]],
            [out[2], out[3]],
            [out[4], out[5]],
            [out[6], out[7]],
        ]
    }
}

/// Stateful per-clip tracking loop: temporal-consistency repair + One-Euro
/// smoothing. Pure over its inputs — the runner feeds it real calibrations,
/// the tests feed it stubs.
pub struct ClipTracker {
    last_good: Option<Quad>,
    prev_t_ms: Option<i64>,
    smoother: OneEuroQuad,
}

impl Default for ClipTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl ClipTracker {
    pub fn new() -> Self {
        Self {
            last_good: None,
            prev_t_ms: None,
            smoother: OneEuroQuad::new(),
        }
    }

    /// Advance one frame.
    ///
    /// * `cold` — the per-frame cold-start calibration (accurate but
    ///   occasionally catastrophic).
    /// * `verify` — the SEED-ONLY chamfer refine from the last good pose.
    ///   Called only when the cold-start jumps beyond the motion budget.
    ///   Returning `None` means "no line evidence" → freeze on the last good
    ///   pose rather than accept a possibly-catastrophic cold start.
    pub fn step(
        &mut self,
        time_ms: i64,
        cold: Option<AutoCalibResult>,
        verify: impl FnOnce(&Quad) -> Option<(Quad, f64)>,
        width: f64,
        height: f64,
    ) -> Option<AutoCalibResult> {
        let dt_sec = self
            .prev_t_ms
            .map(|prev| (time_ms - prev) as f64 / 1000.0)
            .unwrap_or(0.0);
        self.prev_t_ms = Some(time_ms);
        let budget = motion_budget(dt_sec);

        let chosen: Option<AutoCalibResult> = match (cold, self.last_good) {
            (None, _) => {
                // Gap (black cut / miss): drop history so the next valid frame
                // re-anchors instead of tracking a stale pose.
                self.smoother.reset();
                self.last_good = None;
                None
            }
            (Some(cold), None) => Some(cold),
            (Some(cold), Some(last_good)) => {
                if pose_disp_frac(&cold.points_pixel, &last_good, width, height) <= budget {
                    Some(cold) // visible field consistent → trust it
                } else {
                    match verify(&last_good) {
                        None => {
                            // No line evidence to corroborate the jump → freeze.
                            Some(AutoCalibResult {
                                points_pixel: last_good,
                                confidence: 0.0,
                                method: "carry".into(),
                                correspondences: None,
                            })
                        }
                        Some((verified, ratio)) => {
                            if pose_disp_frac(&cold.points_pixel, &verified, width, height)
                                <= budget
                            {
                                Some(cold) // line-anchored track corroborates → real motion
                            } else {
                                log::info!(
                                    "field track: repaired outlier cold-start at t={time_ms}ms"
                                );
                                Some(AutoCalibResult {
                                    points_pixel: verified,
                                    confidence: ratio as f32,
                                    method: "linefit-track".into(),
                                    correspondences: None,
                                })
                            }
                        }
                    }
                }
            }
        };

        let chosen = chosen.map(|result| self.smooth(result, time_ms, width, height));
        if let Some(result) = &chosen {
            self.last_good = Some(result.points_pixel);
        }
        chosen
    }

    /// One-Euro-smooth the corners; keep correspondences consistent with the
    /// smoothed pose by re-projecting their *field* coordinates through it.
    fn smooth(
        &mut self,
        result: AutoCalibResult,
        time_ms: i64,
        width: f64,
        height: f64,
    ) -> AutoCalibResult {
        let smoothed = self.smoother.filter(&result.points_pixel, time_ms as f64);
        let correspondences = result.correspondences.as_ref().and_then(|corr| {
            if corr.len() < 4 {
                return None;
            }
            let h_inv = solve_homography(FIFA_CORNERS, smoothed).ok()?;
            let reprojected: Vec<[f64; 4]> = corr
                .iter()
                .filter_map(|c| {
                    let p = apply_homography(&h_inv, [c[2], c[3]])?;
                    (p[0] >= 0.0 && p[0] < width && p[1] >= 0.0 && p[1] < height)
                        .then_some([p[0], p[1], c[2], c[3]])
                })
                .collect();
            (reprojected.len() >= 4).then_some(reprojected)
        });
        AutoCalibResult {
            points_pixel: smoothed,
            correspondences,
            ..result
        }
    }
}

/// Streaming runner: decode → calibrate per frame → temporal repair → batch
/// onto the wire. Emits the same `FieldTrackBatch` / `FieldTrackProgress` /
/// `FieldTrackComplete` sequence as the Python `FieldTrackRunner`.
pub struct FieldTrackJob {
    pub job_id: String,
    pub video_path: std::path::PathBuf,
    pub frame_step: u32,
}

pub fn run_field_tracking(
    job: &FieldTrackJob,
    keypoint_model_path: Option<&Path>,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    emit: &dyn Fn(SidecarMessage),
) {
    if let Err(message) =
        run_field_tracking_inner(job, keypoint_model_path, ffmpeg, cancelled, emit)
    {
        log::warn!("native field tracking failed: {message}");
        emit(SidecarMessage::Error {
            job_id: Some(job.job_id.clone()),
            message: format!("field tracking failed: {message}"),
            recoverable: true,
        });
    }
}

fn run_field_tracking_inner(
    job: &FieldTrackJob,
    keypoint_model_path: Option<&Path>,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    emit: &dyn Fn(SidecarMessage),
) -> Result<(), String> {
    let keypoint_model = match keypoint_model_path {
        Some(path) => Some(PitchKeypointModel::new(
            load_model_cached(path).map_err(|e| e.to_string())?,
        )),
        None => None,
    };
    // Decode the ~1080p proxy when available (≈4× cheaper than 4K); the
    // override keeps emitted corner pixels in source-pixel space.
    let (decode_path, source_override) =
        super::super::video::resolve_decode_source(ffmpeg, &job.video_path);
    let stream = FrameStream::open(
        ffmpeg,
        &decode_path,
        job.frame_step.max(1),
        super::super::video::DEFAULT_TARGET_MAX_DIM,
        source_override,
    )
    .map_err(|e| e.to_string())?;
    let total = stream.total_frames_estimate();

    let mut tracker = ClipTracker::new();
    let mut batch: Vec<FieldTrackFrame> = Vec::new();
    let mut count: u64 = 0;

    for frame in stream {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }
        let frame = frame.map_err(|e| e.to_string())?;
        let (w, h) = (frame.image.width as f64, frame.image.height as f64);
        // Everything runs in processed-pixel space; `scale` converts the
        // final quads/correspondences back to source pixels on the wire.
        let scale = frame.scale;

        let masks = FieldMasks::compute(&frame.image);
        let cold =
            calibrate_with_masks(&frame.image, masks.as_ref(), None, keypoint_model.as_ref())
                .map_err(|e| e.to_string())?;
        let chosen = tracker.step(
            frame.ts_ms,
            cold,
            |last_good| {
                masks
                    .as_ref()
                    .and_then(|m| refine_seed_against_lines(m, last_good))
            },
            w,
            h,
        );

        count += 1;
        if let Some(result) = chosen {
            batch.push(FieldTrackFrame {
                time_ms: frame.ts_ms,
                points_pixel: result.points_pixel.map(|p| [p[0] * scale, p[1] * scale]),
                correspondences: result.correspondences.map(|corr| {
                    corr.iter()
                        .map(|c| [c[0] * scale, c[1] * scale, c[2], c[3]])
                        .collect()
                }),
                confidence: result.confidence,
            });
        }
        if batch.len() >= BATCH_SIZE {
            emit(SidecarMessage::FieldTrackBatch {
                job_id: job.job_id.clone(),
                frames: std::mem::take(&mut batch),
            });
        }
        emit(SidecarMessage::FieldTrackProgress {
            job_id: job.job_id.clone(),
            current_frame: count,
            total_frames: total,
        });
    }

    if !batch.is_empty() {
        emit(SidecarMessage::FieldTrackBatch {
            job_id: job.job_id.clone(),
            frames: batch,
        });
    }
    emit(SidecarMessage::FieldTrackComplete {
        job_id: job.job_id.clone(),
        total_frames: count,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result_with(quad: Quad) -> AutoCalibResult {
        AutoCalibResult {
            points_pixel: quad,
            confidence: 0.9,
            method: "tvcalib+linefit".into(),
            correspondences: None,
        }
    }

    const GOOD: Quad = [
        [100.0, 80.0],
        [1800.0, 80.0],
        [1900.0, 1000.0],
        [50.0, 1000.0],
    ];
    /// A catastrophic cold-start: the visible field shifted by ~half a frame.
    const OUTLIER: Quad = [
        [900.0, 80.0],
        [2600.0, 80.0],
        [2700.0, 1000.0],
        [850.0, 1000.0],
    ];

    #[test]
    fn small_motion_is_accepted_without_verification() {
        let mut tracker = ClipTracker::new();
        tracker.step(
            0,
            Some(result_with(GOOD)),
            |_| panic!("no verify"),
            1920.0,
            1080.0,
        );
        // 4 px pan — well inside the budget.
        let mut moved = GOOD;
        for p in &mut moved {
            p[0] += 4.0;
        }
        let out = tracker
            .step(
                33,
                Some(result_with(moved)),
                |_| panic!("no verify"),
                1920.0,
                1080.0,
            )
            .unwrap();
        assert_eq!(out.method, "tvcalib+linefit");
    }

    /// THE ECHO-BUG REGRESSION: cold-start jumps, and the seed verification
    /// finds no line evidence (`None`). The Python ladder would have fallen
    /// through to the same cold-start, "corroborated" the jump with itself,
    /// and accepted the outlier. The fixed loop must FREEZE on the last good
    /// pose instead.
    #[test]
    fn unverifiable_jump_freezes_instead_of_accepting_outlier() {
        let mut tracker = ClipTracker::new();
        tracker.step(
            0,
            Some(result_with(GOOD)),
            |_| panic!("no verify"),
            1920.0,
            1080.0,
        );
        let out = tracker
            .step(33, Some(result_with(OUTLIER)), |_| None, 1920.0, 1080.0)
            .unwrap();
        assert_eq!(out.method, "carry");
        assert_eq!(out.confidence, 0.0);
        // The frozen pose is the last good one, not the outlier.
        let d = pose_disp_frac(&out.points_pixel, &GOOD, 1920.0, 1080.0);
        assert!(d < 0.01, "carried pose drifted: {d}");
    }

    #[test]
    fn verified_disagreement_repairs_with_the_line_anchored_pose() {
        let mut tracker = ClipTracker::new();
        tracker.step(
            0,
            Some(result_with(GOOD)),
            |_| panic!("no verify"),
            1920.0,
            1080.0,
        );
        // Verification finds the field basically where it was (small drift).
        let mut verified = GOOD;
        for p in &mut verified {
            p[0] += 6.0;
        }
        let out = tracker
            .step(
                33,
                Some(result_with(OUTLIER)),
                |_| Some((verified, 0.8)),
                1920.0,
                1080.0,
            )
            .unwrap();
        assert_eq!(out.method, "linefit-track");
        let d = pose_disp_frac(&out.points_pixel, &verified, 1920.0, 1080.0);
        assert!(d < 0.02, "repair should track the verified pose: {d}");
    }

    #[test]
    fn verified_agreement_keeps_the_cold_start() {
        let mut tracker = ClipTracker::new();
        tracker.step(
            0,
            Some(result_with(GOOD)),
            |_| panic!("no verify"),
            1920.0,
            1080.0,
        );
        // Real fast pan: verification lands where the cold start did.
        let out = tracker
            .step(
                33,
                Some(result_with(OUTLIER)),
                |_| Some((OUTLIER, 0.75)),
                1920.0,
                1080.0,
            )
            .unwrap();
        assert_eq!(out.method, "tvcalib+linefit");
    }

    #[test]
    fn gap_resets_history_and_reanchors() {
        let mut tracker = ClipTracker::new();
        tracker.step(
            0,
            Some(result_with(GOOD)),
            |_| panic!("no verify"),
            1920.0,
            1080.0,
        );
        assert!(tracker
            .step(33, None, |_| panic!("no verify"), 1920.0, 1080.0)
            .is_none());
        // After the gap, even a huge jump is accepted as the new anchor.
        let out = tracker
            .step(
                66,
                Some(result_with(OUTLIER)),
                |_| panic!("no verify"),
                1920.0,
                1080.0,
            )
            .unwrap();
        assert_eq!(out.method, "tvcalib+linefit");
    }

    #[test]
    fn one_euro_damps_jitter_but_follows_pans() {
        let mut oe = OneEuroQuad::new();
        let base: Quad = [
            [100.0, 100.0],
            [500.0, 100.0],
            [500.0, 400.0],
            [100.0, 400.0],
        ];
        oe.filter(&base, 0.0);
        // Jittering ±3 px at 30 fps: the filtered corner must move less than
        // the raw jitter.
        let mut jittered = base;
        jittered[0][0] += 3.0;
        let f1 = oe.filter(&jittered, 33.0);
        assert!(
            f1[0][0] - base[0][0] < 2.0,
            "jitter not damped: {}",
            f1[0][0]
        );
        // A sustained fast pan must be followed (not lagged into oblivion).
        let mut oe = OneEuroQuad::new();
        let mut quad = base;
        oe.filter(&quad, 0.0);
        let mut filtered = quad;
        for k in 1..=30 {
            for p in &mut quad {
                p[0] += 20.0; // 600 px/s pan
            }
            filtered = oe.filter(&quad, k as f64 * 33.0);
        }
        assert!(
            (filtered[0][0] - quad[0][0]).abs() < 40.0,
            "pan lag too big: {} vs {}",
            filtered[0][0],
            quad[0][0]
        );
    }

    #[test]
    fn pose_disp_ignores_offscreen_corner_blowup() {
        // Two poses identical on-screen but with far-off-screen corners that
        // differ wildly should measure a small displacement.
        let a: Quad = [
            [100.0, 80.0],
            [1800.0, 80.0],
            [1900.0, 1000.0],
            [50.0, 1000.0],
        ];
        let mut b = a;
        b[0][0] += 2.0; // tiny visible change
        let d = pose_disp_frac(&a, &b, 1920.0, 1080.0);
        assert!(d < 0.01, "{d}");
    }
}
