//! FIFA event-to-frame synchronization: `fifa_latency_v1`.
//!
//! FIFA event times run behind the tracking clock by a constant latency —
//! 1,040 ms in the sample delivery, in both periods, without drift. It is
//! measured per period from where the events put their actors: over the
//! period's passes and receptions, the offset at which the event locations lie
//! closest to the actors' tracked positions. Every mapped event then links to
//! the frame nearest its corrected time, and its confidence says how far its
//! actor stood from the event location at that frame.

use super::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::TeamSide;
use crate::parsers::fifa_timeline::{
    BundleData, PeriodSpan, PlayerEvents, RosterPlayer, RosterTeam,
};
use duckdb::{Connection, OptionalExt};
use std::collections::{BTreeMap, BTreeSet};

const SYNC_METHOD: &str = "fifa_latency_v1";
/// Offsets scored, both ways, and their step: one frame.
const SEARCH_MS: i64 = 3_000;
const SEARCH_STEP_MS: i64 = 20;
/// A tracked position scores an offset only within one frame of it.
const SAMPLE_TOLERANCE_MS: i64 = 20;
/// Fewest scored events, and largest median distance, for an estimate to
/// stand. Event locations put on the ball rather than the actor fail it, and
/// then nothing is linked rather than linked wrongly.
const MIN_SCORED_EVENTS: usize = 50;
const MAX_MEDIAN_DISTANCE_M: f64 = 0.5;
/// How far a frame may lie from an event's corrected time. Within a period
/// the nearest frame is about 10 ms away; the margin admits the kick-off,
/// which the corrected clock puts 40 ms before the period's first frame.
const MAX_LINK_DISTANCE_MS: i64 = 100;
/// Distance at which an event's confidence reaches zero.
const CONFIDENCE_RANGE_M: f64 = 2.0;
/// A type whose median distance exceeds this is named in a warning.
const TYPE_WARNING_DISTANCE_M: f64 = 1.0;

/// A pass or reception with its actor's track around it.
#[derive(Debug, Clone, PartialEq)]
struct LatencySample {
    time_ms: i64,
    start: (f64, f64),
    /// The actor's tracked positions as (period time, x, y), in time order.
    track: Vec<(i64, f64, f64)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct LatencyEstimate {
    latency_ms: i64,
    events: usize,
    median_m: f64,
}

impl LatencyEstimate {
    fn stands(&self) -> bool {
        self.events >= MIN_SCORED_EVENTS && self.median_m <= MAX_MEDIAN_DISTANCE_M
    }
}

/// An event's link: its frame and the frame's offset from the event's own time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Link {
    event_id: i64,
    frame_id: i64,
    offset_ms: i64,
}

/// The item of `sorted`, ordered by `time`, nearest `target` if within
/// `tolerance`; the earlier of two equally near.
fn nearest<T: Copy>(
    sorted: &[T],
    target: i64,
    tolerance: i64,
    time: impl Fn(&T) -> i64,
) -> Option<T> {
    let after = sorted.partition_point(|item| time(item) < target);
    [after.checked_sub(1), Some(after)]
        .into_iter()
        .flatten()
        .filter_map(|index| sorted.get(index))
        .min_by_key(|item| (time(item) - target).abs())
        .filter(|item| (time(item) - target).abs() <= tolerance)
        .copied()
}

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some(if values.len() % 2 == 0 {
        (values[middle - 1] + values[middle]) / 2.0
    } else {
        values[middle]
    })
}

/// The offset, in `SEARCH_STEP_MS` steps within `SEARCH_MS`, at which the
/// samples' locations lie closest to their actors by median; `None` when no
/// offset scores a sample. The earliest of equal offsets wins.
fn estimate_latency(samples: &[LatencySample]) -> Option<LatencyEstimate> {
    let mut best: Option<LatencyEstimate> = None;
    for latency_ms in (-SEARCH_MS..=SEARCH_MS).step_by(SEARCH_STEP_MS as usize) {
        let mut distances = samples
            .iter()
            .filter_map(|sample| {
                let (_, x, y) = nearest(
                    &sample.track,
                    sample.time_ms + latency_ms,
                    SAMPLE_TOLERANCE_MS,
                    |point| point.0,
                )?;
                Some((x - sample.start.0).hypot(y - sample.start.1))
            })
            .collect::<Vec<_>>();
        let Some(median_m) = median(&mut distances) else {
            continue;
        };
        if best.is_none_or(|best| median_m < best.median_m) {
            best = Some(LatencyEstimate {
                latency_ms,
                events: distances.len(),
                median_m,
            });
        }
    }
    best
}

