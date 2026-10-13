//! Order-preserving assignment of events to candidate frames.
//!
//! Events are taken in provider order and each is either matched to one of
//! its candidates or left out. Matched events must not run backwards in
//! tracking time; events may share a frame only when every one of them has a
//! different player (a contest), never when one player would touch twice at
//! once. The result is optimal over the candidates it is given, not over
//! every frame.

use std::cmp::Ordering;
use std::collections::HashMap;

/// One candidate of one event as the alignment sees it.
#[derive(Debug, Clone, Copy)]
pub struct Choice {
    /// Frame index within the period.
    pub frame: usize,
    /// Net value of taking this candidate; must be positive to be worth it.
    pub gain: f64,
}

#[derive(Clone, Copy)]
struct Best {
    total: f64,
    state: u32,
}

/// Prefix maximum over frame indices.
struct PrefixMax {
    tree: Vec<Option<Best>>,
}

impl PrefixMax {
    fn new(len: usize) -> Self {
        Self {
            tree: vec![None; len + 1],
        }
    }

    fn insert(&mut self, frame: usize, value: Best) {
        let mut node = frame + 1;
        while node < self.tree.len() {
            if self.tree[node].is_none_or(|held| value.total > held.total) {
                self.tree[node] = Some(value);
            }
            node += node & node.wrapping_neg();
        }
    }

    /// Best value among frames strictly before `frame`.
    fn before(&self, frame: usize) -> Option<Best> {
        let mut node = frame;
        let mut best: Option<Best> = None;
        while node > 0 {
            if let Some(held) = self.tree[node] {
                if best.is_none_or(|b| held.total > b.total) {
                    best = Some(held);
                }
            }
            node -= node & node.wrapping_neg();
        }
        best
    }
}

struct State {
    event: usize,
    option: usize,
    previous: Option<u32>,
}

/// A chain that ends in one or more events matched to the same frame.
struct Run {
    best: Best,
    /// The events matched to that frame along the chain.
    events: Vec<usize>,
}

/// Runs kept per frame. Beyond this the weakest are dropped, which can cost
/// optimality but never lets one player appear twice in a frame.
const MAX_RUNS_PER_FRAME: usize = 64;

