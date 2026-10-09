//! ByteTrack core, re-cast to associate in **metric field space** with a
//! camera-motion-adaptive shape discriminator.
//!
//! The control flow is still supervision's ByteTrack — two-stage association
//! (high-score dets vs the tracked+lost pool, then low-score dets vs the
//! still-unmatched tracked pool), unconfirmed-track handling, lost-track
//! buffering, duplicate pruning, and **per-input-detection IDs by
//! construction** (`update` returns `Vec<Option<u32>>` aligned 1:1 with the
//! input; there is no rematch step to misalign).
//!
//! Association space: the primary gate is the **field distance** between a
//! track and a detection (projected to meters), which is camera-motion
//! invariant — a panning camera no longer churns IDs. But field distance alone
//! is shape-blind, so on a *static* camera it can steal a track onto a nearby
//! wrong detection when the track's own detection drops a frame. So a second
//! **image-space IoU** term is layered on, weighted by `static_factor ∈ [0,1]`
//! (1 = camera still, 0 = moving): when the camera is still we require box
//! overlap to associate (restoring image-space ByteTrack's discrimination);
//! when it pans the IoU term fades out (the previous-frame box is at a stale
//! camera pose and would mismatch), leaving pure field-distance association.
//! The speed cap lives in the field gate `max_speed · dt + MARGIN`, so the old
//! standalone speed-sanity filter is gone.
//!
//! The IoU *evidence* applies to **tracked rows only**. A lost track's
//! `last_tlbr` is from before the occlusion, so once the player has moved it no
//! longer describes them — it describes whoever now occupies that spot, which
//! during a crossing is the other player. A lost track therefore has no IoU
//! floor, and what protects it from grabbing the wrong neighbour is not that
//! floor but the ambiguity check below.
//!
//! The shape *term* nevertheless stays in every row, priced at this frame's
//! median tracked overlap. Dropping it from lost rows would make them
//! structurally cheaper than the rows carrying real evidence, and Hungarian
//! compares across rows — see [`hybrid_cost`].
//!
//! Ambiguity: Hungarian always returns *a* matching, even for a cost matrix
//! with two identical columns. When the best and second-best candidate for a
//! track (or for a detection) sit within `AMBIGUITY_MARGIN`, those pairs are
//! struck out so the track simply goes unmatched for the frame — declining to
//! guess, and leaving a gap the post-pass interpolator bridges. Bounded by
//! `max_consecutive_abstain` so a permanently ambiguous pair still resolves.
//! Both the high-score and the low-score stage refuse this way — a crossing
//! that has collapsed onto one weak box is the same symmetric matrix one stage
//! later. The unconfirmed stage does not: over four real clips its matrix was
//! never ambiguous once.
//!
//! Arbitration: an ambiguous group is where the *geometry* has run out, not
//! where information has. Before abstaining, the group is offered to the
//! jersey-colour descriptor ([`super::super::appearance`]): where colour
//! decisively separates the candidates — an opposite-team crossing — only the
//! losers are struck and the match proceeds; where it does not — a same-team
//! crossing, or an unreliable patch — the whole group is struck exactly as it
//! would be with no colour cue at all. Colour therefore only ever *rescues* a
//! match geometry could not decide: it never enters the ranking cost, never
//! revives an infeasible pair, and never touches a row the ambiguity check did
//! not already flag.

use std::collections::HashMap;

use super::assignment::gated_assignment;
use super::kalman::{
    decay_velocity, initiate, predict, state_position, update as kalman_update, Measurement, State,
    StateCov,
};
use super::max_speed_for;
use super::tracklet::Tracklet;
use crate::inference::appearance::Appearance;
use crate::inference::detector::{DetectionClass, EDGE_MARGIN_BOX_HEIGHTS};
use crate::inference::smoother::max_interpolation_gap_frames;

/// Detection confidence above which a det joins the first (high) association
/// stage; equal to the sidecar's ByteTrack `track_activation_threshold`.
pub const DEFAULT_TRACK_ACTIVATION_THRESHOLD: f32 = 0.45;
/// Low-score dets below this never associate at all.
const SECOND_STAGE_MIN_SCORE: f32 = 0.1;
/// Additive slack (meters) on every gate, absorbing per-frame homography
/// projection error so a near-stationary player still matches at small `dt`.
pub(super) const MARGIN_M: f64 = 2.5;
/// Field-distance gates as a fraction of the per-detection physical envelope
/// (`max_speed · dt + MARGIN`). Stage 1 spans the whole envelope; the low-score
/// and unconfirmed stages are tighter.
const STAGE1_GATE: f64 = 1.0;
const SECOND_STAGE_GATE: f64 = 0.5;
const UNCONFIRMED_GATE: f64 = 0.7;
/// Max weight of the image-space IoU term in the ranking cost (scaled by
/// `static_factor`). Keeps field distance primary while letting box overlap
/// break ties between neighbouring players on a static camera.
const SHAPE_WEIGHT_MAX: f64 = 0.5;
/// Minimum box IoU required to associate on a fully static camera (scaled by
/// `static_factor`, so it relaxes to 0 as the camera moves). Mirrors image-space
/// ByteTrack's loose overlap requirement and stops a track grabbing a
/// non-overlapping neighbour when its own detection is missing.
const IOU_FLOOR_STATIC: f64 = 0.1;
/// Time constant (seconds) for decaying a **lost** track's velocity toward zero.
/// A crossing is a *short* occlusion in which the hidden player keeps running,
/// and two crossing players have opposite headings — the only cue separating two
/// same-team detections, and the one the old hard-zeroing threw away on the
/// first unmatched frame. At ~66 ms per processed frame (`frame_skip = 2`,
/// 30 fps) a 3-frame occlusion retains ≈51% of the velocity, while a 1-second
/// one retains ≈3.5%, i.e. the hold-position behaviour this replaced.
const LOST_TRACK_DECAY_TAU: f64 = 0.3;
/// Cost-unit margin below which two candidates count as indistinguishable.
///
/// The cost is `dnorm + 0.5·sf·(1 − IoU)` with `dnorm` spanning `[0, 1]` over
/// the physical envelope (`max_speed · dt + MARGIN_M`, ≈3.2–3.8 m at the frame
/// strides we run). 0.15 of that is ≈0.5 m — deliberately **the filter's own
/// measurement noise** (`kalman::MEAS_STD_M`): preferring one candidate over
/// another on a positional difference smaller than the noise in the position
/// estimate is a coin flip wearing a number, which is exactly what this
/// declines to do. The envelope is dominated by the constant `MARGIN_M`, so
/// this stays near 0.5 m across frame strides rather than drifting with `dt`.
///
/// Measured on a real attacking clip (110 frames, ~23 players/frame), unique
/// track ids by margin: 0.00 → 27, 0.04 → 29, 0.08 → 33, 0.15 → 33. The
/// fragmentation cost saturates by 0.08, so 0.15 buys wider ambiguity coverage
/// without paying more identities for it. `DBP_TRACK_DEBUG=1` logs the
/// abstention rate: **3.72%** of stage-1 rows on that clip with the jersey cue
/// disabled (re-measured on the current build; an earlier note said 6.1%, which
/// this run does not reproduce — trust the number the log prints).
const AMBIGUITY_MARGIN: f64 = 0.15;
/// How many consecutive frames one track may abstain before it must take its
/// best available candidate anyway.
///
/// It is not a tuned number: it is derived from what the post-pass interpolator
/// repairs, so an abstention can never leave a gap the smoother then refuses to
/// bridge. `smoother::interpolate_tracks` bridges
/// [`MAX_INTERPOLATION_GAP_S`](crate::inference::smoother::MAX_INTERPOLATION_GAP_S)
/// of real time, so this follows the same rate the lost buffer does and stays
/// one frame inside the window. Without the bound, two players running shoulder
/// to shoulder would strand each other's tracks indefinitely.
fn max_consecutive_abstain(processed_fps: f64) -> u32 {
    (max_interpolation_gap_frames(processed_fps).saturating_sub(1)).max(1) as u32
}
/// Cadence of the `DBP_TRACK_DEBUG` abstention line while a long clip runs. A
/// final line is always emitted when the tracker is dropped, so a clip shorter
/// than this interval still reports.
const ABSTAIN_LOG_EVERY_N_FRAMES: u64 = 300;
/// How long a track may stay lost before it is retired, **in seconds**.
///
/// It used to be a frame count (`≈ fps` frames, scaled by supervision's
/// `frame_rate / 30`), and a frame count silently changes meaning with the
/// pipeline's frame stride: the same 30 processed frames were 5 s at the old
/// `frame_skip = 5`, 2 s at the current 2, and 1 s under a `DBP_FRAME_SKIP=1`
/// comparison run. Occlusion tolerance is a property of the *game* — how long a
/// player can be hidden behind another and still be the same player — so it has
/// to be stated in the units the game is played in, or every stride change
/// quietly re-tunes it and no A/B against the stride is a single-variable
/// experiment.
///
/// 2.0 s is what `frame_skip = 2` on 30 fps footage has been producing all
/// along, so this preserves the behaviour everything else was tuned against
/// while making the other strides agree with it.
const LOST_TRACK_BUFFER_S: f64 = 2.0;
/// EMA weight of each new jersey observation in a track's appearance model.
/// Low enough that one bad frame (a tackle, a passing shadow) cannot repaint
/// the model, high enough that the model still follows a genuine change in what
/// the camera sees of the shirt over ~10 frames.
const APPEARANCE_EMA_ALPHA: f32 = 0.25;
/// Confident observations a track needs before its appearance model may decide
/// anything. A model built from one frame is a single sample of a distribution
/// that varies with pose and lighting; three is the point at which the EMA has
/// seen enough to be worth more than the abstention it would override.
///
/// Doubles as the cue's off switch when measuring: raising it beyond any clip's
/// frame count makes every model immature, which disables arbitration *and* the
/// kit check in [`ByteTracker::different_kits`] in one edit — that is how the
/// "cue off" row of the [`DECISIVE_SEPARATION`] table was produced.
const MIN_APPEARANCE_OBSERVATIONS: u32 = 3;
/// How much more the best candidate must resemble the track than the runner-up
/// before colour is allowed to break the tie. In Bhattacharyya units on the
/// 15-bin histogram, two shots of the *same* shirt sit above ~0.8 while two
/// different-team shirts sit below ~0.2, so a gap of 0.15 is comfortably
/// outside the same-shirt noise band and nowhere near the different-shirt
/// separation — it admits the opposite-team crossing and refuses the same-team
/// one, which is exactly the split this cue can honestly make.
///
/// Swept on the same attacking clip as [`AMBIGUITY_MARGIN`] (110 processed
/// frames), one release build per row:
///
/// | separation | abstention | groups resolved | track ids | tracked dets |
/// |------------|------------|-----------------|-----------|--------------|
/// | cue off    | 3.72%      | 0 / 87          | 33        | 2582         |
/// | 0.08       | 1.98%      | 23 / 71         | **31**    | 2620         |
/// | **0.15**   | 3.37%      | 25 / 105        | 33        | 2615         |
/// | 0.25       | 3.87%      | 4 / 96          | 33        | 2581         |
///
/// 0.08 halves abstention again but *loses two identities*, and a track count
/// that moves is the signature of one track absorbing another's detections —
/// the swap this whole mechanism exists to prevent, bought back at a discount.
/// 0.25 all but switches the cue off (4 groups). 0.15 recovers 33 detection
/// rows and a quarter of the ambiguous groups while leaving the identity count
/// exactly where abstention alone puts it, which is the only shape of win the
/// statistics can show: the *benefit* side — fewer swaps — leaves both tracks
/// full-length and is invisible here, so it needs the manual check instead.
const DECISIVE_SEPARATION: f64 = 0.15;
/// How much the winning candidate must resemble the track in absolute terms.
///
/// The separation alone would let the tracker pick between two shirts that
/// *both* look nothing like its model — the situation where the track's real
/// player is not in the group at all, and where "least dissimilar stranger"
/// is precisely the wrong answer. Requiring the winner to actually resemble the
/// track turns that case back into an abstention.
///
/// On the tuning clip this floor never bound: 0.40 and 0.60 produce identical
/// runs (3.37%, 25/105 groups, 33 ids), i.e. every winner the separation
/// admitted already resembled its track well above 0.60. It is kept at the
/// stricter value precisely because it costs nothing there — it is insurance
/// against the group whose real player is missing, which this clip happens not
/// to contain.
pub(super) const MIN_ABSOLUTE_SIMILARITY: f64 = 0.60;
/// Tracked↔lost pairs closer than this (meters) are the same object. Shared
/// with [`tracklet::can_merge`], which uses the identical criterion offline —
/// the two passes must agree on what "the same object" means, or the online
/// prune collapses a pair the offline connector then refuses to rejoin.
pub(super) const DUPLICATE_GATE_M: f64 = 0.5;
/// Cost stamped on an impossible pair (unprojectable, beyond the envelope, or
/// below the shape floor) — larger than any gate so `gated_assignment` drops it.
const INFEASIBLE: f64 = 1.0e6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrackState {
    Tracked,
    Lost,
    Removed,
}

/// Why a track ended. Attribution only — see [`TrackLife`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Death {
    /// Stayed lost past the buffer.
    Expired,
    /// Collapsed into a coincident track by [`ByteTracker::prune_duplicates`].
    PrunedDuplicate,
    /// An unconfirmed track that never got its second detection.
    UnconfirmedDiscarded,
    /// Still alive when the clip ran out.
    ClipEnd,
}