/// One estimate for each period that has events and frames: a period without
/// frames has nothing to measure and nothing to link.
fn estimate_periods(
    events: &[(i64, i32, i64)],
    samples: &BTreeMap<i32, Vec<LatencySample>>,
    frames: &BTreeMap<i32, Vec<(i64, i64)>>,
) -> BTreeMap<i32, Option<LatencyEstimate>> {
    events
        .iter()
        .map(|(_, period_id, _)| *period_id)
        .filter(|period_id| frames.contains_key(period_id))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|period_id| {
            let estimate = samples
                .get(&period_id)
                .and_then(|period| estimate_latency(period));
            (period_id, estimate)
        })
        .collect()
}

/// Each period's latency: its own estimate when that stands, otherwise the
/// standing estimate scored on the most events. A period with neither gets
/// none, and its events stay unlinked.
fn choose_latencies(
    estimates: &BTreeMap<i32, Option<LatencyEstimate>>,
) -> (BTreeMap<i32, i64>, Vec<String>) {
    let fallback = estimates
        .iter()
        .filter_map(|(period_id, estimate)| {
            estimate
                .filter(LatencyEstimate::stands)
                .map(|estimate| (*period_id, estimate))
        })
        .max_by_key(|(_, estimate)| estimate.events);
    let mut latencies = BTreeMap::new();
    let mut warnings = Vec::new();
    for (period_id, estimate) in estimates {
        match (estimate.filter(LatencyEstimate::stands), fallback) {
            (Some(own), _) => {
                latencies.insert(*period_id, own.latency_ms);
            }
            (None, Some((other, borrowed))) => {
                latencies.insert(*period_id, borrowed.latency_ms);
                warnings.push(format!(
                    "FIFA event latency of period {period_id} could not be measured; \
                     period {other}'s {} ms is used",
                    borrowed.latency_ms
                ));
            }
            (None, None) => {}
        }
    }
    if fallback.is_none() && !estimates.is_empty() {
        warnings.push(format!(
            "FIFA events are not linked to tracking frames: no period has \
             {MIN_SCORED_EVENTS} passes and receptions that lie within \
             {MAX_MEDIAN_DISTANCE_M} m of their players at one latency"
        ));
    }
    (latencies, warnings)
}

/// Each event's link to the frame of its period nearest its time plus the
/// period's latency, within `MAX_LINK_DISTANCE_MS`. `events` holds
/// (event id, period, period time); `frames` each period's
/// (period time, frame id) in time order.
fn link_events(
    events: &[(i64, i32, i64)],
    frames: &BTreeMap<i32, Vec<(i64, i64)>>,
    latencies: &BTreeMap<i32, i64>,
) -> Vec<Link> {
    events
        .iter()
        .filter_map(|(event_id, period_id, time_ms)| {
            let latency_ms = latencies.get(period_id)?;
            let (frame_time_ms, frame_id) = nearest(
                frames.get(period_id)?,
                time_ms + latency_ms,
                MAX_LINK_DISTANCE_MS,
                |frame| frame.0,
            )?;
            Some(Link {
                event_id: *event_id,
                frame_id,
                offset_ms: frame_time_ms - time_ms,
            })
        })
        .collect()
}

fn database(error: duckdb::Error) -> AppError {
    AppError::Database(error.to_string())
}

