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

use super::assignment::gated_assignment;
use super::kalman::{
    initiate, predict, state_position, update as kalman_update, Measurement, State, StateCov,
};

/// Detection confidence above which a det joins the first (high) association
/// stage; equal to the sidecar's ByteTrack `track_activation_threshold`.
pub const DEFAULT_TRACK_ACTIVATION_THRESHOLD: f32 = 0.45;
/// Low-score dets below this never associate at all.
const SECOND_STAGE_MIN_SCORE: f32 = 0.1;
/// Additive slack (meters) on every gate, absorbing per-frame homography
/// projection error so a near-stationary player still matches at small `dt`.
const MARGIN_M: f64 = 2.5;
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
/// Tracked↔lost pairs closer than this (meters) are the same object.
const DUPLICATE_GATE_M: f64 = 0.5;
/// Cost stamped on an impossible pair (unprojectable, beyond the envelope, or
/// below the shape floor) — larger than any gate so `gated_assignment` drops it.
const INFEASIBLE: f64 = 1.0e6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrackState {
    Tracked,
    Lost,
    Removed,
}

/// One input detection: projected field point `(fx, fy)` in meters (None if the
/// projection was degenerate / off-field), the source-pixel box `tlbr` for the
/// shape discriminator, confidence, and the class speed cap that sizes the
/// field gate.
#[derive(Debug, Clone, Copy)]
pub struct InputBox {
    pub field: Option<[f64; 2]>,
    pub tlbr: [f64; 4],
    pub score: f32,
    pub max_speed_ms: f64,
}

struct Track {
    external_id: Option<u32>,
    state: TrackState,
    is_activated: bool,
    mean: State,
    cov: StateCov,
    /// Last associated source-pixel box, for the IoU shape term.
    last_tlbr: [f64; 4],
    score: f32,
    tracklet_len: u32,
    /// Last frame this track was updated (supervision's `frame_id` /
    /// `end_frame`).
    last_frame: u64,
    start_frame: u64,
}

impl Track {
    fn field_pos(&self) -> [f64; 2] {
        state_position(&self.mean)
    }
}

pub struct ByteTracker {
    activation_threshold: f32,
    /// New tracks need score ≥ this (`activation_threshold + 0.1`).
    det_threshold: f32,
    max_time_lost: u64,
    minimum_consecutive_frames: u32,
    frame_id: u64,
    next_external_id: u32,
    tracks: Vec<Track>,
}

impl ByteTracker {
    /// Mirror of the sidecar's construction (lost buffer / activation), now in
    /// field space: `lost_track_buffer ≈ 1 s of frames`.
    pub fn for_football(fps: f64) -> Self {
        let rate = fps.max(1.0);
        Self::new(
            DEFAULT_TRACK_ACTIVATION_THRESHOLD,
            rate as u64,
            rate as u64,
            1,
        )
    }

    pub fn new(
        activation_threshold: f32,
        lost_track_buffer: u64,
        frame_rate: u64,
        minimum_consecutive_frames: u32,
    ) -> Self {
        Self {
            activation_threshold,
            det_threshold: activation_threshold + 0.1,
            // supervision: int(frame_rate / 30 * lost_track_buffer)
            max_time_lost: (frame_rate as f64 / 30.0 * lost_track_buffer as f64) as u64,
            minimum_consecutive_frames: minimum_consecutive_frames.max(1),
            frame_id: 0,
            next_external_id: 0,
            tracks: Vec::new(),
        }
    }

    /// Advance one frame over `dt` seconds. `static_factor ∈ [0,1]` is how still
    /// the camera is this frame (1 = static → require box overlap; 0 = moving →
    /// pure field distance). Returns `ids[i]` = the activated track ID input
    /// detection `i` belongs to this frame, or `None`.
    pub fn update(&mut self, boxes: &[InputBox], dt: f64, static_factor: f64) -> Vec<Option<u32>> {
        self.frame_id += 1;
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
            // A lost (occluded) player is assumed roughly stationary in field
            // space until re-seen — zero the velocity so the prediction holds
            // position instead of drifting off under an extrapolated speed.
            if track.state != TrackState::Tracked {
                track.mean[2] = 0.0;
                track.mean[3] = 0.0;
            }
            let (mean, cov) = predict(&track.mean, &track.cov, dt);
            track.mean = mean;
            track.cov = cov;
        }

        // ── Stage 1: pool vs high-score detections (full envelope). ──
        let cost = hybrid_cost(self, &pool, boxes, &high, dt, sf, STAGE1_GATE);
        let stage1 = gated_assignment(
            &cost,
            pool.len(),
            high.len(),
            STAGE1_GATE + SHAPE_WEIGHT_MAX,
        );
        for &(pi, di) in &stage1.matches {
            let det_idx = high[di];
            ids[det_idx] = self.associate(pool[pi], &boxes[det_idx]);
        }

