//! Opt-in accuracy benchmark for Auto map against hand-placed ground truth.
//!
//! Ground truth is the projects' own **manual keyframes**: every sparse
//! calibration row without a confidence is a pose a person placed (or checked)
//! point by point in the picker. For each clip that has some, the benchmark
//! runs Auto map in-process exactly as the app does (parallel preparation,
//! temporal repair, zero-phase smoothing), reads the pose at each keyframe's
//! time, and measures how far it puts the pitch from where the person did.
//! Twice: as the tracker smooths it, and as the app saves and reads it back
//! (the save path's re-smoothing, then `track_corners_at`) — the second is
//! what the overlay shows.
//!
//! * **Cleaning.** Points more than 15 px (at 1080p) from the homography fitted
//!   through all of a keyframe's points are dropped — typically auto-seeded
//!   handles nobody moved — and the pose is refitted from the rest. Keyframes
//!   left with fewer than 6 points are skipped. The median residual of the
//!   kept points is reported as the ground truth's own noise.
//! * **Error.** A 5 m × 4 m grid over the pitch, restricted to points the
//!   ground truth puts on screen; per keyframe the median and p90 of the
//!   distance between the two projections, in px normalised to 1080p.
//! * **Timing.** The smoothed pose is interpolated between the two processed
//!   frames that bracket the keyframe's time (the keyframe sits on the
//!   playhead, Auto map on every `AUTO_MAP_FRAME_STEP`-th frame); the saved
//!   pose is whatever `track_corners_at` answers there, including its reach
//!   across short gaps.
//!
//! Footage and annotations stay in the projects (broadcast licences); nothing
//! here is committed but the harness. Annotate by clearing the picker's points
//! first, then placing 6–12 by hand, so no unchecked auto point sneaks in —
//! and only on **painted** features (line intersections, where the circle
//! meets the halfway line, box corners, arc ends). Reference points with no
//! paint under them (circle bounding-box corners, circle tangents on the
//! touchlines) can only be guessed, and one such keyframe was measurably
//! worse than the pose it was meant to grade.
//!
//! Each clip is run under several [`CalibrationPolicy`] variants side by side
//! (`before` = no low-tier rescue, `no-circle` = the ladder as v0.4.5 shipped
//! it, `shipped` = today's defaults — that plus the centre-circle initialiser,
//! `players-out` = defaults with the opt-in line mask without players,
//! `players-out-alone` = that mask without the rung); `DBP_BENCH_VARIANTS`
//! picks a subset, `DBP_BENCH_COVERAGE` / `DBP_BENCH_SEED` override the rescue
//! thresholds and `DBP_BENCH_RESCUE_DIR` dumps every rescued pose for visual
//! review.
//!
//! ```bash
//! cd src-tauri
//! DBP_CALIB_BENCH=/path/projectA:/path/projectB DBP_FFMPEG=/opt/homebrew/bin/ffmpeg \
//!   cargo test --release --lib calibration_benchmark -- --ignored --nocapture
//! ```
//!
//! `DBP_CALIB_BENCH_OUT=<file.json>` also writes every per-keyframe result.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use rusqlite::{Connection, OpenFlags};

use super::super::backend::load_model_cached;
use super::super::geometry::Quad;
use super::super::pitch_keypoints::PitchKeypointModel;
use super::super::video::{resolve_decode_source, FrameStream, DEFAULT_TARGET_MAX_DIM};
use super::chamfer::{refine_seed_against_lines, reverse_coverage, FIFA_CORNERS};
use super::track::{
    field_track_workers, prepare_frame, run_frame_ordered, ClipTracker, ZeroPhaseSmoother,
    AUTO_MAP_FRAME_STEP,
};
use super::CalibrationPolicy;
use crate::commands::field_calibration::track_corners_at;
use crate::inference::smoother::smooth_corner_track;
use crate::models::calibration::{
    apply_homography, solve_homography, solve_homography_n, CalibrationCorrespondence,
};

/// Ground-truth points further than this (px at 1080p) from the fit through
/// all of a keyframe's points are treated as unchecked and dropped.
const GT_OUTLIER_PX: f64 = 15.0;
const GT_MIN_POINTS: usize = 6;
/// A keyframe counts as "good" at or below this median error (px at 1080p).
const GOOD_PX: f64 = 10.0;

