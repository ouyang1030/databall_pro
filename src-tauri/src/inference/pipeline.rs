//! Native tracking-job pipeline — port of the sidecar's `pipeline.py` +
//! `checkpoint.py`.
//!
//! Runs decode → detect → track → checkpoint-batch → interpolate → smooth,
//! emitting the exact [`SidecarMessage`] sequence the Python sidecar produced
//! (`BackendBenchmark`, `Progress`, `FrameBatch`+`Checkpoint`,
//! `SmoothedTrackBatch`, `JobComplete`, `Error`), so the existing consumer
//! (`commands::ai_tracking::consume_job_events`) works unchanged. The caller
//! provides the emit sink and a cancellation flag; this function is
//! synchronous and expected to run on a blocking thread.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use crate::sidecar::protocol::{
    SidecarMessage, SmoothedTrack, SmoothedTrackPoint, TrackedDetection as WireDetection,
    TrackedFrame,
};

use super::backend::load_model_cached;
use super::detector::{Calibration, FootballDetector};
use super::smoother::{apply_track_merges, gather_tracks, interpolate_tracks, smooth_tracks};
use super::stage_probe::{Stage, StageProbe};
use super::tracking::{tracklet, FootballTracker, TrackedDetection};
use super::video::{FrameStream, DEFAULT_TARGET_MAX_DIM};
use super::InferenceError;

/// ~1 progress event per second of 30 fps source.
const PROGRESS_EVERY_N_FRAMES: u64 = 30;
/// Publish a small first batch so the overlay becomes useful within a few
/// seconds even though one detector forward currently costs ~200 ms.
const FIRST_CHECKPOINT_BATCH_SIZE: usize = 16;
/// Keep later IPC/DB traffic bounded while updating the overlay regularly.
const STEADY_CHECKPOINT_BATCH_SIZE: usize = 60;
/// The "are we detecting anything reasonable?" gate over the first N frames.
const SANITY_CHECK_FRAMES: usize = 5;
const SANITY_MIN_MEAN_COUNT: f64 = 5.0;
const SANITY_MIN_MEAN_CONF: f64 = 0.4;

pub struct NativeTrackingRequest {
    pub job_id: String,
    pub video_path: PathBuf,
    /// The open project, whose `proxies/` folder holds the clip's proxy.
    pub project_dir: PathBuf,
    pub calibration: Calibration,
    pub frame_skip: u32,
    /// Highest track id this clip has ever been given, so a re-run mints new
    /// identities above it instead of reusing them. A telestration effect binds
    /// to a bare track id, so a reused id silently re-points it at a different
    /// player — see [`FootballTracker::continuing_from`].
    pub track_id_base: u32,
}

/// Run a full tracking job. Every outcome — success, recoverable failure,
/// fatal failure — is reported through `emit`; the return is just for logs.
/// A cancelled job flushes its final checkpoint batch and emits
/// `JobCancelled`. The command consumer releases the queue slot only after
/// that terminal acknowledgement, so a replacement job cannot overlap it.
pub fn run_tracking_job(
    request: &NativeTrackingRequest,
    detector_model: &Path,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    emit: &dyn Fn(SidecarMessage),
) {
    match run_inner(request, detector_model, ffmpeg, cancelled, emit) {
        Ok(()) => {}
        Err(JobFailure {
            message,
            recoverable,
        }) => {
            log::warn!(
                "native tracking job {} failed (recoverable={recoverable}): {message}",
                request.job_id
            );
            emit(SidecarMessage::Error {
                job_id: Some(request.job_id.clone()),
                message,
                recoverable,
            });
        }
    }
}

struct JobFailure {
    message: String,
    recoverable: bool,
}

impl JobFailure {
    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            recoverable: false,
        }
    }
    fn recoverable(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            recoverable: true,
        }
    }
}

