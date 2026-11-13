//! Review spans: where a clip's Auto map track needs the analyst's attention.
//!
//! Derived from the stored dense track alone (pure over its rows, so it is
//! testable without a database): frames Auto map could not calibrate (holes in
//! the track), frames it froze on the previous pose for lack of line evidence
//! (`carry`, stored with confidence 0), and frames whose confidence falls
//! clearly below the clip's *own* level. The threshold is relative on purpose:
//! measured tactical-camera clips that are uniformly well aligned sit anywhere
//! between 0.55 and 0.93 median confidence (the score is biased by white-line
//! detection), so an absolute cut would flood one clip and never fire on
//! another. Frames already covered by hand corrections score like the overall
//! confidence does — `max(confidence, manual influence)` — so fixing a stretch
//! closes its span.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{manual_influence_at, MANUAL_BLEND_MS};

/// What makes a span worth a look, worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReviewKind {
    /// Auto map produced no calibration here.
    Gap,
    /// The pose was held from an earlier frame (no line evidence).
    Frozen,
    /// Calibrated, but clearly below the clip's usual confidence.
    Weak,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSpan {
    pub start_ms: i64,
    pub end_ms: i64,
    /// Where to seek: the worst frame (the middle of the worst run on ties).
    pub seek_ms: i64,
    pub kind: ReviewKind,
    /// Lowest `max(confidence, manual influence)` in the span, 0..1.
    pub worst_score: f32,
}

/// The most severe spans (at most [`ReviewParams::max_spans`]), in time order,
/// plus how many were found in total.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewReport {
    pub spans: Vec<ReviewSpan>,
    pub total: u32,
}

/// Tunables. Defaults were chosen on 9 measured segments (tactical camera and
/// broadcast); see the `add-calibration-review-markers` change.
#[derive(Debug, Clone, Copy)]
pub struct ReviewParams {
    /// Never call a frame "weak" above this, whatever the clip median.
    pub abs_floor: f64,
    /// A frame is weak below `median - margin` (but at least `abs_floor`).
    pub margin: f64,
    /// Flagged frames closer than this merge into one span.
    pub merge_ms: i64,
    /// Weak-only spans with fewer samples than this are dropped.
    pub min_weak_samples: usize,
    pub max_spans: usize,
}

impl Default for ReviewParams {
    fn default() -> Self {
        Self {
            abs_floor: 0.35,
            // 0.15 flagged visibly well-aligned tactical-camera frames (4 spans
            // over 3.2 min of footage, one a clear false alarm); 0.25 flagged
            // nothing, including a stretch with a 5–10 px offset; 0.20 leaves
            // 0.6 spans/min, the remaining ones mild real offsets.
            margin: 0.20,
            merge_ms: 1000,
            min_weak_samples: 3,
            max_spans: 12,
        }
    }
}

/// One stored track row (confidence 0 = a held/`carry` pose).
#[derive(Debug, Clone, Copy)]
pub struct TrackSample {
    pub time_ms: i64,
    pub confidence: f64,
}

struct Slot {
    time_ms: i64,
    kind: Option<ReviewKind>,
    score: f64,
}