/// Each period's passes and receptions with their actors' tracks, searched
/// a step beyond `SEARCH_MS`.
fn load_latency_samples(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<BTreeMap<i32, Vec<LatencySample>>> {
    let window_ms = SEARCH_MS + SAMPLE_TOLERANCE_MS;
    let mut statement = conn
        .prepare(
            "SELECT event.period_id, event.event_id, event.period_time_ms,
                    event.start_x, event.start_y, frame.period_time_ms, track.x, track.y
               FROM provider_events AS event
               JOIN provider_frame_metadata AS frame
                 ON frame.project_id = event.project_id
                AND frame.dataset_id = event.dataset_id
                AND frame.period_id = event.period_id
                AND frame.period_time_ms BETWEEN event.period_time_ms - ?
                                             AND event.period_time_ms + ?
               JOIN provider_tracking_frames AS track
                 ON track.project_id = frame.project_id
                AND track.dataset_id = frame.dataset_id
                AND track.frame_id = frame.frame_id
                AND track.player_id = event.player_id
              WHERE event.project_id = ? AND event.dataset_id = ?
                AND event.event_type IN ('pass', 'reception')
                AND event.start_x IS NOT NULL AND event.start_y IS NOT NULL
              ORDER BY event.period_id, event.event_id, frame.period_time_ms",
        )
        .map_err(database)?;
    let rows = statement
        .query_map(
            duckdb::params![window_ms, window_ms, project_id, dataset_id],
            |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    (row.get::<_, f64>(3)?, row.get::<_, f64>(4)?),
                    (
                        row.get::<_, i64>(5)?,
                        row.get::<_, f64>(6)?,
                        row.get::<_, f64>(7)?,
                    ),
                ))
            },
        )
        .map_err(database)?;
    let mut samples = BTreeMap::<i32, Vec<LatencySample>>::new();
    let mut current: Option<(i32, i64)> = None;
    for row in rows {
        let (period_id, event_id, time_ms, start, point) = row.map_err(database)?;
        let period = samples.entry(period_id).or_default();
        if current != Some((period_id, event_id)) {
            current = Some((period_id, event_id));
            period.push(LatencySample {
                time_ms,
                start,
                track: Vec::new(),
            });
        }
        if let Some(sample) = period.last_mut() {
            sample.track.push(point);
        }
    }
    Ok(samples)
}

