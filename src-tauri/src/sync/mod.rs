//! databallpro event ↔ tracking synchronization, as a pure core.
//!
//! Given one period's tracking samples and provider events, [`align_period`]
//! finds for each supported event the native frame at which its actor touched
//! the ball, or says why it cannot:
//!
//! 1. [`candidates`] turns ball and player trajectories into touch candidates,
//!    with every window in milliseconds and no feature bridging a gap.
//! 2. [`clock`] fits one robust offset between the event clock and the
//!    tracking clock, so each event searches a bounded band, not the match.
//! 3. [`alignment`] picks at most one candidate per event without letting
//!    matched events run backwards in time.
//! 4. [`accept`] publishes a frame only when it scores well and no rival
//!    candidate would do as well at another time.
//!
//! Annotated event coordinates are not an input: they are keyed by hand and
//! often describe where the ball was received, not where it was played.
//!
//! The core itself touches no database. [`store`] feeds it from a provider
//! dataset and writes back the frames of the F24 event types the DataBallPy
//! alignment does not cover; `bench` measures it against real projects. See
//! `openspec/changes/add-trajectory-event-sync`.

mod accept;
mod alignment;
#[cfg(test)]
mod bench;
mod candidates;
mod clock;
pub mod store;
pub mod types;

use std::sync::atomic::{AtomicBool, Ordering};

use alignment::Choice;
use candidates::{actor_candidates, BallMotion, Candidate};
use types::{
    CandidateSource, EventKind, EventResult, Evidence, PeriodInput, PeriodOutcome, Profile,
    SyncAborted, SyncEvent, SyncStatus,
};

/// Alternatives kept per event for inspection, beyond the best.
const KEPT_ALTERNATIVES: usize = 3;
/// Events between two cancellation checks.
const CANCEL_STRIDE: usize = 64;

struct Search<'a> {
    input: &'a PeriodInput,
    motion: &'a BallMotion,
    profile: &'a Profile,
    work: u64,
}

impl Search<'_> {
    /// Candidates of `event` whose time lies within `half_band_ms` of
    /// `centre_ms`. `Err` carries the reason there is nothing to search.
    fn candidates(
        &mut self,
        event: &SyncEvent,
        centre_ms: i64,
        half_band_ms: i64,
    ) -> Result<Vec<Candidate>, SyncStatus> {
        if event.kind == EventKind::Unsupported {
            return Err(SyncStatus::Unsupported);
        }
        let actor = event.actor.as_ref().ok_or(SyncStatus::MissingActor)?;
        let track = self
            .input
            .players
            .get(actor)
            .ok_or(SyncStatus::ActorUntracked)?;
        let from = self.motion.lower_bound(centre_ms - half_band_ms);
        let end = self.motion.lower_bound(centre_ms + half_band_ms + 1);
        if from >= end {
            return Err(SyncStatus::NoCandidate);
        }
        self.work += (end - from) as u64;
        actor_candidates(
            self.input,
            self.motion,
            track,
            event.kind,
            from,
            end - 1,
            self.profile,
        )
        .ok_or(SyncStatus::ActorUntracked)
    }
}

fn check(cancel: &AtomicBool, search: &Search<'_>) -> Result<(), SyncAborted> {
    if cancel.load(Ordering::Relaxed) {
        return Err(SyncAborted::Cancelled);
    }
    if search.work > search.profile.max_work {
        return Err(SyncAborted::ResourceLimit);
    }
    Ok(())
}