/// One finished track, reduced to what attribution and (later) offline tracklet
/// association need. Kept after the `Track` itself is dropped.
///
/// The point of the edge flags: a panning camera ends one track and starts
/// another every time a player crosses the frame boundary, and that is not the
/// tracker losing anyone. Only a track founded *away* from the border and ended
/// away from it represents a player the tracker actually dropped, so the raw
/// identity count says nothing on its own.
#[derive(Debug, Clone)]
struct TrackLife {
    /// The reported identity, which is what a bound effect holds and what the
    /// offline connector rewrites. `None` for a track that was never activated.
    external_id: Option<u32>,
    /// Whether this track ever reached the output.
    ///
    /// An `external_id` is *not* the test: with
    /// `minimum_consecutive_frames == 1` an id is minted the moment a track is
    /// founded, including for the many one-frame founding attempts that stage 3
    /// discards on the next frame. Counting those as identities inflated a first
    /// attribution run from 33 to 84 and turned 55 of them into phantom
    /// "fragments". Only an activated track was ever reported to the UI.
    was_activated: bool,
    /// The class the track was founded as, so the offline pass can refuse to
    /// join fragments of different things and can size its envelope on the
    /// right speed cap.
    cls: DetectionClass,
    first_frame: u64,
    last_frame: u64,
    first_field: [f64; 2],
    last_field: [f64; 2],
    first_edge_dist: f32,
    last_edge_dist: f32,
    death: Death,
    appearance: Option<Appearance>,
    appearance_obs: u32,
}

impl TrackLife {
    /// Born in open play: not the clip's first frame, and not at a border.
    fn born_mid_pitch(&self) -> bool {
        self.first_frame > 1 && self.first_edge_dist > EDGE_MARGIN_BOX_HEIGHTS
    }

    /// Ended in open play: not the clip running out, and not at a border.
    fn died_mid_pitch(&self) -> bool {
        self.death != Death::ClipEnd && self.last_edge_dist > EDGE_MARGIN_BOX_HEIGHTS
    }

    fn mature_appearance(&self) -> Option<&Appearance> {
        self.appearance
            .as_ref()
            .filter(|a| self.appearance_obs >= MIN_APPEARANCE_OBSERVATIONS && a.is_usable())
    }
}

/// One input detection: projected field point `(fx, fy)` in meters (None if the
/// projection was degenerate / off-field), the source-pixel box `tlbr` for the
/// shape discriminator, confidence, and the class whose speed cap sizes the
/// field gate.
#[derive(Debug, Clone, Copy)]
pub struct InputBox {
    pub field: Option<[f64; 2]>,
    pub tlbr: [f64; 4],
    pub score: f32,
    /// Sizes the physical envelope via [`max_speed_for`], and follows the track
    /// into [`Tracklet::cls`] so the offline pass gates on the same cap.
    pub cls: DetectionClass,
    /// Jersey colour sampled from this box, when the detector could take one.
    /// Data only — the tracker never reads pixels, which keeps it unit testable
    /// on synthetic histograms.
    pub appearance: Option<Appearance>,
    /// Distance to the nearest edge of the detectable region, in box heights —
    /// see [`Detection::edge_dist_boxes`]. Read only by track attribution,
    /// never by association.
    pub edge_dist_boxes: f32,
}

/// What the ambiguity check did over one association stage, accumulated across
/// a job. `DBP_TRACK_DEBUG=1` prints one line per stage from it.
#[derive(Debug, Clone, Copy, Default)]
struct AmbiguityStats {
    /// Rows offered to the stage, and how many of them abstained. A rate far
    /// above a few percent on ordinary play means the margin is too wide.
    rows: u64,
    abstained: u64,
    /// Ambiguous groups offered to arbitration, and how many colour actually
    /// decided. A resolution rate near zero means the descriptor is not earning
    /// its keep on this footage (kit clash, floodlights); a rate near one means
    /// `DECISIVE_SEPARATION` is too loose.
    offered: u64,
    resolved: u64,
    /// Groups colour declined, split by whether a stronger descriptor could
    /// have decided them: `visible` had usable patches on every member and
    /// simply did not separate (ReID's target), `no_evidence` held an unusable
    /// or immature model (ReID would abstain there too).
    unresolved_but_visible: u64,
    unresolved_no_evidence: u64,
}

impl AmbiguityStats {
    fn absorb(&mut self, frame: &AmbiguityStats) {
        self.rows += frame.rows;
        self.abstained += frame.abstained;
        self.offered += frame.offered;
        self.resolved += frame.resolved;
        self.unresolved_but_visible += frame.unresolved_but_visible;
        self.unresolved_no_evidence += frame.unresolved_no_evidence;
    }
}

/// One stage's outcome from [`ByteTracker::decline_ambiguous`]: which rows
/// abstained, which detections were caught up in an abstention (indices into
/// the frame's boxes), and the frame's contribution to the stage tally.
struct Declined {
    rows: Vec<bool>,
    dets: Vec<usize>,
    stats: AmbiguityStats,
}

struct Track {
    external_id: Option<u32>,
    state: TrackState,
    is_activated: bool,
    /// The class this track was founded as. Fixed for the track's life: a
    /// player does not become a ball, and letting the class follow whichever
    /// detection last matched would let one mislabelled frame widen the speed
    /// cap on the next.
    cls: DetectionClass,
    mean: State,
    cov: StateCov,
    /// Last associated source-pixel box, for the IoU shape term.
    last_tlbr: [f64; 4],
    score: f32,
    tracklet_len: u32,
    /// Last frame this track was updated (supervision's `frame_id` /
    /// `end_frame`).
    last_frame: u64,
    /// Consecutive frames this track has declined an ambiguous match. Reset by
    /// [`ByteTracker::associate`]; capped by [`max_consecutive_abstain`].
    consecutive_abstains: u32,
    /// ── Attribution only; nothing here feeds association. ──
    /// Frame this track was founded on, and where.
    first_frame: u64,
    first_field: [f64; 2],
    first_edge_dist: f32,
    /// Distance to the region boundary at the most recent associated box.
    last_edge_dist: f32,
    /// Why the track ended, set at whichever site marks it `Removed`.
    death: Option<Death>,
    /// EMA of the jersey colours this track has been seen wearing.
    appearance: Option<Appearance>,
    /// Confident observations behind `appearance`, gating maturity.
    appearance_obs: u32,
}

impl Track {
    fn field_pos(&self) -> [f64; 2] {
        state_position(&self.mean)
    }

    /// The appearance model, but only once it has seen enough to be worth
    /// overriding an abstention with.
    fn mature_appearance(&self) -> Option<&Appearance> {
        self.appearance
            .as_ref()
            .filter(|a| self.appearance_obs >= MIN_APPEARANCE_OBSERVATIONS && a.is_usable())
    }
}

pub struct ByteTracker {
    activation_threshold: f32,
    /// New tracks need score ≥ this (`activation_threshold + 0.1`).
    det_threshold: f32,
    max_time_lost: u64,
    /// Abstention ceiling for this job's processed rate — see
    /// [`max_consecutive_abstain`].
    max_consecutive_abstain: u32,
    minimum_consecutive_frames: u32,
    frame_id: u64,
    next_external_id: u32,
    tracks: Vec<Track>,
    /// Tuning instrumentation (`DBP_TRACK_DEBUG=1`) for the ambiguity check, one
    /// tally per stage that runs it — see [`AmbiguityStats`].
    stage1: AmbiguityStats,
    stage2: AmbiguityStats,
    /// Duplicate-prune count. `pruned_live` must stay at zero: it is the
    /// regression guard for the tie-break described on
    /// [`ByteTracker::prune_duplicates`], which used to evict the track holding
    /// this frame's detection. Kept reported rather than deleted so a future
    /// change to that rule shows up in the log instead of silently returning.
    pruned_live: u64,
    pruned_lost: u64,
    /// Every track that has ended, in the order they ended. Attribution reads
    /// it, and so does [`ByteTracker::finished_tracklets`], which is what the
    /// offline association pass runs on.
    lifecycle: Vec<TrackLife>,
    /// How often each frame period (in whole microseconds) has been seen, for
    /// turning a frame gap into seconds when deciding which fragment pairs are
    /// physically reachable.
    ///
    /// A tally rather than the most recent value, because the offline pass
    /// applies **one** number to the whole clip and the last frame is a bad
    /// place to read it from: `FootballTracker::dt_for` is an unclamped
    /// timestamp difference, so a scene cut, a decoder stall, or a short final
    /// frame lands an outlier there and rescales every physical gate at once —
    /// too large silently merges two different players, too small refuses every
    /// genuine rejoin. The mode is the exact frame period on a fixed-rate
    /// stream, and no number of outliers can move it.
    frame_periods: HashMap<u64, u32>,
    /// Frame period to report before any frame has been seen.
    fallback_dt: f64,
    /// Detections seen, and how many of them sat at the boundary of the
    /// detectable region. This pair is what separates "no track began or ended
    /// at an edge on this footage" from "the edge test cannot see anything" —
    /// two very different readings of the same zero, and the edge test has
    /// already silently returned zero twice for the second reason.
    boxes_seen: u64,
    boxes_at_edge: u64,
    debug_stats: bool,
}

impl ByteTracker {
    /// Mirror of the sidecar's construction (lost buffer / activation), now in
    /// field space.
    ///
    /// `processed_fps` is the rate frames actually reach the tracker — source
    /// fps divided by the pipeline's frame stride — **not** the video's own
    /// frame rate. Everything derived here is a duration, and a duration
    /// expressed in processed frames only means what it says if the rate is the
    /// processed one.
    pub fn for_football(processed_fps: f64) -> Self {
        Self::new(DEFAULT_TRACK_ACTIVATION_THRESHOLD, processed_fps, 1)
    }

    /// Start minting identities above `base` instead of from 1.
    ///
    /// Track ids are what a telestration effect stores to follow a player, and
    /// they are the *only* thing it stores. Re-tracking a clip wipes its rows
    /// and mints ids from 1 again, so every id an effect held was silently
    /// reassigned to whichever player the new run happened to found in that
    /// order — the effect then followed a stranger, which is worse than
    /// following nobody and is indistinguishable from a tracking bug.
    ///
    /// Continuing above the highest id the clip has ever used makes a stale
    /// binding dangle instead of alias. The effect resolves to nothing and
    /// hides, which is recoverable and can be reported; being quietly attached
    /// to the wrong player is neither.
    pub fn with_track_id_base(mut self, base: u32) -> Self {
        self.next_external_id = base;
        self
    }

    pub fn new(
        activation_threshold: f32,
        processed_fps: f64,
        minimum_consecutive_frames: u32,
    ) -> Self {
        let rate = processed_fps.max(1.0);
        Self {
            activation_threshold,
            det_threshold: activation_threshold + 0.1,
            max_time_lost: (LOST_TRACK_BUFFER_S * rate).round().max(1.0) as u64,
            max_consecutive_abstain: max_consecutive_abstain(rate),
            minimum_consecutive_frames: minimum_consecutive_frames.max(1),
            frame_id: 0,
            next_external_id: 0,
            tracks: Vec::new(),
            stage1: AmbiguityStats::default(),
            stage2: AmbiguityStats::default(),
            pruned_live: 0,
            pruned_lost: 0,
            lifecycle: Vec::new(),
            frame_periods: HashMap::new(),
            fallback_dt: 1.0 / rate,
            boxes_seen: 0,
            boxes_at_edge: 0,
            debug_stats: std::env::var_os("DBP_TRACK_DEBUG").is_some(),
        }
    }

