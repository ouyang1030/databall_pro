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
use super::super::video::{FrameStream, StreamFrame};
use super::chamfer::{refine_seed_against_lines, FieldMasks, FIFA_CORNERS};
use super::{calibrate_with_policy, AutoCalibResult, CalibrationPolicy};
use crate::models::calibration::solve_homography;

/// Frames per streamed batch (matches `field_tracking._BATCH`).
const BATCH_SIZE: usize = 12;

/// Gaussian σ of Auto map's pose smoother, in source time so the behaviour
/// does not depend on stride or frame rate. At stride 3 on 25 fps this is one
/// processed frame — measured on broadcast footage as the point where jitter
/// drops 70–80% while alignment stays at the per-frame fit; wider σ starts to
/// cost alignment on fast pans.
const SMOOTH_SIGMA_MS: f64 = 120.0;
/// Poses further than 3σ from a frame carry no weight for it.
const SMOOTH_WINDOW_MS: f64 = 3.0 * SMOOTH_SIGMA_MS;
/// Gaussian σ on how far a neighbouring pose sits from the local consensus
/// (mean on-screen displacement, px): fit jitter of a few px is averaged away,
/// while a neighbour tens of px off — a misfit, or real fast motion — barely
/// counts. Measured against 6 and 16 px: 10 keeps alignment within 0.3 points
/// of the per-frame fit on every tactical-camera segment and is the most
/// conservative on noisy broadcast fits.
const SMOOTH_RANGE_PX: f64 = 10.0;
/// Reweighting passes of the robust mean: the consensus starts as the plain
/// time-weighted mean and is refined by down-weighting whatever sits far from
/// it, so a lone misfit is pulled toward its neighbours and never pulls them.
const SMOOTH_IRLS_ITERATIONS: usize = 3;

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

/// Offline, zero-phase smoothing of Auto map's chosen poses: each frame's
/// corner quad becomes the time-weighted Gaussian mean of the poses around it,
/// **before and after**. Auto map processes a whole clip, so there is no
/// reason for a causal filter — the One-Euro filter used before lagged the
/// camera on every pan (measured: 1.7–3.6 points of line alignment lost) and
/// barely reduced jitter.
///
/// * Frames are pushed in time order; a frame is released once every frame
///   that could still contribute to it has arrived (`SMOOTH_WINDOW_MS` later,
///   or its segment has ended), so output lags input by the window, not the
///   clip.
/// * Smoothing never crosses a segment boundary: a frame without a calibration,
///   or a jump beyond the motion budget between consecutive measurements
///   (a cut), starts a new segment.
/// * A `carry` pose (the tracker froze on the last good pose for lack of line
///   evidence) is emitted but is not a measurement: it has no weight.
/// * Correspondences are re-projected through the smoothed pose so they stay
///   consistent with it.
///
/// `M` is caller data carried through to emission unchanged.
pub struct ZeroPhaseSmoother<M> {
    entries: std::collections::VecDeque<SmoothEntry<M>>,
    segment: u64,
    last_measurement: Option<(i64, Quad)>,
    range_sigma_px: f64,
    irls_iterations: usize,
}

struct SmoothEntry<M> {
    ts_ms: i64,
    segment: u64,
    width: f64,
    height: f64,
    /// The pose this frame contributes to its neighbours (`None` for a carry
    /// or a frame without a calibration).
    measurement: Option<Quad>,
    /// What is still to be emitted for this frame.
    pending: Option<(AutoCalibResult, M)>,
}

/// A smoothed frame, ready to emit.
pub struct SmoothedFrame<M> {
    pub ts_ms: i64,
    pub result: AutoCalibResult,
    pub meta: M,
}

impl<M> Default for ZeroPhaseSmoother<M> {
    fn default() -> Self {
        Self::new()
    }
}

impl<M> ZeroPhaseSmoother<M> {
    pub fn new() -> Self {
        Self {
            entries: std::collections::VecDeque::new(),
            segment: 0,
            last_measurement: None,
            range_sigma_px: SMOOTH_RANGE_PX,
            irls_iterations: SMOOTH_IRLS_ITERATIONS,
        }
    }

    /// Override the range σ (tuning / tests).
    #[cfg(test)]
    fn with_range_sigma(range_sigma_px: f64) -> Self {
        Self {
            range_sigma_px,
            ..Self::new()
        }
    }

    /// Queue the next frame (time order) and return the frames that can no
    /// longer change, oldest first. Frames without a calibration are never
    /// returned.
    pub fn push(
        &mut self,
        ts_ms: i64,
        result: Option<AutoCalibResult>,
        width: f64,
        height: f64,
        meta: M,
    ) -> Vec<SmoothedFrame<M>> {
        let measurement = match &result {
            None => {
                self.segment += 1;
                self.last_measurement = None;
                None
            }
            Some(r) if r.method == "carry" => None,
            Some(r) => {
                if let Some((prev_ts, prev_quad)) = self.last_measurement {
                    let dt_sec = (ts_ms - prev_ts) as f64 / 1000.0;
                    if pose_disp_frac(&r.points_pixel, &prev_quad, width, height)
                        > motion_budget(dt_sec)
                    {
                        self.segment += 1;
                    }
                }
                self.last_measurement = Some((ts_ms, r.points_pixel));
                Some(r.points_pixel)
            }
        };
        self.entries.push_back(SmoothEntry {
            ts_ms,
            segment: self.segment,
            width,
            height,
            measurement,
            pending: result.map(|r| (r, meta)),
        });
        self.release(false)
    }