/// Derive the review spans. `samples` and `manual_times` must be sorted by
/// time. A clip with fewer than two samples has no step to judge holes by and
/// yields nothing. Holes after the last sample cannot be seen (the track does
/// not know the clip's length).
pub fn review_spans(
    samples: &[TrackSample],
    manual_times: &[i64],
    params: &ReviewParams,
) -> ReviewReport {
    if samples.len() < 2 {
        return ReviewReport::default();
    }
    let step = median_i64(samples.windows(2).map(|w| w[1].time_ms - w[0].time_ms)).max(1);

    let mut confidences: Vec<f64> = samples
        .iter()
        .map(|s| s.confidence)
        .filter(|c| *c > 0.0)
        .collect();
    confidences.sort_by(f64::total_cmp);
    let median = confidences
        .get(confidences.len() / 2)
        .copied()
        .unwrap_or(0.0);
    let threshold = (median - params.margin).max(params.abs_floor);

    // Every sample, plus one synthetic slot per missing step inside holes
    // longer than two steps (and before the first sample, from t = 0).
    let score_at = |t: i64, confidence: f64| -> f64 {
        confidence.max(manual_influence_at(manual_times, t, MANUAL_BLEND_MS))
    };
    let gap_slots = |from: i64, to: i64, out: &mut Vec<Slot>| {
        let mut t = from + step;
        while t < to - step / 2 {
            out.push(Slot {
                time_ms: t,
                kind: Some(ReviewKind::Gap),
                score: score_at(t, 0.0),
            });
            t += step;
        }
    };
    let mut slots: Vec<Slot> = Vec::with_capacity(samples.len());
    if samples[0].time_ms > 2 * step {
        gap_slots(-step, samples[0].time_ms, &mut slots);
    }
    for (i, sample) in samples.iter().enumerate() {
        if i > 0 {
            let prev = samples[i - 1].time_ms;
            if sample.time_ms - prev > 2 * step {
                gap_slots(prev, sample.time_ms, &mut slots);
            }
        }
        let kind = if sample.confidence <= 0.0 {
            ReviewKind::Frozen
        } else {
            ReviewKind::Weak
        };
        slots.push(Slot {
            time_ms: sample.time_ms,
            kind: Some(kind),
            score: score_at(sample.time_ms, sample.confidence),
        });
    }
    // Only what still scores under the bar is flagged.
    for slot in &mut slots {
        if slot.score >= threshold {
            slot.kind = None;
        }
    }

    // Merge flagged slots into spans.
    let mut spans: Vec<(ReviewSpan, f64)> = Vec::new();
    let mut run: Vec<&Slot> = Vec::new();
    let flush = |run: &mut Vec<&Slot>, spans: &mut Vec<(ReviewSpan, f64)>| {
        if run.is_empty() {
            return;
        }
        let kind = run
            .iter()
            .filter_map(|s| s.kind)
            .min()
            .unwrap_or(ReviewKind::Weak);
        if kind == ReviewKind::Weak && run.len() < params.min_weak_samples {
            run.clear();
            return;
        }
        let worst = run.iter().map(|s| s.score).fold(f64::INFINITY, f64::min);
        let tied: Vec<i64> = run
            .iter()
            .filter(|s| (s.score - worst).abs() < 1e-9)
            .map(|s| s.time_ms)
            .collect();
        let mean = run.iter().map(|s| s.score).sum::<f64>() / run.len() as f64;
        let (start_ms, end_ms) = (run[0].time_ms, run[run.len() - 1].time_ms);
        let severity = (end_ms - start_ms + step) as f64 * (threshold - mean).max(0.0);
        spans.push((
            ReviewSpan {
                start_ms,
                end_ms,
                seek_ms: tied[tied.len() / 2],
                kind,
                worst_score: worst as f32,
            },
            severity,
        ));
        run.clear();
    };
    for slot in slots.iter().filter(|s| s.kind.is_some()) {
        if run
            .last()
            .is_some_and(|last| slot.time_ms - last.time_ms > params.merge_ms)
        {
            flush(&mut run, &mut spans);
        }
        run.push(slot);
    }
    flush(&mut run, &mut spans);

    let total = spans.len() as u32;
    spans.sort_by(|a, b| b.1.total_cmp(&a.1));
    spans.truncate(params.max_spans);
    let mut spans: Vec<ReviewSpan> = spans.into_iter().map(|(span, _)| span).collect();
    spans.sort_by_key(|s| s.start_ms);
    ReviewReport { spans, total }
}

fn median_i64(values: impl Iterator<Item = i64>) -> i64 {
    let mut v: Vec<i64> = values.collect();
    if v.is_empty() {
        return 0;
    }
    v.sort_unstable();
    v[v.len() / 2]
}

