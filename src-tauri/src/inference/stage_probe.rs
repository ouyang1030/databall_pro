//! Opt-in per-stage timing for a tracked frame.
//!
//! # Why this exists
//!
//! The only stage profile of AI tracking in this repo was taken on
//! `RFDETRBase @ 1288²`; the app has shipped `RFDETRMedium @ 1024²` since. Every
//! throughput argument made since then — including "the forward pass dominates,
//! so nothing else is worth optimising" — rests on a measurement of a model that
//! is no longer loaded. `accelerate-auto-map` is the cautionary precedent: Auto
//! map was assumed to be model-bound and turned out to be 81% classical
//! morphology and 10% model.
//!
//! So this is instrumentation on the real path rather than a benchmark harness:
//! the numbers it prints are of the thing that actually runs, in a release
//! build, on the operator's own footage.
//!
//! # Cost when off
//!
//! [`StageProbe::time`] does not read the clock at all when the probe is
//! disabled — it calls the closure and returns. A disabled probe is a bool test
//! per stage per frame.
//!
//! ```sh
//! DBP_TRACK_PROBE=1 cargo run --release   # or set it for the packaged app
//! ```

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// One accounted stage of a processed frame, in pipeline order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Decode,
    Preprocess,
    Forward,
    Postprocess,
    Appearance,
    Track,
    Persist,
}

impl Stage {
    pub const ALL: [Stage; 7] = [
        Stage::Decode,
        Stage::Preprocess,
        Stage::Forward,
        Stage::Postprocess,
        Stage::Appearance,
        Stage::Track,
        Stage::Persist,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Stage::Decode => "decode",
            Stage::Preprocess => "preprocess",
            Stage::Forward => "forward",
            Stage::Postprocess => "postprocess",
            Stage::Appearance => "appearance",
            Stage::Track => "track",
            Stage::Persist => "persist",
        }
    }

    fn index(self) -> usize {
        match self {
            Stage::Decode => 0,
            Stage::Preprocess => 1,
            Stage::Forward => 2,
            Stage::Postprocess => 3,
            Stage::Appearance => 4,
            Stage::Track => 5,
            Stage::Persist => 6,
        }
    }
}

/// Environment switch, following the `DBP_PROBE_CLIP` / `DBP_TRACK_DEBUG`
/// convention already used for opt-in diagnostics.
pub const PROBE_ENV: &str = "DBP_TRACK_PROBE";

/// Accumulates per-stage time across a job. Shared between the pipeline and the
/// detector (which owns the four stages inside one `detect` call), so both
/// report into one table.
#[derive(Debug)]
pub struct StageProbe {
    enabled: bool,
    nanos: [AtomicU64; Stage::ALL.len()],
    frames: AtomicU64,
    /// Wall time of the whole frame loop, so the report can name what it could
    /// not account for rather than quietly implying the stages are exhaustive.
    wall_nanos: AtomicU64,
}

impl StageProbe {
    pub fn disabled() -> Self {
        Self::with_enabled(false)
    }

    pub fn from_env() -> Self {
        Self::with_enabled(std::env::var_os(PROBE_ENV).is_some())
    }

