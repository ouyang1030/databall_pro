//! Crossing audit on a REAL clip — the benefit-side evidence that track
//! statistics cannot show.
//!
//! Abstention rate and unique-id counts measure only the *cost* of declining a
//! match. A swapped identity leaves both tracks full-length, so it is invisible
//! there. This harness looks for the one signature a swap does leave in the
//! trajectories:
//!
//! **Two players who genuinely cross end up on opposite sides of each other.**
//! If their IDs were exchanged at the crossing, each track appears to approach
//! and bounce back to the side it came from. So for every close approach, the
//! sign of the separation along the approach axis is taken before and after: a
//! sign *flip* is a pass-through, a sign *hold* is a bounce — either a genuine
//! one (players who closed and backed off) or a swap.
//!
//! The measure is independent of the jersey cue that produced the tracking, so
//! it is not circular, and it is camera-invariant because it is a *relative*
//! quantity between the two tracks. It cannot separate a genuine bounce from a
//! swap on its own; what it gives is a per-event timestamp list to scrub to in
//! the app, and an A/B count that moves when swaps do.
//!
//! ```sh
//! DBP_TEST_CLIP=/path/to/clip.mp4 \
//!   cargo test --release --test crossing_audit -- --ignored --nocapture
//! ```

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use databallpro_lib::inference::detector::Calibration;
use databallpro_lib::inference::pipeline::{run_tracking_job, NativeTrackingRequest};
use databallpro_lib::models::calibration::{solve_homography, FIFA_FIELD_CORNERS};
use databallpro_lib::sidecar::protocol::SidecarMessage;

/// Separation, in mean box widths, below which two tracks count as having
/// closed on each other. 1.5 ≈ the boxes touching, allowing for the occluded
/// player's box being missing at the closest moment.
const APPROACH: f64 = 1.5;
/// Separation, in mean box widths, above which they count as clearly apart —
/// the state an event must come from and return to.
const CLEAR: f64 = 3.0;
/// Shared frames a pair needs before it is worth classifying at all.
const MIN_COMMON: usize = 6;
/// Separation below which an approach is *deep* — the boxes genuinely
/// interpenetrate rather than merely passing near each other.
///
/// This is what makes the audit discriminating. A shallow approach that holds
/// its side is an ordinary near-miss: two players closed to a box width and
/// backed off, and nothing is wrong. A *deep* approach that holds its side is
/// the swap signature — players who interpenetrate at half a box width have
/// almost certainly passed each other, so tracks that come out on the side they
/// went in on have exchanged their players.
const DEEP: f64 = 1.0;

struct Sample {
    ordinal: usize,
    ts_ms: u64,
    cx: f64,
    cy: f64,
    width: f64,
}

/// One close approach between two tracks.
struct Event {
    a: u32,
    b: u32,
    ts_ms: u64,
    min_sep: f64,
    /// `true` when the tracks ended on opposite sides of where they started —
    /// a pass-through.
    flipped: bool,
}

/// Minimal stderr logger — the same one `native_tracking` installs — so one run
/// yields both this audit and the tracker's own `DBP_TRACK_DEBUG` tallies, and
/// an A/B does not need two harnesses to agree on what they ran.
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

fn detector_model() -> Option<PathBuf> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/models/best_stg2.onnx");
    path.exists().then_some(path)
}