struct Keyframe {
    video_id: String,
    time_ms: i64,
    points: Vec<CalibrationCorrespondence>,
}

/// One processed Auto map frame, in source pixels.
struct Processed {
    ts_ms: i64,
    raw: Option<(Quad, String)>,
    smoothed: Option<Quad>,
    /// [`reverse_coverage`] of the raw pose, for threshold tuning.
    coverage: Option<f64>,
}

struct Clip {
    frames: Vec<Processed>,
    /// The track as the app persists it (the smoothed poses, re-smoothed by
    /// `smooth_corner_track` on save), time-ordered — read back through
    /// `track_corners_at`, exactly as the overlay reads the saved rows.
    persisted: Vec<(i64, Quad)>,
    source_w: f64,
    source_h: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
struct Outcome {
    variant: String,
    project: String,
    video_id: String,
    time_ms: i64,
    gt_points: usize,
    gt_noise_px: f64,
    method: Option<String>,
    raw_median_px: Option<f64>,
    raw_p90_px: Option<f64>,
    smoothed_median_px: Option<f64>,
    smoothed_p90_px: Option<f64>,
    /// What the user gets: the persisted track read back at the keyframe.
    persisted_median_px: Option<f64>,
    persisted_p90_px: Option<f64>,
    /// Reverse coverage of the nearest processed frame's raw pose.
    coverage: Option<f64>,
    /// For overlays: the ground-truth field → pixel homography and the
    /// smoothed pose at the keyframe time (source px).
    gt_field_to_pixel: [f64; 9],
    smoothed_quad: Option<Quad>,
}

fn load_keyframes(project: &Path) -> Vec<Keyframe> {
    let db = project.join("project.sqlite");
    let conn = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap_or_else(|e| panic!("open {}: {e}", db.display()));
    let mut stmt = conn
        .prepare(
            "SELECT video_id, time_ms, correspondences_json FROM video_calibrations
             WHERE (source IS NULL OR source != 'auto_track')
               AND confidence IS NULL AND correspondences_json IS NOT NULL
             ORDER BY video_id, time_ms",
        )
        .unwrap();
    stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
        ))
    })
    .unwrap()
    .filter_map(|row| {
        let (video_id, time_ms, json) = row.ok()?;
        let points: Vec<CalibrationCorrespondence> = serde_json::from_str(&json).ok()?;
        Some(Keyframe {
            video_id,
            time_ms,
            points,
        })
    })
    .collect()
}

/// Run Auto map over a clip the way the app does, keeping both the tracker's
/// raw choice and the smoothed pose for every processed frame.
fn run_auto_map(
    clip: &Path,
    ffmpeg: &Path,
    model: &PitchKeypointModel,
    policy: &CalibrationPolicy,
) -> Clip {
    let (decode, source_override) = resolve_decode_source(
        ffmpeg,
        super::super::video::project_of_clips_folder(clip),
        clip,
    );
    let stream = FrameStream::open(
        ffmpeg,
        &decode,
        AUTO_MAP_FRAME_STEP,
        DEFAULT_TARGET_MAX_DIM,
        source_override,
    )
    .unwrap_or_else(|e| panic!("open {}: {e}", clip.display()));
    let mut tracker = ClipTracker::new();
    let mut smoother: ZeroPhaseSmoother<usize> = ZeroPhaseSmoother::new();
    let mut frames: Vec<Processed> = Vec::new();
    let (mut source_w, mut source_h, mut scale) = (0.0, 0.0, 1.0);
    let never = AtomicBool::new(false);
    let to_source = |q: Quad, scale: f64| q.map(|p| [p[0] * scale, p[1] * scale]);
    run_frame_ordered(
        stream.map(|f| f.map_err(|e| e.to_string())),
        field_track_workers(),
        &never,
        |frame| prepare_frame(frame, Some(model), policy),
        |p| {
            (source_w, source_h, scale) = (p.width * p.scale, p.height * p.scale, p.scale);
            let masks = p.masks;
            let chosen = tracker.step(
                p.ts_ms,
                p.cold,
                |last| {
                    masks
                        .as_ref()
                        .and_then(|m| refine_seed_against_lines(m, last))
                },
                p.width,
                p.height,
            );
            frames.push(Processed {
                ts_ms: p.ts_ms,
                raw: chosen
                    .as_ref()
                    .map(|c| (to_source(c.points_pixel, p.scale), c.method.clone())),
                smoothed: None,
                coverage: chosen
                    .as_ref()
                    .zip(masks.as_ref())
                    .map(|(c, m)| reverse_coverage(m, &c.points_pixel)),
            });
            let index = frames.len() - 1;
            for f in smoother.push(p.ts_ms, chosen, p.width, p.height, index) {
                frames[f.meta].smoothed = Some(to_source(f.result.points_pixel, p.scale));
            }
        },
    )
    .unwrap_or_else(|e| panic!("auto map on {}: {e}", clip.display()));
    for f in smoother.flush() {
        frames[f.meta].smoothed = Some(to_source(f.result.points_pixel, scale));
    }
    // The save path: every smoothed pose becomes a row, then the whole track
    // is re-smoothed (`smooth_persisted_track`).
    let (times, mut corners): (Vec<i64>, Vec<Quad>) = frames
        .iter()
        .filter_map(|f| Some((f.ts_ms, f.smoothed?)))
        .unzip();
    smooth_corner_track(&times, &mut corners);
    Clip {
        frames,
        persisted: times.into_iter().zip(corners).collect(),
        source_w,
        source_h,
    }
}

