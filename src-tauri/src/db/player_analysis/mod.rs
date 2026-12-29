//! Single-player, read-only analysis on the data clock (milliseconds).
mod motion;
mod spatial;

use super::{
    frames,
    metrics::{union_ms, FAST_MS, MOTION},
    DuckDb,
};
use crate::{
    error::{AppError, AppResult},
    models::TeamSide,
};
use motion::Detection;
use serde::{Deserialize, Serialize};
use specta::Type;

type Range = (f64, f64);

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerAnalysisRequest {
    pub player_id: String,
    pub scopes: Vec<Option<Vec<Range>>>,
    /// Areas of the pitch, for the time spent in any of them; without a list
    /// the actions are looked for instead.
    pub regions: Option<Vec<Region>>,
    pub confirm_csv: bool,
}

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Region {
    Channel(i32),
    Rectangle([f64; 4]),
}

#[derive(Serialize, Type, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    kind: String,
    start_ms: f64,
    end_ms: f64,
    peak_ms: f64,
    value: f64,
    speeds: Option<(f64, f64)>,
}

#[derive(Serialize, Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerScope {
    seconds: f64,
    metres: f64,
    fast_metres: f64,
    acceleration_seconds: f64,
    turn_seconds: f64,
    /// Valid time in periods whose cadence rules out action detection.
    rejected_seconds: f64,
    actions: Vec<Action>,
    clips: Vec<ExposureClip>,
    grid: Vec<f64>,
    /// In any of the regions, and in each of them.
    region_seconds: f64,
    each_region_seconds: Vec<f64>,
    outside_seconds: f64,
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
struct ExposureClip {
    start_ms: f64,
    end_ms: f64,
    metres: f64,
    fast_metres: f64,
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerAnalysis {
    dataset_id: String,
    hz: f64,
    needs_confirmation: bool,
    rejected_periods: Vec<i32>,
    rows: Vec<PlayerScope>,
}

struct Sample {
    t: f64,
    dt: f64,
    origin: f64,
    period: i32,
    start: (f64, f64),
    end: (f64, f64),
    speed: Option<f64>,
}

impl Sample {
    fn at(&self, time: f64) -> (f64, f64) {
        let w = (time - (self.t - self.dt)) / self.dt;
        (
            self.start.0 + (self.end.0 - self.start.0) * w,
            self.start.1 + (self.end.1 - self.start.1) * w,
        )
    }
}

fn database(e: duckdb::Error) -> AppError {
    AppError::Database(e.to_string())
}

impl DuckDb {
    pub fn analyze_player(
        &self,
        project: &str,
        request: PlayerAnalysisRequest,
    ) -> AppResult<PlayerAnalysis> {
        let (mut output, samples, scale) = self.with_conn(|conn| {
            let (dataset_id, hz, csv): (String, f64, bool) = conn
                .query_row(
                    "SELECT dataset_id, frame_rate, format = 'canonical_csv'
                 FROM provider_datasets WHERE project_id = ? AND is_active",
                    [project],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(database)?;
            let info = PlayerAnalysis {
                hz,
                needs_confirmation: csv && !request.confirm_csv,
                dataset_id,
                rows: Vec::new(),
                rejected_periods: Vec::new(),
            };
            if info.needs_confirmation {
                return Ok((info, Vec::new(), (1., 1.)));
            }
            let id = &info.dataset_id;
            let sql = format!(
                "{MOTION}, origins AS (
                SELECT period_id, MIN(timestamp_ms) AS origin FROM provider_frame_metadata
                WHERE project_id=? AND dataset_id=? GROUP BY period_id
            ) SELECT timestamp_ms, CASE WHEN prev_period=period_id THEN dt_ms ELSE 0 END,
                origin, period_id, COALESCE(prev_x,x), COALESCE(prev_y,y),x,y,speed_ms,team_id
            FROM motion JOIN origins USING(period_id) WHERE player_id=? ORDER BY frame_id"
            );
            let mut stmt = conn.prepare(&sql).map_err(database)?;
            let mut team = None;
            let params = duckdb::params![project, id, project, id, request.player_id];
            let samples = stmt
                .query_map(params, |r| {
                    let key: String = r.get(9)?;
                    if team.as_ref().is_some_and(|t| t != &key) {
                        return Err(duckdb::Error::InvalidQuery);
                    }
                    team = Some(key);
                    Ok(Sample {
                        t: r.get::<_, i64>(0)? as f64,
                        dt: r.get::<_, i64>(1)? as f64,
                        origin: r.get::<_, i64>(2)? as f64,
                        period: r.get(3)?,
                        start: (r.get(4)?, r.get(5)?),
                        end: (r.get(6)?, r.get(7)?),
                        speed: r.get(8)?,
                    })
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            let mut scale = (1., 1.);
            if let (Some(regions), true) = (&request.regions, team.is_some()) {
                scale = frames::active_provider_tactical_scale(conn, project, id)?;
                let sides = frames::roster_sides(conn, project, id)?;
                match team.and_then(|key| sides.get(&key).copied()) {
                    Some(TeamSide::Away) => scale = (-scale.0, -scale.1),
                    None if regions.iter().any(|r| matches!(r, Region::Channel(_))) => {
                        return Err(AppError::Validation(
                            "Channels require an attacking direction".into(),
                        ));
                    }
                    _ => {}
                }
            }
            Ok((info, samples, scale))
        })?;
        if output.needs_confirmation {
            return Ok(output);
        }
        let detected = if request.regions.is_none() {
            motion::detect(&samples, output.hz)
        } else {
            Detection::default()
        };
        for scope in request.scopes {
            let ranges = match scope {
                Some(r) => union_ms(r)?,
                None => vec![(f64::MIN, f64::MAX)],
            };
            output.rows.push(aggregate(
                &samples,
                &ranges,
                &detected,
                request.regions.as_deref(),
                scale,
            ));
        }
        output.rejected_periods = detected.rejected_periods;
        Ok(output)
    }
}

fn aggregate(
    samples: &[Sample],
    ranges: &[Range],
    detected: &Detection,
    regions: Option<&[Region]>,
    scale: (f64, f64),
) -> PlayerScope {
    let contains = |time: f64| {
        ranges
            .get(ranges.partition_point(|r| r.1 <= time))
            .is_some_and(|r| r.0 <= time)
    };
    let coverage = |times: &[f64]| times.iter().filter(|&&t| contains(t)).count() as f64 / 10.;
    let mut row = PlayerScope {
        actions: detected
            .actions
            .iter()
            .filter(|a| contains(a.peak_ms))
            .cloned()
            .collect(),
        acceleration_seconds: coverage(&detected.acceleration),
        turn_seconds: coverage(&detected.turns),
        grid: vec![0.; if regions.is_some() { 210 * 136 } else { 0 }],
        each_region_seconds: vec![0.; regions.map_or(0, <[_]>::len)],
        ..Default::default()
    };
    let mut continuous = false;
    for s in samples {
        let Some(speed) = s.speed else {
            continuous = false;
            continue;
        };
        let prev = s.t - s.dt;
        let first = ranges.partition_point(|r| r.1 <= prev);
        for &(lo, hi) in ranges[first..].iter().take_while(|r| r.0 < s.t) {
            let (a, b) = (prev.max(lo), s.t.min(hi));
            let seconds = (b - a) / 1000.;
            if let Some(regions) = regions {
                let (x, y) = s.at((a + b) * 0.5);
                let (x, y) = (x * scale.0, y * scale.1);
                if x.abs() > 52.5 || y.abs() > 34. {
                    row.outside_seconds += seconds;
                    continue;
                }
                spatial::deposit(&mut row.grid, x, y, seconds);
                row.seconds += seconds;
                let mut is_inside = false;
                for (region, own) in regions.iter().zip(&mut row.each_region_seconds) {
                    if region.contains(x, y) {
                        *own += seconds;
                        is_inside = true;
                    }
                }
                if !is_inside {
                    continue;
                }
                row.region_seconds += seconds;
            } else {
                row.seconds += seconds;
                if detected.rejected_periods.contains(&s.period) {
                    row.rejected_seconds += seconds;
                }
            }
            let metres = speed * seconds;
            let fast = if speed > FAST_MS { metres } else { 0. };
            row.metres += metres;
            row.fast_metres += fast;
            if let Some(c) = row.clips.last_mut().filter(|c| continuous && c.end_ms == a) {
                c.end_ms = b;
                c.metres += metres;
                c.fast_metres += fast;
            } else {
                row.clips.push(ExposureClip {
                    start_ms: a,
                    end_ms: b,
                    metres,
                    fast_metres: fast,
                });
            }
            continuous = true;
        }
    }
    row
}

#[cfg(test)]
mod tests {
    use super::*;
    fn path(hz: usize, xy: impl Fn(f64) -> (f64, f64)) -> Vec<Sample> {
        let step = 1000. / hz as f64;
        (0..=6 * hz)
            .map(|i| {
                let t = i as f64 * step;
                let start = xy((t - step) / 1000.);
                let end = xy(t / 1000.);
                Sample {
                    t,
                    dt: if i > 0 { step } else { 0. },
                    origin: 0.,
                    period: 1,
                    start,
                    end,
                    speed: (i > 0).then_some((end.0 - start.0).hypot(end.1 - start.1) * hz as f64),
                }
            })
            .collect()
    }
    #[test]
    fn noisy_efforts_match_native_rate_gaussian_reference() {
        // Independent SciPy reference, 25 Hz, 7 Hz positional disturbance.
        for (sign, peak, value) in [
            (1., 2450., 3.996281590656163),
            (-1., 2350., -3.974915603101111),
        ] {
            let samples = path(25, |t| {
                let u = (t - 2.05).max(0.);
                (
                    4. * t
                        + 2. * sign * (u * u - (u - 0.7).max(0.).powi(2))
                        + 0.02 * (std::f64::consts::TAU * 7. * t).sin(),
                    0.,
                )
            });
            let d = motion::detect(&samples, 25.);
            assert_eq!(d.actions.len(), 1);
            assert_eq!(d.actions[0].peak_ms, peak);
            assert!((d.actions[0].value - value).abs() < 1e-9);
        }
    }

    #[test]
    fn cod_keeps_unfiltered_corner_geometry() {
        let samples = path(25, |t| (5. * t.min(3.), 5. * (t - 3.).max(0.)));
        let d = motion::detect(&samples, 25.);
        let turn = d.actions.iter().find(|a| a.kind == "COD").unwrap();
        assert_eq!(turn.peak_ms, 3000.);
        assert!((turn.value - 90.).abs() < 1e-9);
        let (entry, exit) = turn.speeds.unwrap();
        assert!((entry - 5.).abs() < 1e-9 && (exit - 5.).abs() < 1e-9);
        assert_eq!(d.turns.len(), 37);
    }

    #[test]
    fn slow_exit_uses_refined_peak_for_scope_and_review() {
        for hz in [10, 25, 50] {
            // The mean positions peak at 3200 ms, the full 200 ms from the corner.
            let samples = path(hz, |t| (6. * t.min(3.), 2.5 * (t - 3.).max(0.)));
            let d = motion::detect(&samples, hz as f64);
            let row = |lo, hi| aggregate(&samples, &[(lo, hi)], &d, None, (1., 1.));
            let hit = row(3000., 3005.);
            assert_eq!(hit.turn_seconds, 0.1);
            let turn = hit.actions.iter().find(|a| a.kind == "COD").unwrap();
            assert_eq!(
                (turn.start_ms, turn.peak_ms, turn.end_ms),
                (3000., 3000., 3000.)
            );
            assert!((turn.value - 90.).abs() < 1e-9);
            let (entry, exit) = turn.speeds.unwrap();
            assert!((entry - 6.).abs() < 1e-9 && (exit - 2.5).abs() < 1e-9);
            for other in [row(0., 3000.), row(3005., 6000.)] {
                assert!(other.actions.iter().all(|a| a.kind != "COD"));
            }
        }
    }

    #[test]
    fn shifted_bursts_and_exact_thresholds() {
        for hz in [10, 25, 50] {
            for offset in [0., 0.05] {
                for a in [-4., -3., 3., 4.] {
                    let samples = path(hz, |t| {
                        let u = (t - 2. - offset).max(0.);
                        let v = (u - 0.7).max(0.);
                        (20. + 4. * t + a * (u * u - v * v) / 2., 0.)
                    });
                    let detection = motion::detect(&samples, hz as f64);
                    let actions = &detection.actions;
                    assert_eq!(
                        actions.len(),
                        usize::from(a.abs() > 3.),
                        "hz {hz}, offset {offset}, a {a}"
                    );
                    if let Some(action) = actions.first() {
                        assert!((action.value - a).abs() < 0.03);
                        assert_eq!(action.kind, if a > 0. { "ACC" } else { "DEC" });
                        let t = action.peak_ms;
                        let row = aggregate(&samples, &[(t, t + 5.)], &detection, None, (1., 1.));
                        assert_eq!(row.actions.len(), 1);
                        assert_eq!(row.acceleration_seconds, 0.1);
                        assert!(aggregate(&samples, &[(0., t)], &detection, None, (1., 1.))
                            .actions
                            .is_empty());
                    }
                }
            }
        }
    }

    #[test]
    fn two_turns_without_dropping_below_threshold() {
        for hz in [10, 25, 50] {
            let samples = path(hz, |t| {
                (
                    5. * (t.min(2.) - (t - 3.2).max(0.)),
                    5. * (t - 2.).clamp(0., 1.2),
                )
            });
            let d = motion::detect(&samples, hz as f64);
            let peaks: Vec<_> = d
                .actions
                .iter()
                .filter(|a| a.kind == "COD")
                .map(|a| a.peak_ms)
                .collect();
            assert_eq!(peaks, [2000., 3200.]);
        }
    }

    #[test]
    fn angle_and_speed_gates_and_turnaround() {
        for (degrees, speed, expected) in [
            (0.0_f64, 5., 0),
            (45., 5., 0),
            (90., 2., 0),
            (90., 5., 1),
            (180., 5., 1),
        ] {
            let theta = degrees.to_radians();
            let samples = path(25, |t| {
                let after = (t - 3.).max(0.);
                (
                    speed * (t.min(3.) + after * theta.cos()),
                    speed * after * theta.sin(),
                )
            });
            let d = motion::detect(&samples, 25.);
            let turns: Vec<_> = d.actions.iter().filter(|a| a.kind == "COD").collect();
            assert_eq!(turns.len(), expected, "{degrees} degrees at {speed}");
            if let Some(turn) = turns.first() {
                assert!(turn.value > 45. && turn.value <= 180.);
            }
        }
    }

    #[test]
    fn steady_curve_and_short_pulse_have_no_acceleration_effort() {
        let arc = path(25, |t| (5. * t.cos(), 5. * t.sin()));
        assert!(motion::detect(&arc, 25.)
            .actions
            .iter()
            .all(|a| a.kind == "COD"));
        let pulse = path(10, |t| {
            (
                3. * t + 2. * ((t - 2.).max(0.).powi(2) - (t - 2.3).max(0.).powi(2)),
                0.,
            )
        });
        assert!(motion::detect(&pulse, 10.).actions.is_empty());
    }

    #[test]
    fn unavailable_and_zero_are_distinct() {
        let mut samples = path(10, |_| (0., 0.));
        for hz in [5., 25.] {
            assert_eq!(motion::detect(&samples, hz).rejected_periods, [1]);
        }
        let d = motion::detect(&samples, 10.);
        assert!(d.actions.is_empty());
        assert_eq!(d.turns.len(), 37);
        samples[30].speed = None;
        let d = motion::detect(&samples, 10.);
        assert!(!d.turns.contains(&3000.));
        assert!(!d.acceleration.contains(&2950.));
    }

    #[test]
    fn rates_divide_summed_metres_by_summed_minutes() {
        // 8 min with 120 m and 2 min with 60 m above the high-speed threshold.
        let speed = |t: f64| match t {
            t if t < 20. => 6.,
            t if t < 480. => 2.,
            t if t < 490. => 6.,
            _ => 280. / 110.,
        };
        let mut x = 0.;
        let samples: Vec<_> = (0..=6000)
            .map(|i| {
                let t = i as f64 / 10.;
                let v = speed(t - 0.05);
                let start = (x, 0.);
                x += if i > 0 { v * 0.1 } else { 0. };
                Sample {
                    t: t * 1000.,
                    dt: if i > 0 { 100. } else { 0. },
                    origin: 0.,
                    period: 1,
                    start,
                    end: (x, 0.),
                    speed: (i > 0).then_some(v),
                }
            })
            .collect();
        for (range, all, fast) in [
            ((0., 480_000.), 130., 15.),
            ((480_000., 600_000.), 170., 30.),
            ((0., 600_000.), 138., 18.),
        ] {
            let r = aggregate(&samples, &[range], &Detection::default(), None, (1., 1.));
            assert!((60. * r.metres / r.seconds - all).abs() < 1e-9);
            assert!((60. * r.fast_metres / r.seconds - fast).abs() < 1e-9);
            let sums = r.clips.iter().fold((0., 0.), |(s, m), c| {
                (s + (c.end_ms - c.start_ms) / 1000., m + c.metres)
            });
            assert!((sums.0 - r.seconds).abs() < 1e-9 && (sums.1 - r.metres).abs() < 1e-9);
        }
    }

    #[test]
    fn one_effort_belongs_to_every_row_at_its_peak_and_once_to_the_union() {
        // A 700 ms deceleration from 8 m/s, starting at 2 s.
        let samples = path(25, |t| {
            let u = (t - 2.).max(0.);
            let v = (u - 0.7).max(0.);
            (8. * t - 2. * (u * u - v * v), 0.)
        });
        let d = motion::detect(&samples, 25.);
        assert_eq!(d.actions.len(), 1);
        let peak = d.actions[0].peak_ms;
        assert!(d.actions[0].start_ms < peak);
        let row = |r: &[Range]| aggregate(&samples, r, &d, None, (1., 1.));
        // The first row holds the start alone, the others overlap at the peak.
        assert!(row(&[(0., peak)]).actions.is_empty());
        for range in [(peak - 50., 5000.), (peak, peak + 500.)] {
            let found = row(&[range]).actions;
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].start_ms, d.actions[0].start_ms);
            assert_eq!(found[0].end_ms, d.actions[0].end_ms);
        }
        let both = union_ms(vec![(peak - 50., 5000.), (peak, peak + 500.)]).unwrap();
        assert_eq!(row(&both).actions.len(), 1);
    }