#[test]
#[ignore = "requires bundled ONNX weights + DBP_TEST_CLIP video"]
fn crossings_on_a_real_clip() {
    if log::set_logger(&LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Debug);
    }
    let Some(model) = detector_model() else {
        eprintln!("skipping: detector weights not present");
        return;
    };
    let Ok(clip) = std::env::var("DBP_TEST_CLIP") else {
        eprintln!("skipping: set DBP_TEST_CLIP to a local video file");
        return;
    };

    let quad = [
        [50.0, 40.0],
        [1870.0, 40.0],
        [1900.0, 1050.0],
        [20.0, 1050.0],
    ];
    let request = NativeTrackingRequest {
        track_id_base: 0,
        job_id: "crossing-audit".into(),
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
        // Honour `DBP_FRAME_SKIP`, as `native_tracking` does, so the audit can
        // be taken at the stride the app ships without editing the harness.
        frame_skip: std::env::var("DBP_FRAME_SKIP")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(3),
    };

    let messages = Mutex::new(Vec::<SidecarMessage>::new());
    let cancelled = AtomicBool::new(false);
    run_tracking_job(
        &request,
        &model,
        &PathBuf::from("ffmpeg"),
        &cancelled,
        &|msg| {
            messages.lock().unwrap().push(msg);
        },
    );

    // ── Trajectories, in arrival order (the processed-frame sequence). ──
    let mut tracks: BTreeMap<u32, Vec<Sample>> = BTreeMap::new();
    let mut ordinal = 0usize;
    // `DBP_AUDIT_DUMP=<file.csv>` writes every tracked person box, so an event
    // this audit flags can be drawn over the frames and looked at instead of
    // argued about.
    let mut dump = std::env::var_os("DBP_AUDIT_DUMP").map(|_| String::from("id,ts_ms,x,y,w,h\n"));
    for msg in messages.into_inner().unwrap() {
        let SidecarMessage::FrameBatch { frames, .. } = msg else {
            continue;
        };
        for frame in frames {
            for det in &frame.detections {
                let (Some(id), true) = (det.track_id, det.cls != "ball") else {
                    continue;
                };
                let [x, y, w, h] = det.bbox;
                if let Some(rows) = dump.as_mut() {
                    rows.push_str(&format!(
                        "{id},{},{x:.1},{y:.1},{w:.1},{h:.1}\n",
                        frame.ts_ms
                    ));
                }
                tracks.entry(id).or_default().push(Sample {
                    ordinal,
                    ts_ms: frame.ts_ms,
                    cx: x + w / 2.0,
                    cy: y + h / 2.0,
                    width: w,
                });
            }
            ordinal += 1;
        }
    }
    assert!(ordinal > 10, "too few frames: {ordinal}");
    if let (Some(rows), Some(path)) = (dump, std::env::var_os("DBP_AUDIT_DUMP")) {
        std::fs::write(&path, rows).expect("write the audit dump");
    }

    report_track_gaps(&tracks, ordinal);

    let ids: Vec<u32> = tracks.keys().copied().collect();
    let mut events = Vec::new();
    let (mut identity_lost, mut inconclusive, mut approached) = (0usize, 0usize, 0usize);
    let mut min_seps = Vec::new();
    for (i, &a) in ids.iter().enumerate() {
        for &b in &ids[i + 1..] {
            let (outcome, min_sep) = audit_pair(&tracks[&a], &tracks[&b], a, b);
            if let Some(s) = min_sep {
                min_seps.push(s);
            }
            match outcome {
                PairOutcome::Event(e) => {
                    approached += 1;
                    events.push(e);
                }
                PairOutcome::LostIdentity => {
                    approached += 1;
                    identity_lost += 1;
                }
                PairOutcome::Inconclusive => {
                    approached += 1;
                    inconclusive += 1;
                }
                PairOutcome::NoApproach => {}
            }
        }
    }

    events.sort_by_key(|e| e.ts_ms);
    let flipped = events.iter().filter(|e| e.flipped).count();
    let held = events.len() - flipped;

    eprintln!("\n── crossing audit ──");
    eprintln!("{ordinal} processed frames, {} tracks", ids.len());
    // Where the pairs actually sit, so the APPROACH threshold can be judged
    // against the data instead of guessed at.
    for bucket in [1.0, 1.5, 2.0, 3.0, 5.0] {
        let n = min_seps.iter().filter(|&&s| s < bucket).count();
        eprintln!("  pairs closing within {bucket:>4.1} box widths: {n}");
    }
    eprintln!("{approached} close approaches (< {APPROACH} box widths)");
    eprintln!("  {flipped} passed through (separation sign flipped)");
    eprintln!("  {held} held their side (genuine bounce, or a swap)");
    eprintln!("  {identity_lost} lost an identity across the approach");
    eprintln!("  {inconclusive} inconclusive (never re-separated on a shared frame)");

    // The headline: deep *and* held. See `DEEP` — this is the bucket a swap
    // lands in, and the one an ordinary near-miss does not.
    let deep_held: Vec<&Event> = events
        .iter()
        .filter(|e| !e.flipped && e.min_sep < DEEP)
        .collect();
    eprintln!(
        "\n>>> {} deep-and-held (< {DEEP} box widths) — suspected swaps <<<",
        deep_held.len()
    );
    for e in &deep_held {
        let secs = e.ts_ms as f64 / 1000.0;
        eprintln!(
            "  t={secs:6.2}s  tracks {:>3} / {:<3}  closest {:.2} box widths",
            e.a, e.b, e.min_sep
        );
    }
    eprintln!("\nall classified approaches:");
    for e in &events {
        let secs = e.ts_ms as f64 / 1000.0;
        let verdict = if e.flipped { "passed" } else { "HELD  " };
        eprintln!(
            "  t={secs:6.2}s  {verdict}  tracks {:>3} / {:<3}  closest {:.2}",
            e.a, e.b, e.min_sep
        );
    }
    eprintln!();

    // The audit is evidence, not a gate; only its own sanity is asserted.
    assert!(
        !min_seps.is_empty(),
        "no pair shared enough frames to compare — the harness is not producing tracks"
    );
}