fn field_to_pixel(quad: &Quad) -> Option<[f64; 9]> {
    solve_homography(FIFA_CORNERS, *quad).ok()
}

/// The pose at `t`: linear between the two processed frames that bracket it
/// when both have one; otherwise whichever of the two has one (at most one
/// stride away). `None` when neither does — Auto map left `t` uncalibrated.
fn pose_at(
    frames: &[Processed],
    t: i64,
    pick: impl Fn(&Processed) -> Option<Quad>,
) -> Option<Quad> {
    let after = frames.iter().position(|f| f.ts_ms >= t)?;
    let next = &frames[after];
    if next.ts_ms == t || after == 0 {
        return pick(next);
    }
    let prev = &frames[after - 1];
    match (pick(prev), pick(next)) {
        (Some(a), Some(b)) => {
            let w = (t - prev.ts_ms) as f64 / (next.ts_ms - prev.ts_ms).max(1) as f64;
            let mut q = a;
            for (c, (pa, pb)) in q.iter_mut().zip(a.iter().zip(b.iter())) {
                c[0] = pa[0] + (pb[0] - pa[0]) * w;
                c[1] = pa[1] + (pb[1] - pa[1]) * w;
            }
            Some(q)
        }
        (a, b) => a.or(b),
    }
}

/// Fit field → pixel through the keyframe's points, drop the outliers, refit.
/// Returns the pose, the kept count and the kept points' median residual (px
/// at 1080p).
fn clean_ground_truth(
    points: &[CalibrationCorrespondence],
    to_1080: f64,
) -> Option<([f64; 9], usize, f64)> {
    let fit = |pts: &[&CalibrationCorrespondence]| -> Option<[f64; 9]> {
        let pairs: Vec<([f64; 2], [f64; 2])> =
            pts.iter().map(|c| (c.field_xy, c.pixel_xy)).collect();
        solve_homography_n(&pairs).ok()
    };
    let residual = |h: &[f64; 9], c: &CalibrationCorrespondence| -> f64 {
        let p = apply_homography(h, c.field_xy);
        (p[0] - c.pixel_xy[0]).hypot(p[1] - c.pixel_xy[1]) * to_1080
    };
    let all: Vec<&CalibrationCorrespondence> = points.iter().collect();
    if all.len() < 4 {
        return None;
    }
    let first = fit(&all)?;
    let kept: Vec<&CalibrationCorrespondence> = all
        .into_iter()
        .filter(|c| residual(&first, c) <= GT_OUTLIER_PX)
        .collect();
    if kept.len() < GT_MIN_POINTS {
        return None;
    }
    let pose = fit(&kept)?;
    let mut res: Vec<f64> = kept.iter().map(|c| residual(&pose, c)).collect();
    res.sort_by(f64::total_cmp);
    Some((pose, kept.len(), res[res.len() / 2]))
}

