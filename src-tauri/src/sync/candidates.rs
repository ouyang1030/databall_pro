//! Physical touch candidates from ball and player trajectories.

use super::types::{CandidateSource, EventKind, PeriodInput, Profile};

/// Per-frame ball kinematics of one period, never bridging a gap.
pub struct BallMotion {
    times: Vec<i64>,
    /// Frames up to and including `i` that cannot carry evidence.
    bad_prefix: Vec<u32>,
    /// Sample gaps among the steps up to and including `i - 1 → i`.
    break_prefix: Vec<u32>,
    /// Magnitude of the ball's velocity change around each frame, in m/s.
    pub delta_v: Vec<Option<f64>>,
    /// Whether a frame may hold a candidate under the live-ball marker.
    pub in_play: Vec<bool>,
}

#[derive(Debug, Clone, Copy)]
pub struct Candidate {
    pub index: usize,
    pub motion: f64,
    pub distance: f64,
    pub delta_v: f64,
    pub source: CandidateSource,
}

impl BallMotion {
    pub fn new(input: &PeriodInput, profile: &Profile) -> Self {
        let frames = &input.frames;
        let times: Vec<i64> = frames.iter().map(|frame| frame.time_ms).collect();
        let mut bad_prefix = Vec::with_capacity(frames.len());
        let mut break_prefix = Vec::with_capacity(frames.len());
        let (mut bad, mut breaks) = (0_u32, 0_u32);
        for (index, frame) in frames.iter().enumerate() {
            // A ball position that is not a number is no position.
            let located = frame
                .ball
                .is_some_and(|ball| ball.x.is_finite() && ball.y.is_finite());
            if !frame.usable || !located {
                bad += 1;
            }
            if index > 0 {
                let step = times[index] - times[index - 1];
                if step <= 0 || step > profile.max_sample_gap_ms {
                    breaks += 1;
                }
            }
            bad_prefix.push(bad);
            break_prefix.push(breaks);
        }
        let mut motion = Self {
            times,
            bad_prefix,
            break_prefix,
            delta_v: vec![None; frames.len()],
            in_play: in_play(input, profile),
        };
        for index in 0..frames.len() {
            motion.delta_v[index] = motion.velocity_change(input, index, profile);
        }
        motion
    }

    pub fn times(&self) -> &[i64] {
        &self.times
    }

    /// Whether every frame of `from..=to` carries evidence with no sample gap.
    pub fn contiguous(&self, from: usize, to: usize) -> bool {
        let bad_before = if from == 0 {
            0
        } else {
            self.bad_prefix[from - 1]
        };
        self.bad_prefix[to] == bad_before && self.break_prefix[to] == self.break_prefix[from]
    }

    /// First index at or after `time_ms`.
    pub fn lower_bound(&self, time_ms: i64) -> usize {
        self.times.partition_point(|time| *time < time_ms)
    }

    /// Last index whose time is at most `time_ms`, if any.
    fn at_or_before(&self, time_ms: i64) -> Option<usize> {
        self.times
            .partition_point(|time| *time <= time_ms)
            .checked_sub(1)
    }

    fn velocity_change(&self, input: &PeriodInput, index: usize, profile: &Profile) -> Option<f64> {
        let window = profile.velocity_window_ms;
        let before = self.at_or_before(self.times[index] - window)?;
        let after = self.lower_bound(self.times[index] + window);
        if after >= self.times.len() || !self.contiguous(before, after) {
            return None;
        }
        let ball = |i: usize| input.frames[i].ball.map(|ball| (ball.x, ball.y));
        let (start, here, end) = (ball(before)?, ball(index)?, ball(after)?);
        let dt_in = (self.times[index] - self.times[before]) as f64 / 1_000.0;
        let dt_out = (self.times[after] - self.times[index]) as f64 / 1_000.0;
        let v_in = ((here.0 - start.0) / dt_in, (here.1 - start.1) / dt_in);
        let v_out = ((end.0 - here.0) / dt_out, (end.1 - here.1) / dt_out);
        Some((v_out.0 - v_in.0).hypot(v_out.1 - v_in.1))
    }
}