    /// Advance one frame over `dt` seconds. `static_factor ∈ [0,1]` is how still
    /// the camera is this frame (1 = static → require box overlap; 0 = moving →
    /// pure field distance). Returns `ids[i]` = the activated track ID input
    /// detection `i` belongs to this frame, or `None`.
    pub fn update(&mut self, boxes: &[InputBox], dt: f64, static_factor: f64) -> Vec<Option<u32>> {
        self.frame_id += 1;
        if dt.is_finite() && dt > 0.0 {
            *self
                .frame_periods
                .entry((dt * 1e6).round() as u64)
                .or_insert(0) += 1;
        }
        self.boxes_seen += boxes.len() as u64;
        self.boxes_at_edge += boxes
            .iter()
            .filter(|b| b.edge_dist_boxes <= EDGE_MARGIN_BOX_HEIGHTS)
            .count() as u64;
        let sf = static_factor.clamp(0.0, 1.0);
        let mut ids: Vec<Option<u32>> = vec![None; boxes.len()];

        // ── Partition detections by score (strict comparisons — parity). ──
        let high: Vec<usize> = (0..boxes.len())
            .filter(|&i| boxes[i].score > self.activation_threshold)
            .collect();
        let second: Vec<usize> = (0..boxes.len())
            .filter(|&i| {
                boxes[i].score > SECOND_STAGE_MIN_SCORE
                    && boxes[i].score < self.activation_threshold
            })
            .collect();

        // ── Split live tracks: pool = activated-tracked + lost (predicted);
        //    unconfirmed tracks are matched separately and NOT predicted. ──
        let mut pool: Vec<usize> = Vec::new();
        let mut unconfirmed: Vec<usize> = Vec::new();
        for (t, track) in self.tracks.iter().enumerate() {
            match track.state {
                TrackState::Tracked if track.is_activated => pool.push(t),
                TrackState::Tracked => unconfirmed.push(t),
                TrackState::Lost => pool.push(t),
                TrackState::Removed => {}
            }
        }
        for &t in &pool {
            let track = &mut self.tracks[t];
            // A lost player is occluded, not stopped: decay the velocity toward
            // zero rather than discarding it, so a short occlusion (a crossing)
            // keeps the heading that tells two same-team players apart, while a
            // long one still converges to holding position.
            if track.state != TrackState::Tracked {
                let freshness = (-dt / LOST_TRACK_DECAY_TAU).exp();
                let (mean, cov) = decay_velocity(&track.mean, &track.cov, freshness);
                track.mean = mean;
                track.cov = cov;
            }
            let (mean, cov) = predict(&track.mean, &track.cov, dt);
            track.mean = mean;
            track.cov = cov;
        }

        // ── Stage 1: pool vs high-score detections (full envelope). ──
        let mut cost = hybrid_cost(self, &pool, boxes, &high, dt, sf, STAGE1_GATE);
        // Rows that will be matched under duress this frame: their appearance
        // model must not learn from a match it was forced into.
        let forced: Vec<bool> = pool
            .iter()
            .map(|&t| self.tracks[t].consecutive_abstains >= self.max_consecutive_abstain)
            .collect();
        let declined = self.decline_ambiguous(&pool, boxes, &high, &mut cost, &forced);
        self.stage1.absorb(&declined.stats);
        let abstained = declined.rows;
        // Detections caught up in an abstention, so they cannot go on to found a
        // brand-new identity below — see the founding loop.
        let mut abstained_dets = vec![false; boxes.len()];
        for det_idx in declined.dets {
            abstained_dets[det_idx] = true;
        }

        let stage1 = gated_assignment(
            &cost,
            pool.len(),
            high.len(),
            STAGE1_GATE + SHAPE_WEIGHT_MAX,
        );
        for &(pi, di) in &stage1.matches {
            let det_idx = high[di];
            ids[det_idx] = self.associate(pool[pi], &boxes[det_idx], !forced[pi]);
        }
        for &pi in &stage1.unmatched_rows {
            if abstained[pi] {
                self.tracks[pool[pi]].consecutive_abstains += 1;
            }
        }

        // ── Stage 2: still-unmatched *tracked* pool tracks vs low-score dets
        //    (tighter gate). ──
        // Kept as (pool row, track) so a row's stage-1 verdict — forced, or
        // already abstained this frame — is still known here.
        let r_rows: Vec<usize> = stage1
            .unmatched_rows
            .iter()
            .copied()
            .filter(|&pi| self.tracks[pool[pi]].state == TrackState::Tracked)
            .collect();
        let r_tracked: Vec<usize> = r_rows.iter().map(|&pi| pool[pi]).collect();
        let mut cost = hybrid_cost(self, &r_tracked, boxes, &second, dt, sf, SECOND_STAGE_GATE);
        // The same refusal as stage 1, for the same reason: Hungarian returns a
        // matching for a symmetric matrix too. This is where a crossing lands
        // once it has collapsed — two tracked players, and one weak box for the
        // pair of them. A row forced in stage 1 is still forced here.
        let forced2: Vec<bool> = r_rows.iter().map(|&pi| forced[pi]).collect();
        let declined = self.decline_ambiguous(&r_tracked, boxes, &second, &mut cost, &forced2);
        self.stage2.absorb(&declined.stats);
        let stage2 = gated_assignment(
            &cost,
            r_tracked.len(),
            second.len(),
            SECOND_STAGE_GATE + SHAPE_WEIGHT_MAX,
        );
        for &(ti, di) in &stage2.matches {
            let det_idx = second[di];
            // Low-score boxes are the blurred, half-occluded ones the appearance
            // model most needs to stay robust *against* — never learn from them.
            ids[det_idx] = self.associate(r_tracked[ti], &boxes[det_idx], false);
        }
        for &ti in &stage2.unmatched_rows {
            let track = &mut self.tracks[r_tracked[ti]];
            track.state = TrackState::Lost;
            // One abstention per frame, however many stages declined: the bound
            // is a count of frames, and stage 1 has already counted this one.
            if declined.rows[ti] && !abstained[r_rows[ti]] {
                track.consecutive_abstains += 1;
            }
        }

        // ── Unconfirmed tracks vs the high dets stage 1 left over. ──
        //
        // A detection stage 1 abstained on is withheld from everything that
        // follows. Having just declined to say *which* established track it is,
        // handing it to an unconfirmed track, or founding a fresh identity on
        // it, are both answers we know are wrong — and the second would mint an
        // identity per crossing. It stays unclaimed; the next frame picks it up
        // if it really is someone new.
        let remaining_high: Vec<usize> = stage1
            .unmatched_cols
            .iter()
            .map(|&di| high[di])
            .filter(|&det_idx| !abstained_dets[det_idx])
            .collect();
        let cost = hybrid_cost(
            self,
            &unconfirmed,
            boxes,
            &remaining_high,
            dt,
            sf,
            UNCONFIRMED_GATE,
        );
        let stage3 = gated_assignment(
            &cost,
            unconfirmed.len(),
            remaining_high.len(),
            UNCONFIRMED_GATE + SHAPE_WEIGHT_MAX,
        );
        for &(ui, di) in &stage3.matches {
            let det_idx = remaining_high[di];
            // An unconfirmed track taking a detection stage 1 left over is the
            // least certain association of the frame; it does not get to write
            // the evidence that justifies the next one.
            ids[det_idx] = self.associate(unconfirmed[ui], &boxes[det_idx], false);
        }
        for &ui in &stage3.unmatched_rows {
            self.tracks[unconfirmed[ui]].state = TrackState::Removed;
            self.tracks[unconfirmed[ui]].death = Some(Death::UnconfirmedDiscarded);
        }

        // ── New tracks from the dets nothing claimed (must be projectable). ──
        for &di in &stage3.unmatched_cols {
            // Abstained detections were already filtered out of
            // `remaining_high`, so nothing here can found an identity on one.
            let det_idx = remaining_high[di];
            let det = &boxes[det_idx];
            let Some(field) = det.field else { continue };
            if det.score < self.det_threshold {
                continue;
            }
            let (mean, cov) = initiate(&Measurement::new(field[0], field[1]));
            let is_activated = self.frame_id == 1;
            let external_id = (self.minimum_consecutive_frames == 1).then(|| {
                self.next_external_id += 1;
                self.next_external_id
            });
            self.tracks.push(Track {
                external_id,
                state: TrackState::Tracked,
                is_activated,
                cls: det.cls,
                mean,
                cov,
                last_tlbr: det.tlbr,
                score: det.score,
                tracklet_len: 0,
                last_frame: self.frame_id,
                consecutive_abstains: 0,
                // Seed the model from the founding detection when it is worth
                // having; an unusable patch leaves the track colour-blind until
                // a clean frame gives it one.
                appearance: det.appearance.filter(Appearance::is_usable),
                appearance_obs: u32::from(det.appearance.is_some_and(|a| a.is_usable())),
                first_frame: self.frame_id,
                first_field: field,
                first_edge_dist: det.edge_dist_boxes,
                last_edge_dist: det.edge_dist_boxes,
                death: None,
            });
            if is_activated {
                ids[det_idx] = external_id;
            }
        }

        // ── Expire lost tracks past the buffer. ──
        let (frame_id, max_lost) = (self.frame_id, self.max_time_lost);
        for track in &mut self.tracks {
            if track.state == TrackState::Lost && frame_id - track.last_frame > max_lost {
                track.state = TrackState::Removed;
                track.death = Some(Death::Expired);
            }
        }

        self.prune_duplicates();
        self.retire_removed();
        self.tracks.retain(|t| t.state != TrackState::Removed);
        self.log_abstain_rate(false);
        ids
    }

    /// Decline the matches one stage's matrix cannot justify, instead of
    /// letting the solver commit to the arbitrary optimum of a symmetric cost —
    /// but ask jersey colour first, since a group the *geometry* cannot separate
    /// is not necessarily a group without information in it.
    ///
    /// `rows` are track indices and `dets` detection indices, in the order
    /// `cost` was built over them. A row marked `forced` has already abstained
    /// up to `max_consecutive_abstain` frames: it is exempt from the unresolved
    /// case and takes its best candidate regardless.
    fn decline_ambiguous(
        &self,
        rows: &[usize],
        boxes: &[InputBox],
        dets: &[usize],
        cost: &mut [f64],
        forced: &[bool],
    ) -> Declined {
        let mut out = Declined {
            rows: vec![false; rows.len()],
            dets: Vec::new(),
            stats: AmbiguityStats {
                rows: rows.len() as u64,
                ..AmbiguityStats::default()
            },
        };
        for group in &ambiguous_groups(cost, rows.len(), dets.len(), AMBIGUITY_MARGIN) {
            // Groups are scanned from the *original* matrix and a cell can sit
            // in both a row group and a column group, so an earlier group may
            // already have struck part of this one. Re-read what is still
            // feasible before deciding anything: arbitrating over a struck cell
            // can name a winner that is no longer matchable, which leaves the
            // row with nothing while recording neither a resolution nor an
            // abstention — and a row that never records an abstention never
            // reaches `max_consecutive_abstain`, so its escape hatch is gone.
            let live: Vec<(usize, usize)> = group
                .iter()
                .copied()
                .filter(|&(ri, di)| cost[ri * dets.len() + di] < INFEASIBLE)
                .collect();
            // Fewer than two survivors means an earlier group already decided
            // this one; there is no longer a choice to make.
            if live.len() < 2 {
                continue;
            }
            out.stats.offered += 1;
            match self.arbitrate(rows, boxes, dets, &live) {
                // Colour decided. Strike only the losers, leaving the winner
                // matchable — including for a forced row, whose mandatory guess
                // this turns into an informed one. No abstention is recorded:
                // the ambiguity was resolved, not declined.
                Some(winner) => {
                    out.stats.resolved += 1;
                    for &(ri, di) in &live {
                        if (ri, di) != winner {
                            cost[ri * dets.len() + di] = INFEASIBLE;
                        }
                    }
                }
                // Colour cannot separate them either (same-team crossing, or an
                // unusable patch): abstain on the whole group, as without it.
                None => {
                    // Why colour failed decides whether a better descriptor
                    // would have helped: a group whose patches were all usable
                    // and simply did not separate is reachable by ReID, while
                    // one holding an unusable or immature model is not.
                    let all_usable = live.iter().all(|&(ri, di)| {
                        self.tracks[rows[ri]].mature_appearance().is_some()
                            && boxes[dets[di]]
                                .appearance
                                .filter(Appearance::is_usable)
                                .is_some()
                    });
                    if all_usable {
                        out.stats.unresolved_but_visible += 1;
                    } else {
                        out.stats.unresolved_no_evidence += 1;
                    }
                    for &(ri, di) in &live {
                        if forced[ri] {
                            continue;
                        }
                        cost[ri * dets.len() + di] = INFEASIBLE;
                        out.rows[ri] = true;
                        out.dets.push(dets[di]);
                    }
                }
            }
        }
        out.stats.abstained = out.rows.iter().filter(|&&a| a).count() as u64;
        out
    }

    /// Move every track marked `Removed` into the lifecycle log before `retain`
    /// drops it. A track without a recorded cause is a bug in whichever site
    /// marked it, so it is attributed as `Expired` and flagged in the report by
    /// its own count rather than silently blending in.
    ///
    /// Only *activated* tracks are kept, which every reader of the log already
    /// requires. That is not just tidiness: with
    /// `minimum_consecutive_frames == 1` most founding attempts are discarded
    /// by stage 3 on the very next frame — 55 of 88 on the tuning clip — and
    /// retaining them grows the log at a rate set by the frame count rather
    /// than the player count, for entries nothing will ever read.
    fn retire_removed(&mut self) {
        for track in &self.tracks {
            if track.state != TrackState::Removed || !track.is_activated {
                continue;
            }
            self.lifecycle.push(TrackLife {
                external_id: track.external_id,
                was_activated: track.is_activated,
                cls: track.cls,
                first_frame: track.first_frame,
                last_frame: track.last_frame,
                first_field: track.first_field,
                last_field: track.field_pos(),
                first_edge_dist: track.first_edge_dist,
                last_edge_dist: track.last_edge_dist,
                death: track.death.unwrap_or(Death::Expired),
                appearance: track.appearance,
                appearance_obs: track.appearance_obs,
            });
        }
    }

    /// Abstention-rate line for tuning [`AMBIGUITY_MARGIN`] on real footage.
    /// Silent unless `DBP_TRACK_DEBUG` is set. `final_line` forces an emit
    /// regardless of the periodic cadence.
    fn log_abstain_rate(&self, final_line: bool) {
        if !self.debug_stats || self.stage1.rows == 0 {
            return;
        }
        // Periodic while a long clip runs; always once at the end, since a
        // telestration clip can be far shorter than the reporting interval.
        if !final_line && self.frame_id % ABSTAIN_LOG_EVERY_N_FRAMES != 0 {
            return;
        }
        let tag = if final_line { " (final)" } else { "" };
        let frames = self.frame_id;
        for (stage, stats) in [("stage-1", &self.stage1), ("stage-2", &self.stage2)] {
            let pct = |part: u64, whole: u64| {
                if whole == 0 {
                    0.0
                } else {
                    part as f64 / whole as f64 * 100.0
                }
            };
            log::debug!(
                "unresolved {stage} groups: {} had usable patches on every member and \
                 still did not separate (a stronger descriptor's target), {} lacked \
                 usable evidence at all (out of reach for any descriptor)",
                stats.unresolved_but_visible,
                stats.unresolved_no_evidence,
            );
            log::debug!(
                "tracking abstention{tag}: {:.2}% ({}/{} {stage} rows over {frames} \
                 frames) margin={AMBIGUITY_MARGIN}; jersey arbitration: {}/{} groups \
                 resolved ({:.1}%) sep={DECISIVE_SEPARATION} \
                 min_sim={MIN_ABSOLUTE_SIMILARITY}",
                pct(stats.abstained, stats.rows),
                stats.abstained,
                stats.rows,
                stats.resolved,
                stats.offered,
                pct(stats.resolved, stats.offered),
            );
        }
        log::debug!(
            "duplicate prune{tag}: {} removed a lost track, {} removed a track \
             matched this frame",
            self.pruned_lost,
            self.pruned_live
        );
    }

    /// Match one track with one detection: Kalman-correct and update the
    /// lifecycle. Returns the ID to report (only when the track is activated).
    ///
    /// `learn_appearance` gates the jersey model: only a confident, unforced
    /// stage-1 match is evidence. Learning from anything weaker lets one guess
    /// launder itself into the model that justifies the next guess.
    fn associate(&mut self, t: usize, det: &InputBox, learn_appearance: bool) -> Option<u32> {
        if learn_appearance {
            if let Some(obs) = det.appearance.filter(Appearance::is_usable) {
                let track = &mut self.tracks[t];
                track.appearance = Some(match track.appearance {
                    Some(model) => model.blend(&obs, APPEARANCE_EMA_ALPHA),
                    None => obs,
                });
                track.appearance_obs += 1;
            }
        }
        let track = &mut self.tracks[t];
        let was_tracked = track.state == TrackState::Tracked;
        if let Some([fx, fy]) = det.field {
            let (mean, cov) = kalman_update(&track.mean, &track.cov, &Measurement::new(fx, fy));
            track.mean = mean;
            track.cov = cov;
        }
        track.last_tlbr = det.tlbr;
        track.score = det.score;
        track.last_frame = self.frame_id;
        track.last_edge_dist = det.edge_dist_boxes;
        track.state = TrackState::Tracked;
        track.consecutive_abstains = 0;
        if was_tracked {
            track.tracklet_len += 1;
            if track.tracklet_len == self.minimum_consecutive_frames {
                track.is_activated = true;
            }
        } else {
            track.tracklet_len = 0; // re-activation from Lost
        }
        if track.is_activated && track.external_id.is_none() {
            self.next_external_id += 1;
            track.external_id = Some(self.next_external_id);
        }
        track.is_activated.then_some(track.external_id).flatten()
    }