    #[test]
    fn a_low_cadence_period_leaves_distance_and_the_other_period_usable() {
        // Period 1 at the declared 25 Hz, period 2 delivered at 5 Hz.
        let mut samples = path(25, |t| (4. * t, 0.));
        samples.extend(path(5, |t| (4. * t, 0.)).into_iter().map(|s| Sample {
            t: s.t + 10_000.,
            origin: 10_000.,
            period: 2,
            ..s
        }));
        let d = motion::detect(&samples, 25.);
        assert_eq!(d.rejected_periods, [2]);
        let row = |r| aggregate(&samples, &[r], &d, None, (1., 1.));
        let (first, second) = (row((0., 6000.)), row((10_000., 16_000.)));
        assert_eq!(first.rejected_seconds, 0.);
        assert!(first.acceleration_seconds > 5. && first.actions.is_empty());
        assert!((second.rejected_seconds - 6.).abs() < 1e-9);
        assert_eq!((second.acceleration_seconds, second.turn_seconds), (0., 0.));
        assert!((second.metres - 24.).abs() < 1e-9);
    }

    #[test]
    fn a_missing_frame_or_a_long_step_splits_the_search_but_not_the_other_side() {
        // Tracks of 6 s cut at 3 s: neither window may span the cut.
        for hz in [10, 25, 50] {
            for long_step in [false, true] {
                let mut samples = path(hz, |t| (4. * t, 0.));
                let i = 3 * hz;
                if long_step {
                    // Still valid distance (under 500 ms), too long to search.
                    let gap = samples[i].dt * 2.;
                    samples[i].start = samples[i - 1].start;
                    samples[i].dt = gap;
                    samples.remove(i - 1);
                } else {
                    samples[i].speed = None;
                }
                let d = motion::detect(&samples, hz as f64);
                let near = |times: &[f64], ms: f64| times.iter().any(|t| (t - 3000.).abs() < ms);
                assert!(!near(&d.acceleration, 200.), "{hz} Hz");
                assert!(!near(&d.turns, 1100.), "{hz} Hz");
                assert!(d.acceleration.iter().any(|&t| t < 2700.));
                assert!(d.acceleration.iter().any(|&t| t > 3300.));
            }
        }
    }

