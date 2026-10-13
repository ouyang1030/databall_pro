//! Turns an alignment into per-event statuses.

use super::types::{Evidence, Profile, SyncStatus};

/// Decide whether the candidate the alignment chose for one event is
/// published. `ranked` holds the event's candidates, `chosen` indexes it, and
/// `window` is the open tracking-time interval its matched neighbours leave.
///
/// A high score alone is not enough: a second candidate that scores about as
/// well at a clearly different time, and that the neighbours would also
/// permit, makes the event ambiguous.
pub fn decide(
    ranked: &[Evidence],
    chosen: Option<usize>,
    window: (i64, i64),
    profile: &Profile,
) -> SyncStatus {
    let Some(chosen) = chosen else {
        return if ranked.is_empty() {
            SyncStatus::NoCandidate
        } else {
            SyncStatus::Rejected
        };
    };
    let best = &ranked[chosen];
    if best.score < profile.accept_score {
        return SyncStatus::Rejected;
    }
    let rival = ranked.iter().enumerate().any(|(index, other)| {
        index != chosen
            && other.time_ms >= window.0
            && other.time_ms <= window.1
            && (other.time_ms - best.time_ms).abs() >= profile.ambiguity_ms
            && other.score >= best.score - profile.ambiguity_margin
    });
    if rival {
        SyncStatus::Ambiguous
    } else {
        SyncStatus::Accepted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn evidence(time_ms: i64, score: f64) -> Evidence {
        Evidence {
            frame_id: time_ms / 40,
            time_ms,
            motion: score,
            score,
            clock_residual_ms: 0,
            actor_distance_m: 0.5,
            delta_v: 6.0,
        }
    }

    #[test]
    fn a_close_rival_at_another_time_makes_the_event_ambiguous() {
        let profile = Profile::f24_tracab_25();
        let ranked = [evidence(1_000, 0.80), evidence(2_000, 0.76)];
        let open = (i64::MIN, i64::MAX);
        assert_eq!(
            decide(&ranked, Some(0), open, &profile),
            SyncStatus::Ambiguous
        );
        // The neighbours rule the rival out, so the choice is unique again.
        assert_eq!(
            decide(&ranked, Some(0), (0, 1_500), &profile),
            SyncStatus::Accepted
        );
    }

    #[test]
    fn a_rival_on_the_adjacent_frame_is_the_same_touch() {
        let profile = Profile::f24_tracab_25();
        let ranked = [evidence(1_000, 0.80), evidence(1_040, 0.79)];
        let open = (i64::MIN, i64::MAX);
        assert_eq!(
            decide(&ranked, Some(0), open, &profile),
            SyncStatus::Accepted
        );
    }

    #[test]
    fn weak_or_missing_choices_are_never_accepted() {
        let profile = Profile::f24_tracab_25();
        let open = (i64::MIN, i64::MAX);
        assert_eq!(
            decide(&[evidence(0, 0.3)], Some(0), open, &profile),
            SyncStatus::Rejected
        );
        assert_eq!(
            decide(&[evidence(0, 0.9)], None, open, &profile),
            SyncStatus::Rejected
        );
        assert_eq!(decide(&[], None, open, &profile), SyncStatus::NoCandidate);
    }
}
