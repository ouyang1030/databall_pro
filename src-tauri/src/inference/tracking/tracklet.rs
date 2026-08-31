//! Offline tracklet association — rejoining one player's fragments.
//!
//! When two players overlap, the tracker abstains rather than guess; if the
//! occlusion outlasts the lost buffer the track dies, and the player comes back
//! under a **new identity**. Interpolation cannot repair that — it fills gaps
//! *inside* one track, it cannot join two — so an effect bound to the old id
//! stops resolving and disappears for good. On the tuning clip that happens to
//! 8 tracks in 110 frames.
//!
//! This pass runs once the whole clip is tracked, when the question is much
//! easier than it was online: every fragment's full extent is known, so a
//! candidate pair can be judged on where each one *ended* and *began* rather
//! than on a prediction.
//!
//! Three gates, in the order that rejects most cheaply:
//!
//! 1. **Temporal disjointness** — one player cannot be in two places, so
//!    overlapping frame ranges are not the same person. Not a heuristic; an
//!    overlap means at least one fragment is wrong and merging would bake that
//!    in. The one exception is named and bounded by
//!    [`MAX_MERGE_OVERLAP_FRAMES`]: the detector runs without NMS and sometimes
//!    emits two boxes for one player, and *that* overlap is a fact about the
//!    detector rather than about the players.
//! 2. **Physical reachability** — the ground between the two must be crossable
//!    at the class speed cap, using the same envelope as the online association
//!    gate so the offline pass cannot accept a transition the online one would
//!    have refused.
//! 3. **Appearance agreement** — both fragments must carry a mature, usable
//!    jersey model that agrees. Absent evidence never merges.
//!
//! Gate 1's exception is unlocked, and gate 3 relaxed, when the two fragments
//! are within `byte_track::DUPLICATE_GATE_M` of each other at the join — the
//! criterion the *online* duplicate prune already trusts to declare two tracks
//! one object. Relaxed, not waived: coincidence removes the *requirement* for
//! appearance evidence, so a pair whose boxes were too small or too occluded to
//! describe can still be rejoined, but two mature models that **disagree** still
//! refuse. Half a metre in field space is also shoulder to shoulder, and the
//! online prune makes exactly this distinction via `different_kits`; the two
//! passes have to make it the same way or the offline one welds together a pair
//! the online one just declined to collapse.
//!
//! The ball skips gate 3 outright, being a singleton — see [`can_merge`].
//!
//! What this deliberately is not: a global clustering. GTA-Link, the design
//! this borrows from, clusters tracklets by average pairwise embedding
//! distance, but that assumes a *learned* descriptor. With a 15-bin colour
//! histogram a global objective would happily pull an entire team into one
//! cluster. Greedy pairwise merging under hard temporal and physical gates
//! keeps the weak cue in the only role it can play — a tie-breaker among
//! candidates geometry has already narrowed — which is the same discipline the
//! online arbitration follows.

use std::collections::HashMap;

use super::byte_track::{DUPLICATE_GATE_M, MARGIN_M, MIN_ABSOLUTE_SIMILARITY};
use super::max_speed_for;
use crate::inference::appearance::Appearance;
use crate::inference::detector::DetectionClass;

/// One finished track, reduced to what association needs: when and where it
/// started and ended, what class it is, and what it looked like.
#[derive(Debug, Clone)]
pub struct Tracklet {
    pub id: u32,
    /// What the track was founded as. Two fragments of *different* classes are
    /// never one object, and the class also picks the speed cap the physical
    /// gate is sized on — a ball covers ground no player can.
    pub cls: DetectionClass,
    pub first_frame: u64,
    pub last_frame: u64,
    /// Field position (meters) at the first and last frame.
    pub start_field: [f64; 2],
    pub end_field: [f64; 2],
    /// The jersey model, **already filtered for maturity and usability** — a
    /// `None` here means "no evidence", and no merge may rest on it.
    pub appearance: Option<Appearance>,
}

/// Frames two fragments of one player may overlap by and still be joinable.
///
/// The original rule was strict disjointness, on the argument that one player
/// cannot be in two places. That argument is sound and this does not weaken it —
/// it names the one way the *detector* breaks it. RF-DETR runs without NMS, so
/// it occasionally emits two boxes for one player; the spare box founds a second
/// track, both live for a frame or two, and when the spare box stops appearing
/// the two tracks contest the single remaining detection. One of them loses and
/// dies. On the 2026-08-23 clip that is track 7 (frames 0–82) and track 46
/// (frames 81–163), which at frame 82 sit **1.3 px apart** — plainly one player,
/// and unmergeable under strict disjointness because of a 2-frame overlap.
///
/// It has to stay small. A genuine two-player confusion also produces
/// overlapping spans, and the thing separating it from a duplicate detection is
/// that a duplicate resolves itself within a frame or two while a confusion
/// persists. Three frames is the largest overlap the duplicate case produced on
/// the measured footage, and it is also short enough that a merge across it
/// discards at most three duplicate rows.
pub const MAX_MERGE_OVERLAP_FRAMES: u64 = 3;