    #[test]
    fn uneven_steps_and_a_substitute_keep_the_grid_of_the_period() {
        // 30 Hz in whole milliseconds, joining 1234 ms into a period that
        // began at 700 ms: cells stay on 700 + 100 k, offset by half a cell.
        let times: Vec<f64> = (0..180)
            .map(|i| 1934. + (i as f64 * 1000. / 30.).round())
            .collect();
        let at = |t: f64| (4. * t / 1000., 0.);
        let samples: Vec<_> = times
            .iter()
            .enumerate()
            .map(|(i, &t)| {
                let prev = if i > 0 { times[i - 1] } else { t };
                Sample {
                    t,
                    dt: t - prev,
                    origin: 700.,
                    period: 1,
                    start: at(prev),
                    end: at(t),
                    speed: (i > 0).then_some(4.),
                }
            })
            .collect();
        let d = motion::detect(&samples, 30.);
        assert!(d.rejected_periods.is_empty() && d.actions.is_empty());
        assert!(d.turns.iter().all(|t| (t - 700.) % 100. == 0.));
        assert!(d.acceleration.iter().all(|t| (t - 700.) % 100. == 50.));
        assert_eq!(d.turns[0], 3200.);
    }

    #[test]
    fn physical_measures_keep_the_providers_own_metres() {
        let samples = path(10, |t| (4. * t, 0.));
        let row = |scale| aggregate(&samples, &[(0., 6000.)], &Detection::default(), None, scale);
        assert_eq!(row((1., 1.)).metres, row((105. / 100., 68. / 60.)).metres);
        assert!((row((1., 1.)).metres - 24.).abs() < 1e-9);
    }