    /// Ask jersey colour to pick a winner out of one ambiguous group.
    ///
    /// A group shares either a row (one track, several candidate detections) or
    /// a column (several tracks contesting one detection), so scoring every
    /// member as `similarity(track model, detection descriptor)` covers both
    /// without a special case: in a row group the model is the constant, in a
    /// column group the descriptor is.
    ///
    /// `Some(winner)` only when the evidence is decisive on all four counts —
    /// every member usable, every model mature, the winner clear of the
    /// runner-up by [`DECISIVE_SEPARATION`], and the winner itself above
    /// [`MIN_ABSOLUTE_SIMILARITY`]. Anything less is `None`, which abstains.
    /// One unusable member disqualifies the whole group: a comparison against a
    /// candidate we cannot see is not a comparison.
    fn arbitrate(
        &self,
        rows: &[usize],
        boxes: &[InputBox],
        dets: &[usize],
        group: &[(usize, usize)],
    ) -> Option<(usize, usize)> {
        if group.len() < 2 {
            return None;
        }
        let mut best: Option<((usize, usize), f64)> = None;
        let mut runner_up = f64::NEG_INFINITY;
        for &(pi, di) in group {
            let model = self.tracks[rows[pi]].mature_appearance()?;
            let obs = boxes[dets[di]].appearance.filter(Appearance::is_usable)?;
            let score = model.similarity(&obs);
            match best {
                Some((_, top)) if top >= score => runner_up = runner_up.max(score),
                Some((_, top)) => {
                    runner_up = runner_up.max(top);
                    best = Some(((pi, di), score));
                }
                None => best = Some(((pi, di), score)),
            }
        }
        let (winner, top) = best?;
        (top >= MIN_ABSOLUTE_SIMILARITY && top - runner_up >= DECISIVE_SEPARATION).then_some(winner)
    }

    /// Whether two tracks are wearing decisively different kits, and so are not
    /// the same object however close their field positions are.
    ///
    /// This matters precisely when arbitration has *succeeded*: the winner of a
    /// contested box becomes Tracked at the field position where the occluded
    /// loser's prediction still sits, which is the exact shape
    /// [`Self::prune_duplicates`] exists to collapse. Collapsing it here would
    /// delete the hidden player one frame after colour correctly refused to
    /// confuse them. Two mature, disagreeing models are the one piece of
    /// evidence that separates "one object seen twice" from "two players in the
    /// same place", which during a crossing is what this always is.
    fn different_kits(&self, a: usize, b: usize) -> bool {
        match (
            self.tracks[a].mature_appearance(),
            self.tracks[b].mature_appearance(),
        ) {
            (Some(x), Some(y)) => x.similarity(y) < MIN_ABSOLUTE_SIMILARITY,
            // No mature evidence either way — behave as if there were no cue.
            _ => false,
        }
    }

    /// supervision's `remove_duplicate_tracks`, in field space: a tracked and a
    /// lost track of the **same kind of object**, within `DUPLICATE_GATE_M`
    /// meters, are the same object — keep the **tracked** one — unless their
    /// kits say they are two players.
    ///
    /// The class check is not decoration. A ball sitting at a dribbling
    /// player's feet is inside the gate for most of a possession, and
    /// [`Self::different_kits`] cannot object: `detector::sample_appearance`
    /// deliberately takes no descriptor from a ball, so every pair involving one
    /// reads as "no evidence either way" and the prune goes ahead. Measured
    /// through `update`, a tracked ball killed an occluded player on the third
    /// frame of the occlusion — with `Death::PrunedDuplicate`, two seconds
    /// short of the lost buffer that was supposed to hold the identity, and out
    /// of reach of the offline connector, which is never offered a fragment
    /// that was pruned rather than expired.
    ///
    /// [`same_kind_of_object`] draws this boundary in all three places that
    /// need it — here, in [`hybrid_cost`]'s gate, and in
    /// [`tracklet::can_merge`] offline. They have to agree: an object the
    /// online prune collapses is one the offline pass will never see.
    ///
    /// supervision resolves the pair by tracklet length, keeping whichever has
    /// lived longer. Ported literally, that let a stale lost track evict one
    /// carrying a detection from this very frame (and it did so on ties too,
    /// since the comparison was `age_a > age_b`). Measured on the tuning clip
    /// that was **8 of 13** prune decisions. Evicting the live track is the
    /// wrong way round on the evidence: the survivor cannot continue on its own,
    /// it has to re-associate onto the detection it just displaced, and until it
    /// does the overlay has a hole.
    ///
    /// Keeping the live one instead cost nothing measurable and helped
    /// elsewhere — unique track ids unchanged at 33, tracked detections 2615 →
    /// 2611, while ambiguous groups fell 105 → 75 and the stage-1 abstention
    /// rate 3.37% → 2.44%, because the evictions had themselves been creating
    /// contested lost-vs-detection pairs.
    ///
    /// Note what this does *not* fix: the clip still yields ~33 identities for
    /// ~24 players. The excess is not caused by these evictions — that was the
    /// hypothesis, and this change refutes it by removing them without moving
    /// the count. Recovering an occluded player's *original* id needs the
    /// offline tracklet association, not a better tie-break here.
    fn prune_duplicates(&mut self) {
        let tracked: Vec<usize> = (0..self.tracks.len())
            .filter(|&t| self.tracks[t].state == TrackState::Tracked)
            .collect();
        let lost: Vec<usize> = (0..self.tracks.len())
            .filter(|&t| self.tracks[t].state == TrackState::Lost)
            .collect();
        for &a in &tracked {
            for &b in &lost {
                if !same_kind_of_object(self.tracks[a].cls, self.tracks[b].cls) {
                    continue;
                }
                if self.different_kits(a, b) {
                    continue;
                }
                if field_distance(self.tracks[a].field_pos(), self.tracks[b].field_pos())
                    < DUPLICATE_GATE_M
                {
                    // The lost track always loses: `a` holds a detection from
                    // this frame, `b` holds only a prediction.
                    self.pruned_lost += 1;
                    self.tracks[b].state = TrackState::Removed;
                    self.tracks[b].death = Some(Death::PrunedDuplicate);
                }
            }
        }
    }
}

/// Emit the job's final statistics. Dropping the tracker is the end of the job,
/// and it needs no plumbing through the pipeline to observe it.
impl Drop for ByteTracker {
    fn drop(&mut self) {
        self.log_abstain_rate(true);
        self.log_attribution();
    }
}

impl ByteTracker {
    /// Explain the identity count instead of just reporting it.
    ///
    /// A clip yielding ~33 ids for ~24 players looks like the tracker losing
    /// people nine times. It may equally be the camera panning: every player
    /// who crosses the frame boundary legitimately ends one track and begins
    /// another. This splits the two, because only the first is a loss — and
    /// only losses are the offline association pass's to rejoin.
    fn log_attribution(&mut self) {
        if !self.debug_stats {
            return;
        }
        // Fold the still-live tracks in, so the report covers every identity.
        let mut lives = self.lifecycle.clone();
        for track in &self.tracks {
            lives.push(TrackLife {
                external_id: track.external_id,
                was_activated: track.is_activated,
                cls: track.cls,
                first_frame: track.first_frame,
                last_frame: track.last_frame,
                first_field: track.first_field,
                last_field: track.field_pos(),
                first_edge_dist: track.first_edge_dist,
                last_edge_dist: track.last_edge_dist,
                death: Death::ClipEnd,
                appearance: track.appearance,
                appearance_obs: track.appearance_obs,
            });
        }
        // Identities only: a track that never activated never reached the UI.
        lives.retain(|l| l.was_activated);
        if lives.is_empty() {
            return;
        }

        // The distribution, not just a count over one threshold: a bare zero
        // cannot distinguish "nothing was near an edge" from "the measurement
        // is blind", and this measurement has been blind twice already.
        let mut dists: Vec<f32> = lives
            .iter()
            .flat_map(|l| [l.first_edge_dist, l.last_edge_dist])
            .filter(|d| d.is_finite())
            .collect();
        dists.sort_by(|a, b| a.total_cmp(b));
        let pct = |q: f64| {
            dists
                .get(((dists.len() as f64 - 1.0) * q).round() as usize)
                .copied()
                .unwrap_or(f32::NAN)
        };
        log::debug!(
            "edge distances at track starts/ends, in box heights (n={}): \
             min {:.2}, p10 {:.2}, median {:.2}, max {:.2}; \
             {}/{} detections overall were within {EDGE_MARGIN_BOX_HEIGHTS} of a boundary",
            dists.len(),
            dists.first().copied().unwrap_or(f32::NAN),
            pct(0.10),
            pct(0.50),
            dists.last().copied().unwrap_or(f32::NAN),
            self.boxes_at_edge,
            self.boxes_seen,
        );

        // Split by class. What matters here is how many *players* the tracker
        // loses, and a combined line cannot answer that: on the 2026-08-24 clip
        // it reported 5 fragments, of which 4 were the ball and one a referee —
        // zero players.
        let people: Vec<TrackLife> = lives
            .iter()
            .filter(|l| l.cls != DetectionClass::Ball)
            .cloned()
            .collect();
        let balls: Vec<TrackLife> = lives
            .iter()
            .filter(|l| l.cls == DetectionClass::Ball)
            .cloned()
            .collect();
        for (label, group) in [("players", &people), ("ball", &balls)] {
            if group.is_empty() {
                continue;
            }
            self.log_attribution_for(label, group);
        }
    }

    /// The birth × death breakdown for one class of identity.
    ///
    /// Reported per class rather than in aggregate because the two answer
    /// different questions and only one of them is the reason this machinery
    /// exists. A lost *player* is a bound effect that stops resolving; a
    /// fragmented *ball* is a statistic. Mixed together, four ball fragments
    /// read as "the tracker lost five people" — which is what the combined line
    /// said on 2026-08-24, when it had in fact lost none.
    fn log_attribution_for(&self, label: &str, lives: &[TrackLife]) {
        let born_start = lives.iter().filter(|l| l.first_frame <= 1).count();
        let born_edge = lives
            .iter()
            .filter(|l| l.first_frame > 1 && l.first_edge_dist <= EDGE_MARGIN_BOX_HEIGHTS)
            .count();
        let born_open = lives.iter().filter(|l| l.born_mid_pitch()).count();
        let died_clip_end = lives.iter().filter(|l| l.death == Death::ClipEnd).count();
        let died_edge = lives
            .iter()
            .filter(|l| l.death != Death::ClipEnd && l.last_edge_dist <= EDGE_MARGIN_BOX_HEIGHTS)
            .count();
        let died_open = lives.iter().filter(|l| l.died_mid_pitch()).count();
        let by_cause = |d: Death| lives.iter().filter(|l| l.death == d).count();

        // The one pairing that means the tracker lost somebody: founded in open
        // play *and* ended in open play. Everything else has an innocent
        // explanation available.
        let fragments = lives
            .iter()
            .filter(|l| l.born_mid_pitch() && l.died_mid_pitch())
            .count();

        log::debug!(
            "track attribution [{label}]: {} identities — births: {born_start} at \
             clip start, {born_edge} entering a frame edge, {born_open} in open \
             play; deaths: {died_clip_end} at clip end, {died_edge} leaving a \
             frame edge, {died_open} in open play (causes: {} expired, {} pruned \
             duplicate, {} unconfirmed); FRAGMENTS (open play → open play): \
             {fragments}",
            lives.len(),
            by_cause(Death::Expired),
            by_cause(Death::PrunedDuplicate),
            by_cause(Death::UnconfirmedDiscarded),
        );
    }

    /// Every finished identity, as the offline connector needs it.
    ///
    /// Folds the still-live tracks in, so a clip that ends mid-play does not
    /// silently drop the players who were on screen when it stopped. Only
    /// activated tracks are included — one that never reached the output is
    /// not an identity anything could be bound to — and the appearance is
    /// filtered for maturity here so a `None` downstream unambiguously means
    /// "no evidence".
    pub fn finished_tracklets(&self) -> Vec<Tracklet> {
        let live = self.tracks.iter().map(|t| TrackLife {
            external_id: t.external_id,
            was_activated: t.is_activated,
            cls: t.cls,
            first_frame: t.first_frame,
            last_frame: t.last_frame,
            first_field: t.first_field,
            last_field: t.field_pos(),
            first_edge_dist: t.first_edge_dist,
            last_edge_dist: t.last_edge_dist,
            death: Death::ClipEnd,
            appearance: t.appearance,
            appearance_obs: t.appearance_obs,
        });
        self.lifecycle
            .iter()
            .cloned()
            .chain(live)
            .filter(|l| l.was_activated)
            .filter_map(|l| {
                Some(Tracklet {
                    id: l.external_id?,
                    cls: l.cls,
                    first_frame: l.first_frame,
                    last_frame: l.last_frame,
                    start_field: l.first_field,
                    end_field: l.last_field,
                    appearance: l.mature_appearance().copied(),
                })
            })
            .collect()
    }

