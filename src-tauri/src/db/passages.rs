//! The most demanding passages: the 1, 3, 5 and 10 minutes in which a player
//! covered the most ground, and those with the most of it above 20 km/h.
//!
//! The steps are those of `metrics`, so no passage exceeds the player's total.
//! The windows slide in Rust: as SQL window functions they took over 3 s a match.

use super::{
    metrics::{FAST_MS, MOTION},
    DuckDb,
};
use crate::{
    error::{AppError, AppResult},
    models::{Passage, PassageLength, PlayerPassages},
};

const MINUTES: [i32; 4] = [1, 3, 5, 10];
/// The share of a window in which the player has to be tracked. All of it would
/// drop a true peak for one lost frame.
const TRACKED: f64 = 0.95;
/// Metres below which two windows are equal, well above the rounding of sums.
const EQUAL_M: f64 = 1e-6;

/// Movement between two samples, milliseconds and m/s.
struct Step {
    start: f64,
    end: f64,
    speed: f64,
}

/// The hardest windows of one length so far.
#[derive(Default)]
struct Best {
    distance: Option<Passage>,
    fast: Option<Passage>,
}

/// Fast running is a matter of seconds, so many windows hold the same of it.
/// The latest of them starts with the running that counts.
fn keep(best: &mut Option<Passage>, found: Passage, of: impl Fn(&Passage) -> f64) {
    if best
        .as_ref()
        .is_none_or(|best| of(&found) >= of(best) - EQUAL_M)
    {
        *best = Some(found);
    }
}

/// Slides every window over the steps of one player in one period.
fn slide(steps: &[Step], best: &mut [Best; MINUTES.len()]) {
    let Some(last) = steps.last() else { return };
    // Up to the start of every step: tracked time, metres, metres run fast.
    let mut sums = Vec::with_capacity(steps.len() + 1);
    let mut sum = [0.; 3];
    sums.push(sum);
    for step in steps {
        for (total, part) in sum.iter_mut().zip(share(step, step.end)) {
            *total += part;
        }
        sums.push(sum);
    }
    for (minutes, best) in MINUTES.iter().zip(best) {
        let length = f64::from(*minutes) * 60_000.;
        let mut next = 0;
        for (i, step) in steps.iter().enumerate() {
            let end = step.start + length;
            if end > last.end {
                break;
            }
            while steps.get(next).is_some_and(|step| step.end <= end) {
                next += 1;
            }
            let cut = steps
                .get(next)
                .filter(|step| step.start < end)
                .map_or([0.; 3], |step| share(step, end));
            let [tracked, metres, fast_metres] =
                std::array::from_fn(|of| sums[next][of] - sums[i][of] + cut[of]);
            if tracked < TRACKED * length {
                continue;
            }
            let found = Passage {
                start_ms: step.start,
                metres,
                fast_metres,
            };
            keep(&mut best.distance, found.clone(), |of| of.metres);
            keep(&mut best.fast, found, |of| of.fast_metres);
        }
    }
}

/// What a step adds up to a moment inside it.
fn share(step: &Step, until: f64) -> [f64; 3] {
    let time = until - step.start;
    let metres = step.speed * time / 1000.;
    let fast = if step.speed > FAST_MS { metres } else { 0. };
    [time, metres, fast]
}