fn run_inner(
    request: &NativeTrackingRequest,
    detector_model: &Path,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    emit: &dyn Fn(SidecarMessage),
) -> Result<(), JobFailure> {
    let profile = std::env::var_os(super::stage_probe::PROBE_ENV).is_some();
    let job_started = profile.then(Instant::now);
    let load_started = profile.then(Instant::now);
    // Model load is fatal — a missing / corrupted ONNX isn't retryable.
    let model = load_model_cached(detector_model).map_err(|e| match e {
        InferenceError::ModelNotFound(p) => JobFailure::fatal(format!(
            "AI tracking model not found at {}. Reinstall the app or set \
             DATABALLPRO_AI_DETECTOR_MODEL to override the path.",
            p.display()
        )),
        other => JobFailure::fatal(format!("failed to load AI tracking model: {other}")),
    })?;
    let model_load_elapsed = load_started.map(|started| started.elapsed());
    emit(SidecarMessage::BackendBenchmark {
        provider: model.info.provider.into(),
        fps: model.info.fps,
    });

    // Decode the ~1080p proxy when available (≈4× cheaper than 4K); the
    // override keeps detection boxes in source-pixel space.
    let (decode_path, source_override) =
        super::video::resolve_decode_source(ffmpeg, &request.project_dir, &request.video_path);
    let stream_open_started = profile.then(Instant::now);
    let stream = FrameStream::open(
        ffmpeg,
        &decode_path,
        request.frame_skip.max(1),
        DEFAULT_TARGET_MAX_DIM,
        source_override,
    )
    .map_err(|e| JobFailure::fatal(format!("could not open video: {e}")))?;
    let stream_open_elapsed = stream_open_started.map(|started| started.elapsed());

    let source_fps = stream.probe().fps;
    let total_frames_estimate = stream.total_frames_estimate();
    // Opt-in stage timing on the real path (`DBP_TRACK_PROBE`). Disabled it
    // costs a bool test per stage; enabled it is the only measurement of what a
    // tracked frame actually spends its time on for the model we ship today.
    let probe = Arc::new(StageProbe::with_enabled(profile));
    let detector =
        FootballDetector::new(model, request.calibration.clone()).with_probe(Arc::clone(&probe));
    // The tracker measures durations in the frames it actually sees, so it gets
    // the *processed* rate — source fps over the stride. Passing the source rate
    // made the lost-track buffer and the fallback frame period wrong by exactly
    // the stride, which is how a `DBP_FRAME_SKIP` comparison silently halved the
    // occlusion tolerance it was meant to hold constant.
    let stride = request.frame_skip.max(1) as f64;
    let processed_fps = if source_fps > 0.0 { source_fps } else { 30.0 } / stride;
    let mut tracker = FootballTracker::continuing_from(
        request.calibration.clone(),
        processed_fps,
        request.track_id_base,
    );
    let mut batcher = CheckpointBatcher::new_adaptive(
        request.job_id.clone(),
        FIRST_CHECKPOINT_BATCH_SIZE,
        STEADY_CHECKPOINT_BATCH_SIZE,
    );

    // Full-sequence history for the (acausal) post-pass smoother.
    let mut all_frames: Vec<(u64, i64, Vec<TrackedDetection>)> = Vec::new();
    let mut sanity_counts: Vec<usize> = Vec::new();
    let mut sanity_confs: Vec<f32> = Vec::new();
    let mut was_cancelled = false;

    let frame_loop_started = profile.then(Instant::now);
    let mut stream = stream;
    loop {
        if cancelled.load(Ordering::SeqCst) {
            log::info!("native tracking job {} cancelled", request.job_id);
            was_cancelled = true;
            break;
        }
        // Decode is timed around `next()` because that is where the frame is
        // actually read off ffmpeg's pipe; the loop's own wall clock starts
        // with it so the report's residual is honest.
        let frame_start = profile.then(Instant::now);
        let Some(frame) = probe.time(Stage::Decode, || stream.next()) else {
            break;
        };
        let frame = frame.map_err(|e| JobFailure::fatal(format!("video decode failed: {e}")))?;

        let detections = detector
            .detect(&frame.image, frame.scale, frame.ts_ms)
            .map_err(|e| JobFailure::fatal(format!("detector failed: {e}")))?;
        let tracked = probe.time(Stage::Track, || tracker.update(&detections, frame.ts_ms));

        if sanity_counts.len() < SANITY_CHECK_FRAMES {
            // Gauge health on *confident* detections only — the emit floor now
            // includes low-score boxes for ByteTrack, which would otherwise
            // drag mean_conf under the gate and false-fail a healthy clip.
            let confident: Vec<f32> = detections
                .iter()
                .map(|d| d.conf)
                .filter(|&c| c >= crate::inference::detector::CONFIDENT_DETECTION_THRESHOLD)
                .collect();
            sanity_counts.push(confident.len());
            sanity_confs.extend(confident);
            if sanity_counts.len() == SANITY_CHECK_FRAMES {
                let mean_count =
                    sanity_counts.iter().sum::<usize>() as f64 / sanity_counts.len() as f64;
                let mean_conf = if sanity_confs.is_empty() {
                    0.0
                } else {
                    sanity_confs.iter().map(|&c| c as f64).sum::<f64>() / sanity_confs.len() as f64
                };
                if mean_count < SANITY_MIN_MEAN_COUNT || mean_conf < SANITY_MIN_MEAN_CONF {
                    // Recoverable: the user can re-calibrate / pick a clearer
                    // clip and retry.
                    return Err(JobFailure::recoverable(format!(
                        "low-confidence sanity check failed: mean_count={mean_count:.1} \
                         mean_conf={mean_conf:.2}"
                    )));
                }
            }
        }

        probe.time(Stage::Persist, || {
            all_frames.push((frame.index, frame.ts_ms, tracked.clone()));
            for msg in batcher.add(frame.index, frame.ts_ms, &tracked) {
                emit(msg);
            }
        });
        if frame.index % PROGRESS_EVERY_N_FRAMES == 0 {
            emit(SidecarMessage::Progress {
                job_id: request.job_id.clone(),
                current_frame: frame.index,
                total_frames: total_frames_estimate,
            });
        }
        if let Some(started) = frame_start {
            probe.frame(started.elapsed());
        }
    }

    let frame_loop_elapsed = frame_loop_started.map(|started| started.elapsed());
    if probe.enabled() {
        let report = probe.snapshot();
        for line in report.lines() {
            log::info!("[track-probe {}] {line}", request.job_id);
        }
    }

    for msg in batcher.flush() {
        emit(msg);
    }
    if was_cancelled {
        if probe.enabled() {
            log::info!(
                "[track-probe {}] cancelled: model_load={:.2} ms, stream_open={:.2} ms, \
                 frame_loop={:.2} ms, total={:.2} ms",
                request.job_id,
                model_load_elapsed
                    .expect("profiled job has model timing")
                    .as_secs_f64()
                    * 1000.0,
                stream_open_elapsed
                    .expect("profiled job has stream timing")
                    .as_secs_f64()
                    * 1000.0,
                frame_loop_elapsed
                    .expect("profiled job has loop timing")
                    .as_secs_f64()
                    * 1000.0,
                job_started
                    .expect("profiled job has a start time")
                    .elapsed()
                    .as_secs_f64()
                    * 1000.0,
            );
        }
        emit(SidecarMessage::JobCancelled {
            job_id: request.job_id.clone(),
        });
        return Ok(());
    }

    // Post-job smoother. A failure here is recoverable-by-design: the ai-raw
    // rows are already persisted, so the user can hit Re-smooth without
    // re-running the whole job.
    let offline_started = profile.then(Instant::now);
    if !all_frames.is_empty() {
        let tracks = gather_tracks(&all_frames);
        if !tracks.is_empty() {
            // Rejoin the fragments one player was split into before anything
            // else looks at the tracks: interpolation bridges gaps *within* a
            // track, so merging first turns a join into an ordinary gap it can
            // fill.
            let merges = tracklet::associate(&tracker.finished_tracklets(), tracker.frame_period());
            let tracks = if merges.is_empty() {
                tracks
            } else {
                log::info!(
                    "native tracking job {}: tracklet association merged {} \
                     identities",
                    request.job_id,
                    merges.len()
                );
                apply_track_merges(tracks, &merges)
            };
            // Sorted so the batch — and the DB work and log lines it drives —
            // is reproducible; `merges` is a `HashMap` and iterates arbitrarily.
            let mut merges: Vec<(u32, u32)> = merges.into_iter().collect();
            merges.sort_unstable();
            // Same rate the tracker was built with: the bridging window is a
            // duration, so it needs the rate frames actually arrive at.
            let smoothed = smooth_tracks(interpolate_tracks(tracks, processed_fps));
            emit(smoothed_batch_message(&request.job_id, merges, smoothed));
        }
    }
    let offline_elapsed = offline_started.map(|started| started.elapsed());

    if probe.enabled() {
        log::info!(
            "[track-probe {}] job: model_load={:.2} ms, stream_open={:.2} ms, \
             frame_loop={:.2} ms, offline_merge_smooth={:.2} ms, total_to_complete={:.2} ms",
            request.job_id,
            model_load_elapsed
                .expect("profiled job has model timing")
                .as_secs_f64()
                * 1000.0,
            stream_open_elapsed
                .expect("profiled job has stream timing")
                .as_secs_f64()
                * 1000.0,
            frame_loop_elapsed
                .expect("profiled job has loop timing")
                .as_secs_f64()
                * 1000.0,
            offline_elapsed
                .expect("profiled job has offline timing")
                .as_secs_f64()
                * 1000.0,
            job_started
                .expect("profiled job has a start time")
                .elapsed()
                .as_secs_f64()
                * 1000.0,
        );
    }

    let total = batcher.last_frame_idx().map_or(0, |idx| idx + 1);
    emit(SidecarMessage::Progress {
        job_id: request.job_id.clone(),
        current_frame: total,
        total_frames: total,
    });
    emit(SidecarMessage::JobComplete {
        job_id: request.job_id.clone(),
        total_frames: total,
    });
    Ok(())
}