    /// Release everything still queued (end of clip or cancel).
    pub fn flush(&mut self) -> Vec<SmoothedFrame<M>> {
        self.release(true)
    }

    fn release(&mut self, all: bool) -> Vec<SmoothedFrame<M>> {
        let mut out = Vec::new();
        let Some((newest_ts, newest_segment)) = self.entries.back().map(|e| (e.ts_ms, e.segment))
        else {
            return out;
        };
        for i in 0..self.entries.len() {
            let entry = &self.entries[i];
            if entry.pending.is_none() {
                continue;
            }
            let complete = all
                || entry.segment != newest_segment
                || (newest_ts - entry.ts_ms) as f64 >= SMOOTH_WINDOW_MS;
            if !complete {
                // Later frames are even less complete.
                break;
            }
            let smoothed = self.smoothed_quad(i);
            if let Some((result, meta)) = self.entries[i].pending.take() {
                let (w, h) = (self.entries[i].width, self.entries[i].height);
                out.push(SmoothedFrame {
                    ts_ms: self.entries[i].ts_ms,
                    result: with_pose(result, smoothed, w, h),
                    meta,
                });
            }
        }
        // History older than the window of the oldest unreleased frame can no
        // longer contribute to anything.
        let horizon = self
            .entries
            .iter()
            .find(|e| e.pending.is_some())
            .map_or(newest_ts, |e| e.ts_ms);
        while self
            .entries
            .front()
            .is_some_and(|e| e.pending.is_none() && ((horizon - e.ts_ms) as f64) > SMOOTH_WINDOW_MS)
        {
            self.entries.pop_front();
        }
        out
    }

    /// Robust mean of the measurements in entry `i`'s segment and window:
    /// Gaussian in time, then iteratively reweighted by a Gaussian in pose
    /// distance from the current consensus (IRLS). With zero iterations the
    /// entry's own measurement is the reference instead (plain bilateral).
    /// The entry's own pose when nothing contributes (an isolated carry).
    fn smoothed_quad(&self, i: usize) -> Quad {
        let target = &self.entries[i];
        let (w, h) = (target.width, target.height);
        let diagonal = w.hypot(h);
        let neighbours: Vec<(f64, Quad)> = self
            .entries
            .iter()
            .filter_map(|entry| {
                let quad = entry.measurement?;
                let dt = (entry.ts_ms - target.ts_ms) as f64;
                (entry.segment == target.segment && dt.abs() <= SMOOTH_WINDOW_MS).then(|| {
                    let weight = (-(dt * dt) / (2.0 * SMOOTH_SIGMA_MS * SMOOTH_SIGMA_MS)).exp();
                    (weight, quad)
                })
            })
            .collect();
        let own = target
            .pending
            .as_ref()
            .map_or([[0.0; 2]; 4], |(r, _)| r.points_pixel);
        let mean = |reference: Option<&Quad>| -> Option<Quad> {
            let mut acc = [[0.0f64; 2]; 4];
            let mut weight_sum = 0.0;
            for (time_weight, quad) in &neighbours {
                let mut weight = *time_weight;
                if let Some(r) = reference {
                    let d = pose_disp_frac(r, quad, w, h) * diagonal;
                    weight *= if d.is_finite() {
                        (-(d * d) / (2.0 * self.range_sigma_px * self.range_sigma_px)).exp()
                    } else {
                        0.0
                    };
                }
                if weight <= 0.0 {
                    continue;
                }
                for (a, p) in acc.iter_mut().zip(quad.iter()) {
                    a[0] += weight * p[0];
                    a[1] += weight * p[1];
                }
                weight_sum += weight;
            }
            (weight_sum > 0.0).then(|| acc.map(|p| [p[0] / weight_sum, p[1] / weight_sum]))
        };
        if self.irls_iterations == 0 {
            return mean(target.measurement.as_ref()).unwrap_or(own);
        }
        let Some(mut estimate) = mean(None) else {
            return own;
        };
        for _ in 0..self.irls_iterations {
            match mean(Some(&estimate)) {
                Some(next) => estimate = next,
                None => break,
            }
        }
        estimate
    }
}

/// `result` moved onto `quad`, with its correspondences re-projected through
/// the new pose (their *field* coordinates are the ground truth).
fn with_pose(result: AutoCalibResult, quad: Quad, width: f64, height: f64) -> AutoCalibResult {
    let correspondences = result.correspondences.as_ref().and_then(|corr| {
        if corr.len() < 4 {
            return None;
        }
        let h = solve_homography(FIFA_CORNERS, quad).ok()?;
        let reprojected: Vec<[f64; 4]> = corr
            .iter()
            .filter_map(|c| {
                let p = apply_homography(&h, [c[2], c[3]])?;
                (p[0] >= 0.0 && p[0] < width && p[1] >= 0.0 && p[1] < height)
                    .then_some([p[0], p[1], c[2], c[3]])
            })
            .collect();
        (reprojected.len() >= 4).then_some(reprojected)
    });
    AutoCalibResult {
        points_pixel: quad,
        correspondences,
        ..result
    }
}