/// How much of each track's own lifetime it is actually present for, and how
/// long the holes are. A track that exists from frame 10 to frame 90 but only
/// carries 60 detections has 20 frames an overlay cannot draw it on — the
/// "dropped frames" an analyst sees as a flickering box or a vanishing effect.
///
/// Gap length matters more than gap count: the smoother bridges gaps up to
/// `MAX_INTERPOLATION_GAP` and the overlay holds position for
/// `TRACK_FOLLOW_GRACE_MS`, so short holes are already invisible. It is the
/// tail beyond those limits that reaches the screen.
fn report_track_gaps(tracks: &BTreeMap<u32, Vec<Sample>>, total_frames: usize) {
    let mut gap_hist: BTreeMap<usize, usize> = BTreeMap::new();
    let (mut span_total, mut present_total) = (0usize, 0usize);
    let mut per_frame_counts = vec![0usize; total_frames];

    for samples in tracks.values() {
        if samples.is_empty() {
            continue;
        }
        for s in samples {
            per_frame_counts[s.ordinal] += 1;
        }
        let first = samples.first().expect("non-empty").ordinal;
        let last = samples.last().expect("non-empty").ordinal;
        span_total += last - first + 1;
        present_total += samples.len();
        for pair in samples.windows(2) {
            let gap = pair[1].ordinal - pair[0].ordinal;
            if gap > 1 {
                *gap_hist.entry(gap - 1).or_default() += 1;
            }
        }
    }

    let missing = span_total.saturating_sub(present_total);
    let pct = if span_total == 0 {
        0.0
    } else {
        missing as f64 / span_total as f64 * 100.0
    };
    let mean_per_frame = per_frame_counts.iter().sum::<usize>() as f64 / total_frames.max(1) as f64;
    let min_per_frame = per_frame_counts.iter().min().copied().unwrap_or(0);
    let max_per_frame = per_frame_counts.iter().max().copied().unwrap_or(0);

    eprintln!("\n── dropped-frame audit ──");
    eprintln!(
        "tracks present on {present_total} of {span_total} in-lifetime frames \
         — {missing} missing ({pct:.1}%)"
    );
    eprintln!(
        "tracked players per frame: mean {mean_per_frame:.1}, min {min_per_frame}, \
         max {max_per_frame} (22 outfield + 2 keepers is a full pitch)"
    );
    eprintln!("gap length histogram (processed frames):");
    for (len, count) in &gap_hist {
        let note = if *len <= 6 {
            "smoother bridges"
        } else {
            "REACHES THE SCREEN"
        };
        eprintln!("  {len:>3} frame gap × {count:<4} — {note}");
    }
}