/// Streaming checkpoint batcher — port of `checkpoint.py`. Buffers frames and
/// emits a `FrameBatch` immediately followed by a `Checkpoint` every
/// `batch_size` frames, so the host commits rows + advances the checkpoint
/// marker atomically.
pub struct CheckpointBatcher {
    job_id: String,
    first_batch_size: usize,
    steady_batch_size: usize,
    batches_emitted: usize,
    buffer: Vec<TrackedFrame>,
    last_frame_idx: Option<u64>,
}

impl CheckpointBatcher {
    pub fn new(job_id: String, batch_size: usize) -> Self {
        Self::new_adaptive(job_id, batch_size, batch_size)
    }

    pub fn new_adaptive(job_id: String, first_batch_size: usize, steady_batch_size: usize) -> Self {
        Self {
            job_id,
            first_batch_size: first_batch_size.max(1),
            steady_batch_size: steady_batch_size.max(1),
            batches_emitted: 0,
            buffer: Vec::new(),
            last_frame_idx: None,
        }
    }

    fn target_batch_size(&self) -> usize {
        if self.batches_emitted == 0 {
            self.first_batch_size
        } else {
            self.steady_batch_size
        }
    }

    pub fn last_frame_idx(&self) -> Option<u64> {
        self.last_frame_idx
    }

