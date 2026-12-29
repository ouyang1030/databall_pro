//! A player's distance in the speed zones over match time, in parts of ten
//! seconds. The view adds them up to the five minutes it shows.
//!
//! The steps and zones are those of `metrics`, so all parts together are the
//! player's bar.

use super::{
    metrics::{MOTION, ZONE_LIMITS},
    DuckDb,
};
use crate::{
    error::{AppError, AppResult},
    models::{ZonePart, ZoneStretch},
};

const PART_MS: f64 = 10_000.;

/// Adds a step to the parts it lies in. Times are from the start of the first.
fn add(parts: &mut [ZonePart], start: f64, end: f64, speed: f64) {
    let zone = ZONE_LIMITS.partition_point(|limit| speed > *limit);
    let first = (start / PART_MS) as usize;
    for (i, part) in parts.iter_mut().enumerate().skip(first) {
        let from = start.max(i as f64 * PART_MS);
        let to = end.min((i + 1) as f64 * PART_MS);
        if from >= to {
            break;
        }
        part.metres[zone] += speed * (to - from) / 1000.;
        part.tracked_ms += to - from;
    }
}

impl DuckDb {
    /// One player's distance by zone in every ten seconds of each period,
    /// within one range of the data clock (milliseconds) or the whole match.
    pub fn compute_zone_timeline(
        &self,
        project_id: &str,
        player_id: &str,
        team_id: &str,
        range: Option<(f64, f64)>,
    ) -> AppResult<Vec<ZoneStretch>> {
        let (lo, hi) = range.unwrap_or((f64::MIN, f64::MAX));
        if !lo.is_finite() || !hi.is_finite() {
            return Err(AppError::Validation("Time ranges must be finite".into()));
        }
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        let database = |e: duckdb::Error| AppError::Database(e.to_string());
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT period_id, MIN(timestamp_ms), MAX(timestamp_ms)
                    FROM provider_frame_metadata m
                    JOIN provider_datasets d USING(project_id, dataset_id)
                    WHERE m.project_id = ? AND m.dataset_id = ?
                        AND (m.period_id > 0 OR d.format = 'canonical_csv')
                    GROUP BY period_id ORDER BY period_id",
                )
                .map_err(database)?;
            // With the time at which each one begins.
            let mut stretches = stmt
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    let (first, last) =
                        (row.get::<_, i64>(1)? as f64, row.get::<_, i64>(2)? as f64);
                    let from = first.max(lo);
                    let length_ms = (last.min(hi) - from).max(0.);
                    let stretch = ZoneStretch {
                        period: row.get(0)?,
                        start_ms: from - first,
                        length_ms,
                        parts: vec![ZonePart::default(); (length_ms / PART_MS).ceil() as usize],
                    };
                    Ok((from, stretch))
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            stretches.retain(|(_, stretch)| stretch.length_ms > 0.);

            let sql = format!(
                "{MOTION} SELECT period_id, prev_ts, timestamp_ms, speed_ms FROM motion
                WHERE player_id = ? AND COALESCE(team_id, 'Unknown') = ? AND speed_ms IS NOT NULL
                    AND timestamp_ms > ? AND prev_ts < ?"
            );
            let mut stmt = conn.prepare(&sql).map_err(database)?;
            let mut rows = stmt
                .query(duckdb::params![
                    project_id, dataset_id, player_id, team_id, lo, hi
                ])
                .map_err(database)?;
            while let Some(row) = rows.next().map_err(database)? {
                let period: i32 = row.get(0).map_err(database)?;
                let start = row.get::<_, i64>(1).map_err(database)? as f64;
                let end = row.get::<_, i64>(2).map_err(database)? as f64;
                let speed = row.get(3).map_err(database)?;
                if let Some((from, stretch)) =
                    stretches.iter_mut().find(|(_, of)| of.period == period)
                {
                    let (start, end) = (start.max(lo) - *from, end.min(hi) - *from);
                    add(&mut stretch.parts, start, end, speed);
                }
            }
            Ok(stretches.into_iter().map(|(_, stretch)| stretch).collect())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::metrics::tests::{dataset_from, straight_line, Step as Sample};
    use super::*;