/// Choose at most one option per event. `actors[i]` identifies who acts in
/// event `i`; `frame_count` bounds the frame indices in `options`.
pub fn align(
    options: &[Vec<Choice>],
    actors: &[Option<&str>],
    frame_count: usize,
) -> Vec<Option<usize>> {
    let mut prefix = PrefixMax::new(frame_count);
    let mut runs: HashMap<usize, Vec<Run>> = HashMap::new();
    let mut states: Vec<State> = Vec::new();
    let mut winner: Option<Best> = None;

    for (event, candidates) in options.iter().enumerate() {
        let mut fresh: Vec<(usize, Run)> = Vec::new();
        for (option, candidate) in candidates.iter().enumerate() {
            // Also turns away a gain that is not a number.
            if candidate.gain.partial_cmp(&0.0) != Some(Ordering::Greater) {
                continue;
            }
            let mut extend = |previous: Option<Best>, mut sharing: Vec<usize>| {
                let state = states.len() as u32;
                states.push(State {
                    event,
                    option,
                    previous: previous.map(|p| p.state),
                });
                sharing.push(event);
                let total = candidate.gain + previous.map_or(0.0, |p| p.total);
                fresh.push((
                    candidate.frame,
                    Run {
                        best: Best { total, state },
                        events: sharing,
                    },
                ));
            };
            // Either the first event at this frame, after anything matched
            // to an earlier one ...
            extend(prefix.before(candidate.frame), Vec::new());
            // ... or one more in a run already there, if nobody in that run
            // is the same player.
            if let (Some(actor), Some(sharing)) = (actors[event], runs.get(&candidate.frame)) {
                for run in sharing {
                    let all_others = run
                        .events
                        .iter()
                        .all(|other| actors[*other].is_some_and(|name| name != actor));
                    if all_others {
                        extend(Some(run.best), run.events.clone());
                    }
                }
            }
        }
        // Published only after the whole event is scored, so an event never
        // chains onto its own alternatives.
        for (frame, run) in fresh {
            prefix.insert(frame, run.best);
            if winner.is_none_or(|w| run.best.total > w.total) {
                winner = Some(run.best);
            }
            let held = runs.entry(frame).or_default();
            held.push(run);
            if held.len() > MAX_RUNS_PER_FRAME {
                held.sort_by(|a, b| b.best.total.total_cmp(&a.best.total));
                held.truncate(MAX_RUNS_PER_FRAME);
            }
        }
    }

    let mut chosen = vec![None; options.len()];
    let mut cursor = winner.map(|w| w.state);
    while let Some(state) = cursor {
        let state = &states[state as usize];
        chosen[state.event] = Some(state.option);
        cursor = state.previous;
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;

    fn option(frame: usize, gain: f64) -> Choice {
        Choice { frame, gain }
    }

    /// Exhaustive reference: best total over every choice that keeps the
    /// order and never puts one player twice in a frame.
    fn brute_force(options: &[Vec<Choice>], actors: &[Option<&str>]) -> f64 {
        fn walk(
            options: &[Vec<Choice>],
            actors: &[Option<&str>],
            event: usize,
            last: Option<(usize, Vec<usize>)>,
        ) -> f64 {
            if event == options.len() {
                return 0.0;
            }
            let mut best = walk(options, actors, event + 1, last.clone());
            for candidate in &options[event] {
                if candidate.gain <= 0.0 {
                    continue;
                }
                let sharing = match &last {
                    None => Some(Vec::new()),
                    Some((frame, _)) if candidate.frame > *frame => Some(Vec::new()),
                    Some((frame, sharing)) if candidate.frame == *frame => sharing
                        .iter()
                        .all(|other| {
                            matches!((actors[event], actors[*other]), (Some(a), Some(b)) if a != b)
                        })
                        .then(|| sharing.clone()),
                    _ => None,
                };
                if let Some(mut sharing) = sharing {
                    sharing.push(event);
                    let rest = walk(options, actors, event + 1, Some((candidate.frame, sharing)));
                    best = best.max(candidate.gain + rest);
                }
            }
            best
        }
        walk(options, actors, 0, None)
    }

    fn total(options: &[Vec<Choice>], chosen: &[Option<usize>]) -> f64 {
        chosen
            .iter()
            .enumerate()
            .filter_map(|(event, option)| option.map(|o| options[event][o].gain))
            .sum()
    }

    #[test]
    fn matched_events_never_run_backwards() {
        let options = vec![
            vec![option(10, 0.5), option(40, 0.9)],
            vec![option(20, 0.8)],
            vec![option(30, 0.7), option(60, 0.2)],
        ];
        let chosen = align(&options, &[Some("a"), Some("b"), Some("c")], 100);
        assert_eq!(chosen, vec![Some(0), Some(0), Some(0)]);
    }

    #[test]
    fn a_contradicting_event_is_left_out_rather_than_reordered() {
        let options = vec![
            vec![option(50, 0.9)],
            vec![option(10, 0.3)],
            vec![option(60, 0.9)],
        ];
        let chosen = align(&options, &[Some("a"), Some("b"), Some("c")], 100);
        assert_eq!(chosen, vec![Some(0), None, Some(0)]);
    }

    #[test]
    fn two_players_may_share_a_frame_but_one_player_may_not() {
        let options = vec![vec![option(30, 0.6)], vec![option(30, 0.6)]];
        let contest = align(&options, &[Some("a"), Some("b")], 100);
        assert_eq!(contest, vec![Some(0), Some(0)]);
        let same_player = align(&options, &[Some("a"), Some("a")], 100);
        assert_eq!(same_player.iter().flatten().count(), 1);
    }

    #[test]
    fn a_player_never_appears_twice_in_a_frame_even_around_another_player() {
        // a, b, a all want frame 30. The middle event must not let the first
        // player's two events meet through it.
        let options = vec![
            vec![option(30, 0.6)],
            vec![option(30, 0.9)],
            vec![option(30, 0.7)],
        ];
        let actors = [Some("a"), Some("b"), Some("a")];
        let chosen = align(&options, &actors, 100);
        assert_eq!(chosen, vec![None, Some(0), Some(0)]);
        // With somewhere else to go, the weaker of the two moves instead.
        let options = vec![
            vec![option(30, 0.6), option(20, 0.5)],
            vec![option(30, 0.9)],
            vec![option(30, 0.7)],
        ];
        let chosen = align(&options, &actors, 100);
        assert_eq!(chosen, vec![Some(1), Some(0), Some(0)]);
    }

    #[test]
    fn a_gain_that_is_not_a_number_is_never_chosen() {
        let options = vec![vec![option(10, f64::NAN), option(20, 0.4)]];
        assert_eq!(align(&options, &[Some("a")], 100), vec![Some(1)]);
    }

    #[test]
    fn small_graphs_match_exhaustive_search() {
        // Deterministic pseudo-random graphs, small enough to enumerate.
        let mut seed = 0x9E37_79B9_u32;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        let names = ["a", "b", "c"];
        for _ in 0..200 {
            let events = 2 + (next() % 5) as usize;
            let options: Vec<Vec<Choice>> = (0..events)
                .map(|_| {
                    (0..(next() % 4))
                        .map(|_| option((next() % 12) as usize, f64::from(next() % 100) / 100.0))
                        .collect()
                })
                .collect();
            let actors: Vec<Option<&str>> = (0..events)
                .map(|_| Some(names[(next() % 3) as usize]))
                .collect();
            let chosen = align(&options, &actors, 12);
            let expected = brute_force(&options, &actors);
            assert!(
                (total(&options, &chosen) - expected).abs() < 1e-9,
                "{options:?} {actors:?} -> {chosen:?}, expected {expected}"
            );
        }
    }
}