#[cfg(test)]
mod tests {
    use super::*;

    const STEP: i64 = 120;

    /// Evenly sampled track: `confidence(i)` for sample `i` at `i * STEP`.
    fn track(n: usize, confidence: impl Fn(usize) -> f64) -> Vec<TrackSample> {
        (0..n)
            .map(|i| TrackSample {
                time_ms: i as i64 * STEP,
                confidence: confidence(i),
            })
            .collect()
    }

    fn spans(samples: &[TrackSample], manual: &[i64]) -> ReviewReport {
        review_spans(samples, manual, &ReviewParams::default())
    }

    #[test]
    fn uniformly_moderate_clip_is_quiet() {
        // ~0.55 everywhere with mild noise: nothing is below the clip's level.
        let samples = track(200, |i| 0.55 + 0.03 * ((i % 5) as f64 - 2.0) / 2.0);
        assert_eq!(spans(&samples, &[]), ReviewReport::default());
    }

    #[test]
    fn hole_in_the_track_is_a_gap() {
        let mut samples = track(100, |_| 0.8);
        // Frames 40..60 were never calibrated.
        samples.retain(|s| !(40 * STEP..60 * STEP).contains(&s.time_ms));
        let report = spans(&samples, &[]);
        assert_eq!(report.total, 1);
        let span = &report.spans[0];
        assert_eq!(span.kind, ReviewKind::Gap);
        assert_eq!((span.start_ms, span.end_ms), (40 * STEP, 59 * STEP));
        assert!((span.start_ms..=span.end_ms).contains(&span.seek_ms));
        assert_eq!(span.worst_score, 0.0);
    }

    #[test]
    fn missing_start_is_a_gap() {
        let samples: Vec<TrackSample> = track(100, |_| 0.8)
            .into_iter()
            .filter(|s| s.time_ms >= 10 * STEP)
            .collect();
        let report = spans(&samples, &[]);
        assert_eq!(report.spans[0].kind, ReviewKind::Gap);
        assert_eq!(report.spans[0].start_ms, 0);
    }

    #[test]
    fn held_poses_are_frozen() {
        let samples = track(100, |i| if (30..36).contains(&i) { 0.0 } else { 0.8 });
        let report = spans(&samples, &[]);
        assert_eq!(report.total, 1);
        assert_eq!(report.spans[0].kind, ReviewKind::Frozen);
        assert_eq!(
            (report.spans[0].start_ms, report.spans[0].end_ms),
            (30 * STEP, 35 * STEP)
        );
    }

    #[test]
    fn dip_below_the_clip_level_is_weak_but_a_blip_is_not() {
        // Median 0.9 → threshold 0.75. A 5-sample dip to 0.6 is a span; a
        // single sample at 0.6 elsewhere is left to the smoother.
        let samples = track(200, |i| match i {
            50..=54 | 150 => 0.6,
            _ => 0.9,
        });
        let report = spans(&samples, &[]);
        assert_eq!(report.total, 1);
        let span = &report.spans[0];
        assert_eq!(span.kind, ReviewKind::Weak);
        assert_eq!((span.start_ms, span.end_ms), (50 * STEP, 54 * STEP));
    }

    #[test]
    fn a_manual_correction_closes_what_it_covers() {
        let mut samples = track(200, |_| 0.8);
        samples.retain(|s| !(80 * STEP..90 * STEP).contains(&s.time_ms));
        assert_eq!(spans(&samples, &[]).total, 1);
        // A keyframe in the middle of the 1.2 s hole covers all of it.
        assert_eq!(spans(&samples, &[85 * STEP]).total, 0);
        // One at the edge only shrinks it.
        let edge = spans(&samples, &[80 * STEP]);
        assert_eq!(edge.total, 1);
        assert!(edge.spans[0].start_ms > 80 * STEP);
    }