    pub fn add(
        &mut self,
        frame_idx: u64,
        ts_ms: i64,
        detections: &[TrackedDetection],
    ) -> Vec<SidecarMessage> {
        self.buffer.push(TrackedFrame {
            frame_idx,
            ts_ms: ts_ms.max(0) as u64,
            // Wire rule (matches checkpoint.py + duckdb insert_ai_frames):
            // detections without a track id are dropped — no trajectory value,
            // and keeping them only on the live wire would desync overlays
            // from replayed DB data.
            detections: detections
                .iter()
                .filter(|d| d.track_id.is_some())
                .map(wire_detection)
                .collect(),
        });
        self.last_frame_idx = Some(frame_idx);
        if self.buffer.len() >= self.target_batch_size() {
            self.flush()
        } else {
            Vec::new()
        }
    }

    pub fn flush(&mut self) -> Vec<SidecarMessage> {
        if self.buffer.is_empty() {
            return Vec::new();
        }
        let frames = std::mem::take(&mut self.buffer);
        self.batches_emitted += 1;
        vec![
            SidecarMessage::FrameBatch {
                job_id: self.job_id.clone(),
                frames,
            },
            SidecarMessage::Checkpoint {
                job_id: self.job_id.clone(),
                last_frame: self.last_frame_idx.unwrap_or(0),
            },
        ]
    }
}