/// Median and p90 distance (px at 1080p) between the two poses over the grid
/// points the ground truth puts on screen.
fn pose_error(gt: &[f64; 9], candidate: &[f64; 9], w: f64, h: f64) -> Option<(f64, f64)> {
    let to_1080 = 1080.0 / h;
    let mut d: Vec<f64> = Vec::new();
    let mut x = 0.0;
    while x <= 105.0 {
        let mut y = 0.0;
        while y <= 68.0 {
            let g = apply_homography(gt, [x, y]);
            if g[0] >= 0.0 && g[0] < w && g[1] >= 0.0 && g[1] < h {
                let c = apply_homography(candidate, [x, y]);
                let e = (c[0] - g[0]).hypot(c[1] - g[1]) * to_1080;
                d.push(if e.is_finite() { e } else { f64::INFINITY });
            }
            y += 4.0;
        }
        x += 5.0;
    }
    if d.is_empty() {
        return None;
    }
    d.sort_by(f64::total_cmp);
    Some((d[d.len() / 2], d[(d.len() - 1) * 9 / 10]))
}

fn summarise(label: &str, outcomes: &[&Outcome], error: fn(&Outcome) -> Option<f64>) {
    let n = outcomes.len();
    let mut med: Vec<f64> = outcomes.iter().filter_map(|o| error(o)).collect();
    let failed = n - med.len();
    med.sort_by(f64::total_cmp);
    if med.is_empty() {
        eprintln!("  {label:28} {n:3} keyframes, all uncalibrated");
        return;
    }
    let pct = |q: f64| med[((med.len() - 1) as f64 * q) as usize];
    let good = med.iter().filter(|m| **m <= GOOD_PX).count();
    eprintln!(
        "  {label:28} {n:3} keyframes | uncalibrated {failed:2} | median {:5.1}  mean {:5.1}  p90 {:6.1}  max {:6.1} px | ≤{GOOD_PX} px: {:3.0}% of all",
        pct(0.5),
        med.iter().sum::<f64>() / med.len() as f64,
        pct(0.9),
        med[med.len() - 1],
        100.0 * good as f64 / n as f64,
    );
}

/// The policies compared side by side: the behaviour before the low-tier
/// rescue, the ladder as it shipped in v0.4.5 (rescue, no circle rung), today's
/// defaults (rescue + centre-circle initialiser), and the opt-in line mask
/// without players, alone and under the rung.
///
/// `DBP_BENCH_COVERAGE` / `DBP_BENCH_SEED` override the rescue thresholds;
/// `DBP_BENCH_VARIANTS=<label>[,<label>]` runs only some of them, which is what
/// makes a threshold sweep affordable (each variant re-runs every clip).
fn variants() -> Vec<(&'static str, CalibrationPolicy)> {
    let env = |k: &str| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok());
    let mut current = CalibrationPolicy::default();
    if let Some(c) = env("DBP_BENCH_COVERAGE") {
        current.reverse_coverage_min = c;
    }
    if let Some(t) = env("DBP_BENCH_SEED") {
        current.seed_threshold = t as f32;
    }
    // The ladder without the circle rung — what v0.4.5 shipped, and the
    // reference every later A/B is read against.
    let no_circle = CalibrationPolicy {
        circle_initialiser: false,
        ..current
    };
    let players_out = CalibrationPolicy {
        suppress_players: true,
        ..current
    };
    let players_out_alone = CalibrationPolicy {
        suppress_players: true,
        ..no_circle
    };
    let before = CalibrationPolicy {
        lowtier_rescue: false,
        ..no_circle
    };
    let all = vec![
        ("before", before),
        ("no-circle", no_circle),
        ("shipped", current),
        ("players-out-alone", players_out_alone),
        ("players-out", players_out),
    ];
    match std::env::var("DBP_BENCH_VARIANTS") {
        Ok(list) => {
            let known: Vec<&str> = all.iter().map(|(label, _)| *label).collect();
            let picked: Vec<_> = all
                .into_iter()
                .filter(|(label, _)| list.split(',').any(|want| want.trim() == *label))
                .collect();
            assert!(
                !picked.is_empty(),
                "DBP_BENCH_VARIANTS={list:?} names no variant; known: {known:?}"
            );
            picked
        }
        Err(_) => all,
    }
}