    pub fn with_enabled(enabled: bool) -> Self {
        Self {
            enabled,
            nanos: std::array::from_fn(|_| AtomicU64::new(0)),
            frames: AtomicU64::new(0),
            wall_nanos: AtomicU64::new(0),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// Run `f`, attributing its duration to `stage`. Reads no clock when the
    /// probe is disabled.
    pub fn time<T>(&self, stage: Stage, f: impl FnOnce() -> T) -> T {
        if !self.enabled {
            return f();
        }
        let start = Instant::now();
        let out = f();
        self.record(stage, start.elapsed());
        out
    }

    pub fn record(&self, stage: Stage, elapsed: Duration) {
        if !self.enabled {
            return;
        }
        self.nanos[stage.index()].fetch_add(elapsed.as_nanos() as u64, Ordering::Relaxed);
    }

    /// Count one processed frame and the wall time it took end to end.
    pub fn frame(&self, wall: Duration) {
        if !self.enabled {
            return;
        }
        self.frames.fetch_add(1, Ordering::Relaxed);
        self.wall_nanos
            .fetch_add(wall.as_nanos() as u64, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> StageReport {
        StageReport {
            frames: self.frames.load(Ordering::Relaxed),
            wall_nanos: self.wall_nanos.load(Ordering::Relaxed),
            stage_nanos: std::array::from_fn(|i| self.nanos[i].load(Ordering::Relaxed)),
        }
    }
}

/// A finished accounting, kept separate from the atomics so the formatting is a
/// pure function of plain numbers and can be tested without running a job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StageReport {
    pub frames: u64,
    pub wall_nanos: u64,
    pub stage_nanos: [u64; Stage::ALL.len()],
}

impl StageReport {
    pub fn ms_per_frame(&self, stage: Stage) -> f64 {
        if self.frames == 0 {
            return 0.0;
        }
        self.stage_nanos[stage.index()] as f64 / self.frames as f64 / 1e6
    }

    pub fn wall_ms_per_frame(&self) -> f64 {
        if self.frames == 0 {
            return 0.0;
        }
        self.wall_nanos as f64 / self.frames as f64 / 1e6
    }

    /// Share of the frame's wall time, in percent.
    pub fn share_pct(&self, stage: Stage) -> f64 {
        if self.wall_nanos == 0 {
            return 0.0;
        }
        self.stage_nanos[stage.index()] as f64 / self.wall_nanos as f64 * 100.0
    }

    /// Wall time the named stages do not explain. Reported rather than hidden:
    /// a large residual means the stage list is wrong, which is exactly the
    /// kind of thing a profile is supposed to reveal.
    pub fn unaccounted_nanos(&self) -> u64 {
        self.wall_nanos
            .saturating_sub(self.stage_nanos.iter().sum::<u64>())
    }

    /// One line per stage, heaviest first, then a total. Returns an empty
    /// vector when no frames were counted, so a caller cannot print a table of
    /// zeroes.
    pub fn lines(&self) -> Vec<String> {
        if self.frames == 0 {
            return Vec::new();
        }
        let mut stages = Stage::ALL;
        stages.sort_by(|a, b| self.stage_nanos[b.index()].cmp(&self.stage_nanos[a.index()]));
        let mut out: Vec<String> = stages
            .iter()
            .map(|&s| {
                format!(
                    "{:<12} {:>8.2} ms/frame  {:>5.1}%",
                    s.label(),
                    self.ms_per_frame(s),
                    self.share_pct(s)
                )
            })
            .collect();
        let unaccounted = self.unaccounted_nanos();
        out.push(format!(
            "{:<12} {:>8.2} ms/frame  {:>5.1}%",
            "unaccounted",
            unaccounted as f64 / self.frames as f64 / 1e6,
            if self.wall_nanos == 0 {
                0.0
            } else {
                unaccounted as f64 / self.wall_nanos as f64 * 100.0
            }
        ));
        out.push(format!(
            "{:<12} {:>8.2} ms/frame  over {} frames",
            "TOTAL",
            self.wall_ms_per_frame(),
            self.frames
        ));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(frames: u64, wall_ms: u64, stages: [(Stage, u64); 3]) -> StageReport {
        let mut stage_nanos = [0u64; Stage::ALL.len()];
        for (stage, ms) in stages {
            stage_nanos[stage.index()] = ms * 1_000_000;
        }
        StageReport {
            frames,
            wall_nanos: wall_ms * 1_000_000,
            stage_nanos,
        }
    }

    #[test]
    fn a_disabled_probe_records_nothing_and_still_returns_the_value() {
        let probe = StageProbe::disabled();
        let out = probe.time(Stage::Forward, || 7);
        probe.frame(Duration::from_millis(10));
        assert_eq!(out, 7);
        let snapshot = probe.snapshot();
        assert_eq!(snapshot.frames, 0);
        assert_eq!(snapshot.wall_nanos, 0);
        assert!(snapshot.stage_nanos.iter().all(|&n| n == 0));
    }

    #[test]
    fn an_enabled_probe_accumulates_per_stage_and_counts_frames() {
        let probe = StageProbe::with_enabled(true);
        probe.record(Stage::Forward, Duration::from_millis(200));
        probe.record(Stage::Forward, Duration::from_millis(100));
        probe.record(Stage::Preprocess, Duration::from_millis(8));
        probe.frame(Duration::from_millis(160));
        probe.frame(Duration::from_millis(160));
        let snapshot = probe.snapshot();
        assert_eq!(snapshot.frames, 2);
        assert!((snapshot.ms_per_frame(Stage::Forward) - 150.0).abs() < 1e-9);
        assert!((snapshot.ms_per_frame(Stage::Preprocess) - 4.0).abs() < 1e-9);
        assert!((snapshot.wall_ms_per_frame() - 160.0).abs() < 1e-9);
    }

    #[test]
    fn shares_are_taken_against_wall_time_not_against_the_stage_sum() {
        // The distinction matters: a stage list that misses something must show
        // shares that do not reach 100, not shares rescaled to hide the gap.
        let r = report(
            10,
            1000,
            [
                (Stage::Forward, 700),
                (Stage::Preprocess, 100),
                (Stage::Decode, 50),
            ],
        );
        assert!((r.share_pct(Stage::Forward) - 70.0).abs() < 1e-9);
        assert!((r.share_pct(Stage::Preprocess) - 10.0).abs() < 1e-9);
        assert_eq!(r.unaccounted_nanos(), 150 * 1_000_000);
    }

    #[test]
    fn a_stage_list_that_over_accounts_reports_no_negative_residual() {
        let r = report(
            1,
            100,
            [(Stage::Forward, 90), (Stage::Track, 30), (Stage::Decode, 0)],
        );
        assert_eq!(r.unaccounted_nanos(), 0);
    }

    #[test]
    fn lines_lead_with_the_heaviest_stage_and_end_with_a_total() {
        let r = report(
            10,
            1000,
            [
                (Stage::Preprocess, 100),
                (Stage::Forward, 700),
                (Stage::Track, 50),
            ],
        );
        let lines = r.lines();
        assert!(lines[0].starts_with("forward"), "{lines:?}");
        assert!(lines[1].starts_with("preprocess"), "{lines:?}");
        assert!(
            lines[lines.len() - 2].starts_with("unaccounted"),
            "{lines:?}"
        );
        assert!(
            lines[lines.len() - 1].contains("over 10 frames"),
            "{lines:?}"
        );
    }

    #[test]
    fn a_report_with_no_frames_prints_nothing_rather_than_a_table_of_zeroes() {
        let r = report(
            0,
            0,
            [(Stage::Forward, 0), (Stage::Track, 0), (Stage::Decode, 0)],
        );
        assert!(r.lines().is_empty());
        assert_eq!(r.ms_per_frame(Stage::Forward), 0.0);
        assert_eq!(r.share_pct(Stage::Forward), 0.0);
    }
}