    fn close(actual: f64, expected: f64, what: &str) {
        assert!(
            (actual - expected).abs() < 1e-6,
            "{what}: expected {expected}, got {actual}"
        );
    }
    fn timeline(db: &DuckDb, range: Option<(f64, f64)>) -> Vec<ZoneStretch> {
        db.compute_zone_timeline("project", "player-1", "home", range)
            .unwrap()
    }
    fn sums(stretches: &[ZoneStretch]) -> [f64; 5] {
        std::array::from_fn(|zone| {
            let parts = stretches.iter().flat_map(|of| &of.parts);
            parts.map(|part| part.metres[zone]).sum()
        })
    }
    /// A run at the speeds (m/s) of every second.
    fn run(hz: usize, seconds: usize, speed: impl Fn(usize) -> f64) -> Vec<Sample> {
        let mut x = 0.;
        (0..=seconds * hz)
            .map(|i| {
                if i > 0 {
                    x += speed((i - 1) / hz) / hz as f64;
                }
                Sample {
                    at_ms: (i * 1000 / hz) as i64,
                    x,
                    y: 0.,
                }
            })
            .collect()
    }

    #[test]
    fn all_parts_together_are_the_bar_of_the_player() {
        for hz in [10, 25, 50] {
            let pace = |s: usize| [1., 3., 5., 6., 8.][s / 7 % 5];
            // The jump of 100 m counts nowhere.
            let mut path = run(hz, 95, pace);
            for sample in path.iter_mut().skip(40 * hz) {
                sample.x += 100.;
            }
            let db = dataset_from(&path);
            for ranges in [None, Some((12_345., 67_890.))] {
                let found = sums(&timeline(&db, ranges));
                let bar = &db
                    .compute_physical_metrics("project", ranges.map(|range| vec![range]))
                    .unwrap()[0];
                for (metres, km) in found.into_iter().zip([
                    bar.walk_distance_km,
                    bar.jog_distance_km,
                    bar.run_distance_km,
                    bar.hsr_distance_km,
                    bar.sprint_distance_km,
                ]) {
                    assert!(km > 0.);
                    close(metres, km * 1000., "zone");
                }
            }
        }
    }

    #[test]
    fn a_step_across_two_parts_is_split_by_time() {
        // 300 ms do not divide ten seconds: 9.9 to 10.2 s.
        let db = dataset_from(&straight_line(51, 300, 0.6));
        let found = timeline(&db, None);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].start_ms, found[0].length_ms), (0., 15_000.));
        let parts = &found[0].parts;
        assert_eq!(parts.len(), 2);
        close(parts[0].metres[1], 20., "metres of the first part");
        close(parts[0].tracked_ms, 10_000., "time of the first part");
        close(parts[1].metres[1], 10., "metres of the last part");
        close(parts[1].tracked_ms, 5_000., "time of the last part");
    }

    #[test]
    fn lost_time_is_neither_filled_nor_moved() {
        let mut path = run(10, 60, |_| 2.);
        path.drain(150..350);
        let found = timeline(&dataset_from(&path), None);
        let tracked: Vec<_> = found[0].parts.iter().map(|part| part.tracked_ms).collect();
        assert_eq!(tracked, [10_000., 4_900., 0., 5_000., 10_000., 10_000.]);
        close(found[0].parts[2].metres.iter().sum(), 0., "lost part");
    }

    #[test]
    fn every_period_starts_its_own_parts() {
        let db = dataset_from(&run(10, 60, |_| 2.));
        db.with_conn(|conn| {
            conn.execute_batch("UPDATE provider_frame_metadata SET period_id=2 WHERE frame_id>=250")
                .map_err(|e| AppError::Database(e.to_string()))
        })
        .unwrap();
        let found = timeline(&db, None);
        let shape: Vec<_> = found
            .iter()
            .map(|of| (of.period, of.length_ms, of.parts.len()))
            .collect();
        assert_eq!(shape, [(1, 24_900., 3), (2, 35_000., 4)]);
        close(found[1].parts[0].tracked_ms, 10_000., "second period");
        // The step between the periods is in neither.
        close(sums(&found)[1], 119.8, "metres");

        // Only the second one, from its 5th to its 25th second.
        let part = timeline(&db, Some((30_000., 50_000.)));
        assert_eq!(part.len(), 1);
        assert_eq!((part[0].period, part[0].start_ms), (2, 5_000.));
        assert_eq!(part[0].parts.len(), 2);
        close(sums(&part)[1], 40., "metres of the range");
    }

    #[test]
    fn others_have_nothing_of_the_player() {
        let db = dataset_from(&run(10, 20, |_| 2.));
        let other = |project: &str, player: &str, team: &str| {
            db.compute_zone_timeline(project, player, team, None)
                .unwrap()
        };
        assert!(other("other", "player-1", "home").is_empty());
        for found in [
            other("project", "player-2", "home"),
            other("project", "player-1", "away"),
        ] {
            assert_eq!(sums(&found), [0.; 5]);
        }
        assert!(timeline(&db, Some((90_000., 95_000.))).is_empty());
        assert!(db
            .compute_zone_timeline("project", "player-1", "home", Some((0., f64::NAN)))
            .is_err());
    }
}