    #[test]
    fn nearby_problems_merge_and_the_worst_kind_wins() {
        // A held run, then 500 ms later a weak run: one span, kind frozen.
        let samples = track(200, |i| match i {
            40..=42 => 0.0,
            47..=52 => 0.5,
            _ => 0.9,
        });
        let report = spans(&samples, &[]);
        assert_eq!(report.total, 1);
        assert_eq!(report.spans[0].kind, ReviewKind::Frozen);
        assert_eq!(report.spans[0].end_ms, 52 * STEP);
    }

    #[test]
    fn only_the_most_severe_spans_are_returned_in_time_order() {
        // 20 separated held runs of growing length.
        let samples = track(2000, |i| {
            let block = i / 100;
            if i % 100 < block.min(19) + 1 {
                0.0
            } else {
                0.9
            }
        });
        let report = spans(&samples, &[]);
        assert_eq!(report.total, 20);
        assert_eq!(report.spans.len(), 12);
        assert!(report
            .spans
            .windows(2)
            .all(|w| w[0].start_ms < w[1].start_ms));
        // The shortest (earliest) runs are the ones left out.
        assert!(report.spans[0].start_ms >= 8 * 100 * STEP);
    }

    #[test]
    fn too_short_a_track_yields_nothing() {
        assert_eq!(spans(&track(1, |_| 0.0), &[]), ReviewReport::default());
    }

    #[test]
    fn full_match_track_is_fast() {
        // 90 min at 120 ms ≈ 45 000 rows, 50 corrections.
        let samples = track(45_000, |i| if i % 997 < 4 { 0.0 } else { 0.8 });
        let manual: Vec<i64> = (0..50).map(|k| k * 900 * STEP).collect();
        let started = std::time::Instant::now();
        let report = spans(&samples, &manual);
        let elapsed = started.elapsed();
        assert!(report.total > 0);
        // Generous for a debug build; the release cost is a few ms.
        assert!(elapsed.as_secs_f64() < 2.0, "{elapsed:?}");
    }