#[test]
#[ignore = "needs DBP_CALIB_BENCH=<project dir>[:...]; run with --release --ignored --nocapture"]
fn calibration_benchmark() {
    let Some(projects) = std::env::var_os("DBP_CALIB_BENCH") else {
        return;
    };
    let ffmpeg = std::env::var_os("DBP_FFMPEG")
        .map(PathBuf::from)
        .unwrap_or_else(|| "ffmpeg".into());
    let model_path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/models/pitch_keypoints.onnx");
    let model = PitchKeypointModel::new(load_model_cached(&model_path).expect("model"));
    let variants = variants();

    let mut outcomes: Vec<Outcome> = Vec::new();
    for project in std::env::split_paths(&projects) {
        let name = project.file_name().map_or_else(
            || project.display().to_string(),
            |n| n.to_string_lossy().into(),
        );
        let keyframes = load_keyframes(&project);
        let mut videos: Vec<&str> = keyframes.iter().map(|k| k.video_id.as_str()).collect();
        videos.dedup();
        eprintln!(
            "== {name}: {} manual keyframes on {} clips",
            keyframes.len(),
            videos.len()
        );
        for video in videos {
            let clip_path = project.join("clips").join(video);
            if !clip_path.exists() {
                eprintln!("  (skipped {video}: clip file missing)");
                continue;
            }
            let clips: Vec<Clip> = variants
                .iter()
                .map(|(_, policy)| run_auto_map(&clip_path, &ffmpeg, &model, policy))
                .collect();
            let coverage_line: Vec<String> = variants
                .iter()
                .zip(&clips)
                .map(|((label, _), clip)| {
                    let n = clip.frames.len().max(1);
                    let calibrated = clip.frames.iter().filter(|f| f.raw.is_some()).count();
                    let rescued = clip
                        .frames
                        .iter()
                        .filter(|f| {
                            f.raw
                                .as_ref()
                                .is_some_and(|(_, m)| m.contains("lowtier") || m.contains("circle"))
                        })
                        .count();
                    format!(
                        "{label} {:.0}% ({rescued} rescued)",
                        100.0 * calibrated as f64 / n as f64
                    )
                })
                .collect();
            eprintln!(
                "  {video:.32}: frames calibrated — {}",
                coverage_line.join(" | ")
            );
            // Every rescued frame's pose, for visual review.
            if let Some(dir) = std::env::var_os("DBP_BENCH_RESCUE_DIR") {
                for ((label, _), clip) in variants.iter().zip(&clips) {
                    let rescued: Vec<String> = clip
                        .frames
                        .iter()
                        .filter_map(|f| {
                            let (q, m) = f.raw.as_ref()?;
                            // Every rung that only fires when the ladder failed:
                            // the low-tier rescue and the circle initialiser.
                            let rescue = m.contains("lowtier") || m.contains("circle");
                            rescue.then(|| {
                                format!(
                                    "{{\"t\":{},\"method\":\"{m}\",\"quad\":{q:?},\"coverage\":{}}}",
                                    f.ts_ms,
                                    f.coverage.unwrap_or(0.0)
                                )
                            })
                        })
                        .collect();
                    if !rescued.is_empty() {
                        let path =
                            PathBuf::from(&dir).join(format!("{name}__{video}__{label}.json"));
                        std::fs::write(path, format!("[{}]", rescued.join(","))).unwrap();
                    }
                }
            }
            let to_1080 = 1080.0 / clips[0].source_h;
            for kf in keyframes.iter().filter(|k| k.video_id == video) {
                let Some((gt, kept, noise)) = clean_ground_truth(&kf.points, to_1080) else {
                    eprintln!(
                        "    t={:6}: skipped (too few consistent points)",
                        kf.time_ms
                    );
                    continue;
                };
                let mut line =
                    format!("    t={:6} gt {kept:2} pts noise {noise:4.1} |", kf.time_ms);
                for ((label, _), clip) in variants.iter().zip(&clips) {
                    let measure = |pick: &dyn Fn(&Processed) -> Option<Quad>| {
                        pose_at(&clip.frames, kf.time_ms, pick)
                            .and_then(|q| field_to_pixel(&q))
                            .and_then(|h| pose_error(&gt, &h, clip.source_w, clip.source_h))
                    };
                    let raw = measure(&|f| f.raw.as_ref().map(|(q, _)| *q));
                    let smoothed = measure(&|f| f.smoothed);
                    let persisted = track_corners_at(&clip.persisted, kf.time_ms)
                        .and_then(|q| field_to_pixel(&q))
                        .and_then(|h| pose_error(&gt, &h, clip.source_w, clip.source_h));
                    let smoothed_quad = pose_at(&clip.frames, kf.time_ms, |f| f.smoothed);
                    let nearest = clip
                        .frames
                        .iter()
                        .min_by_key(|f| (f.ts_ms - kf.time_ms).abs());
                    let method = nearest.and_then(|f| f.raw.as_ref().map(|(_, m)| m.clone()));
                    let coverage = nearest.and_then(|f| f.coverage);
                    let saved =
                        persisted.map_or("    —".to_string(), |(p, _)| format!("{p:5.1}"));
                    line += &match smoothed {
                        Some((m, _)) => format!(
                            " {label} {:>13} {m:5.1} saved {saved} cov {:.2} |",
                            method
                                .as_deref()
                                .unwrap_or("-")
                                .trim_start_matches("tvcalib"),
                            coverage.unwrap_or(0.0)
                        ),
                        None => format!(
                            " {label} {:>13}    —  saved {saved}          |",
                            "uncalibrated"
                        ),
                    };
                    outcomes.push(Outcome {
                        variant: label.to_string(),
                        project: name.clone(),
                        video_id: video.to_string(),
                        time_ms: kf.time_ms,
                        gt_points: kept,
                        gt_noise_px: noise,
                        method,
                        raw_median_px: raw.map(|e| e.0),
                        raw_p90_px: raw.map(|e| e.1),
                        smoothed_median_px: smoothed.map(|e| e.0),
                        smoothed_p90_px: smoothed.map(|e| e.1),
                        persisted_median_px: persisted.map(|e| e.0),
                        persisted_p90_px: persisted.map(|e| e.1),
                        coverage,
                        gt_field_to_pixel: gt,
                        smoothed_quad,
                    });
                }
                eprintln!("{line}");
            }
        }
    }

    eprintln!("\n== summary (per-keyframe median error, px at 1080p)");
    let mut projects: Vec<String> = outcomes.iter().map(|o| o.project.clone()).collect();
    projects.dedup();
    let smoothed: fn(&Outcome) -> Option<f64> = |o| o.smoothed_median_px;
    let persisted: fn(&Outcome) -> Option<f64> = |o| o.persisted_median_px;
    for (label, _) in &variants {
        let of_variant: Vec<&Outcome> = outcomes.iter().filter(|o| o.variant == *label).collect();
        // The saved track is what the overlay shows; the tracker's smoothed
        // output is what the calibration code produces. A change that moves
        // one and not the other is in the save path.
        for (stage, error) in [("smoothed", smoothed), ("saved", persisted)] {
            eprintln!("{label} — {stage}");
            for p in &projects {
                let of: Vec<&Outcome> = of_variant
                    .iter()
                    .copied()
                    .filter(|o| o.project == *p)
                    .collect();
                summarise(p, &of, error);
            }
            summarise("ALL", &of_variant, error);
        }
        eprintln!("{label} — smoothed, by method");
        let mut methods: Vec<String> = of_variant.iter().filter_map(|o| o.method.clone()).collect();
        methods.sort();
        methods.dedup();
        for m in methods {
            let of: Vec<&Outcome> = of_variant
                .iter()
                .copied()
                .filter(|o| o.method.as_deref() == Some(m.as_str()))
                .collect();
            summarise(&format!("  · {m}"), &of, smoothed);
        }
    }
    if let Some(out) = std::env::var_os("DBP_CALIB_BENCH_OUT") {
        std::fs::write(&out, serde_json::to_string_pretty(&outcomes).unwrap()).unwrap();
        eprintln!("wrote {}", PathBuf::from(out).display());
    }
}