    /// Seconds per processed frame, for turning a frame gap into a distance
    /// the offline pass can check against the speed cap.
    ///
    /// The **most frequent** period seen, not the most recent — see
    /// [`Self::frame_periods`] for why the last frame is the wrong place to
    /// read this. Ties go to the shorter period, which keeps the answer
    /// deterministic (`HashMap` iteration order is not) and errs toward the
    /// tighter physical envelope, i.e. toward refusing a merge rather than
    /// inventing one.
    pub fn frame_period(&self) -> f64 {
        self.frame_periods
            .iter()
            .max_by_key(|&(&micros, &count)| (count, std::cmp::Reverse(micros)))
            .map(|(&micros, _)| micros as f64 / 1e6)
            .unwrap_or(self.fallback_dt)
    }
}

fn field_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

/// Whether two classes can describe one object — a track and the detection it
/// is offered, or two tracks a prune is about to collapse.
///
/// Applied in **three** places, which must agree: [`hybrid_cost`]'s association
/// gate, [`ByteTracker::prune_duplicates`], and [`tracklet::can_merge`] offline.
/// The prune is the one that is easy to forget and the most expensive to get
/// wrong — it *deletes* an identity outright, where the other two merely decline
/// to connect one.
///
/// The only hard boundary is ball versus person. The detector's three person
/// classes disagree with themselves constantly — a goalkeeper leaving the area
/// reads as a player, a referee near the touchline reads as either — and
/// refusing those would fragment every track that changes label for one frame,
/// for no benefit: they are all people moving at people speeds, and the field
/// gate already governs them identically.
///
/// The ball is the opposite case in every respect. It is an order of magnitude
/// smaller, it is the one class with a different speed cap, and a person track
/// that reaches it does not come back — the ball keeps moving, so the track
/// follows it away from the player it was supposed to be. Nothing in the
/// geometric cost prevented this before: the shape term is one weighted IoU
/// among several, and a track will happily accept a box a quarter the height of
/// its last one if the field distance is small enough.
fn same_kind_of_object(track: DetectionClass, det: DetectionClass) -> bool {
    (track == DetectionClass::Ball) == (det == DetectionClass::Ball)
}

