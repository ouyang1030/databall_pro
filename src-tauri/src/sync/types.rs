//! Inputs, profile and results of the trajectory synchronizer.
//!
//! Everything is expressed in milliseconds and metres so the same core serves
//! any cadence; nothing here counts frames.
//!
//! Import publishes accepted frames only. The evidence beside them — clock
//! fit, alternatives, search counts, the profile's name — is read by the
//! benchmark and the tests, so the types that carry it allow fields the
//! application build never reads. Each is marked on its own, not the module:
//! anything else here that goes unused should still be reported.

use std::collections::HashMap;

/// One tracking sample of a period, in provider order.
#[derive(Debug, Clone)]
pub struct TrackFrame {
    pub frame_id: i64,
    pub time_ms: i64,
    /// Provider live-ball marker; `None` when the provider has none.
    pub alive: Option<bool>,
    /// `false` for gap-fill rows: never evidence, never a published frame.
    pub usable: bool,
    pub ball: Option<Ball>,
}

#[derive(Debug, Clone, Copy)]
pub struct Ball {
    pub x: f64,
    pub y: f64,
    /// Height in metres when the provider measures it.
    pub z: Option<f64>,
}

/// How an event relates to the ball, which decides the evidence it needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EventKind {
    /// The ball leaves the actor: pass, shot, clearance.
    Outgoing,
    /// The actor touches the ball without a defined departure: recovery,
    /// tackle, take-on.
    Contact,
    /// No verified ball-contact semantics; never aligned.
    Unsupported,
}

impl EventKind {
    /// Canonical provider event types with verified ball-contact semantics.
    /// Anything else stays unsupported rather than being forced into a pass.
    pub fn from_canonical(event_type: &str) -> Self {
        match event_type {
            "pass" | "shot" | "clearance" => Self::Outgoing,
            "recovery" | "tackle" | "dribble" | "reception" | "own_goal" => Self::Contact,
            _ => Self::Unsupported,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SyncEvent {
    pub id: String,
    pub ordinal: i64,
    pub kind: EventKind,
    /// Event clock within the period, as the provider recorded it.
    pub time_ms: i64,
    pub actor: Option<String>,
}

/// One period's data. Every player track has one entry per frame.
#[derive(Debug, Clone, Default)]
pub struct PeriodInput {
    pub frames: Vec<TrackFrame>,
    pub players: HashMap<String, Vec<Option<(f64, f64)>>>,
    pub events: Vec<SyncEvent>,
}

/// Versioned parameters of one provider/cadence profile.
///
/// The values of [`Profile::f24_tracab_25`] are starting points taken from
/// the development match; they are frozen there before any test match runs.
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct Profile {
    pub name: &'static str,
    pub version: u32,
    /// Span on each side of a frame over which ball velocity is measured.
    pub velocity_window_ms: i64,
    /// Two consecutive samples further apart than this are a gap; no feature
    /// is computed across one.
    pub max_sample_gap_ms: i64,
    pub touch_radius_m: f64,
    pub full_score_radius_m: f64,
    pub max_touch_height_m: f64,
    /// Smallest ball velocity change that counts as a touch, and the change
    /// that earns the full kick score.
    pub min_delta_v: f64,
    pub ref_delta_v: f64,
    pub peak_window_ms: i64,
    /// From the velocity-change peak to the frame published for the touch.
    pub touch_shown_after_ms: i64,
    pub departure_window_ms: i64,
    pub departure_ref_m: f64,
    /// Dead-ball frames this close to a live frame still hold candidates, so
    /// restarts and balls going out keep their edge touch.
    pub dead_edge_ms: i64,
    pub coarse_band_ms: i64,
    pub band_ms: i64,
    /// Searched only when `band_ms` holds no candidate at all: restarts are
    /// often keyed seconds after the ball was played.
    pub wide_band_ms: i64,
    pub clock_sigma_ms: f64,
    pub clock_weight: f64,
    pub min_clock_anchors: usize,
    pub anchor_motion: f64,
    pub max_candidates: usize,
    /// A match scoring at or below this is worse than leaving the event out.
    pub match_floor: f64,
    pub accept_score: f64,
    pub ambiguity_ms: i64,
    pub ambiguity_margin: f64,
    /// Upper bound on candidate evaluations for one period.
    pub max_work: u64,
}

impl Profile {
    pub fn f24_tracab_25() -> Self {
        Self {
            name: "f24_tracab_25",
            version: 2,
            velocity_window_ms: 120,
            max_sample_gap_ms: 60,
            touch_radius_m: 2.5,
            full_score_radius_m: 1.0,
            max_touch_height_m: 3.0,
            min_delta_v: 1.5,
            ref_delta_v: 8.0,
            peak_window_ms: 120,
            touch_shown_after_ms: 40,
            departure_window_ms: 400,
            departure_ref_m: 3.0,
            dead_edge_ms: 400,
            coarse_band_ms: 6_000,
            band_ms: 3_000,
            wide_band_ms: 10_000,
            clock_sigma_ms: 1_000.0,
            clock_weight: 0.5,
            min_clock_anchors: 20,
            anchor_motion: 0.5,
            max_candidates: 8,
            match_floor: 0.25,
            accept_score: 0.45,
            ambiguity_ms: 300,
            ambiguity_margin: 0.08,
            max_work: 50_000_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateSource {
    /// A peak in the ball's velocity change while the actor is in reach.
    VelocityPeak,
    /// Local search fallback: the actor's closest approach, with no peak.
    ClosestApproach,
}

/// What supports one candidate frame for one event.
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, Copy)]
pub struct Evidence {
    pub frame_id: i64,
    pub time_ms: i64,
    /// Motion evidence in `[0, 1]`. Not a probability.
    pub motion: f64,
    /// Motion minus the clock penalty; what the alignment maximises.
    pub score: f64,
    pub clock_residual_ms: i64,
    pub actor_distance_m: f64,
    pub delta_v: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SyncStatus {
    Accepted,
    /// Another admissible candidate scores about as well at a different time.
    Ambiguous,
    /// Candidates exist but none earned a place in the alignment.
    Rejected,
    NoCandidate,
    MissingActor,
    /// The actor has no tracking samples in the search band.
    ActorUntracked,
    Unsupported,
    ClockUnresolved,
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct EventResult {
    pub status: SyncStatus,
    /// Set only when `status` is `Accepted`.
    pub frame_id: Option<i64>,
    pub best: Option<Evidence>,
    /// Other candidates considered, best first.
    pub alternatives: Vec<Evidence>,
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, Copy)]
pub struct ClockModel {
    /// `tracking time ≈ event time + offset`.
    pub offset_ms: i64,
    pub anchors: usize,
    pub inliers: usize,
    /// Median absolute residual of the anchors around the offset.
    pub mad_ms: i64,
    pub resolved: bool,
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct PeriodOutcome {
    pub clock: ClockModel,
    pub results: Vec<EventResult>,
    /// Events whose only candidates came from the closest-approach fallback.
    pub fallback_searches: usize,
    /// Events that found nothing in the band and searched the wide band.
    pub wide_searches: usize,
    /// Candidates dropped by the per-event cap.
    pub pruned_candidates: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncAborted {
    Cancelled,
    /// The period needs more work than the profile allows; nothing is accepted
    /// from a truncated search.
    ResourceLimit,
}