/// Whether `late` can be the continuation of `early`.
///
/// `dt` is seconds per processed frame, which turns a frame gap into the time
/// a player had to cover the ground.
pub fn can_merge(early: &Tracklet, late: &Tracklet, dt: f64) -> bool {
    // Not a heuristic either: a ball and a player are not one object however
    // close and however alike they look. Today the appearance gate below
    // happens to block every ball pair on its own (the detector takes no
    // descriptor from a ball), but that is an accident of another module — this
    // states the rule where the merge is actually decided.
    if early.cls != late.cls {
        return false;
    }
    // `late` must be the later *start*, or the two are not ordered and the
    // question is malformed.
    if late.first_frame <= early.first_frame {
        return false;
    }
    let overlap = (early.last_frame + 1).saturating_sub(late.first_frame);
    if overlap > MAX_MERGE_OVERLAP_FRAMES {
        return false;
    }

    // Half a metre apart in field space is the criterion
    // `ByteTracker::prune_duplicates` already trusts to call two tracks one
    // object. It is not conclusive on its own — shoulder-to-shoulder players
    // are that close too — which is why it unlocks the overlap tolerance and
    // relaxes the appearance *requirement* below without overriding an
    // appearance disagreement.
    let join = field_distance(early.end_field, late.start_field);
    let same_object = join < DUPLICATE_GATE_M;

    // An overlap is only explicable as a duplicate detection, so it is admitted
    // only on that evidence. Without it, two spans that overlap are two
    // different people and merging would weld them together.
    if overlap > 0 && !same_object {
        return false;
    }

    let gap = late.first_frame.saturating_sub(early.last_frame) as f64;
    let envelope = max_speed_for(early.cls) * gap * dt + MARGIN_M;
    if join > envelope {
        return false;
    }

    // The ball is a **singleton**: a clip contains one, so any two ball
    // fragments are the same object and there is no second candidate for
    // appearance to rule out. It could not rule one out anyway —
    // `detector::sample_appearance` deliberately takes no descriptor from a
    // ball, so the gate rejected *every* ball pair by construction. On the
    // 2026-08-24 clip that left four ball fragments unmerged, which was the
    // entire remaining fragment count once the player splits were fixed.
    if early.cls == DetectionClass::Ball {
        return true;
    }

    // Coincidence waives the *requirement* for appearance evidence, never
    // appearance's veto. Absence of evidence is not evidence of sameness: a
    // pair with no usable descriptor may still be one player split by a
    // duplicate box, but two *mature* models that disagree are two players
    // standing close — half a metre in field space is shoulder to shoulder, not
    // only "the same object".
    //
    // This is the same distinction `ByteTracker::prune_duplicates` makes with
    // `different_kits`, and the two passes must make it the same way. Waiving
    // the veto here as well would have let the offline pass weld together a
    // pair the online prune had just refused to collapse — the worst outcome
    // this module can produce, arrived at by being more permissive offline than
    // online for no stated reason.
    if same_object {
        return match (&early.appearance, &late.appearance) {
            (Some(a), Some(b)) => a.similarity(b) >= MIN_ABSOLUTE_SIMILARITY,
            _ => true,
        };
    }
    match (&early.appearance, &late.appearance) {
        (Some(a), Some(b)) => a.similarity(b) >= MIN_ABSOLUTE_SIMILARITY,
        _ => false,
    }
}

/// Map every merged tracklet onto the identity it joins, greedily in time
/// order. Only ids that change appear in the result.
///
/// Each tracklet joins the chain whose tail it best resembles among those it
/// could physically have come from, or starts its own. A chain's tail advances
/// as it absorbs, so the temporal and physical gates keep applying against the
/// merged span rather than the original fragment — three fragments of one
/// player collapse to one identity, and the surviving id is the **earliest**,
/// so an effect already bound to a player keeps its binding.
pub fn associate(tracklets: &[Tracklet], dt: f64) -> HashMap<u32, u32> {
    let mut order: Vec<&Tracklet> = tracklets.iter().collect();
    order.sort_by_key(|t| (t.first_frame, t.id));

    // Chain tails: the identity the chain carries, plus the tracklet whose end
    // a candidate must connect to.
    let mut chains: Vec<(u32, Tracklet)> = Vec::new();
    let mut mapping = HashMap::new();

    for candidate in order {
        let best = chains
            .iter()
            .enumerate()
            .filter(|(_, (_, tail))| can_merge(tail, candidate, dt))
            .max_by(|(_, (_, a)), (_, (_, b))| {
                similarity_to(a, candidate).total_cmp(&similarity_to(b, candidate))
            })
            .map(|(i, _)| i);

        match best {
            Some(i) => {
                let surviving = chains[i].0;
                mapping.insert(candidate.id, surviving);
                chains[i].1 = candidate.clone();
            }
            None => chains.push((candidate.id, candidate.clone())),
        }
    }
    mapping
}