impl DuckDb {
    /// Links a FIFA dataset's events to its frames by `fifa_latency_v1`,
    /// replacing any earlier links, and returns the warnings for the import
    /// diagnostics.
    pub fn synchronize_fifa_events_by_latency(
        &self,
        project_id: &str,
        dataset_id: &str,
    ) -> AppResult<Vec<String>> {
        self.with_conn(|conn| {
            let samples = load_latency_samples(conn, project_id, dataset_id)?;
            let mut statement = conn
                .prepare(
                    "SELECT event_id, period_id, period_time_ms
                       FROM provider_events
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY event_id",
                )
                .map_err(database)?;
            let events = statement
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(database)?
                .collect::<Result<Vec<(i64, i32, i64)>, _>>()
                .map_err(database)?;
            let mut statement = conn
                .prepare(
                    "SELECT period_id, period_time_ms, frame_id
                       FROM provider_frame_metadata
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY period_id, period_time_ms, frame_id",
                )
                .map_err(database)?;
            let mut frames = BTreeMap::<i32, Vec<(i64, i64)>>::new();
            for row in statement
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok((row.get::<_, i32>(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(database)?
            {
                let (period_id, time_ms, frame_id) = row.map_err(database)?;
                frames
                    .entry(period_id)
                    .or_default()
                    .push((time_ms, frame_id));
            }

            let estimates = estimate_periods(&events, &samples, &frames);
            for (period_id, estimate) in &estimates {
                match estimate {
                    Some(estimate) => log::info!(
                        "FIFA latency, period {period_id}: {} ms from {} passes and \
                         receptions, median distance {:.2} m",
                        estimate.latency_ms,
                        estimate.events,
                        estimate.median_m
                    ),
                    None => log::info!("FIFA latency, period {period_id}: nothing to score"),
                }
            }
            let (latencies, mut warnings) = choose_latencies(&estimates);
            let links = link_events(&events, &frames, &latencies);

            conn.execute_batch(
                "DROP TABLE IF EXISTS provider_fifa_sync_links;
                 CREATE TEMP TABLE provider_fifa_sync_links (
                    event_id BIGINT NOT NULL,
                    frame_id BIGINT NOT NULL,
                    offset_ms BIGINT NOT NULL
                 );",
            )
            .map_err(database)?;
            {
                let mut appender = conn
                    .appender("provider_fifa_sync_links")
                    .map_err(database)?;
                for link in &links {
                    appender
                        .append_row(duckdb::params![
                            link.event_id,
                            link.frame_id,
                            link.offset_ms
                        ])
                        .map_err(database)?;
                }
                appender.flush().map_err(database)?;
            }
            conn.execute(
                "UPDATE provider_events
                    SET frame_id = NULL,
                        sync_offset_ms = NULL,
                        sync_method = NULL,
                        sync_confidence = NULL
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(database)?;
            conn.execute(
                "UPDATE provider_events AS event
                    SET frame_id = link.frame_id,
                        sync_offset_ms = link.offset_ms,
                        sync_method = ?
                   FROM provider_fifa_sync_links AS link
                  WHERE event.project_id = ?
                    AND event.dataset_id = ?
                    AND event.event_id = link.event_id",
                duckdb::params![SYNC_METHOD, project_id, dataset_id],
            )
            .map_err(database)?;
            conn.execute_batch("DROP TABLE provider_fifa_sync_links;")
                .map_err(database)?;

            // How far each linked event's actor stood from its location at
            // the linked frame; an untracked actor or an event without a
            // location leaves the confidence empty.
            let distance = "SQRT(POWER(track.x - event.start_x, 2) \
                            + POWER(track.y - event.start_y, 2))";
            let actor_at_frame = "event.project_id = ? AND event.dataset_id = ?
                   AND event.sync_method = ?
                   AND event.start_x IS NOT NULL AND event.start_y IS NOT NULL
                   AND track.project_id = event.project_id
                   AND track.dataset_id = event.dataset_id
                   AND track.frame_id = event.frame_id
                   AND track.player_id = event.player_id";
            conn.execute(
                &format!(
                    "UPDATE provider_events AS event
                        SET sync_confidence = 1.0 - LEAST({distance}, ?) / ?
                       FROM provider_tracking_frames AS track
                      WHERE {actor_at_frame}"
                ),
                duckdb::params![
                    CONFIDENCE_RANGE_M,
                    CONFIDENCE_RANGE_M,
                    project_id,
                    dataset_id,
                    SYNC_METHOD
                ],
            )
            .map_err(database)?;
            let mut statement = conn
                .prepare(&format!(
                    "SELECT event.event_type, MEDIAN({distance}), COUNT(*)
                       FROM provider_events AS event, provider_tracking_frames AS track
                      WHERE {actor_at_frame}
                      GROUP BY event.event_type
                      ORDER BY event.event_type"
                ))
                .map_err(database)?;
            let type_distances = statement
                .query_map(
                    duckdb::params![project_id, dataset_id, SYNC_METHOD],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, f64>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            for (event_type, median_m, count) in type_distances {
                log::info!(
                    "FIFA {event_type}: median distance {median_m:.2} m over {count} linked events"
                );
                if median_m > TYPE_WARNING_DISTANCE_M {
                    warnings.push(format!(
                        "FIFA {event_type} events lie a median {median_m:.1} m from their \
                         player at the linked frame; check their links"
                    ));
                }
            }
            Ok(warnings)
        })
    }

    /// The active FIFA dataset's roster, each player's events on the data clock
    /// (period time plus the period's start, a frame's timestamp minus its
    /// period time) and each period's frames with its event latency (the
    /// median offset of its linked events).
    pub fn fifa_timeline_data(&self, project_id: &str) -> AppResult<BundleData> {
        self.with_conn(|conn| {
            let dataset_id = conn
                .query_row(
                    "SELECT dataset_id FROM provider_datasets
                      WHERE project_id = ? AND is_active = TRUE AND format = 'fifa'
                      LIMIT 1",
                    [project_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(database)?
                .ok_or_else(|| {
                    AppError::Validation("The project holds no imported FIFA data".into())
                })?;
            let params = duckdb::params![project_id, dataset_id];

            let mut statement = conn
                .prepare(
                    "SELECT player_id, team_id, jersey, name FROM provider_players
                      WHERE project_id = ? AND dataset_id = ?",
                )
                .map_err(database)?;
            let roster = statement
                .query_map(params, |row| {
                    Ok(RosterPlayer {
                        player_id: row.get(0)?,
                        team_id: row.get(1)?,
                        jersey: row.get(2)?,
                        name: row.get(3)?,
                    })
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;

            // A team of neither side is left out: nothing is filed under it.
            let mut statement = conn
                .prepare(
                    "SELECT team_id, side, name FROM provider_teams
                      WHERE project_id = ? AND dataset_id = ?",
                )
                .map_err(database)?;
            let teams = statement
                .query_map(params, |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?
                .into_iter()
                .filter_map(|(team_id, side, name)| {
                    Some(RosterTeam {
                        team_id,
                        side: TeamSide::from_roster(&side)?,
                        name,
                    })
                })
                .collect();

            let mut statement = conn
                .prepare(
                    "SELECT event.player_id, event.period_id,
                            event.period_time_ms + base.start_ms AS data_ms
                       FROM provider_raw_events AS event
                       JOIN (SELECT period_id, MIN(timestamp_ms - period_time_ms) AS start_ms
                               FROM provider_frame_metadata
                              WHERE project_id = ? AND dataset_id = ?
                              GROUP BY period_id) AS base
                         ON base.period_id = event.period_id
                      WHERE event.project_id = ? AND event.dataset_id = ?
                        AND event.player_id IS NOT NULL
                      ORDER BY data_ms",
                )
                .map_err(database)?;
            let mut events = PlayerEvents::new();
            for row in statement
                .query_map(
                    duckdb::params![project_id, dataset_id, project_id, dataset_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?)),
                )
                .map_err(database)?
            {
                let (player_id, period_id, data_ms) = row.map_err(database)?;
                events
                    .entry(player_id)
                    .or_default()
                    .push((period_id, data_ms));
            }

            let mut statement = conn
                .prepare(
                    "SELECT frame.period_id, MIN(frame.timestamp_ms), MAX(frame.timestamp_ms),
                            latency.latency_ms
                       FROM provider_frame_metadata AS frame
                       JOIN (SELECT period_id,
                                    CAST(ROUND(MEDIAN(sync_offset_ms)) AS BIGINT) AS latency_ms
                               FROM provider_events
                              WHERE project_id = ? AND dataset_id = ? AND sync_method = ?
                                AND sync_offset_ms IS NOT NULL
                              GROUP BY period_id) AS latency
                         ON latency.period_id = frame.period_id
                      WHERE frame.project_id = ? AND frame.dataset_id = ?
                      GROUP BY frame.period_id, latency.latency_ms
                      ORDER BY frame.period_id",
                )
                .map_err(database)?;
            let periods = statement
                .query_map(
                    duckdb::params![project_id, dataset_id, SYNC_METHOD, project_id, dataset_id],
                    |row| {
                        Ok(PeriodSpan {
                            period_id: row.get(0)?,
                            first_ms: row.get(1)?,
                            last_ms: row.get(2)?,
                            latency_ms: row.get(3)?,
                        })
                    },
                )
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            if periods.is_empty() {
                return Err(AppError::Validation(
                    "The FIFA events were not synchronized with the tracking, so the \
                     timeline cannot be placed"
                        .into(),
                ));
            }
            Ok(BundleData {
                roster,
                teams,
                events,
                periods,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A player running along x at 5 m/s, sampled every 20 ms from `from_ms`.
    fn running_track(from_ms: i64, to_ms: i64) -> Vec<(i64, f64, f64)> {
        (from_ms..=to_ms)
            .step_by(20)
            .map(|time| (time, time as f64 * 0.005, 3.0))
            .collect()
    }

    /// Events stamped `latency` after the moment their actor was at their
    /// location.
    fn delayed_samples(count: i64, latency_ms: i64) -> Vec<LatencySample> {
        (0..count)
            .map(|index| {
                let true_time = 10_000 + index * 500;
                LatencySample {
                    time_ms: true_time + latency_ms,
                    start: (true_time as f64 * 0.005, 3.0),
                    track: running_track(true_time - 4_000, true_time + 4_000),
                }
            })
            .collect()
    }

    #[test]
    fn the_latency_is_the_offset_that_puts_actors_on_their_events() {
        let estimate = estimate_latency(&delayed_samples(60, 1_040)).unwrap();
        assert_eq!(estimate.latency_ms, -1_040);
        assert_eq!(estimate.events, 60);
        assert!(estimate.median_m < 1e-9);
        assert!(estimate.stands());
    }

    #[test]
    fn an_estimate_needs_enough_events_and_a_close_fit() {
        let few = estimate_latency(&delayed_samples(49, 1_040)).unwrap();
        assert!(!few.stands());
        // Locations a metre off the actor, as if put on the ball.
        let mut off = delayed_samples(60, 1_040);
        for sample in &mut off {
            sample.start.1 += 1.0;
        }
        let off = estimate_latency(&off).unwrap();
        assert_eq!(off.latency_ms, -1_040);
        assert!(!off.stands());
        assert_eq!(estimate_latency(&[]), None);
    }

    #[test]
    fn a_period_without_a_standing_estimate_borrows_or_stays_unlinked() {
        let standing = LatencyEstimate {
            latency_ms: -1_040,
            events: 500,
            median_m: 0.3,
        };
        let weak = LatencyEstimate {
            latency_ms: 200,
            events: 20,
            median_m: 3.0,
        };
        let (latencies, warnings) = choose_latencies(&BTreeMap::from([
            (1, Some(standing)),
            (2, Some(weak)),
            (3, None),
        ]));
        assert_eq!(
            latencies,
            BTreeMap::from([(1, -1_040), (2, -1_040), (3, -1_040)])
        );
        assert_eq!(warnings.len(), 2);
        assert!(warnings[0].contains("period 2") && warnings[0].contains("period 1's -1040 ms"));

        let (latencies, warnings) = choose_latencies(&BTreeMap::from([(1, Some(weak))]));
        assert!(latencies.is_empty());
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("not linked"));
    }

    #[test]
    fn only_a_period_with_frames_is_measured() {
        let samples = BTreeMap::from([(1, delayed_samples(60, 1_040))]);
        let frames = BTreeMap::from([(1, vec![(0, 0), (20, 1)])]);
        // Period 0 holds events without a half: no frame can take them.
        let events = [(0, 0, 500), (1, 1, 10_000), (2, 1, 10_500)];
        let estimates = estimate_periods(&events, &samples, &frames);
        assert_eq!(estimates.keys().copied().collect::<Vec<_>>(), [1]);
        assert!(estimates[&1].is_some_and(|estimate| estimate.stands()));
        let (latencies, warnings) = choose_latencies(&estimates);
        assert_eq!(latencies, BTreeMap::from([(1, -1_040)]));
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    #[test]
    fn events_link_to_the_nearest_frame_within_a_tenth_of_a_second() {
        let frames = BTreeMap::from([(1, vec![(20, 0), (40, 1), (61, 2), (80, 3)])]);
        let latencies = BTreeMap::from([(1, -1_040)]);
        let events = [
            // Corrected to 0 ms: 20 ms before the first frame.
            (10, 1, 1_040),
            // Corrected to 50 ms: 10 ms from 40 and 11 from 61.
            (11, 1, 1_090),
            // Corrected to 181 ms: 101 ms after the last frame.
            (12, 1, 1_221),
            // A period without frames or a latency.
            (13, 2, 1_000),
        ];
        assert_eq!(
            link_events(&events, &frames, &latencies),
            vec![
                Link {
                    event_id: 10,
                    frame_id: 0,
                    offset_ms: 20 - 1_040
                },
                Link {
                    event_id: 11,
                    frame_id: 1,
                    offset_ms: 40 - 1_090
                },
            ]
        );
    }

    #[test]
    fn of_two_equally_near_items_the_earlier_wins() {
        let sorted = [(10, 'a'), (30, 'b')];
        assert_eq!(nearest(&sorted, 20, 20, |item| item.0), Some((10, 'a')));
        assert_eq!(nearest(&sorted, 51, 20, |item| item.0), None);
        assert_eq!(nearest(&sorted, 50, 20, |item| item.0), Some((30, 'b')));
        assert_eq!(nearest::<(i64, char)>(&[], 0, 20, |item| item.0), None);
    }
}