/// Stateful per-clip tracking loop: temporal-consistency repair. Returns the
/// unsmoothed chosen pose — smoothing is [`ZeroPhaseSmoother`]'s job, after
/// the fact — so the motion budget always compares raw pose with raw pose.
/// Pure over its inputs — the runner feeds it real calibrations, the tests
/// feed it stubs.
pub struct ClipTracker {
    last_good: Option<Quad>,
    prev_t_ms: Option<i64>,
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

        if let Some(result) = &chosen {
            self.last_good = Some(result.points_pixel);
        }
        chosen
    }
}

/// Everything Auto map derives from one frame on its own: masks and the
/// cold-start calibration. Independent of every other frame, so it may be
/// computed out of order on any thread; only [`ClipTracker::step`] needs order.
/// Auto map calibrates every Nth decoded frame: the persisted track is
/// interpolated and smoothed between the results, so a moving broadcast camera
/// still tracks cleanly at ~3× the speed of calibrating every frame. The one
/// definition — the app's command defaults to it and the benchmark runs at it.
pub const AUTO_MAP_FRAME_STEP: u32 = 3;

pub(super) struct PreparedFrame {
    pub(super) ts_ms: i64,
    /// `source_dim / processed_dim`, to put quads back into source pixels.
    pub(super) scale: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    /// Kept for the tracker's jump verification, which refines against this
    /// frame's own lines.
    pub(super) masks: Option<FieldMasks>,
    pub(super) cold: Option<AutoCalibResult>,
}

/// The per-frame, order-free half of Auto map. The decoded image is dropped
/// here; only the masks travel on.
pub(super) fn prepare_frame(
    frame: StreamFrame,
    keypoint_model: Option<&PitchKeypointModel>,
    policy: &CalibrationPolicy,
) -> Result<PreparedFrame, String> {
    let masks = FieldMasks::compute_with_policy(&frame.image, policy);
    let cold = calibrate_with_policy(&frame.image, masks.as_ref(), None, keypoint_model, policy)
        .map_err(|e| e.to_string())?;
    Ok(PreparedFrame {
        ts_ms: frame.ts_ms,
        scale: frame.scale,
        width: frame.image.width as f64,
        height: frame.image.height as f64,
        masks,
        cold,
    })
}

/// Worker threads for Auto map: every core but one (the job thread decodes
/// and runs the tracker), capped so a many-core machine does not multiply the
/// in-flight mask memory for no gain once the keypoint model is the floor.
pub(super) fn field_track_workers() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get().saturating_sub(1))
        .unwrap_or(1)
        .clamp(1, 8)
}

/// Frame-ordered parallel map: `prepare` runs on `workers` threads in any
/// order; `consume` sees every result on the calling thread, strictly in
/// input order — so a stateful consumer behaves exactly as in a sequential
/// loop, whatever the completion order.
///
/// * At most `2 × workers` items are alive at once (queued, being prepared,
///   or waiting for an earlier one), which bounds memory.
/// * `cancelled` stops feeding; items already in flight are still consumed
///   in order, then this returns `Ok`.
/// * An error — from the source or from `prepare` — at item `k` is returned
///   after items `0..k` have been consumed, and nothing past `k` is consumed:
///   the same outcome as the sequential loop that hit it.
pub(super) fn run_frame_ordered<F, T>(
    frames: impl Iterator<Item = Result<F, String>>,
    workers: usize,
    cancelled: &AtomicBool,
    prepare: impl Fn(F) -> Result<T, String> + Sync,
    mut consume: impl FnMut(T),
) -> Result<(), String>
where
    F: Send,
    T: Send,
{
    use std::collections::BTreeMap;
    use std::sync::{mpsc, Mutex};

    let workers = workers.max(1);
    let max_in_flight = 2 * workers;
    // Created outside the scope: the workers borrow the receiver.
    let (job_tx, job_rx) = mpsc::sync_channel::<(usize, F)>(workers);
    let job_rx = Mutex::new(job_rx);
    std::thread::scope(|scope| {
        let (result_tx, result_rx) = mpsc::channel::<(usize, Result<T, String>)>();
        for _ in 0..workers {
            let (job_rx, result_tx, prepare) = (&job_rx, result_tx.clone(), &prepare);
            scope.spawn(move || loop {
                // The lock is held only while waiting for the next job.
                let job = match job_rx.lock() {
                    Ok(rx) => rx.recv(),
                    Err(_) => break,
                };
                let Ok((index, frame)) = job else { break };
                if result_tx.send((index, prepare(frame))).is_err() {
                    break;
                }
            });
        }
        drop(result_tx);

        let mut frames = frames.fuse();
        let mut job_tx = Some(job_tx);
        let mut source_error: Option<(usize, String)> = None;
        let mut pending: BTreeMap<usize, Result<T, String>> = BTreeMap::new();
        let (mut submitted, mut consumed) = (0usize, 0usize);
        loop {
            while job_tx.is_some() && submitted - consumed < max_in_flight {
                if cancelled.load(Ordering::SeqCst) {
                    job_tx = None;
                    break;
                }
                match frames.next() {
                    Some(Ok(frame)) => {
                        let sent = job_tx
                            .as_ref()
                            .is_some_and(|tx| tx.send((submitted, frame)).is_ok());
                        if !sent {
                            return Err("field tracking workers stopped unexpectedly".into());
                        }
                        submitted += 1;
                    }
                    Some(Err(message)) => {
                        source_error = Some((submitted, message));
                        job_tx = None;
                    }
                    None => job_tx = None,
                }
            }
            if consumed == submitted {
                break;
            }
            let Ok((index, result)) = result_rx.recv() else {
                return Err("field tracking workers stopped unexpectedly".into());
            };
            pending.insert(index, result);
            while let Some(result) = pending.remove(&consumed) {
                // Dropping `job_tx` (on return) lets idle workers exit; the
                // scope then joins them.
                consume(result?);
                consumed += 1;
            }
        }
        match source_error {
            Some((index, message)) if index == consumed => Err(message),
            _ => Ok(()),
        }
    })
}