/// Appearance agreement between a chain tail and a candidate. Only called on
/// pairs `can_merge` has already accepted, so both models are present.
fn similarity_to(tail: &Tracklet, candidate: &Tracklet) -> f64 {
    match (&tail.appearance, &candidate.appearance) {
        (Some(a), Some(b)) => a.similarity(b),
        _ => 0.0,
    }
}

fn field_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::appearance::APPEARANCE_BINS;

    const DT: f64 = 0.08; // 25 fps at frame_skip = 2

    fn kit(bin: usize) -> Appearance {
        let mut hist = [0.0f32; APPEARANCE_BINS];
        hist[bin] = 1.0;
        Appearance {
            hist,
            reliability: 0.9,
            pixels: 200,
        }
    }

    fn tracklet(id: u32, frames: (u64, u64), at: ([f64; 2], [f64; 2])) -> Tracklet {
        Tracklet {
            id,
            cls: DetectionClass::Player,
            first_frame: frames.0,
            last_frame: frames.1,
            start_field: at.0,
            end_field: at.1,
            appearance: Some(kit(0)),
        }
    }

    #[test]
    fn an_occlusion_and_return_is_rejoined_under_the_earlier_id() {
        // The case this exists for: a player is lost behind someone, their
        // track expires, and they are re-founded a few frames later a couple of
        // metres on.
        let a = tracklet(7, (0, 20), ([20.0, 34.0], [24.0, 34.0]));
        let b = tracklet(9, (24, 60), ([25.5, 34.0], [30.0, 34.0]));
        let map = associate(&[a, b], DT);
        assert_eq!(map.get(&9), Some(&7), "the fragment kept its own identity");
        assert!(!map.contains_key(&7), "the earlier id is the survivor");
    }

    #[test]
    fn overlapping_tracklets_never_merge() {
        // Whatever they look like: one player cannot hold two positions.
        let a = tracklet(1, (0, 30), ([20.0, 34.0], [22.0, 34.0]));
        let b = tracklet(2, (20, 50), ([22.1, 34.0], [24.0, 34.0]));
        assert!(associate(&[a, b], DT).is_empty());
    }

    #[test]
    fn an_unreachable_transition_is_refused() {
        // Two frames to cross 40 m — nobody runs that.
        let a = tracklet(1, (0, 20), ([10.0, 34.0], [10.0, 34.0]));
        let b = tracklet(2, (22, 40), ([50.0, 34.0], [52.0, 34.0]));
        assert!(associate(&[a, b], DT).is_empty());
    }

    #[test]
    fn absent_or_disagreeing_appearance_never_merges() {
        let reachable = |appearance| Tracklet {
            appearance,
            ..tracklet(2, (24, 60), ([25.5, 34.0], [30.0, 34.0]))
        };
        let early = tracklet(1, (0, 20), ([20.0, 34.0], [24.0, 34.0]));

        assert!(
            associate(&[early.clone(), reachable(None)], DT).is_empty(),
            "merged without evidence"
        );
        assert!(
            associate(&[early, reachable(Some(kit(6)))], DT).is_empty(),
            "merged two different kits"
        );
    }

    #[test]
    fn a_chain_of_three_collapses_to_one_identity() {
        let a = tracklet(1, (0, 20), ([20.0, 34.0], [22.0, 34.0]));
        let b = tracklet(2, (24, 40), ([23.0, 34.0], [25.0, 34.0]));
        let c = tracklet(3, (44, 60), ([26.0, 34.0], [28.0, 34.0]));
        let map = associate(&[a, b, c], DT);
        assert_eq!(map.get(&2), Some(&1));
        assert_eq!(map.get(&3), Some(&1), "the third fragment joined the chain");
    }

    #[test]
    fn the_closer_kit_wins_when_two_chains_are_both_reachable() {
        // Both chains could physically have produced the candidate; only the
        // kit separates them, which is the whole point of the appearance gate.
        let red = Tracklet {
            appearance: Some(kit(0)),
            ..tracklet(1, (0, 20), ([20.0, 34.0], [23.0, 34.0]))
        };
        let blue = Tracklet {
            appearance: Some(kit(6)),
            ..tracklet(2, (0, 20), ([21.0, 34.0], [23.5, 34.0]))
        };
        let candidate = Tracklet {
            appearance: Some(kit(6)),
            ..tracklet(3, (24, 40), ([24.0, 34.0], [26.0, 34.0]))
        };
        let map = associate(&[red, blue, candidate], DT);
        assert_eq!(map.get(&3), Some(&2), "joined the chain wearing its kit");
    }

    #[test]
    fn different_classes_never_merge() {
        // The appearance gate would block this today only because the detector
        // takes no descriptor from a ball. Give the ball one that matches
        // perfectly and the class rule has to carry the refusal on its own.
        let player = tracklet(1, (0, 20), ([20.0, 34.0], [24.0, 34.0]));
        let ball = Tracklet {
            cls: DetectionClass::Ball,
            ..tracklet(2, (24, 60), ([25.5, 34.0], [30.0, 34.0]))
        };
        assert!(!can_merge(&player, &ball, DT), "a player became a ball");
        assert!(associate(&[player, ball], DT).is_empty());
    }

    #[test]
    fn the_class_speed_cap_sizes_the_envelope() {
        // 30 m in 4 processed frames (0.32 s) is ~94 m/s — beyond a ball, let
        // alone a player. Both classes must refuse it, which is what proves the
        // ball path is gated at all rather than merely gated loosely.
        let far = |cls| {
            let a = Tracklet {
                cls,
                ..tracklet(1, (0, 20), ([10.0, 34.0], [10.0, 34.0]))
            };
            let b = Tracklet {
                cls,
                ..tracklet(2, (24, 40), ([70.0, 34.0], [72.0, 34.0]))
            };
            can_merge(&a, &b, DT)
        };
        assert!(!far(DetectionClass::Player));
        assert!(!far(DetectionClass::Ball));

        // 5 m over the same gap sits inside the player envelope
        // (11 m/s · 0.32 s + 2.5 m margin ≈ 6.0 m), so the gate is genuinely
        // being applied rather than rejecting everything.
        let early = tracklet(1, (0, 20), ([10.0, 34.0], [20.0, 34.0]));
        let near = tracklet(2, (24, 40), ([25.0, 34.0], [27.0, 34.0]));
        assert!(can_merge(&early, &near, DT));
    }

    #[test]
    fn a_duplicate_detection_split_is_rejoined_despite_the_overlap() {
        // Measured on the 2026-08-23 clip: track 7 (frames 0–82) and track 46
        // (frames 81–163) are one player, 1.3 px apart at frame 82, split by a
        // spare box from the NMS-free detector. Strict disjointness refused it,
        // so the spotlight bound to 7 died at 6.56 s and never came back.
        let a = tracklet(7, (0, 82), ([20.0, 34.0], [24.0, 34.0]));
        let b = tracklet(46, (81, 163), ([24.1, 34.0], [30.0, 34.0]));
        assert!(can_merge(&a, &b, DT), "the duplicate-detection split held");
        assert_eq!(associate(&[a, b], DT).get(&46), Some(&7), "id 7 survives");
    }

    #[test]
    fn an_overlap_without_coincidence_is_still_two_players() {
        // The overlap tolerance must not become a general licence. Two tracks
        // that overlap while metres apart are two people, and welding them
        // would be the worst outcome this module can produce.
        let a = tracklet(1, (0, 82), ([20.0, 34.0], [24.0, 34.0]));
        let far = tracklet(2, (81, 163), ([26.0, 34.0], [30.0, 34.0]));
        assert!(!can_merge(&a, &far, DT), "merged two separate players");

        // Coincident but overlapping for far too long to be a spare box.
        let long = tracklet(3, (40, 163), ([24.05, 34.0], [30.0, 34.0]));
        assert!(
            !can_merge(&a, &long, DT),
            "a 43-frame overlap is a confusion, not a duplicate detection"
        );
    }

    #[test]
    fn coincident_fragments_merge_without_any_appearance_evidence() {
        // A pair the detector could not describe — too small, too occluded —
        // must still be rejoinable when it is coincident, or "absent evidence
        // never merges" refuses for a reason unrelated to the question.
        //
        // NB the example originally cited here was wrong and is worth not
        // repeating: track 40 → 41 on the 2026-08-23 clip was read as a distant
        // *player* whose 11×11 box was too small to describe. Box heights say
        // otherwise — the ball's median is 10 px and the 5th percentile for a
        // player is 36 px — so track 40 was the **ball**, and merging it into a
        // player track would have been wrong. The class gate now refuses that
        // pair outright, which is what makes this waiver safe to grant.
        let blind = |id, frames, at| Tracklet {
            appearance: None,
            ..tracklet(id, frames, at)
        };
        let a = blind(40, (35, 57), ([20.0, 34.0], [24.0, 34.0]));
        let b = blind(41, (59, 163), ([24.2, 34.0], [30.0, 34.0]));
        assert!(can_merge(&a, &b, DT), "a coincident rejoin needed a kit");

        // Still a real gate further out: at 2 m the pair is reachable but the
        // appearance rule applies again, and there is no evidence.
        let apart = blind(42, (59, 163), ([26.0, 34.0], [30.0, 34.0]));
        assert!(
            !can_merge(&a, &apart, DT),
            "the coincidence waiver leaked past DUPLICATE_GATE_M"
        );
    }

    #[test]
    fn coincidence_waives_the_appearance_requirement_but_not_its_veto() {
        // Half a metre in field space is also shoulder to shoulder. Waiving the
        // *requirement* lets an undescribable pair rejoin; waiving the veto as
        // well would weld two players together — and would make the offline
        // pass more permissive than `prune_duplicates`, which refuses exactly
        // this pair via `different_kits`.
        let at = |id, frames, kitted| Tracklet {
            appearance: kitted,
            ..tracklet(id, frames, ([20.0, 34.0], [24.0, 34.0]))
        };
        let early = at(1, (0, 20), Some(kit(0)));
        // Coincident: the late fragment starts where the early one ended.
        let coincident = |appearance| Tracklet {
            appearance,
            ..tracklet(2, (24, 60), ([24.05, 34.0], [30.0, 34.0]))
        };

        assert!(
            can_merge(&early, &coincident(None), DT),
            "an undescribable but coincident fragment must still rejoin"
        );
        assert!(
            can_merge(&early, &coincident(Some(kit(0))), DT),
            "agreeing kits at the same spot are the easy case"
        );
        assert!(
            !can_merge(&early, &coincident(Some(kit(6))), DT),
            "two mature, disagreeing kits half a metre apart are two players"
        );
    }

    #[test]
    fn ball_fragments_rejoin_without_a_descriptor() {
        // There is one ball, so its fragments are the same object and need no
        // appearance evidence — which is just as well, since the detector takes
        // none from a ball. Before this the colour gate refused every ball pair
        // by construction, and the four surviving ball fragments *were* the
        // whole fragment count on the measured clip.
        let ball = |id, frames, at| Tracklet {
            cls: DetectionClass::Ball,
            appearance: None,
            ..tracklet(id, frames, at)
        };
        let a = ball(1, (17, 41), ([20.0, 34.0], [40.0, 30.0]));
        let b = ball(2, (54, 88), ([55.0, 28.0], [70.0, 40.0]));
        let c = ball(3, (110, 128), ([75.0, 42.0], [60.0, 35.0]));
        let map = associate(&[a, b, c], DT);
        assert_eq!(map.get(&2), Some(&1));
        assert_eq!(map.get(&3), Some(&1), "every fragment is the same ball");
    }

    #[test]
    fn the_ball_waiver_does_not_reach_players() {
        // The singleton argument is about the ball and nothing else. Two
        // players with no descriptor stay unmergeable unless they are
        // coincident, or one missing kit reading would weld strangers together.
        let blind = |id, frames, at| Tracklet {
            appearance: None,
            ..tracklet(id, frames, at)
        };
        let a = blind(1, (0, 20), ([20.0, 34.0], [22.0, 34.0]));
        let b = blind(2, (24, 60), ([25.0, 34.0], [30.0, 34.0]));
        assert!(!can_merge(&a, &b, DT), "two blind players were merged");

        // And the ball's own physical gate still binds: half the pitch in two
        // processed frames is not a pass, it is a different detection.
        let far_ball = |id, frames, at| Tracklet {
            cls: DetectionClass::Ball,
            appearance: None,
            ..tracklet(id, frames, at)
        };
        let x = far_ball(3, (0, 20), ([5.0, 34.0], [5.0, 34.0]));
        let y = far_ball(4, (22, 40), ([100.0, 34.0], [100.0, 34.0]));
        assert!(!can_merge(&x, &y, DT), "the ball speed cap stopped binding");
    }

    #[test]
    fn a_lone_tracklet_is_left_alone() {
        let a = tracklet(1, (0, 20), ([20.0, 34.0], [22.0, 34.0]));
        assert!(associate(&[a], DT).is_empty());
    }
}