impl DuckDb {
    /// Every player's most demanding passages, within one range of the data
    /// clock (milliseconds) or the whole match.
    pub fn compute_peak_passages(
        &self,
        project_id: &str,
        range: Option<(f64, f64)>,
    ) -> AppResult<Vec<PlayerPassages>> {
        let (lo, hi) = range.unwrap_or((f64::MIN, f64::MAX));
        if !lo.is_finite() || !hi.is_finite() {
            return Err(AppError::Validation("Time ranges must be finite".into()));
        }
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        let database = |e: duckdb::Error| AppError::Database(e.to_string());
        self.with_conn(|conn| {
            let sides = super::frames::roster_sides(conn, project_id, &dataset_id)?;
            let sql = format!(
                "{MOTION} SELECT player_id, COALESCE(team_id, 'Unknown'), period_id,
                    prev_ts, timestamp_ms, speed_ms
                FROM motion WHERE speed_ms IS NOT NULL AND timestamp_ms > ? AND prev_ts < ?
                ORDER BY player_id, team_id, period_id, frame_id"
            );
            let mut stmt = conn.prepare(&sql).map_err(database)?;
            let mut rows = stmt
                .query(duckdb::params![project_id, dataset_id, lo, hi])
                .map_err(database)?;

            let mut players: Vec<PlayerPassages> = Vec::new();
            let mut best: [Best; MINUTES.len()] = Default::default();
            let mut steps: Vec<Step> = Vec::new();
            let mut period = None;
            let finish = |players: &mut Vec<PlayerPassages>, best: &mut [Best; MINUTES.len()]| {
                if let Some(player) = players.last_mut() {
                    player.lengths = MINUTES
                        .into_iter()
                        .zip(std::mem::take(best))
                        .map(|(minutes, Best { distance, fast })| PassageLength {
                            minutes,
                            distance,
                            fast,
                        })
                        .collect();
                }
            };
            while let Some(row) = rows.next().map_err(database)? {
                let text = |i: usize| {
                    row.get_ref(i)
                        .map_err(database)?
                        .as_str()
                        .map_err(|e| AppError::Database(e.to_string()))
                };
                let (player_id, team_id) = (text(0)?, text(1)?);
                let of: i32 = row.get(2).map_err(database)?;
                let is_same = players
                    .last()
                    .is_some_and(|last| last.player_id == player_id && last.team_id == team_id);
                if !is_same || period != Some(of) {
                    slide(&steps, &mut best);
                    steps.clear();
                    period = Some(of);
                }
                if !is_same {
                    finish(&mut players, &mut best);
                    players.push(PlayerPassages {
                        player_id: player_id.to_owned(),
                        side: sides.get(team_id).copied(),
                        team_id: team_id.to_owned(),
                        lengths: Vec::new(),
                    });
                }
                let start = row.get::<_, i64>(3).map_err(database)? as f64;
                let end = row.get::<_, i64>(4).map_err(database)? as f64;
                steps.push(Step {
                    start: start.max(lo),
                    end: end.min(hi),
                    speed: row.get(5).map_err(database)?,
                });
            }
            slide(&steps, &mut best);
            finish(&mut players, &mut best);
            Ok(players)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::metrics::tests::{dataset_from, straight_line, Step as Sample};
    use super::*;

    /// Steps at a cadence, with the speed (m/s) at the start of each second.
    fn run(hz: usize, seconds: usize, speed: impl Fn(usize) -> f64) -> Vec<Step> {
        let length = 1000. / hz as f64;
        (0..seconds * hz)
            .map(|i| Step {
                start: i as f64 * length,
                end: (i + 1) as f64 * length,
                speed: speed(i / hz),
            })
            .collect()
    }

    fn of(steps: &[Step]) -> [Best; MINUTES.len()] {
        let mut best = Default::default();
        slide(steps, &mut best);
        best
    }

    fn assert_passage(found: &Option<Passage>, start_ms: f64, metres: f64, fast_metres: f64) {
        let found = found.as_ref().expect("a passage");
        for (actual, expected) in [
            (found.start_ms, start_ms),
            (found.metres, metres),
            (found.fast_metres, fast_metres),
        ] {
            assert!(
                (actual - expected).abs() < 1e-6,
                "expected {expected}, got {actual} in {found:?}"
            );
        }
    }

    #[test]
    fn a_peak_may_cross_a_minute_boundary() {
        for hz in [10, 25, 50] {
            let steps = run(hz, 180, |s| if (30..90).contains(&s) { 4. } else { 1. });
            let [one, three, five, _] = of(&steps);
            assert_passage(&one.distance, 30_000., 240., 0.);
            // Exactly as long as the player's time.
            assert_passage(&three.distance, 0., 360., 0.);
            assert!(five.distance.is_none() && five.fast.is_none());
        }
    }

    #[test]
    fn each_measure_has_its_own_passage() {
        // Steady at 5 m/s in the first minute, a 5 s sprint in the third.
        let steps = run(25, 240, |s| match s {
            0..60 => 5.,
            150..155 => 8.,
            _ => 1.,
        });
        let [one, ..] = of(&steps);
        assert_passage(&one.distance, 0., 300., 0.);
        // Every window around the sprint holds it. The latest starts with it.
        assert_passage(&one.fast, 150_000., 95., 40.);
    }

    #[test]
    fn a_sprint_at_the_end_is_found_in_the_last_window() {
        let steps = run(25, 120, |s| if s >= 115 { 8. } else { 1. });
        assert_passage(&of(&steps)[0].fast, 60_000., 95., 40.);
    }

    #[test]
    fn without_fast_running_there_is_none_to_find() {
        let steps = run(25, 90, |_| 5.);
        let [one, ..] = of(&steps);
        assert_eq!(one.fast.unwrap().fast_metres, 0.);
    }

    #[test]
    fn a_window_may_end_inside_a_step() {
        // Steps of 70 ms do not divide a minute.
        let steps: Vec<_> = (0..1000)
            .map(|i| Step {
                start: i as f64 * 70.,
                end: (i + 1) as f64 * 70.,
                speed: 6.,
            })
            .collect();
        let found = of(&steps)[0].distance.clone().unwrap();
        assert!((found.metres - 360.).abs() < 1e-6);
        assert!((found.fast_metres - 360.).abs() < 1e-6);
    }

    #[test]
    fn lost_time_counts_up_to_a_limit_and_is_not_filled() {
        let gap = |lost: std::ops::Range<usize>| {
            let mut steps = run(25, 60, |_| 4.);
            steps.drain(lost);
            of(&steps)[0].distance.clone()
        };
        assert_passage(&gap(700..701), 0., 239.84, 0.);
        // 3 of 60 seconds is the limit.
        assert_passage(&gap(700..775), 0., 228., 0.);
        assert!(gap(700..776).is_none());
    }

    #[test]
    fn a_window_stays_inside_the_time_the_player_was_tracked() {
        // 59 s are more than 95% of a minute, but no minute.
        assert!(of(&run(25, 59, |_| 4.))[0].distance.is_none());
        assert!(of(&[])[0].distance.is_none());
    }

    #[test]
    fn passages_follow_the_chosen_time() {
        // 3 min at 2 m/s.
        let db = dataset_from(&straight_line(1801, 100, 0.2));
        let found = |range| db.compute_peak_passages("project", range).unwrap();
        let all = found(None);
        assert_eq!(all.len(), 1);
        assert_eq!(
            all[0].lengths.iter().map(|l| l.minutes).collect::<Vec<_>>(),
            MINUTES
        );
        assert_passage(&all[0].lengths[1].distance, 0., 360., 0.);
        assert!(all[0].lengths[2].distance.is_none());

        // The range cuts the first step in half.
        let part = found(Some((50., 60_050.)));
        assert_passage(&part[0].lengths[0].distance, 50., 120., 0.);
        assert!(found(Some((50., 60_000.)))[0].lengths[0].distance.is_none());
        assert!(found(Some((900_000., 960_000.))).is_empty());
        assert!(db
            .compute_peak_passages("project", Some((0., f64::NAN)))
            .is_err());
        assert!(db.compute_peak_passages("other", None).unwrap().is_empty());
    }

    #[test]
    fn no_passage_joins_two_periods() {
        let path: Vec<_> = (0..=1200)
            .map(|i| Sample {
                at_ms: i * 100,
                // Fast from 0:30 to 1:30, with the break at 1:00.
                x: (i.clamp(300, 900) - 300) as f64 * 0.4 + i as f64 * 0.1,
                y: 0.,
            })
            .collect();
        let db = dataset_from(&path);
        let one = |db: &DuckDb| {
            let found = db.compute_peak_passages("project", None).unwrap();
            found[0].lengths[0].distance.clone()
        };
        assert_passage(&one(&db), 30_000., 300., 0.);
        db.with_conn(|conn| {
            conn.execute_batch("UPDATE provider_frame_metadata SET period_id=2 WHERE frame_id>=600")
                .map_err(|e| AppError::Database(e.to_string()))
        })
        .unwrap();
        // A whole minute is only left in the second period.
        assert_passage(&one(&db), 60_000., 180., 0.);
    }

    #[test]
    fn no_passage_exceeds_the_total() {
        let path: Vec<_> = (0..=700)
            .map(|i| Sample {
                at_ms: i * 100,
                x: i as f64 * 0.3 + (i as f64 / 40.).sin() * 12.,
                y: 0.,
            })
            .collect();
        let db = dataset_from(&path);
        let total = &db.compute_physical_metrics("project", None).unwrap()[0];
        let found = &db.compute_peak_passages("project", None).unwrap()[0].lengths[0];
        let fast = (total.hsr_distance_km + total.sprint_distance_km) * 1000.;
        assert!(found.distance.as_ref().unwrap().metres <= total.total_distance_km * 1000.);
        let peak = found.fast.as_ref().unwrap().fast_metres;
        assert!(peak > 0. && peak <= fast + 1e-9, "{peak} of {fast}");
    }
}