/// Streaming runner: decode → calibrate per frame → temporal repair → batch
/// onto the wire. Emits the same `FieldTrackBatch` / `FieldTrackProgress` /
/// `FieldTrackComplete` sequence as the Python `FieldTrackRunner`.
pub struct FieldTrackJob {
    pub job_id: String,
    pub video_path: std::path::PathBuf,
    /// The open project, whose `proxies/` folder holds the clip's proxy.
    pub project_dir: std::path::PathBuf,
    pub frame_step: u32,
}

pub fn run_field_tracking(
    job: &FieldTrackJob,
    keypoint_model_path: Option<&Path>,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    emit: &dyn Fn(SidecarMessage),
) {
    if let Err(message) = run_field_tracking_inner(
        job,
        keypoint_model_path,
        ffmpeg,
        cancelled,
        emit,
        field_track_workers(),
    ) {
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
    workers: usize,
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
        super::super::video::resolve_decode_source(ffmpeg, &job.project_dir, &job.video_path);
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
    let mut smoother: ZeroPhaseSmoother<f64> = ZeroPhaseSmoother::new();
    let mut batch: Vec<FieldTrackFrame> = Vec::new();
    let mut count: u64 = 0;

    // Everything runs in processed-pixel space; the carried `scale` converts
    // the final quads/correspondences back to source pixels on the wire.
    let queue_for_emit = |frames: Vec<SmoothedFrame<f64>>, batch: &mut Vec<FieldTrackFrame>| {
        for SmoothedFrame {
            ts_ms,
            result,
            meta: scale,
        } in frames
        {
            batch.push(FieldTrackFrame {
                time_ms: ts_ms,
                points_pixel: result.points_pixel.map(|p| [p[0] * scale, p[1] * scale]),
                correspondences: result.correspondences.map(|corr| {
                    corr.iter()
                        .map(|c| [c[0] * scale, c[1] * scale, c[2], c[3]])
                        .collect()
                }),
                confidence: result.confidence,
            });
            if batch.len() >= BATCH_SIZE {
                emit(SidecarMessage::FieldTrackBatch {
                    job_id: job.job_id.clone(),
                    frames: std::mem::take(batch),
                });
            }
        }
    };

    // Masks + keypoint cold start run on the worker pool (the keypoint session
    // is behind a mutex, so inference serializes while other workers do CPU
    // mask work); temporal repair, smoothing and emission stay here, in frame
    // order. Smoothing looks `SMOOTH_WINDOW_MS` ahead, so frames are emitted
    // that much after they are processed; progress is reported immediately.
    run_frame_ordered(
        stream.map(|frame| frame.map_err(|e| e.to_string())),
        workers,
        cancelled,
        |frame| {
            prepare_frame(
                frame,
                keypoint_model.as_ref(),
                &CalibrationPolicy::default(),
            )
        },
        |prepared| {
            let PreparedFrame {
                ts_ms,
                scale,
                width,
                height,
                masks,
                cold,
            } = prepared;
            let chosen = tracker.step(
                ts_ms,
                cold,
                |last_good| {
                    masks
                        .as_ref()
                        .and_then(|m| refine_seed_against_lines(m, last_good))
                },
                width,
                height,
            );
            queue_for_emit(
                smoother.push(ts_ms, chosen, width, height, scale),
                &mut batch,
            );

            count += 1;
            emit(SidecarMessage::FieldTrackProgress {
                job_id: job.job_id.clone(),
                current_frame: count,
                total_frames: total,
            });
        },
    )?;

    // End of clip or cancel: the last window has no later frames to wait for.
    queue_for_emit(smoother.flush(), &mut batch);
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

    // ── Zero-phase smoother ──────────────────────────────────────────────

    /// A full-pitch pose shifted `dx` px to the right.
    fn shifted(dx: f64) -> Quad {
        GOOD.map(|p| [p[0] + dx, p[1]])
    }

    fn at(dx: f64) -> Option<AutoCalibResult> {
        Some(result_with(shifted(dx)))
    }

    /// Push `frames` (40 ms apart, i.e. stride 1 at 25 fps) and flush.
    fn run_smoother(frames: Vec<Option<AutoCalibResult>>) -> Vec<(i64, f64, String)> {
        let mut smoother: ZeroPhaseSmoother<usize> = ZeroPhaseSmoother::new();
        let mut out = Vec::new();
        for (i, frame) in frames.into_iter().enumerate() {
            out.extend(smoother.push(i as i64 * 40, frame, 1920.0, 1080.0, i));
        }
        out.extend(smoother.flush());
        out.into_iter()
            .map(|f| {
                (
                    f.ts_ms,
                    f.result.points_pixel[0][0] - GOOD[0][0],
                    f.result.method,
                )
            })
            .collect()
    }

    #[test]
    fn smoother_follows_a_steady_pan_without_lag() {
        // 6 px per frame: the Gaussian is symmetric, so away from the clip
        // ends the smoothed pose is exactly the raw one — no trailing.
        let out = run_smoother((0..40).map(|i| at(6.0 * i as f64)).collect());
        assert_eq!(out.len(), 40);
        for (k, (_, dx, _)) in out.iter().enumerate().skip(10).take(20) {
            assert!((dx - 6.0 * k as f64).abs() < 1e-6, "frame {k}: {dx}");
        }
    }

    #[test]
    fn smoother_damps_jitter_on_a_still_camera() {
        let out = run_smoother(
            (0..40)
                .map(|i| at(if i % 2 == 0 { 3.0 } else { -3.0 }))
                .collect(),
        );
        for (k, (_, dx, _)) in out.iter().enumerate().skip(10).take(20) {
            assert!(dx.abs() < 1.0, "frame {k}: residual jitter {dx}");
        }
    }

    #[test]
    fn smoother_never_mixes_across_a_gap_or_a_cut() {
        // 0..10 at 0 px, a missing frame, 11..20 at 40 px (a gap), then an
        // instant jump to 800 px with no gap (a cut).
        let mut frames: Vec<Option<AutoCalibResult>> = (0..10).map(|_| at(0.0)).collect();
        frames.push(None);
        frames.extend((11..21).map(|_| at(40.0)));
        frames.extend((21..31).map(|_| at(800.0)));
        let out = run_smoother(frames);
        assert_eq!(out.len(), 30, "the missing frame is not emitted");
        for (ts, dx, _) in &out {
            let want = match ts / 40 {
                0..=9 => 0.0,
                11..=20 => 40.0,
                _ => 800.0,
            };
            assert!((dx - want).abs() < 1e-9, "t={ts}: {dx} vs {want}");
        }
    }

    #[test]
    fn carried_poses_do_not_pull_their_neighbours() {
        let mut frames: Vec<Option<AutoCalibResult>> = (0..21).map(|_| at(0.0)).collect();
        frames[10] = Some(AutoCalibResult {
            method: "carry".into(),
            ..result_with(shifted(100.0))
        });
        let out = run_smoother(frames);
        for (ts, dx, method) in &out {
            assert!(dx.abs() < 1e-9, "t={ts} ({method}): {dx}");
        }
        assert_eq!(
            out[10].2, "carry",
            "the carry frame is still emitted as such"
        );
    }

    #[test]
    fn a_lone_misfit_is_pulled_in_and_does_not_pull_its_neighbours() {
        // A 60 px misfit inside a steady shot — within the motion budget, so
        // not a cut.
        let mut frames: Vec<Option<AutoCalibResult>> = (0..21).map(|_| at(0.0)).collect();
        frames[10] = at(60.0);
        let out = run_smoother(frames);
        for (ts, dx, _) in &out {
            let limit = if *ts == 400 { 5.0 } else { 0.5 };
            assert!(dx.abs() < limit, "t={ts}: {dx}");
        }
    }

    #[test]
    fn smoother_releases_in_order_within_the_window() {
        let mut smoother: ZeroPhaseSmoother<usize> = ZeroPhaseSmoother::new();
        let mut released = Vec::new();
        for i in 0..50usize {
            let ts = i as i64 * 40;
            released.extend(
                smoother
                    .push(ts, at(0.0), 1920.0, 1080.0, i)
                    .into_iter()
                    .map(|f| f.meta),
            );
            // Everything at least one window old has been released.
            let due = (0..=i)
                .filter(|&j| (ts - j as i64 * 40) as f64 >= SMOOTH_WINDOW_MS)
                .count();
            assert_eq!(released.len(), due, "after frame {i}");
        }
        released.extend(smoother.flush().into_iter().map(|f| f.meta));
        assert_eq!(released, (0..50).collect::<Vec<_>>());
    }

    #[test]
    fn smoother_reprojects_correspondences_through_the_smoothed_pose() {
        let h = solve_homography(FIFA_CORNERS, GOOD).unwrap();
        let corr: Vec<[f64; 4]> = [[52.5, 34.0], [30.0, 20.0], [70.0, 50.0], [40.0, 40.0]]
            .iter()
            .map(|f| {
                let p = apply_homography(&h, *f).unwrap();
                [p[0], p[1], f[0], f[1]]
            })
            .collect();
        let frames: Vec<Option<AutoCalibResult>> = (0..21)
            .map(|i| {
                Some(AutoCalibResult {
                    correspondences: Some(corr.clone()),
                    ..result_with(shifted(if i % 2 == 0 { 2.0 } else { -2.0 }))
                })
            })
            .collect();
        let mut smoother: ZeroPhaseSmoother<()> = ZeroPhaseSmoother::new();
        let mut out = Vec::new();
        for (i, f) in frames.into_iter().enumerate() {
            out.extend(smoother.push(i as i64 * 40, f, 1920.0, 1080.0, ()));
        }
        out.extend(smoother.flush());
        let mid = &out[10].result;
        let hs = solve_homography(FIFA_CORNERS, mid.points_pixel).unwrap();
        for c in mid.correspondences.as_ref().unwrap() {
            let p = apply_homography(&hs, [c[2], c[3]]).unwrap();
            assert!((p[0] - c[0]).abs() < 1e-6 && (p[1] - c[1]).abs() < 1e-6);
        }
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

    // ── Frame-ordered parallel runner ────────────────────────────────────

    use super::super::mask::test_images::XorShift;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;
    use std::time::Duration;

    /// A stub `prepare` whose completion order is scrambled: each item sleeps a
    /// pseudo-random 0–2 ms, so later items routinely finish first.
    fn scrambled(seed: u64) -> impl Fn(usize) -> Result<usize, String> + Sync {
        let rng = Mutex::new(XorShift::new(seed));
        move |i| {
            let delay = rng.lock().map(|mut r| r.below(3)).unwrap_or(0);
            std::thread::sleep(Duration::from_millis(delay as u64));
            Ok(i * 10)
        }
    }

    fn source(n: usize) -> impl Iterator<Item = Result<usize, String>> {
        (0..n).map(Ok)
    }

    #[test]
    fn parallel_runner_consumes_in_order_like_a_sequential_loop() {
        let never = AtomicBool::new(false);
        let mut sequential = Vec::new();
        run_frame_ordered(source(60), 1, &never, scrambled(1), |v| sequential.push(v)).unwrap();
        let mut parallel = Vec::new();
        run_frame_ordered(source(60), 4, &never, scrambled(2), |v| parallel.push(v)).unwrap();
        assert_eq!(sequential, (0..60).map(|i| i * 10).collect::<Vec<_>>());
        assert_eq!(parallel, sequential);
    }

    #[test]
    fn parallel_runner_bounds_items_in_flight() {
        let never = AtomicBool::new(false);
        let workers = 3;
        let alive = AtomicUsize::new(0);
        let peak = AtomicUsize::new(0);
        let frames = (0..80).map(|i| {
            let now = alive.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(now, Ordering::SeqCst);
            Ok(i)
        });
        run_frame_ordered(frames, workers, &never, scrambled(3), |_| {
            alive.fetch_sub(1, Ordering::SeqCst);
        })
        .unwrap();
        let peak = peak.load(Ordering::SeqCst);
        assert!(peak <= 2 * workers, "peak in flight {peak}");
        assert!(
            peak > workers,
            "the pool never overlapped work (peak {peak})"
        );
    }

    #[test]
    fn parallel_runner_drains_in_flight_items_on_cancel() {
        let cancelled = AtomicBool::new(false);
        let workers = 4;
        let prepared = AtomicUsize::new(0);
        let prepare = |i: usize| {
            prepared.fetch_add(1, Ordering::SeqCst);
            scrambled(4)(i)
        };
        let mut seen = Vec::new();
        run_frame_ordered(source(500), workers, &cancelled, prepare, |v| {
            seen.push(v / 10);
            if seen.len() == 10 {
                cancelled.store(true, Ordering::SeqCst);
            }
        })
        .unwrap();
        // Contiguous from 0, the in-flight window after the cancel included,
        // and nothing prepared that was not consumed.
        assert_eq!(seen, (0..seen.len()).collect::<Vec<_>>());
        assert!(
            (10..=10 + 2 * workers).contains(&seen.len()),
            "{}",
            seen.len()
        );
        assert_eq!(prepared.load(Ordering::SeqCst), seen.len());
    }

    #[test]
    fn parallel_runner_stops_at_a_failing_item() {
        let never = AtomicBool::new(false);
        let mut seen = Vec::new();
        let err = run_frame_ordered(
            source(40),
            4,
            &never,
            |i| {
                if i == 17 {
                    Err("frame 17 failed".to_string())
                } else {
                    scrambled(5)(i)
                }
            },
            |v| seen.push(v / 10),
        )
        .unwrap_err();
        assert_eq!(err, "frame 17 failed");
        assert_eq!(seen, (0..17).collect::<Vec<_>>());
    }

    #[test]
    fn parallel_runner_stops_at_a_source_error() {
        let never = AtomicBool::new(false);
        let frames = (0..40).map(|i| {
            if i == 23 {
                Err("decode failed".to_string())
            } else {
                Ok(i)
            }
        });
        let mut seen = Vec::new();
        let err =
            run_frame_ordered(frames, 4, &never, scrambled(6), |v| seen.push(v / 10)).unwrap_err();
        assert_eq!(err, "decode failed");
        assert_eq!(seen, (0..23).collect::<Vec<_>>());
    }

    // ── Real-clip checks (opt-in: `DBP_PROBE_CLIP=/path/clip.mp4`) ─────────

    fn probe_inputs() -> Option<(std::path::PathBuf, std::path::PathBuf)> {
        let clip = std::env::var_os("DBP_PROBE_CLIP")?;
        let ffmpeg = std::env::var_os("DBP_FFMPEG")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| "ffmpeg".into());
        Some((clip.into(), ffmpeg))
    }

    /// Masks on real frames at the Auto map stride match the reference
    /// pipeline byte for byte; prints the per-frame cost of each.
    #[test]
    #[ignore = "needs DBP_PROBE_CLIP; run with --release --ignored --nocapture"]
    fn real_clip_masks_match_reference() {
        use super::super::chamfer::reference;
        use std::time::Instant;
        let Some((clip, ffmpeg)) = probe_inputs() else {
            return;
        };
        let (decode_path, source_override) = super::super::super::video::resolve_decode_source(
            &ffmpeg,
            super::super::super::video::project_of_clips_folder(&clip),
            &clip,
        );
        let stream = FrameStream::open(
            &ffmpeg,
            &decode_path,
            3,
            super::super::super::video::DEFAULT_TARGET_MAX_DIM,
            source_override,
        )
        .expect("open clip");
        let (mut fast_t, mut slow_t, mut n) = (Duration::ZERO, Duration::ZERO, 0u32);
        for frame in stream.take(90) {
            let frame = frame.expect("decode");
            let t = Instant::now();
            let fast = FieldMasks::compute(&frame.image);
            fast_t += t.elapsed();
            let t = Instant::now();
            let slow = reference::field_masks(&frame.image);
            slow_t += t.elapsed();
            if let Err(what) = reference::compare(fast.as_ref(), slow.as_ref()) {
                panic!("frame {}: {what} differs from the reference", frame.index);
            }
            n += 1;
        }
        eprintln!(
            "{n} frames identical; masks {:.1} ms/frame vs reference {:.1} ms/frame",
            fast_t.as_secs_f64() * 1000.0 / n as f64,
            slow_t.as_secs_f64() * 1000.0 / n as f64,
        );
    }

    /// The full Auto map output with one worker and with the default pool is
    /// identical, message for message; prints both wall times.
    #[test]
    #[ignore = "needs DBP_PROBE_CLIP; run with --release --ignored --nocapture"]
    fn real_clip_parallel_auto_map_matches_sequential() {
        use std::time::Instant;
        let Some((clip, ffmpeg)) = probe_inputs() else {
            return;
        };
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/models/pitch_keypoints.onnx");
        let job = FieldTrackJob {
            job_id: "probe".into(),
            project_dir: super::super::super::video::project_of_clips_folder(&clip).into(),
            video_path: clip,
            frame_step: 3,
        };
        let run = |workers: usize| {
            let frames = Mutex::new(Vec::<FieldTrackFrame>::new());
            let completed = Mutex::new(None);
            let never = AtomicBool::new(false);
            let t = Instant::now();
            run_field_tracking_inner(
                &job,
                Some(&model),
                &ffmpeg,
                &never,
                &|msg| match msg {
                    SidecarMessage::FieldTrackBatch { frames: batch, .. } => {
                        frames.lock().unwrap().extend(batch);
                    }
                    SidecarMessage::FieldTrackComplete { total_frames, .. } => {
                        *completed.lock().unwrap() = Some(total_frames);
                    }
                    _ => {}
                },
                workers,
            )
            .expect("field tracking");
            let elapsed = t.elapsed();
            (
                frames.into_inner().unwrap(),
                completed.into_inner().unwrap(),
                elapsed,
            )
        };
        let workers = field_track_workers();
        // Warm the model cache so neither run pays the CoreML compile.
        let _ = load_model_cached(&model);
        let (sequential, seq_total, seq_t) = run(1);
        let (parallel, par_total, par_t) = run(workers);
        assert_eq!(seq_total, par_total, "processed frame count");
        assert_eq!(sequential.len(), parallel.len(), "emitted frame count");
        for (k, (a, b)) in sequential.iter().zip(&parallel).enumerate() {
            assert_eq!(a, b, "emitted frame {k} differs");
        }
        eprintln!(
            "{} frames identical; 1 worker {seq_t:?}, {workers} workers {par_t:?} ({:.1}×)",
            sequential.len(),
            seq_t.as_secs_f64() / par_t.as_secs_f64(),
        );
    }

    /// Line alignment and jitter of Auto map's poses before and after the
    /// zero-phase smoother, on a real clip. Alignment = share of the in-frame
    /// pitch template within 4 px of a detected line (biased by line-detection
    /// misses, so compare the two columns, not absolute values); jitter =
    /// frame-to-frame acceleration of on-screen field points, px.
    #[test]
    #[ignore = "needs DBP_PROBE_CLIP; run with --release --ignored --nocapture"]
    fn real_clip_smoothing_quality() {
        use super::super::chamfer::model_points;
        let Some((clip, ffmpeg)) = probe_inputs() else {
            return;
        };
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/models/pitch_keypoints.onnx");
        let model = PitchKeypointModel::new(load_model_cached(&model).expect("model"));
        let (decode_path, source_override) = super::super::super::video::resolve_decode_source(
            &ffmpeg,
            super::super::super::video::project_of_clips_folder(&clip),
            &clip,
        );
        let stream = FrameStream::open(
            &ffmpeg,
            &decode_path,
            3,
            super::super::super::video::DEFAULT_TARGET_MAX_DIM,
            source_override,
        )
        .expect("open clip");

        // Per processed frame: near-line bitmap, raw chosen pose.
        struct Seen {
            ts_ms: i64,
            near_line: Option<Vec<u64>>,
            raw: Option<Quad>,
        }
        let mut seen: Vec<Seen> = Vec::new();
        let mut smoothed: std::collections::HashMap<i64, Quad> = Default::default();
        let (mut w, mut h) = (0.0, 0.0);
        let mut tracker = ClipTracker::new();
        let mut smoother: ZeroPhaseSmoother<()> = match std::env::var("DBP_SMOOTH_RANGE_PX") {
            Ok(px) => ZeroPhaseSmoother::with_range_sigma(px.parse().expect("px")),
            Err(_) => ZeroPhaseSmoother::new(),
        };
        if let Ok(n) = std::env::var("DBP_SMOOTH_IRLS") {
            smoother.irls_iterations = n.parse().expect("iterations");
        }
        let never = AtomicBool::new(false);
        run_frame_ordered(
            stream.map(|f| f.map_err(|e| e.to_string())),
            field_track_workers(),
            &never,
            |frame| prepare_frame(frame, Some(&model), &CalibrationPolicy::default()),
            |p| {
                (w, h) = (p.width, p.height);
                let near_line = p.masks.as_ref().map(|m| {
                    let mut bits = vec![0u64; m.dt.len().div_ceil(64)];
                    for (i, d) in m.dt.iter().enumerate() {
                        if *d < 4.0 {
                            bits[i / 64] |= 1 << (i % 64);
                        }
                    }
                    bits
                });
                let masks = p.masks;
                let chosen = tracker.step(
                    p.ts_ms,
                    p.cold,
                    |lg| {
                        masks
                            .as_ref()
                            .and_then(|m| refine_seed_against_lines(m, lg))
                    },
                    p.width,
                    p.height,
                );
                // Only frames the tracker took from a fresh fit are scored.
                let raw = chosen
                    .as_ref()
                    .filter(|c| c.method.starts_with("tvcalib"))
                    .map(|c| c.points_pixel);
                seen.push(Seen {
                    ts_ms: p.ts_ms,
                    near_line,
                    raw,
                });
                for f in smoother.push(p.ts_ms, chosen, p.width, p.height, ()) {
                    smoothed.insert(f.ts_ms, f.result.points_pixel);
                }
            },
        )
        .expect("auto map");
        for f in smoother.flush() {
            smoothed.insert(f.ts_ms, f.result.points_pixel);
        }

        let (template, _) = model_points();
        let alignment = |q: &Quad, bits: &[u64]| -> Option<f64> {
            let hm = solve_homography(FIFA_CORNERS, *q).ok()?;
            let (mut inside, mut hit) = (0usize, 0usize);
            for pt in template {
                let Some(p) = apply_homography(&hm, *pt) else {
                    continue;
                };
                if p[0] < 0.0 || p[1] < 0.0 || p[0] >= w || p[1] >= h {
                    continue;
                }
                inside += 1;
                let i = (p[1] as usize) * (w as usize) + p[0] as usize;
                hit += ((bits[i / 64] >> (i % 64)) & 1) as usize;
            }
            (inside as f64 >= 0.12 * template.len() as f64).then(|| hit as f64 / inside as f64)
        };
        let grid = |q: &Quad| -> Option<Vec<[f64; 2]>> {
            let hm = solve_homography(FIFA_CORNERS, *q).ok()?;
            let mut v = Vec::new();
            for x in [20.0, 36.0, 52.5, 69.0, 85.0] {
                for y in [10.0, 22.0, 34.0, 46.0, 58.0] {
                    v.push(apply_homography(&hm, [x, y])?);
                }
            }
            Some(v)
        };
        let report = |label: &str, pose: &dyn Fn(&Seen) -> Option<Quad>| {
            let mut aligned: Vec<f64> = seen
                .iter()
                .filter(|s| s.raw.is_some())
                .filter_map(|s| alignment(&pose(s)?, s.near_line.as_deref()?))
                .collect();
            let mut jitter = Vec::new();
            for win in seen.windows(3) {
                let (Some(a), Some(b), Some(c)) = (
                    pose(&win[0]).and_then(|q| grid(&q)),
                    pose(&win[1]).and_then(|q| grid(&q)),
                    pose(&win[2]).and_then(|q| grid(&q)),
                ) else {
                    continue;
                };
                let acc: Vec<f64> = (0..a.len())
                    .filter(|&i| (0.0..w).contains(&b[i][0]) && (0.0..h).contains(&b[i][1]))
                    .map(|i| {
                        (a[i][0] - 2.0 * b[i][0] + c[i][0]).hypot(a[i][1] - 2.0 * b[i][1] + c[i][1])
                    })
                    .collect();
                if !acc.is_empty() {
                    jitter.push(acc.iter().sum::<f64>() / acc.len() as f64);
                }
            }
            aligned.sort_by(f64::total_cmp);
            jitter.sort_by(f64::total_cmp);
            let pct = |v: &[f64], q: f64| {
                v.get(((v.len().max(1) - 1) as f64 * q) as usize)
                    .copied()
                    .unwrap_or(f64::NAN)
            };
            eprintln!(
                "  {label:9} alignment mean {:.3} p10 {:.3} | jitter median {:.2} p90 {:.2} p99 {:.2} px",
                aligned.iter().sum::<f64>() / aligned.len().max(1) as f64,
                pct(&aligned, 0.1),
                pct(&jitter, 0.5),
                pct(&jitter, 0.9),
                pct(&jitter, 0.99),
            );
        };
        eprintln!("{} ({} frames)", clip.display(), seen.len());
        report("raw", &|s: &Seen| s.raw);
        report("smoothed", &|s: &Seen| {
            s.raw.and(smoothed.get(&s.ts_ms).copied())
        });
    }
}