/// Live frames, plus dead frames within `dead_edge_ms` of one. A provider with
/// no marker constrains nothing.
fn in_play(input: &PeriodInput, profile: &Profile) -> Vec<bool> {
    let frames = &input.frames;
    let mut allowed = vec![false; frames.len()];
    let mut last_live: Option<i64> = None;
    for (index, frame) in frames.iter().enumerate() {
        if frame.alive != Some(false) {
            last_live = Some(frame.time_ms);
        }
        allowed[index] = last_live.is_some_and(|time| frame.time_ms - time <= profile.dead_edge_ms);
    }
    let mut next_live: Option<i64> = None;
    for (index, frame) in frames.iter().enumerate().rev() {
        if frame.alive != Some(false) {
            next_live = Some(frame.time_ms);
        }
        allowed[index] |=
            next_live.is_some_and(|time| time - frame.time_ms <= profile.dead_edge_ms);
    }
    allowed
}

fn ramp(value: f64, zero_at: f64, one_at: f64) -> f64 {
    ((value - zero_at) / (one_at - zero_at)).clamp(0.0, 1.0)
}

/// Touch candidates of one actor for one event kind inside `[from, to]`
/// (frame indices), best motion first is *not* guaranteed — callers rank them.
///
/// Returns `None` when the actor has no tracking sample in the range at all.
pub fn actor_candidates(
    input: &PeriodInput,
    motion: &BallMotion,
    track: &[Option<(f64, f64)>],
    kind: EventKind,
    from: usize,
    to: usize,
    profile: &Profile,
) -> Option<Vec<Candidate>> {
    let frames = &input.frames;
    let distance = |index: usize| -> Option<f64> {
        let frame = &frames[index];
        if !frame.usable {
            return None;
        }
        let ball = frame.ball?;
        let player = track[index]?;
        Some((ball.x - player.0).hypot(ball.y - player.1)).filter(|d| d.is_finite())
    };
    let reachable = |index: usize| -> Option<f64> {
        let within = distance(index).filter(|d| *d <= profile.touch_radius_m)?;
        let low_enough = frames[index]
            .ball
            .and_then(|ball| ball.z)
            .is_none_or(|z| z <= profile.max_touch_height_m);
        (motion.in_play[index] && low_enough).then_some(within)
    };
    if !(from..=to).any(|index| track[index].is_some()) {
        return None;
    }
    let times = motion.times();
    let score = |index: usize, d: f64, delta_v: f64| -> f64 {
        let closeness = ramp(d, profile.touch_radius_m, profile.full_score_radius_m);
        let kick = ramp(delta_v, 0.0, profile.ref_delta_v);
        let departure = (kind == EventKind::Outgoing)
            .then(|| {
                let later = motion.lower_bound(times[index] + profile.departure_window_ms);
                (later < times.len() && motion.contiguous(index, later))
                    .then(|| distance(later))
                    .flatten()
                    .map(|after| ramp(after - d, 0.0, profile.departure_ref_m))
            })
            .flatten();
        match departure {
            Some(departure) => (closeness + kick + departure) / 3.0,
            None => (closeness + kick) / 2.0,
        }
    };

    let mut candidates = Vec::new();
    for (index, &now) in times.iter().enumerate().take(to + 1).skip(from) {
        let (Some(d), Some(delta_v)) = (reachable(index), motion.delta_v[index]) else {
            continue;
        };
        if delta_v < profile.min_delta_v {
            continue;
        }
        let lo = motion.lower_bound(now - profile.peak_window_ms);
        let hi = motion.lower_bound(now + profile.peak_window_ms + 1);
        let is_peak = (lo..hi).all(|other| {
            other == index
                || motion.delta_v[other].is_none_or(|value| {
                    // The earlier frame wins a plateau, so one touch yields one peak.
                    value < delta_v || (value == delta_v && other > index)
                })
        });
        if is_peak {
            // The change is centred on the last frame the ball still moves as
            // before; the touch shows from the next sample on.
            let shown = motion.lower_bound(now + profile.touch_shown_after_ms);
            let index = if shown <= to && motion.contiguous(index, shown) {
                shown
            } else {
                index
            };
            candidates.push(Candidate {
                index,
                motion: score(index, d, delta_v),
                distance: d,
                delta_v,
                source: CandidateSource::VelocityPeak,
            });
        }
    }
    if candidates.is_empty() {
        // Bounded local search: a soft touch leaves no velocity peak, so fall
        // back to the closest approach inside the same band.
        let closest = (from..=to)
            .filter_map(|index| reachable(index).map(|d| (index, d)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((index, d)) = closest {
            let delta_v = motion.delta_v[index].unwrap_or(0.0);
            candidates.push(Candidate {
                index,
                motion: score(index, d, delta_v.min(profile.min_delta_v)),
                distance: d,
                delta_v,
                source: CandidateSource::ClosestApproach,
            });
        }
    }
    Some(candidates)
}