fn iou(a: [f64; 4], b: [f64; 4]) -> f64 {
    let ix = (a[2].min(b[2]) - a[0].max(b[0])).max(0.0);
    let iy = (a[3].min(b[3]) - a[1].max(b[1])).max(0.0);
    let inter = ix * iy;
    let union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

/// Cost matrix over (tracks × selected dets). Feasible iff the field distance is
/// within `dnorm_gate · envelope` AND (for a *tracked* row on a static camera)
/// the boxes overlap at least `IOU_FLOOR_STATIC · static_factor`. The ranking
/// cost is the normalized field distance plus a static-weighted `(1 − IoU)`
/// shape penalty; infeasible pairs are `INFEASIBLE`.
///
/// # Why a lost row is priced against a reference IoU
///
/// A lost track's `last_tlbr` predates the occlusion, so its overlap is not
/// evidence about this frame — see [`reference_iou`]. The obvious response is to
/// drop the shape term for those rows, and that is wrong in a way that is easy
/// to miss: Hungarian minimizes the cost *matrix*, so the term has to mean the
/// same thing in every row. A row with no penalty is not neutral, it is
/// structurally cheaper by up to `SHAPE_WEIGHT_MAX`, and a lost track would
/// outbid the tracked track that is holding the very detection in question.
/// Worse, the gap it wins by (up to 0.5) exceeds [`AMBIGUITY_MARGIN`], so the
/// abstention check reads the pair as *decided* and never offers it to
/// arbitration — a silent swap through the one path built to prevent swaps.
///
/// So the term stays in every row; only where the overlap comes from changes. A
/// lost row is charged this frame's *typical* overlap among tracked rows, which
/// leaves it neither discounted nor punished for evidence it cannot supply.
#[allow(clippy::too_many_arguments)]
fn hybrid_cost(
    tracker: &ByteTracker,
    track_indices: &[usize],
    boxes: &[InputBox],
    det_indices: &[usize],
    dt: f64,
    static_factor: f64,
    dnorm_gate: f64,
) -> Vec<f64> {
    // Pass 1: the geometry of every pair, and whether the gates admit it. The
    // reference overlap has to be known before any cost can be written, and it
    // is a property of the whole matrix rather than of one pair.
    let mut cells: Vec<Option<(f64, f64)>> =
        Vec::with_capacity(track_indices.len() * det_indices.len());
    let mut tracked_overlaps: Vec<f64> = Vec::new();
    for &t in track_indices {
        let tp = tracker.tracks[t].field_pos();
        let t_box = tracker.tracks[t].last_tlbr;
        let t_cls = tracker.tracks[t].cls;
        let is_tracked = tracker.tracks[t].state == TrackState::Tracked;
        // The IoU *floor* still applies to tracked rows only: it is a hard
        // "these boxes are not the same object" test, and a stale box cannot
        // make that claim. This is separate from the ranking term below.
        let iou_floor = if is_tracked {
            IOU_FLOOR_STATIC * static_factor
        } else {
            0.0
        };
        for &d in det_indices {
            let cell = match boxes[d].field {
                Some(fp) if same_kind_of_object(t_cls, boxes[d].cls) => {
                    // The cap belongs to the **track**, not the detection: the
                    // question is how far *this object* could have moved. Read
                    // off the detection it let a player track reach a ball
                    // detection under the ball's 40 m/s envelope — ~3.8 m
                    // instead of ~2.9 m at these frame strides — which is how a
                    // bound track walked off its player onto the ball on the
                    // 2026-08-23 clip (track 2, frames 58→63: box height 52 px
                    // collapsing to 14 px while sliding ~30 px/frame). The class
                    // gate above now makes the two caps agree anyway; this says
                    // which one is meant, so they cannot drift apart again.
                    let envelope = max_speed_for(t_cls) * dt + MARGIN_M;
                    let dnorm = field_distance(tp, fp) / envelope.max(1e-6);
                    let ov = iou(t_box, boxes[d].tlbr);
                    if dnorm > dnorm_gate || ov < iou_floor {
                        None
                    } else {
                        if is_tracked {
                            tracked_overlaps.push(ov);
                        }
                        Some((dnorm, ov))
                    }
                }
                _ => None,
            };
            cells.push(cell);
        }
    }

    // Pass 2: price every admitted pair on the same scale.
    let reference = reference_iou(&mut tracked_overlaps);
    let mut cost = Vec::with_capacity(cells.len());
    for (i, cell) in cells.iter().enumerate() {
        let row = i / det_indices.len().max(1);
        let is_tracked = tracker.tracks[track_indices[row]].state == TrackState::Tracked;
        cost.push(match cell {
            Some((dnorm, ov)) => {
                let shape = if is_tracked { *ov } else { reference };
                dnorm + SHAPE_WEIGHT_MAX * static_factor * (1.0 - shape)
            }
            None => INFEASIBLE,
        });
    }
    cost
}

/// The overlap a lost row is charged for, given this frame's feasible tracked
/// overlaps. Consumes the slice's order (it sorts in place).
///
/// The median rather than a tuned constant, because the right value is a
/// property of the footage and moves with it: tight boxes on a still camera
/// overlap ~0.9 frame to frame, a jittery hand-held shot at range far less, and
/// a constant picked on one clip would re-introduce the very bias it was meant
/// to remove on another. The median is also robust to the handful of near-zero
/// overlaps that any frame with a crossing contains.
///
/// With no feasible tracked pair at all there is nothing to calibrate against —
/// only lost rows are competing, so they are all charged alike and the term
/// cancels out of every comparison. `1.0` (no penalty) keeps the numbers
/// smallest in that case.
fn reference_iou(tracked_overlaps: &mut [f64]) -> f64 {
    if tracked_overlaps.is_empty() {
        return 1.0;
    }
    tracked_overlaps.sort_by(|a, b| a.total_cmp(b));
    tracked_overlaps[tracked_overlaps.len() / 2]
}

/// The (row, col) groups the cost matrix cannot justify: entries sitting within
/// `margin` of their row's — or their column's — best feasible cost, when at
/// least two candidates are that close.
///
/// This is the "decline to guess" half of McByte's regulated association.
/// Hungarian always returns *a* matching, so without this the solver silently
/// commits to the arbitrary optimum of a matrix holding no information about
/// which assignment is right — exactly the state of things when two same-team
/// players cross and both the field distance and the box overlap go symmetric.
/// The caller stamps these pairs `INFEASIBLE`, so the track simply goes
/// unmatched (and lost) for the frame instead of taking a coin-flip identity.
///
/// Rows *and* columns are scanned because the two failure shapes differ: one
/// track with two plausible detections (an occluded player reappearing between
/// two candidates), and one detection contested by two tracks (a crossing pair
/// collapsing onto the single box that is still visible).
/// Returned as **groups** rather than a flat pair list because the arbitrator
/// has to choose *within* one — which candidate of these two is the red shirt
/// is a question that only exists relative to the others in its group. A cell
/// can belong to both a row group and a column group; strikes from each simply
/// accumulate, which is the same outcome the flat form produced.
fn ambiguous_groups(
    cost: &[f64],
    n_rows: usize,
    n_cols: usize,
    margin: f64,
) -> Vec<Vec<(usize, usize)>> {
    let mut groups = Vec::new();
    for r in 0..n_rows {
        let row = (0..n_cols)
            .map(move |c| (r, c))
            .filter(|&(r, c)| cost[r * n_cols + c] < INFEASIBLE);
        groups.extend(tied_group(cost, n_cols, margin, row));
    }
    for c in 0..n_cols {
        let col = (0..n_rows)
            .map(move |r| (r, c))
            .filter(|&(r, c)| cost[r * n_cols + c] < INFEASIBLE);
        groups.extend(tied_group(cost, n_cols, margin, col));
    }
    groups
}

/// Every candidate in one line (a row or a column) sitting within `margin` of
/// that line's best cost — but only when at least two of them do, since a
/// single feasible candidate is never ambiguous however weak it is.
fn tied_group(
    cost: &[f64],
    n_cols: usize,
    margin: f64,
    line: impl Iterator<Item = (usize, usize)> + Clone,
) -> Option<Vec<(usize, usize)>> {
    let best = line
        .clone()
        .map(|(r, c)| cost[r * n_cols + c])
        .min_by(|a, b| a.total_cmp(b))?;
    let tied: Vec<(usize, usize)> = line
        .filter(|&(r, c)| cost[r * n_cols + c] - best < margin)
        .collect();
    (tied.len() >= 2).then_some(tied)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DT: f64 = 0.033;
    /// 10 px per meter, so a field point maps to a 20×40 px box for tests.
    fn box_for(fx: f64, fy: f64) -> [f64; 4] {
        let (cx, cy) = (fx * 10.0, fy * 10.0);
        [cx - 10.0, cy - 20.0, cx + 10.0, cy + 20.0]
    }

    fn player_at(fx: f64, fy: f64, score: f32) -> InputBox {
        InputBox {
            field: Some([fx, fy]),
            tlbr: box_for(fx, fy),
            score,
            cls: DetectionClass::Player,
            appearance: None,
            edge_dist_boxes: f32::INFINITY,
        }
    }

    /// `player_at` in a given kit.
    fn player_wearing(fx: f64, fy: f64, kit: Appearance) -> InputBox {
        InputBox {
            appearance: Some(kit),
            ..player_at(fx, fy, 0.9)
        }
    }

    /// A synthetic descriptor with all its mass in one bin — two different bins
    /// give similarity 0, the same bin gives 1, which is the cleanest way to
    /// state "different kits" / "same kit" in a tracker test.
    fn kit(bin: usize, reliability: f32) -> Appearance {
        let mut hist = [0.0f32; crate::inference::appearance::APPEARANCE_BINS];
        hist[bin] = 1.0;
        Appearance {
            hist,
            reliability,
            pixels: 200,
        }
    }

    const RED: usize = 0;
    const BLUE: usize = 6;
    /// Comfortably above `MIN_VALID_FRACTION`.
    const CLEAN: f32 = 0.9;

    /// The flat pair list the group scan used to return, for the tests that
    /// assert on which cells get struck.
    fn ambiguous_pairs(
        cost: &[f64],
        n_rows: usize,
        n_cols: usize,
        margin: f64,
    ) -> Vec<(usize, usize)> {
        let mut pairs: Vec<(usize, usize)> = ambiguous_groups(cost, n_rows, n_cols, margin)
            .into_iter()
            .flatten()
            .collect();
        pairs.sort_unstable();
        pairs.dedup();
        pairs
    }

    // Static camera unless a test says otherwise.
    const STATIC: f64 = 1.0;
    const MOVING: f64 = 0.0;

    #[test]
    fn single_target_keeps_one_id() {
        let mut tracker = ByteTracker::for_football(30.0);
        let mut seen = Vec::new();
        for k in 0..10 {
            let ids = tracker.update(&[player_at(10.0 + 0.2 * k as f64, 34.0, 0.9)], DT, STATIC);
            seen.push(ids[0]);
        }
        assert!(seen[0].is_some());
        let id = seen[0].unwrap();
        assert!(seen.iter().all(|s| *s == Some(id)), "{seen:?}");
    }

    #[test]
    fn panning_camera_keeps_identity() {
        // Stationary player, moving camera: the pixel box would sweep the frame,
        // but the field point is fixed and the shape term is disabled (MOVING),
        // so the ID is rock-stable on field distance alone.
        let mut tracker = ByteTracker::for_football(30.0);
        let mut seen = Vec::new();
        for _ in 0..15 {
            let ids = tracker.update(&[player_at(52.5, 34.0, 0.9)], DT, MOVING);
            seen.push(ids[0]);
        }
        let id = seen[0].unwrap();
        assert!(seen.iter().all(|s| *s == Some(id)), "id churn: {seen:?}");
    }

    #[test]
    fn static_track_does_not_steal_nonoverlapping_neighbour() {
        // Two players ~2 m apart (within the field envelope). Player A's
        // detection drops for a frame; on a STATIC camera the shape floor must
        // stop A's track grabbing B's non-overlapping box.
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id_a = None;
        let mut id_b = None;
        for _ in 0..5 {
            let ids = tracker.update(
                &[player_at(20.0, 34.0, 0.9), player_at(22.0, 34.0, 0.9)],
                DT,
                STATIC,
            );
            id_a = ids[0];
            id_b = ids[1];
        }
        let (id_a, id_b) = (id_a.unwrap(), id_b.unwrap());
        assert_ne!(id_a, id_b);
        // A missing this frame; only B present. A must NOT take B's box.
        let ids = tracker.update(&[player_at(22.0, 34.0, 0.9)], DT, STATIC);
        assert_eq!(ids[0], Some(id_b), "B keeps its own id");
    }

    #[test]
    fn mid_clip_new_detection_does_not_shift_ids() {
        let mut tracker = ByteTracker::for_football(30.0);
        let a = |k: f64| player_at(20.0 + 0.1 * k, 20.0, 0.9);
        let b = |k: f64| player_at(60.0 + 0.1 * k, 50.0, 0.9);
        let mut id_a = None;
        let mut id_b = None;
        for k in 0..4 {
            let ids = tracker.update(&[a(k as f64), b(k as f64)], DT, STATIC);
            id_a = ids[0];
            id_b = ids[1];
        }
        let (id_a, id_b) = (id_a.unwrap(), id_b.unwrap());
        assert_ne!(id_a, id_b);

        let ids = tracker.update(&[player_at(90.0, 10.0, 0.9), a(4.0), b(4.0)], DT, STATIC);
        assert_eq!(ids[0], None); // newcomer: no ID on its first frame
        assert_eq!(ids[1], Some(id_a));
        assert_eq!(ids[2], Some(id_b));

        let ids = tracker.update(&[player_at(90.0, 10.0, 0.9), a(5.0), b(5.0)], DT, STATIC);
        assert!(ids[0].is_some());
        assert_ne!(ids[0], Some(id_a));
        assert_ne!(ids[0], Some(id_b));
        assert_eq!(ids[1], Some(id_a));
        assert_eq!(ids[2], Some(id_b));
    }

    #[test]
    fn implausible_jump_founds_new_identity() {
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id = None;
        for _ in 0..5 {
            id = tracker.update(&[player_at(10.0, 34.0, 0.9)], DT, STATIC)[0];
        }
        let id = id.unwrap();
        let mut ids = tracker.update(&[player_at(50.0, 34.0, 0.9)], DT, STATIC);
        if ids[0].is_none() {
            ids = tracker.update(&[player_at(50.0, 34.0, 0.9)], DT, STATIC);
        }
        assert!(ids[0].is_some());
        assert_ne!(ids[0], Some(id));
    }

    #[test]
    fn low_score_detection_extends_track_via_second_stage() {
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id = None;
        for k in 0..4 {
            id = tracker.update(&[player_at(10.0 + 0.1 * k as f64, 34.0, 0.9)], DT, STATIC)[0];
        }
        let id = id.unwrap();
        let ids = tracker.update(&[player_at(10.5, 34.0, 0.3)], DT, STATIC);
        assert_eq!(ids[0], Some(id));
    }

    /// Two established players two metres apart, standing still.
    fn two_standing_players(tracker: &mut ByteTracker) -> (u32, u32) {
        let (mut a, mut b) = (None, None);
        for _ in 0..4 {
            let ids = tracker.update(
                &[player_at(10.0, 34.0, 0.9), player_at(12.0, 34.0, 0.9)],
                DT,
                STATIC,
            );
            (a, b) = (ids[0], ids[1]);
        }
        (a.unwrap(), b.unwrap())
    }

    #[test]
    fn contested_low_score_detection_is_not_awarded_arbitrarily() {
        // The crossing after it has collapsed: both players' confident boxes are
        // gone and one weak box sits exactly between them. Stage 2 used to hand
        // it to whichever track the solver happened to prefer.
        let mut tracker = ByteTracker::for_football(30.0);
        let (id_a, id_b) = two_standing_players(&mut tracker);

        let ids = tracker.update(&[player_at(11.0, 34.0, 0.3)], DT, STATIC);
        assert_eq!(ids[0], None, "a symmetric low-score box must go unclaimed");
        assert_eq!(tracker.stage2.abstained, 2);
        assert!(tracker
            .tracks
            .iter()
            .all(|t| t.state == TrackState::Lost && t.consecutive_abstains == 1));

        // Both come back as themselves once they are separable again.
        let ids = tracker.update(
            &[player_at(10.0, 34.0, 0.9), player_at(12.0, 34.0, 0.9)],
            DT,
            STATIC,
        );
        assert_eq!(ids, vec![Some(id_a), Some(id_b)]);
    }

    #[test]
    fn declining_in_both_stages_counts_as_one_abstention() {
        // A confident box and a weak one, both exactly between the two players:
        // each stage declines, and the bound must still read "one frame".
        let mut tracker = ByteTracker::for_football(30.0);
        two_standing_players(&mut tracker);

        let ids = tracker.update(
            &[player_at(11.0, 34.0, 0.9), player_at(11.0, 34.0, 0.3)],
            DT,
            STATIC,
        );
        assert_eq!(ids, vec![None, None]);
        assert_eq!(tracker.stage1.abstained, 2);
        assert_eq!(tracker.stage2.abstained, 2);
        assert!(tracker.tracks.iter().all(|t| t.consecutive_abstains == 1));
    }

    #[test]
    fn a_row_forced_in_stage_one_stays_forced_in_stage_two() {
        // Out of abstentions: the escape hatch has to open in whichever stage
        // the track's only candidate turns up in, or two players shoulder to
        // shoulder behind a weak box strand each other indefinitely.
        let mut tracker = ByteTracker::for_football(30.0);
        let (id_a, id_b) = two_standing_players(&mut tracker);
        let bound = tracker.max_consecutive_abstain;
        for track in &mut tracker.tracks {
            track.consecutive_abstains = bound;
        }

        let ids = tracker.update(&[player_at(11.0, 34.0, 0.3)], DT, STATIC);
        assert!(
            ids[0] == Some(id_a) || ids[0] == Some(id_b),
            "a forced row takes its best candidate: {ids:?}"
        );
        assert_eq!(tracker.stage2.abstained, 0);
    }

    #[test]
    fn sub_threshold_score_never_creates_a_track() {
        let mut tracker = ByteTracker::for_football(30.0);
        for _ in 0..5 {
            let ids = tracker.update(&[player_at(10.0, 34.0, 0.5)], DT, STATIC);
            assert_eq!(ids[0], None);
        }
    }

    #[test]
    fn unprojectable_detection_gets_no_id() {
        let mut tracker = ByteTracker::for_football(30.0);
        let off = InputBox {
            field: None,
            tlbr: [0.0, 0.0, 10.0, 10.0],
            score: 0.9,
            cls: DetectionClass::Player,
            appearance: None,
            edge_dist_boxes: f32::INFINITY,
        };
        for _ in 0..5 {
            let ids = tracker.update(&[off], DT, STATIC);
            assert_eq!(ids[0], None);
        }
    }

    #[test]
    fn occlusion_reassociates_same_id() {
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id = None;
        for k in 0..5 {
            id = tracker.update(&[player_at(10.0 + 0.1 * k as f64, 34.0, 0.9)], DT, STATIC)[0];
        }
        let id = id.unwrap();
        for _ in 0..3 {
            assert!(tracker.update(&[], DT, STATIC).is_empty());
        }
        // Reappears at ~the last position → boxes overlap → same identity.
        let ids = tracker.update(&[player_at(10.5, 34.0, 0.9)], DT, STATIC);
        assert_eq!(ids[0], Some(id));
    }

    const MARGIN: f64 = 0.15;

    #[test]
    fn clear_winner_is_not_ambiguous() {
        // Each row and each column has one obvious candidate.
        let cost = vec![0.05, 0.90, 0.90, 0.05];
        assert!(ambiguous_pairs(&cost, 2, 2, MARGIN).is_empty());
    }

    #[test]
    fn tied_row_is_suppressed() {
        // One track, two detections it cannot tell apart.
        let cost = vec![0.10, 0.18];
        assert_eq!(ambiguous_pairs(&cost, 1, 2, MARGIN), vec![(0, 0), (0, 1)]);
    }

    #[test]
    fn tied_column_is_suppressed() {
        // Two tracks contesting one detection — the crossing-pair shape, which a
        // row-only scan would miss entirely.
        let cost = vec![0.10, 0.18];
        assert_eq!(ambiguous_pairs(&cost, 2, 1, MARGIN), vec![(0, 0), (1, 0)]);
    }

    #[test]
    fn lone_feasible_candidate_is_never_ambiguous() {
        // A weak but *unopposed* candidate is still a decision the matrix can
        // justify; only competition creates ambiguity.
        let cost = vec![0.9, INFEASIBLE];
        assert!(ambiguous_pairs(&cost, 1, 2, MARGIN).is_empty());
    }

    #[test]
    fn all_infeasible_row_is_a_no_op() {
        let cost = vec![INFEASIBLE, INFEASIBLE];
        assert!(ambiguous_pairs(&cost, 1, 2, MARGIN).is_empty());
    }

    #[test]
    fn only_the_tied_pairs_are_suppressed() {
        // Row 0 is undecidable; row 1 has a clear winner and must survive.
        let cost = vec![0.10, 0.18, INFEASIBLE, INFEASIBLE, INFEASIBLE, 0.05];
        assert_eq!(ambiguous_pairs(&cost, 2, 3, MARGIN), vec![(0, 0), (0, 1)]);
    }

    #[test]
    fn short_occlusion_keeps_heading() {
        let mut tracker = ByteTracker::for_football(30.0);
        // ~6 m/s along +x, long enough for the filter to converge on velocity.
        for k in 0..20 {
            tracker.update(
                &[player_at(10.0 + 6.0 * DT * k as f64, 34.0, 0.9)],
                DT,
                STATIC,
            );
        }
        let before = tracker.tracks[0].field_pos()[0];
        for _ in 0..3 {
            tracker.update(&[], DT, STATIC);
        }
        let vx = tracker.tracks[0].mean[2];
        assert!(vx > 1.0, "heading discarded during occlusion: vx {vx}");
        let after = tracker.tracks[0].field_pos()[0];
        assert!(
            after > before + 0.3,
            "prediction did not coast: {before} → {after}"
        );
    }

    #[test]
    fn long_occlusion_converges_to_holding_position() {
        let mut tracker = ByteTracker::for_football(30.0);
        for k in 0..20 {
            tracker.update(
                &[player_at(10.0 + 6.0 * DT * k as f64, 34.0, 0.9)],
                DT,
                STATIC,
            );
        }
        let lost_at = tracker.tracks[0].field_pos()[0];
        let mut previous = lost_at;
        let mut last_step = f64::INFINITY;
        for _ in 0..25 {
            tracker.update(&[], DT, STATIC);
            let now = tracker.tracks[0].field_pos()[0];
            last_step = now - previous;
            previous = now;
        }
        // Undecayed, 25 frames at 6 m/s would drift ~5 m and never settle.
        assert!(last_step < 0.05, "still creeping after ~0.8 s: {last_step}");
        assert!(
            previous - lost_at < 3.0,
            "unbounded drift: {}",
            previous - lost_at
        );
    }

    #[test]
    fn crossing_players_do_not_swap_identities() {
        // Two same-team players converge, are briefly represented by a single
        // visible detection at the meeting point (the occluded one is not
        // detected), then separate having passed each other. Both cues the
        // matrix has — field distance and box overlap — go symmetric at the
        // crossing, so the solver has nothing to go on and must decline.
        let mut tracker = ByteTracker::for_football(30.0);
        let a = |t: f64| player_at(20.0 + 0.1 * t, 34.0, 0.9);
        let b = |t: f64| player_at(24.0 - 0.1 * t, 34.0, 0.9);

        let mut id_a = None;
        let mut id_b = None;
        for t in 0..18 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            id_a = ids[0];
            id_b = ids[1];
        }
        let (id_a, id_b) = (id_a.unwrap(), id_b.unwrap());
        assert_ne!(id_a, id_b);

        // Crossing: one box for both players (t = 18..21).
        for _ in 18..22 {
            tracker.update(&[player_at(22.0, 34.0, 0.9)], DT, STATIC);
        }

        // Separated again — A is now the right-hand player, B the left-hand one.
        let mut final_a = None;
        let mut final_b = None;
        for t in 22..40 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            final_a = ids[0];
            final_b = ids[1];
        }
        assert_ne!(
            final_a,
            Some(id_b),
            "A came out of the crossing wearing B's identity"
        );
        assert_ne!(
            final_b,
            Some(id_a),
            "B came out of the crossing wearing A's identity"
        );
        assert_eq!(
            final_a,
            Some(id_a),
            "A lost its identity across the crossing"
        );
        assert_eq!(
            final_b,
            Some(id_b),
            "B lost its identity across the crossing"
        );
    }

    #[test]
    fn prolonged_ambiguity_does_not_strand_a_track() {
        // Two tracks permanently contesting one detection midway between them:
        // abstention must be bounded, or neither ever matches again.
        let mut tracker = ByteTracker::for_football(30.0);
        for _ in 0..5 {
            tracker.update(
                &[player_at(20.0, 34.0, 0.9), player_at(20.4, 34.0, 0.9)],
                DT,
                STATIC,
            );
        }
        let mut matched_at = None;
        for k in 0..(max_consecutive_abstain(30.0) + 3) {
            let ids = tracker.update(&[player_at(20.2, 34.0, 0.9)], DT, STATIC);
            if ids[0].is_some() && matched_at.is_none() {
                matched_at = Some(k);
            }
        }
        assert!(
            matched_at.is_some(),
            "both tracks abstained forever on a permanently ambiguous detection"
        );
    }

    #[test]
    fn abstained_detection_does_not_found_a_new_identity() {
        // Two tracks, then a single detection midway between them: undecidable.
        // Declining the match must not let the freed detection conclude "this is
        // a new player" — that is the opposite of what abstaining means.
        // Asserted on minted IDs, not surviving tracks, because
        // `prune_duplicates` masks the nearby cases while the ID is still gone.
        let mut tracker = ByteTracker::for_football(30.0);
        for _ in 0..5 {
            tracker.update(
                &[player_at(20.0, 34.0, 0.9), player_at(20.4, 34.0, 0.9)],
                DT,
                STATIC,
            );
        }
        let before = tracker.next_external_id;
        tracker.update(&[player_at(20.2, 34.0, 0.9)], DT, STATIC);
        assert_eq!(
            tracker.next_external_id, before,
            "abstention minted a new identity for a contested detection"
        );
    }

    #[test]
    fn abstain_bound_stays_within_interpolatable_gap_at_every_rate() {
        // The abstain cap is only safe because the post-pass interpolator
        // bridges the gap it leaves. Both are now derived from one duration, so
        // the relationship has to hold at every rate the pipeline can produce —
        // which is exactly what a fixed frame count could not guarantee.
        for processed_fps in [7.5, 10.0, 15.0, 30.0, 60.0] {
            let abstain = max_consecutive_abstain(processed_fps) as u64;
            let bridge = max_interpolation_gap_frames(processed_fps);
            assert!(
                abstain < bridge,
                "at {processed_fps} fps, {abstain} abstentions leave a gap the \
                 smoother (max {bridge}) cannot bridge"
            );
        }
    }

    /// The shipping configuration keeps the value it was tuned at, so this is a
    /// removal of stride-dependence rather than a retune.
    #[test]
    fn the_shipping_rate_keeps_five_abstentions() {
        // 30 fps footage at `frame_skip = 2`.
        assert_eq!(max_consecutive_abstain(15.0), 5);
    }

    #[test]
    fn the_abstain_bound_tracks_the_rate_like_the_lost_buffer_does() {
        assert!(max_consecutive_abstain(30.0) > max_consecutive_abstain(15.0));
        assert!(max_consecutive_abstain(0.0) >= 1, "must never reach zero");
    }

    // ── Jersey-colour arbitration ────────────────────────────────────────────

    /// Two well-separated tracks seeded over `frames` confident frames, so
    /// their appearance models mature without ever being ambiguous.
    fn two_tracks(kits: [Option<Appearance>; 2], frames: usize) -> ByteTracker {
        let mut tracker = ByteTracker::for_football(30.0);
        for _ in 0..frames {
            tracker.update(
                &[
                    InputBox {
                        appearance: kits[0],
                        ..player_at(20.0, 34.0, 0.9)
                    },
                    InputBox {
                        appearance: kits[1],
                        ..player_at(40.0, 34.0, 0.9)
                    },
                ],
                DT,
                STATIC,
            );
        }
        tracker
    }

    /// A descriptor spreading its mass over several bins, for the cases that
    /// need a *partial* resemblance rather than a clean match or mismatch.
    fn mixed_kit(bins: &[(usize, f32)], reliability: f32) -> Appearance {
        let mut hist = [0.0f32; crate::inference::appearance::APPEARANCE_BINS];
        for &(bin, mass) in bins {
            hist[bin] = mass;
        }
        Appearance {
            hist,
            reliability,
            pixels: 200,
        }
    }

    /// Offer one group to arbitration with both tracks and both detections in
    /// play — `pool` and `high` are identities here.
    fn arbitrate_pair(
        tracker: &ByteTracker,
        dets: &[InputBox],
        group: &[(usize, usize)],
    ) -> Option<(usize, usize)> {
        let pool: Vec<usize> = (0..tracker.tracks.len()).collect();
        let high: Vec<usize> = (0..dets.len()).collect();
        tracker.arbitrate(&pool, dets, &high, group)
    }

    #[test]
    fn opposite_team_crossing_keeps_both_identities_without_abstaining() {
        // Same geometry as `crossing_players_do_not_swap_identities` — both
        // players collapsing onto one visible box — but in different kits, so
        // the cue the geometry lacks is right there in the detection.
        let mut tracker = ByteTracker::for_football(30.0);
        let (red, blue) = (kit(RED, CLEAN), kit(BLUE, CLEAN));
        let a = |t: f64| player_wearing(20.0 + 0.1 * t, 34.0, red);
        let b = |t: f64| player_wearing(24.0 - 0.1 * t, 34.0, blue);

        let (mut id_a, mut id_b) = (None, None);
        for t in 0..18 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            id_a = ids[0];
            id_b = ids[1];
        }
        let (id_a, id_b) = (id_a.unwrap(), id_b.unwrap());
        assert_ne!(id_a, id_b);

        // Crossing: only the red player is visible at the meeting point. The
        // box is contested, but only one track wears red.
        for _ in 18..22 {
            let ids = tracker.update(&[player_wearing(22.0, 34.0, red)], DT, STATIC);
            assert_eq!(ids[0], Some(id_a), "the red box went to the blue player");
        }

        let (mut final_a, mut final_b) = (None, None);
        for t in 22..40 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            final_a = ids[0];
            final_b = ids[1];
        }
        assert_eq!(
            final_a,
            Some(id_a),
            "A lost its identity across the crossing"
        );
        assert_eq!(
            final_b,
            Some(id_b),
            "B lost its identity across the crossing"
        );
        assert_eq!(
            tracker.stage1.abstained, 0,
            "colour was decisive throughout, so nothing should have abstained"
        );
        assert!(
            tracker.stage1.resolved > 0,
            "the crossing never reached arbitration"
        );
    }

    #[test]
    fn same_team_crossing_still_abstains() {
        // Identical kits: the cue exists but says nothing, and the tracker must
        // fall back on declining exactly as it does with no cue at all.
        let mut tracker = ByteTracker::for_football(30.0);
        let red = kit(RED, CLEAN);
        let a = |t: f64| player_wearing(20.0 + 0.1 * t, 34.0, red);
        let b = |t: f64| player_wearing(24.0 - 0.1 * t, 34.0, red);

        let (mut id_a, mut id_b) = (None, None);
        for t in 0..18 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            id_a = ids[0];
            id_b = ids[1];
        }
        let (id_a, id_b) = (id_a.unwrap(), id_b.unwrap());
        for _ in 18..22 {
            tracker.update(&[player_wearing(22.0, 34.0, red)], DT, STATIC);
        }
        let (mut final_a, mut final_b) = (None, None);
        for t in 22..40 {
            let ids = tracker.update(&[a(t as f64), b(t as f64)], DT, STATIC);
            final_a = ids[0];
            final_b = ids[1];
        }
        assert!(
            tracker.stage1.abstained > 0,
            "a same-team crossing must still abstain — colour cannot separate it"
        );
        assert_eq!(final_a, Some(id_a));
        assert_eq!(final_b, Some(id_b));
    }

    #[test]
    fn colour_beats_the_geometric_preference_inside_an_ambiguous_group() {
        // The contested detection is marginally closer to B, but wears A's kit.
        // Geometry cannot justify either (that is what makes the group
        // ambiguous), so the tie is colour's to break — and it must break it
        // toward the kit, not toward the fractionally shorter distance.
        let (red, blue) = (kit(RED, CLEAN), kit(BLUE, CLEAN));
        let tracker = two_tracks([Some(red), Some(blue)], 6);
        let dets = [InputBox {
            appearance: Some(red),
            ..player_at(20.1, 34.0, 0.9)
        }];
        assert_eq!(
            arbitrate_pair(&tracker, &dets, &[(0, 0), (1, 0)]),
            Some((0, 0))
        );
    }

    #[test]
    fn unreliable_descriptor_disqualifies_the_group() {
        let (red, blue) = (kit(RED, CLEAN), kit(BLUE, CLEAN));
        let tracker = two_tracks([Some(red), Some(blue)], 6);
        // One candidate's patch was mostly grass: comparing against a shirt we
        // could not see is not a comparison.
        let dets = [
            InputBox {
                appearance: Some(red),
                ..player_at(20.1, 34.0, 0.9)
            },
            InputBox {
                appearance: Some(kit(BLUE, 0.1)),
                ..player_at(20.2, 34.0, 0.9)
            },
        ];
        assert_eq!(arbitrate_pair(&tracker, &dets, &[(0, 0), (0, 1)]), None);
    }

    #[test]
    fn immature_model_does_not_arbitrate() {
        let (red, blue) = (kit(RED, CLEAN), kit(BLUE, CLEAN));
        // Two confident frames — one short of maturity.
        let tracker = two_tracks([Some(red), Some(blue)], 2);
        let dets = [InputBox {
            appearance: Some(red),
            ..player_at(20.1, 34.0, 0.9)
        }];
        assert_eq!(arbitrate_pair(&tracker, &dets, &[(0, 0), (1, 0)]), None);
    }

    #[test]
    fn a_gap_between_two_poor_matches_is_not_decisive() {
        // Both candidates look wrong; one merely looks less wrong. That is the
        // shape of "the real player is not in this group", where awarding the
        // identity to the least dissimilar stranger is the wrong answer.
        let tracker = two_tracks([Some(kit(RED, CLEAN)), Some(kit(BLUE, CLEAN))], 6);
        let dets = [
            InputBox {
                appearance: Some(mixed_kit(&[(RED, 0.30), (3, 0.70)], CLEAN)),
                ..player_at(20.1, 34.0, 0.9)
            },
            InputBox {
                appearance: Some(mixed_kit(&[(RED, 0.05), (3, 0.95)], CLEAN)),
                ..player_at(20.2, 34.0, 0.9)
            },
        ];
        // Similarities ≈ 0.55 and 0.22: separated by well over the margin, but
        // the winner is below the absolute floor.
        assert_eq!(arbitrate_pair(&tracker, &dets, &[(0, 0), (0, 1)]), None);
    }

    #[test]
    fn clear_geometric_winner_survives_a_kit_mismatch() {
        // The "never overrides geometry" invariant: an unambiguous row never
        // reaches arbitration, so a mis-sampled colour cannot veto it.
        let mut tracker = ByteTracker::for_football(30.0);
        let red = kit(RED, CLEAN);
        let mut id = None;
        for k in 0..6 {
            id = tracker.update(
                &[player_wearing(10.0 + 0.1 * k as f64, 34.0, red)],
                DT,
                STATIC,
            )[0];
        }
        let id = id.unwrap();
        let ids = tracker.update(&[player_wearing(10.6, 34.0, kit(BLUE, CLEAN))], DT, STATIC);
        assert_eq!(
            ids[0],
            Some(id),
            "colour vetoed a match the geometry decided outright"
        );
    }

    #[test]
    fn colour_cannot_revive_an_infeasible_pair() {
        // Beyond the physical envelope, in exactly the right shirt.
        let mut tracker = ByteTracker::for_football(30.0);
        let red = kit(RED, CLEAN);
        let mut id = None;
        for _ in 0..6 {
            id = tracker.update(&[player_wearing(10.0, 34.0, red)], DT, STATIC)[0];
        }
        let id = id.unwrap();
        let mut ids = tracker.update(&[player_wearing(50.0, 34.0, red)], DT, STATIC);
        if ids[0].is_none() {
            ids = tracker.update(&[player_wearing(50.0, 34.0, red)], DT, STATIC);
        }
        assert!(ids[0].is_some());
        assert_ne!(ids[0], Some(id), "a matching kit teleported the identity");
    }

    /// A track placed directly at a field point, for exercising
    /// `prune_duplicates` without having to steer the whole association
    /// pipeline into a coincident pair.
    fn seeded_track(external_id: u32, state: TrackState, pos: [f64; 2], last_frame: u64) -> Track {
        let (mean, cov) = initiate(&Measurement::new(pos[0], pos[1]));
        Track {
            external_id: Some(external_id),
            state,
            is_activated: true,
            cls: DetectionClass::Player,
            mean,
            cov,
            last_tlbr: box_for(pos[0], pos[1]),
            score: 0.9,
            tracklet_len: 1,
            last_frame,
            consecutive_abstains: 0,
            appearance: None,
            appearance_obs: 0,
            first_frame: 1,
            first_field: pos,
            first_edge_dist: f32::INFINITY,
            last_edge_dist: f32::INFINITY,
            death: None,
        }
    }

    #[test]
    fn a_player_track_never_walks_onto_the_ball() {
        // The 2026-08-23 field report: a spotlight bound to a player slid onto
        // the ball. Two things let it. Nothing forbade a person track taking a
        // ball detection, and the gate was sized on the *detection's* speed cap
        // — so the ball's 40 m/s handed a player track an envelope roughly four
        // times its own. Evidence from that clip (track 2, frames 58→63): box
        // height 52 px collapsing to 14 px while sliding ~30 px/frame.
        let mut tracker = ByteTracker::for_football(30.0);
        tracker.frame_id = 20;
        tracker
            .tracks
            .push(seeded_track(1, TrackState::Tracked, [20.0, 34.0], 20));

        // Half a metre away — well inside every envelope and overlapping the
        // track's own box, so distance and shape both say yes and the class
        // rule is the only thing that can say no.
        let ball = InputBox {
            cls: DetectionClass::Ball,
            ..player_at(20.5, 34.0, 0.9)
        };
        let cost = hybrid_cost(
            &tracker,
            &[0],
            &[ball],
            &[0],
            1.0 / 30.0,
            STATIC,
            STAGE1_GATE,
        );
        assert_eq!(
            cost[0], INFEASIBLE,
            "a player track was offered a ball detection"
        );

        // The converse, so the rule is a boundary and not a blanket ban: a
        // person track still takes a person detection at the same distance.
        tracker.tracks[0].cls = DetectionClass::Goalkeeper;
        let person = player_at(20.5, 34.0, 0.9);
        let cost = hybrid_cost(
            &tracker,
            &[0],
            &[person],
            &[0],
            1.0 / 30.0,
            STATIC,
            STAGE1_GATE,
        );
        assert!(
            cost[0] < INFEASIBLE,
            "a goalkeeper track refused a player detection — the detector's \
             person labels disagree constantly and must not fragment tracks"
        );
    }

    #[test]
    fn only_ball_versus_person_is_an_incompatible_pairing() {
        assert!(same_kind_of_object(
            DetectionClass::Player,
            DetectionClass::Referee
        ));
        assert!(same_kind_of_object(
            DetectionClass::Ball,
            DetectionClass::Ball
        ));
        assert!(!same_kind_of_object(
            DetectionClass::Player,
            DetectionClass::Ball
        ));
        assert!(!same_kind_of_object(
            DetectionClass::Ball,
            DetectionClass::Goalkeeper
        ));
    }

    #[test]
    fn a_lost_row_does_not_outbid_the_tracked_row_holding_the_detection() {
        // The regression: dropping the shape term from lost rows (their
        // `last_tlbr` is stale) made those rows structurally cheaper than every
        // row that *does* carry evidence, so a lost track outbid the tracked
        // track sitting on the detection. And it won by more than
        // AMBIGUITY_MARGIN, so the abstention check read the pair as decided
        // and never offered it to arbitration — a silent swap straight through
        // the machinery built to stop swaps.
        //
        // The tracked track is deliberately given an *imperfect* overlap, which
        // is the ordinary case: a player moves between frames, so this frame's
        // box never lands exactly on last frame's.
        let mut tracker = ByteTracker::for_football(30.0);
        tracker.frame_id = 20;
        let mut tracked = seeded_track(1, TrackState::Tracked, [20.0, 34.0], 20);
        tracked.last_tlbr = box_for(19.0, 34.0);
        tracker.tracks.push(tracked);
        // Lost slightly further away — so on field distance alone it is the
        // *worse* candidate, and only a missing penalty could let it win.
        tracker
            .tracks
            .push(seeded_track(2, TrackState::Lost, [20.6, 34.0], 15));

        let det = player_at(20.0, 34.0, 0.9);
        let cost = hybrid_cost(
            &tracker,
            &[0, 1],
            &[det],
            &[0],
            1.0 / 30.0,
            STATIC,
            STAGE1_GATE,
        );
        let (tracked_cost, lost_cost) = (cost[0], cost[1]);
        assert!(tracked_cost < INFEASIBLE && lost_cost < INFEASIBLE, "gated");
        assert!(
            tracked_cost < lost_cost,
            "the lost row outbid the row holding the detection: \
             tracked {tracked_cost:.3} vs lost {lost_cost:.3}"
        );
    }

    #[test]
    fn frame_period_ignores_an_outlier_at_the_end_of_the_clip() {
        // The offline pass applies one period to the whole clip, and reading it
        // from the last frame put a scene cut or a decoder stall in charge of
        // every physical gate: a 2 s "frame" widens the merge envelope from
        // ~6 m to ~24 m, which is most of a pitch.
        let mut tracker = ByteTracker::for_football(30.0);
        assert_eq!(
            tracker.frame_period(),
            1.0 / 30.0,
            "no frames seen yet: report the nominal rate"
        );
        for _ in 0..40 {
            tracker.update(&[], 1.0 / 15.0, STATIC);
        }
        tracker.update(&[], 2.0, STATIC);
        assert!(
            (tracker.frame_period() - 1.0 / 15.0).abs() < 1e-6,
            "one stall rewrote the clip's frame period: {}",
            tracker.frame_period()
        );
    }

    #[test]
    fn reference_iou_is_the_median_of_this_frames_tracked_overlaps() {
        // The value a lost row is charged. A constant would have to be right
        // for both a locked-off camera (overlaps near 1) and a shaky one
        // (overlaps near 0); the median simply follows the footage.
        assert_eq!(reference_iou(&mut [0.9, 0.1, 0.8]), 0.8);
        // Robust to the near-zero overlaps any frame with a crossing contains.
        assert_eq!(reference_iou(&mut [0.0, 0.0, 0.7, 0.75, 0.8]), 0.7);
        // Nothing to calibrate against: charge nothing, since with only lost
        // rows competing the term is identical everywhere and cancels out.
        assert_eq!(reference_iou(&mut []), 1.0);
    }

    #[test]
    fn duplicate_prune_keeps_the_track_matched_this_frame() {
        // The regression: the ported tie-break compared tracklet ages, so a
        // stale lost track evicted the one holding this frame's detection —
        // 8 of 13 prune decisions on the tuning clip. Whatever the ages say,
        // the live track is the one with evidence.
        // The lost track's staleness is varied across the cases the old
        // age comparison keyed on — longer-lived, exactly tied, shorter-lived.
        // None of them may take the live track now.
        for (label, lost_last) in [
            ("long-lived lost track", 14u64),
            ("recently lost track", 19),
            ("lost this frame", 20),
        ] {
            let mut tracker = ByteTracker::for_football(30.0);
            tracker.frame_id = 20;
            tracker
                .tracks
                .push(seeded_track(1, TrackState::Tracked, [20.0, 34.0], 20));
            // Coincident in field space, well inside DUPLICATE_GATE_M.
            tracker
                .tracks
                .push(seeded_track(2, TrackState::Lost, [20.2, 34.0], lost_last));

            tracker.prune_duplicates();

            assert_eq!(
                tracker.tracks[0].state,
                TrackState::Tracked,
                "{label}: the live track was evicted"
            );
            assert_eq!(
                tracker.tracks[1].state,
                TrackState::Removed,
                "{label}: the stale track survived"
            );
            assert_eq!(tracker.pruned_live, 0, "{label}");
            assert_eq!(tracker.pruned_lost, 1, "{label}");
        }
    }

    #[test]
    fn the_ball_does_not_prune_an_occluded_player() {
        // Driven through `update` rather than by seeding `tracks` directly,
        // because the point of the test is that this shape is *reachable* in
        // ordinary play: a player is occluded (no detection this frame) while
        // the ball is still seen, half a metre from where the player was. That
        // is most of a dribble.
        //
        // Before the class gate the ball evicted the player on the third frame
        // of the occlusion, with `Death::PrunedDuplicate` — two seconds short
        // of `LOST_TRACK_BUFFER_S`, and invisible to the offline connector,
        // which is only ever offered identities that expired. `different_kits`
        // could not object: the detector takes no descriptor from a ball, so
        // the pair reads as "no evidence either way".
        let mut tracker = ByteTracker::for_football(30.0);
        let ball_at = |fx: f64, fy: f64| InputBox {
            cls: DetectionClass::Ball,
            ..player_at(fx, fy, 0.9)
        };

        let mut player_id = None;
        for k in 0..8 {
            let x = 20.0 + 0.02 * k as f64;
            player_id = tracker.update(
                &[player_at(x, 34.0, 0.9), ball_at(x + 0.3, 34.0)],
                DT,
                STATIC,
            )[0];
        }
        let player_id = player_id.expect("the player track should have activated");

        // Occluded, while the ball keeps being detected inside DUPLICATE_GATE_M.
        for k in 0..3 {
            tracker.update(&[ball_at(20.46 + 0.02 * k as f64, 34.0)], DT, STATIC);
        }

        let player = tracker
            .tracks
            .iter()
            .find(|t| t.external_id == Some(player_id))
            .expect("the ball pruned the occluded player as its own duplicate");
        assert_eq!(
            player.state,
            TrackState::Lost,
            "the player should simply be waiting out the occlusion"
        );
        assert_eq!(tracker.pruned_lost, 0, "no prune should have fired at all");
    }

    #[test]
    fn different_kits_are_not_duplicate_tracks() {
        // The guard that keeps a resolved crossing from being undone one frame
        // later: the winner is Tracked exactly where the occluded loser's
        // prediction sits, which is the shape `prune_duplicates` collapses.
        let different = two_tracks([Some(kit(RED, CLEAN)), Some(kit(BLUE, CLEAN))], 6);
        assert!(different.different_kits(0, 1));

        let same = two_tracks([Some(kit(RED, CLEAN)), Some(kit(RED, CLEAN))], 6);
        assert!(
            !same.different_kits(0, 1),
            "two tracks in one kit must still be prunable as duplicates"
        );

        let blind = two_tracks([None, None], 6);
        assert!(
            !blind.different_kits(0, 1),
            "absent evidence must not block the prune"
        );
    }

    #[test]
    fn appearance_model_ignores_low_score_matches() {
        // A blurred low-score box is what the model must be robust *against*;
        // it does not get to write the evidence.
        let mut tracker = ByteTracker::for_football(30.0);
        let red = kit(RED, CLEAN);
        for _ in 0..4 {
            tracker.update(&[player_wearing(20.0, 34.0, red)], DT, STATIC);
        }
        let obs_before = tracker.tracks[0].appearance_obs;
        tracker.update(
            &[InputBox {
                appearance: Some(kit(BLUE, CLEAN)),
                ..player_at(20.05, 34.0, 0.3)
            }],
            DT,
            STATIC,
        );
        assert_eq!(tracker.tracks[0].appearance_obs, obs_before);
        assert!(
            tracker.tracks[0].appearance.unwrap().similarity(&red) > 0.99,
            "a low-score box repainted the appearance model"
        );
    }

    #[test]
    fn an_expired_track_still_carries_its_appearance_to_the_offline_pass() {
        // The whole point of the offline connector is the track that *died*:
        // an occlusion outlasts the lost buffer, the track expires, and the
        // player returns as someone new. If the appearance went out with the
        // `Track` that `retain` drops, the connector would be asked to rejoin a
        // fragment it can no longer identify, and `can_merge`'s appearance gate
        // would refuse every one of them — silently, since "no evidence" and
        // "evidence that disagrees" both come out as a non-merge.
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id = None;
        // Enough confident stage-1 matches to mature the model.
        for k in 0..(MIN_APPEARANCE_OBSERVATIONS + 2) {
            id = tracker.update(
                &[player_wearing(10.0 + 0.1 * k as f64, 34.0, kit(RED, CLEAN))],
                DT,
                STATIC,
            )[0];
        }
        let id = id.expect("track should have been activated");

        // Occluded past the lost buffer, so the track is expired and dropped.
        for _ in 0..(tracker.max_time_lost + 5) {
            tracker.update(&[], DT, STATIC);
        }
        assert!(
            !tracker.tracks.iter().any(|t| t.external_id == Some(id)),
            "the track is supposed to be gone from the live set by now"
        );

        let tracklet = tracker
            .finished_tracklets()
            .into_iter()
            .find(|t| t.id == id)
            .expect("an expired identity vanished from the offline records");
        let appearance = tracklet
            .appearance
            .expect("the expired track's jersey model was lost with it");
        assert!(
            appearance.similarity(&kit(RED, CLEAN)) > 0.99,
            "the retained model is not the kit the track was seen in"
        );
    }

    #[test]
    fn the_lost_buffer_is_a_duration_not_a_frame_count() {
        // The stride bug: the buffer used to be `≈ fps` processed frames
        // regardless of how often frames arrived, so the same constant meant 5 s
        // at `frame_skip = 5`, 2 s at 2, and 1 s under a `DBP_FRAME_SKIP=1`
        // comparison. An occlusion tolerance is a fact about the game, so
        // halving the stride must buy twice the frames of patience, not the same
        // number over half the time.
        for (processed_fps, expected_frames) in [(30.0, 60), (15.0, 30), (10.0, 20)] {
            let tracker = ByteTracker::for_football(processed_fps);
            assert_eq!(
                tracker.max_time_lost, expected_frames,
                "{processed_fps} fps should hold a lost track for \
                 {LOST_TRACK_BUFFER_S} s"
            );
            assert!(
                (tracker.max_time_lost as f64 / processed_fps - LOST_TRACK_BUFFER_S).abs() < 0.05,
                "the buffer drifted from {LOST_TRACK_BUFFER_S} s at {processed_fps} fps"
            );
        }
        // The value the rest of the tuning was done at — 30 fps source through
        // the shipped `frame_skip = 2` — must come out unchanged.
        assert_eq!(ByteTracker::for_football(30.0 / 2.0).max_time_lost, 30);
    }

    #[test]
    fn a_continuing_tracker_never_reissues_an_old_identity() {
        // The bound-effect hazard in one assertion: ids minted by a re-run must
        // not collide with the ones a previous run handed out, or an effect
        // holding an old id starts following whoever now owns that number.
        let mut tracker = ByteTracker::for_football(30.0).with_track_id_base(41);
        let mut seen = Vec::new();
        for k in 0..3 {
            if let Some(id) =
                tracker.update(&[player_at(10.0 + 0.1 * k as f64, 34.0, 0.9)], DT, STATIC)[0]
            {
                seen.push(id);
            }
        }
        assert!(
            seen.iter().all(|&id| id > 41),
            "a re-run reissued an id the clip had already used: {seen:?}"
        );
    }

    #[test]
    fn lost_track_survives_the_buffer_and_expires_past_it() {
        // Both halves matter, and the second is the one the stride bug broke: a
        // buffer that is too *short* also passes an expiry-only test, it just
        // loses the player earlier than intended. Driving the wait off
        // `max_time_lost` keeps this honest if the duration is ever retuned.
        let founded = |tracker: &mut ByteTracker| {
            let mut id = None;
            for k in 0..3 {
                id = tracker.update(&[player_at(10.0 + 0.1 * k as f64, 34.0, 0.9)], DT, STATIC)[0];
            }
            id.expect("track should have been activated")
        };

        // Just inside the buffer: the same player comes back as themselves.
        let mut tracker = ByteTracker::for_football(30.0);
        let id = founded(&mut tracker);
        for _ in 0..(tracker.max_time_lost - 3) {
            tracker.update(&[], DT, STATIC);
        }
        let ids = tracker.update(&[player_at(10.2, 34.0, 0.9)], DT, STATIC);
        assert_eq!(
            ids[0],
            Some(id),
            "the track expired before its buffer was up"
        );

        // Past it: the identity is gone and a new one is founded.
        let mut tracker = ByteTracker::for_football(30.0);
        let id = founded(&mut tracker);
        for _ in 0..(tracker.max_time_lost + 5) {
            tracker.update(&[], DT, STATIC);
        }
        let mut ids = tracker.update(&[player_at(10.2, 34.0, 0.9)], DT, STATIC);
        if ids[0].is_none() {
            ids = tracker.update(&[player_at(10.2, 34.0, 0.9)], DT, STATIC);
        }
        assert_ne!(ids[0], Some(id));
        assert!(ids[0].is_some());
    }
}