enum PairOutcome {
    Event(Event),
    /// The pair closed, and then one of the two IDs was never seen again.
    LostIdentity,
    /// They closed, but never returned to clear separation on a shared frame —
    /// nothing to compare a "before" against an "after".
    Inconclusive,
    NoApproach,
}

/// Find the closest approach between two tracks and classify what happened.
///
/// Returns the pair's minimum separation alongside the outcome so the caller
/// can histogram it and see whether [`APPROACH`] is set anywhere sensible.
fn audit_pair(a: &[Sample], b: &[Sample], id_a: u32, id_b: u32) -> (PairOutcome, Option<f64>) {
    // Frames where both are present, in order.
    let b_by_ordinal: BTreeMap<usize, &Sample> = b.iter().map(|s| (s.ordinal, s)).collect();
    let common: Vec<(&Sample, &Sample)> = a
        .iter()
        .filter_map(|sa| b_by_ordinal.get(&sa.ordinal).map(|sb| (sa, *sb)))
        .collect();
    if common.len() < MIN_COMMON {
        return (PairOutcome::NoApproach, None);
    }

    let sep: Vec<f64> = common
        .iter()
        .map(|&(sa, sb)| normalized_sep(sa, sb))
        .collect();
    let (k, &min_sep) = sep
        .iter()
        .enumerate()
        .min_by(|x, y| x.1.total_cmp(y.1))
        .expect("common is non-empty");
    if min_sep >= APPROACH {
        return (PairOutcome::NoApproach, Some(min_sep));
    }

    // An identity that ends at the approach never gets to have a side.
    let closest_ordinal = common[k].0.ordinal;
    let a_after = a.iter().any(|s| s.ordinal > closest_ordinal);
    let b_after = b.iter().any(|s| s.ordinal > closest_ordinal);
    if !a_after || !b_after {
        return (PairOutcome::LostIdentity, Some(min_sep));
    }

    // Nearest clearly-separated shared frame on each side. Scanning for it,
    // rather than stepping a fixed number of frames, is what makes this work
    // through the occlusion — during the crossing the hidden player has no
    // detection at all, so the frames around `k` are sparse and irregular.
    let Some(before) = (0..k).rev().find(|&i| sep[i] > CLEAR) else {
        return (PairOutcome::Inconclusive, Some(min_sep));
    };
    let Some(after) = (k + 1..common.len()).find(|&i| sep[i] > CLEAR) else {
        return (PairOutcome::Inconclusive, Some(min_sep));
    };

    // The approach axis, from the before frame; the separation along it is
    // positive there by construction.
    let (bax, bay) = offset(common[before]);
    let norm = (bax * bax + bay * bay).sqrt();
    if norm <= f64::EPSILON {
        return (PairOutcome::Inconclusive, Some(min_sep));
    }
    let (ax, ay) = (bax / norm, bay / norm);
    let (aax, aay) = offset(common[after]);

    (
        PairOutcome::Event(Event {
            a: id_a,
            b: id_b,
            ts_ms: common[k].0.ts_ms,
            min_sep,
            flipped: aax * ax + aay * ay < 0.0,
        }),
        Some(min_sep),
    )
}

fn offset((sa, sb): (&Sample, &Sample)) -> (f64, f64) {
    (sa.cx - sb.cx, sa.cy - sb.cy)
}

/// Centre distance in mean box widths, so a far-side crossing counts the same
/// as a near-side one.
fn normalized_sep(sa: &Sample, sb: &Sample) -> f64 {
    let scale = ((sa.width + sb.width) / 2.0).max(1.0);
    ((sa.cx - sb.cx).powi(2) + (sa.cy - sb.cy).powi(2)).sqrt() / scale
}
