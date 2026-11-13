//! End-to-end smoke test for the native tracking pipeline on a REAL clip.
//!
//! Ignored by default (needs the bundled weights + a local video). Run:
//!
//! ```sh
//! DBP_TEST_CLIP=/path/to/clip.mp4 \
//!   cargo test --release --test native_tracking -- --ignored --nocapture
//! ```
//!
//! Verifies the full decode → detect → track → batch → smooth → complete
//! message sequence — the same stream `consume_job_events` sees in the app.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use databallpro_lib::inference::detector::Calibration;
use databallpro_lib::inference::pipeline::{run_tracking_job, NativeTrackingRequest};
use databallpro_lib::models::calibration::{solve_homography, FIFA_FIELD_CORNERS};
use databallpro_lib::sidecar::protocol::SidecarMessage;

/// Minimal stderr logger, so the tracker's `DBP_TRACK_DEBUG` lines — abstention
/// rate and jersey-arbitration counts, both emitted through `log::debug!` — are
/// actually visible while tuning on a real clip. Without a logger installed the
/// `log` facade drops them and the run reports nothing.
struct StderrLogger;

impl log::Log for StderrLogger {
    fn enabled(&self, _metadata: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        eprintln!("[{}] {}", record.level(), record.args());
    }
    fn flush(&self) {}
}

static LOGGER: StderrLogger = StderrLogger;

fn init_logger() {
    if log::set_logger(&LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Debug);
    }
}

fn detector_model() -> Option<PathBuf> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/models/best_stg2.onnx");
    path.exists().then_some(path)
}

#[test]
#[ignore = "requires bundled ONNX weights + DBP_TEST_CLIP video"]
fn full_pipeline_runs_on_a_real_clip() {
    init_logger();
    let Some(model) = detector_model() else {
        eprintln!("skipping: detector weights not present");
        return;
    };
    let Ok(clip) = std::env::var("DBP_TEST_CLIP") else {
        eprintln!("skipping: set DBP_TEST_CLIP to a local video file");
        return;
    };

    // Rough full-frame calibration (pitch ≈ whole 1920×1080 frame). Only the
    // ROI/scale-prior filters consume it, and both are permissive by design.
    let quad = [
        [50.0, 40.0],
        [1870.0, 40.0],
        [1900.0, 1050.0],
        [20.0, 1050.0],
    ];
    let request = NativeTrackingRequest {
        track_id_base: 0,
        job_id: "smoke-test".into(),
        video_path: PathBuf::from(&clip),
        // A probe clip sits in `<project>/clips/`; its proxy, if any, is in
        // that project's `proxies/`.
        project_dir: std::path::Path::new(&clip)
            .parent()
            .and_then(std::path::Path::parent)
            .map(std::path::Path::to_path_buf)
            .unwrap_or_default(),
        calibration: Calibration {
            points_pixel: quad,
            homography: solve_homography(quad, FIFA_FIELD_CORNERS).unwrap(),
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![],
        },
        // Honour `DBP_FRAME_SKIP` so a stage profile can be taken at either
        // stride without editing the harness; 3 stays the default this smoke
        // test has always used.
        frame_skip: std::env::var("DBP_FRAME_SKIP")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(3),
    };

    let messages = Mutex::new(Vec::<SidecarMessage>::new());
    let cancelled = AtomicBool::new(false);
    let started = std::time::Instant::now();
    run_tracking_job(
        &request,
        &model,
        &PathBuf::from("ffmpeg"),
        &cancelled,
        &|msg| {
            messages.lock().unwrap().push(msg);
        },
    );
    let elapsed = started.elapsed().as_secs_f64();

    let messages = messages.into_inner().unwrap();
    let mut frames_seen = 0usize;
    let mut detections_seen = 0usize;
    let mut track_ids = std::collections::HashSet::new();
    let mut got_benchmark = false;
    let mut got_complete = false;
    let mut smoothed_tracks = 0usize;
    let mut merged_identities = 0usize;
    for msg in &messages {
        match msg {
            SidecarMessage::BackendBenchmark { provider, fps } => {
                got_benchmark = true;
                eprintln!("backend: {provider} @ {fps:.1} fps (zero-input benchmark)");
            }
            SidecarMessage::FrameBatch { frames, .. } => {
                frames_seen += frames.len();
                for f in frames {
                    detections_seen += f.detections.len();
                    for d in &f.detections {
                        if let Some(id) = d.track_id {
                            track_ids.insert(id);
                        }
                    }
                }
            }
            SidecarMessage::SmoothedTrackBatch { merges, tracks, .. } => {
                smoothed_tracks = tracks.len();
                merged_identities = merges.len();
            }
            SidecarMessage::JobComplete { total_frames, .. } => {
                got_complete = true;
                eprintln!("complete: {total_frames} frames");
            }
            SidecarMessage::Error {
                message,
                recoverable,
                ..
            } => {
                panic!("pipeline error (recoverable={recoverable}): {message}");
            }
            _ => {}
        }
    }

    eprintln!(
        "processed {frames_seen} frames in {elapsed:.1}s ({:.1} fps), \
         {detections_seen} tracked detections, {} unique track ids, \
         {smoothed_tracks} smoothed tracks after {merged_identities} merges",
        frames_seen as f64 / elapsed,
        track_ids.len(),
    );
    assert!(got_benchmark, "BackendBenchmark missing");
    assert!(got_complete, "JobComplete missing");
    assert!(frames_seen > 10, "too few frames: {frames_seen}");
    assert!(
        detections_seen > frames_seen,
        "tracked detections ({detections_seen}) should exceed frame count"
    );
    assert!(
        track_ids.len() >= 5 && track_ids.len() < 500,
        "implausible track id count: {}",
        track_ids.len()
    );
    // Offline tracklet association runs between the live stream and the
    // smoother, so the two counts are no longer equal — and that gap is the
    // point of the pass, not a defect. Every identity reported live must still
    // be accounted for: either it was smoothed under its own id, or it was
    // merged into an earlier one.
    assert_eq!(
        smoothed_tracks + merged_identities,
        track_ids.len(),
        "identities went missing between the live stream and the smoother: \
         {track_ids:?} reported, {smoothed_tracks} smoothed, \
         {merged_identities} merged",
        track_ids = track_ids.len(),
    );
}