/// Synchronize one period. Results come back in the order of `input.events`.
pub fn align_period(
    input: &PeriodInput,
    profile: &Profile,
    cancel: &AtomicBool,
) -> Result<PeriodOutcome, SyncAborted> {
    let motion = BallMotion::new(input, profile);
    let mut search = Search {
        input,
        motion: &motion,
        profile,
        work: input.frames.len() as u64,
    };
    let mut order: Vec<usize> = (0..input.events.len()).collect();
    order.sort_by_key(|index| (input.events[*index].time_ms, input.events[*index].ordinal));

    // Clock: each event's most convincing touch in a wide band votes for the
    // offset. Fallback candidates carry no kick and do not vote.
    let mut residuals = Vec::new();
    for (step, &index) in order.iter().enumerate() {
        if step % CANCEL_STRIDE == 0 {
            check(cancel, &search)?;
        }
        let event = &input.events[index];
        let Ok(found) = search.candidates(event, event.time_ms, profile.coarse_band_ms) else {
            continue;
        };
        let anchor = found
            .iter()
            .filter(|candidate| {
                candidate.source == CandidateSource::VelocityPeak
                    && candidate.motion >= profile.anchor_motion
            })
            .max_by(|a, b| a.motion.total_cmp(&b.motion));
        if let Some(anchor) = anchor {
            residuals.push(motion.times()[anchor.index] - event.time_ms);
        }
    }
    let clock = clock::estimate_offset(&residuals, profile);

    let mut ranked: Vec<Vec<Evidence>> = vec![Vec::new(); input.events.len()];
    let mut frames_of: Vec<Vec<usize>> = vec![Vec::new(); input.events.len()];
    let mut blocked: Vec<Option<SyncStatus>> = vec![None; input.events.len()];
    let (mut fallback_searches, mut pruned_candidates, mut wide_searches) = (0, 0, 0);
    for (step, &index) in order.iter().enumerate() {
        if step % CANCEL_STRIDE == 0 {
            check(cancel, &search)?;
        }
        let event = &input.events[index];
        let expected = event.time_ms + clock.offset_ms;
        let found = search
            .candidates(event, expected, profile.band_ms)
            .and_then(|found| {
                if found.is_empty() && profile.wide_band_ms > profile.band_ms {
                    wide_searches += 1;
                    search.candidates(event, expected, profile.wide_band_ms)
                } else {
                    Ok(found)
                }
            });
        let found = match found {
            Ok(found) => found,
            Err(status) => {
                blocked[index] = Some(status);
                continue;
            }
        };
        if !clock.resolved {
            blocked[index] = Some(SyncStatus::ClockUnresolved);
            continue;
        }
        if found.len() == 1 && found[0].source == CandidateSource::ClosestApproach {
            fallback_searches += 1;
        }
        let mut scored: Vec<(usize, Evidence)> = found
            .iter()
            .map(|candidate| {
                let frame = &input.frames[candidate.index];
                let residual = frame.time_ms - expected;
                let evidence = Evidence {
                    frame_id: frame.frame_id,
                    time_ms: frame.time_ms,
                    motion: candidate.motion,
                    score: candidate.motion
                        - profile.clock_weight * clock::clock_loss(residual, profile),
                    clock_residual_ms: residual,
                    actor_distance_m: candidate.distance,
                    delta_v: candidate.delta_v,
                };
                (candidate.index, evidence)
            })
            .collect();
        scored.sort_by(|a, b| b.1.score.total_cmp(&a.1.score));
        pruned_candidates += scored.len().saturating_sub(profile.max_candidates);
        scored.truncate(profile.max_candidates);
        frames_of[index] = scored.iter().map(|(frame, _)| *frame).collect();
        ranked[index] = scored.into_iter().map(|(_, evidence)| evidence).collect();
    }
    check(cancel, &search)?;

    // Alignment runs over the events in clock order.
    let choices: Vec<Vec<Choice>> = order
        .iter()
        .map(|&index| {
            ranked[index]
                .iter()
                .zip(&frames_of[index])
                .map(|(evidence, frame)| Choice {
                    frame: *frame,
                    gain: evidence.score - profile.match_floor,
                })
                .collect()
        })
        .collect();
    let actors: Vec<Option<&str>> = order
        .iter()
        .map(|&index| input.events[index].actor.as_deref())
        .collect();
    let chosen = alignment::align(&choices, &actors, input.frames.len());

    // Each event's admissible window is what its matched neighbours leave.
    let matched_time = |step: usize| chosen[step].map(|c| ranked[order[step]][c].time_ms);
    let mut earlier = vec![i64::MIN; order.len()];
    let mut later = vec![i64::MAX; order.len()];
    let mut last = i64::MIN;
    for (step, slot) in earlier.iter_mut().enumerate() {
        *slot = last;
        last = matched_time(step).unwrap_or(last);
    }
    let mut next = i64::MAX;
    for (step, slot) in later.iter_mut().enumerate().rev() {
        *slot = next;
        next = matched_time(step).unwrap_or(next);
    }

    let mut results: Vec<Option<EventResult>> = vec![None; input.events.len()];
    for (step, &index) in order.iter().enumerate() {
        let status = blocked[index].unwrap_or_else(|| {
            accept::decide(
                &ranked[index],
                chosen[step],
                (earlier[step], later[step]),
                profile,
            )
        });
        let best_index = chosen[step].or((!ranked[index].is_empty()).then_some(0));
        let best = best_index.map(|i| ranked[index][i]);
        results[index] = Some(EventResult {
            status,
            frame_id: (status == SyncStatus::Accepted)
                .then(|| best.map(|evidence| evidence.frame_id))
                .flatten(),
            best,
            alternatives: ranked[index]
                .iter()
                .enumerate()
                .filter(|(i, _)| Some(*i) != best_index)
                .take(KEPT_ALTERNATIVES)
                .map(|(_, evidence)| *evidence)
                .collect(),
        });
    }

    Ok(PeriodOutcome {
        clock,
        results: results.into_iter().flatten().collect(),
        fallback_searches,
        wide_searches,
        pruned_candidates,
    })
}

#[cfg(test)]
mod tests;