fn wire_detection(det: &TrackedDetection) -> WireDetection {
    WireDetection {
        track_id: det.track_id,
        cls: det.cls.as_str().into(),
        bbox: det.bbox_xywh,
        conf: det.conf,
        team: det.team,
    }
}

fn smoothed_batch_message(
    job_id: &str,
    merges: Vec<(u32, u32)>,
    tracks: std::collections::HashMap<u32, Vec<super::smoother::TrackPoint>>,
) -> SidecarMessage {
    SidecarMessage::SmoothedTrackBatch {
        job_id: job_id.into(),
        merges,
        tracks: tracks
            .into_iter()
            .map(|(track_id, points)| SmoothedTrack {
                track_id,
                points: points
                    .into_iter()
                    .map(|p| SmoothedTrackPoint {
                        frame_idx: p.frame_idx,
                        ts_ms: p.ts_ms.max(0) as u64,
                        cls: p.cls.as_str().into(),
                        bbox: p.bbox,
                        conf: p.conf,
                        team: p.team,
                    })
                    .collect(),
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::detector::DetectionClass;

    fn tracked(track_id: Option<u32>) -> TrackedDetection {
        TrackedDetection {
            cls: DetectionClass::Player,
            bbox_xywh: [1.0, 2.0, 3.0, 4.0],
            conf: 0.9,
            track_id,
            team: None,
        }
    }

    #[test]
    fn batcher_emits_frame_batch_then_checkpoint_when_full() {
        let mut b = CheckpointBatcher::new("job".into(), 2);
        assert!(b.add(0, 0, &[tracked(Some(1))]).is_empty());
        let msgs = b.add(1, 40, &[tracked(Some(1))]);
        assert_eq!(msgs.len(), 2);
        match (&msgs[0], &msgs[1]) {
            (
                SidecarMessage::FrameBatch { frames, .. },
                SidecarMessage::Checkpoint { last_frame, .. },
            ) => {
                assert_eq!(frames.len(), 2);
                assert_eq!(*last_frame, 1);
            }
            other => panic!("unexpected messages: {other:?}"),
        }
        // Buffer drained; empty flush emits nothing.
        assert!(b.flush().is_empty());
    }

    #[test]
    fn batcher_drops_untracked_detections_on_the_wire() {
        let mut b = CheckpointBatcher::new("job".into(), 1);
        let msgs = b.add(0, 0, &[tracked(Some(3)), tracked(None)]);
        match &msgs[0] {
            SidecarMessage::FrameBatch { frames, .. } => {
                assert_eq!(frames[0].detections.len(), 1);
                assert_eq!(frames[0].detections[0].track_id, Some(3));
            }
            other => panic!("unexpected: {other:?}"),
        }
    }

    #[test]
    fn adaptive_batcher_emits_a_small_first_batch_then_uses_steady_batches() {
        let mut b = CheckpointBatcher::new_adaptive("job".into(), 2, 4);
        assert!(b.add(0, 0, &[tracked(Some(1))]).is_empty());
        assert_eq!(b.add(1, 40, &[tracked(Some(1))]).len(), 2);

        for frame in 2..5 {
            assert!(b
                .add(frame, frame as i64 * 40, &[tracked(Some(1))])
                .is_empty());
        }
        let messages = b.add(5, 200, &[tracked(Some(1))]);
        match &messages[0] {
            SidecarMessage::FrameBatch { frames, .. } => assert_eq!(frames.len(), 4),
            other => panic!("unexpected: {other:?}"),
        }
    }
}