    /// Tuning / acceptance on real footage: runs the full Auto map on
    /// `DBP_PROBE_CLIP`, then prints the review spans it would produce.
    /// `DBP_REVIEW_FLOOR` / `DBP_REVIEW_MARGIN` override the defaults.
    #[test]
    #[ignore = "needs DBP_PROBE_CLIP; run with --release --ignored --nocapture"]
    fn real_clip_review_spans() {
        use crate::inference::field_calib::track::{run_field_tracking, FieldTrackJob};
        use crate::sidecar::protocol::SidecarMessage;
        use std::sync::atomic::AtomicBool;
        use std::sync::Mutex;

        let Some(clip) = std::env::var_os("DBP_PROBE_CLIP") else {
            return;
        };
        let ffmpeg = std::env::var_os("DBP_FFMPEG")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| "ffmpeg".into());
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/models/pitch_keypoints.onnx");
        let samples = Mutex::new(Vec::<TrackSample>::new());
        let poses = Mutex::new(std::collections::HashMap::<i64, [[f64; 2]; 4]>::new());
        run_field_tracking(
            &FieldTrackJob {
                job_id: "review-probe".into(),
                video_path: clip.clone().into(),
                project_dir: crate::inference::video::project_of_clips_folder(
                    std::path::Path::new(&clip),
                )
                .into(),
                frame_step: 3,
            },
            Some(&model),
            &ffmpeg,
            &AtomicBool::new(false),
            &|msg| {
                if let SidecarMessage::FieldTrackBatch { frames, .. } = msg {
                    samples
                        .lock()
                        .unwrap()
                        .extend(frames.iter().map(|f| TrackSample {
                            time_ms: f.time_ms,
                            confidence: f64::from(f.confidence),
                        }));
                    poses
                        .lock()
                        .unwrap()
                        .extend(frames.iter().map(|f| (f.time_ms, f.points_pixel)));
                }
            },
        );
        let samples = samples.into_inner().unwrap();
        let env = |k: &str| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok());
        let defaults = ReviewParams::default();
        let params = ReviewParams {
            abs_floor: env("DBP_REVIEW_FLOOR").unwrap_or(defaults.abs_floor),
            margin: env("DBP_REVIEW_MARGIN").unwrap_or(defaults.margin),
            ..defaults
        };
        let report = review_spans(&samples, &[], &params);
        let duration_min = samples
            .last()
            .map_or(0.0, |s| s.time_ms as f64 / 60_000.0)
            .max(1e-9);
        eprintln!(
            "{}: {} samples over {:.2} min → {} spans ({:.1}/min)",
            std::path::Path::new(&clip).display(),
            samples.len(),
            duration_min,
            report.total,
            report.total as f64 / duration_min,
        );
        for s in &report.spans {
            eprintln!(
                "  {:?} {:>6}–{:<6} ms  seek {:>6}  worst {:.2}",
                s.kind, s.start_ms, s.end_ms, s.seek_ms, s.worst_score
            );
        }

        // Optional visual check: the emitted pose drawn on each span's seek frame.
        let Some(out_dir) = std::env::var_os("DBP_REVIEW_OUT").map(std::path::PathBuf::from) else {
            return;
        };
        use crate::inference::field_calib::chamfer::{model_points, FIFA_CORNERS};
        use crate::inference::geometry::apply_homography;
        use crate::inference::video::{resolve_decode_source, FrameStream, DEFAULT_TARGET_MAX_DIM};
        let poses = poses.into_inner().unwrap();
        let clip_path = std::path::PathBuf::from(&clip);
        let (decode, over) = resolve_decode_source(
            &ffmpeg,
            crate::inference::video::project_of_clips_folder(&clip_path),
            &clip_path,
        );
        let stream = FrameStream::open(&ffmpeg, &decode, 3, DEFAULT_TARGET_MAX_DIM, over).unwrap();
        let name = clip_path.file_stem().unwrap().to_string_lossy().to_string();
        let mut wanted: Vec<i64> = report.spans.iter().map(|s| s.seek_ms).collect();
        for frame in stream {
            let frame = frame.unwrap();
            let Some(pos) = wanted.iter().position(|t| (frame.ts_ms - t).abs() < 30) else {
                continue;
            };
            wanted.remove(pos);
            let img = &frame.image;
            let mut rgb: Vec<u8> = img
                .data
                .chunks_exact(3)
                .flat_map(|p| [p[2], p[1], p[0]])
                .collect();
            if let Some(quad) = poses.get(&frame.ts_ms) {
                let quad = quad.map(|p| [p[0] / frame.scale, p[1] / frame.scale]);
                if let Ok(h) = crate::models::calibration::solve_homography(FIFA_CORNERS, quad) {
                    for pt in model_points().0.iter() {
                        let Some(p) = apply_homography(&h, *pt) else {
                            continue;
                        };
                        for dy in -2i64..=2 {
                            for dx in -2i64..=2 {
                                let (x, y) = (p[0] as i64 + dx, p[1] as i64 + dy);
                                if x >= 0
                                    && y >= 0
                                    && (x as usize) < img.width
                                    && (y as usize) < img.height
                                {
                                    let i = (y as usize * img.width + x as usize) * 3;
                                    rgb[i..i + 3].copy_from_slice(&[255, 0, 255]);
                                }
                            }
                        }
                    }
                }
            }
            let mut bytes = format!("P6\n{} {}\n255\n", img.width, img.height).into_bytes();
            bytes.extend(rgb);
            std::fs::write(out_dir.join(format!("{name}_{}.ppm", frame.ts_ms)), bytes).unwrap();
            if wanted.is_empty() {
                break;
            }
        }
    }
}