        // ── Stage 2: still-unmatched *tracked* pool tracks vs low-score dets
        //    (tighter gate). ──
        let r_tracked: Vec<usize> = stage1
            .unmatched_rows
            .iter()
            .map(|&pi| pool[pi])
            .filter(|&t| self.tracks[t].state == TrackState::Tracked)
            .collect();
        let cost = hybrid_cost(self, &r_tracked, boxes, &second, dt, sf, SECOND_STAGE_GATE);
        let stage2 = gated_assignment(
            &cost,
            r_tracked.len(),
            second.len(),
            SECOND_STAGE_GATE + SHAPE_WEIGHT_MAX,
        );
        for &(ti, di) in &stage2.matches {
            let det_idx = second[di];
            ids[det_idx] = self.associate(r_tracked[ti], &boxes[det_idx]);
        }
        for &ti in &stage2.unmatched_rows {
            self.tracks[r_tracked[ti]].state = TrackState::Lost;
        }

        // ── Unconfirmed tracks vs the high dets stage 1 left over. ──
        let remaining_high: Vec<usize> = stage1.unmatched_cols.iter().map(|&di| high[di]).collect();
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
            ids[det_idx] = self.associate(unconfirmed[ui], &boxes[det_idx]);
        }
        for &ui in &stage3.unmatched_rows {
            self.tracks[unconfirmed[ui]].state = TrackState::Removed;
        }

        // ── New tracks from the dets nothing claimed (must be projectable). ──
        for &di in &stage3.unmatched_cols {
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
                mean,
                cov,
                last_tlbr: det.tlbr,
                score: det.score,
                tracklet_len: 0,
                last_frame: self.frame_id,
                start_frame: self.frame_id,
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
            }
        }

        self.prune_duplicates();
        self.tracks.retain(|t| t.state != TrackState::Removed);
        ids
    }

    /// Match one track with one detection: Kalman-correct and update the
    /// lifecycle. Returns the ID to report (only when the track is activated).
    fn associate(&mut self, t: usize, det: &InputBox) -> Option<u32> {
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
        track.state = TrackState::Tracked;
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

    /// supervision's `remove_duplicate_tracks`, in field space: a tracked and a
    /// lost track within `DUPLICATE_GATE_M` meters are the same object — keep
    /// the longer-lived one.
    fn prune_duplicates(&mut self) {
        let tracked: Vec<usize> = (0..self.tracks.len())
            .filter(|&t| self.tracks[t].state == TrackState::Tracked)
            .collect();
        let lost: Vec<usize> = (0..self.tracks.len())
            .filter(|&t| self.tracks[t].state == TrackState::Lost)
            .collect();
        for &a in &tracked {
            for &b in &lost {
                if field_distance(self.tracks[a].field_pos(), self.tracks[b].field_pos())
                    < DUPLICATE_GATE_M
                {
                    let age_a = self.tracks[a].last_frame - self.tracks[a].start_frame;
                    let age_b = self.tracks[b].last_frame - self.tracks[b].start_frame;
                    let loser = if age_a > age_b { b } else { a };
                    self.tracks[loser].state = TrackState::Removed;
                }
            }
        }
    }
}

fn field_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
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
/// within `dnorm_gate · envelope` AND (on a static camera) the boxes overlap at
/// least `IOU_FLOOR_STATIC · static_factor`. The ranking cost is the normalized
/// field distance plus a static-weighted `(1 − IoU)` shape penalty; infeasible
/// pairs are `INFEASIBLE`.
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
    let iou_floor = IOU_FLOOR_STATIC * static_factor;
    let mut cost = Vec::with_capacity(track_indices.len() * det_indices.len());
    for &t in track_indices {
        let tp = tracker.tracks[t].field_pos();
        let t_box = tracker.tracks[t].last_tlbr;
        for &d in det_indices {
            let c = match boxes[d].field {
                Some(fp) => {
                    let envelope = boxes[d].max_speed_ms * dt + MARGIN_M;
                    let dnorm = field_distance(tp, fp) / envelope.max(1e-6);
                    let ov = iou(t_box, boxes[d].tlbr);
                    if dnorm > dnorm_gate || ov < iou_floor {
                        INFEASIBLE
                    } else {
                        dnorm + SHAPE_WEIGHT_MAX * static_factor * (1.0 - ov)
                    }
                }
                None => INFEASIBLE,
            };
            cost.push(c);
        }
    }
    cost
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
            max_speed_ms: 11.0,
        }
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
            max_speed_ms: 11.0,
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

    #[test]
    fn lost_track_expires_after_buffer() {
        let mut tracker = ByteTracker::for_football(30.0);
        let mut id = None;
        for k in 0..3 {
            id = tracker.update(&[player_at(10.0 + 0.1 * k as f64, 34.0, 0.9)], DT, STATIC)[0];
        }
        let id = id.unwrap();
        for _ in 0..35 {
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