    #[test]
    fn several_regions_count_shared_time_once_and_keep_their_own() {
        // Along y at 5 m/s: 0 to 30 m in 6 s.
        let samples = path(10, |t| (0., 5. * t));
        let of = |regions: &[Region]| {
            let none = Detection::default();
            aggregate(&samples, &[(0., 6000.)], &none, Some(regions), (1., 1.))
        };
        let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} is not {b}");
        let r = of(&[
            Region::Rectangle([-5., 0., 5., 10.]),
            Region::Rectangle([-5., 5., 5., 15.]),
            Region::Rectangle([-5., 20., 5., 25.]),
        ]);
        for (own, seconds) in r.each_region_seconds.iter().zip([2., 2., 1.]) {
            close(*own, seconds);
        }
        close(r.region_seconds, 4.);
        // One stay through the two that overlap, one in the third.
        assert_eq!(r.clips.len(), 2);
        close(r.clips[0].end_ms - r.clips[0].start_ms, 3000.);
        let r = of(&[]);
        assert_eq!((r.region_seconds, r.clips.len()), (0., 0));
        close(r.seconds, 6.);
    }

    #[test]
    fn region_and_grid_preserve_clipped_time() {
        let samples = path(10, |_| (52.5, 34.));
        let r = aggregate(
            &samples,
            &[(105., 275.)],
            &Detection::default(),
            Some(&[Region::Channel(-2)]),
            (-1., -1.),
        );
        assert!((r.grid.iter().sum::<f64>() - 0.17).abs() < 1e-10);
        assert_eq!(r.region_seconds, r.seconds);
        assert_eq!(r.clips.len(), 1);
        for (y, n) in [
            (-34., -2),
            (-20.16, -1),
            (-9.16, 0),
            (9.16, 0),
            (20.16, 1),
            (34., 2),
        ] {
            assert!(Region::Channel(n).contains(0., y));
            assert_eq!(
                (-2..=2)
                    .filter(|k| Region::Channel(*k).contains(0., y))
                    .count(),
                1
            );
        }
        assert!(Region::Rectangle([70., 34., -20., -40.]).contains(0., 0.));
    }
}
