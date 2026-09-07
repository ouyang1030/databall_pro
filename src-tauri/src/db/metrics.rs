//! DuckDB physical-metric queries.
//!
//! Two analytical SQL workflows live here:
//!   - `compute_physical_metrics` — per-player distance, speed-zone
//!     breakdown, and max/avg speed summary, optionally scoped to a
//!     time range (for annotation-derived metrics). (No acceleration
//!     or metabolic-power model is computed — kept as descriptive
//!     distance/speed measures only.)
//!   - `compute_team_distance_timeline` — per-team cumulative distance
//!     bucketed per minute, for time-series visualization.
//!
//! ## Scope: active provider dataset
//!
//! Native imports read `provider_tracking_frames` through the active
//! `provider_datasets` record. Projects created before provider datasets were
//! introduced fall back to pre-pipeline rows. Video-AI rows are never included.
//!
//! ## Data-quality gate (shared by both queries)
//!
//! A per-frame displacement is only counted when the previous sample
//! for that player is `dt_ms` in `(0, 500]` **and** the implied speed
//! is `<= 13 m/s` (≈ 46.8 km/h, above elite human sprint speed). The
//! speed bound rejects tracking artifacts (identity swaps, camera-cut
//! teleports) that would otherwise be integrated into the distance
//! total. Applying it to the distance sum — not just the speed columns
//! — keeps `total_distance` equal to the sum of the speed-zone
//! distances and stops noise from systematically inflating totals.
//!
//! ## Coordinate space
//!
//! These queries read `provider_tracking_frames` directly, so they work in the
//! provider's own metres on the real pitch. That is deliberate — a distance is
//! only meaningful in true metres — but it is *not* the space the rest of the
//! app sees: every frame-reading path in `db::frames` applies a tactical
//! projection that rescales the match onto a standard 105 x 68 pitch, and the
//! frontend's constants assume it has. Both spaces are "metres", which is what
//! makes the difference easy to miss; anything added here inherits the
//! unprojected one.
//!
//! ## Time-range scoping
//!
//! `compute_physical_metrics` can be scoped to annotation-derived time ranges.
//! The ranges filter the finished per-sample rows, never the input to the
//! `LAG` window: displacement is a property of the interval between two
//! consecutive samples, so it has to be derived from the full ordered series
//! and only then attributed to the range containing the sample that ends it.
//! Splitting a match into adjacent ranges therefore yields the same total as
//! not scoping at all.
//!
//! Extracted from `db/duckdb.rs` to keep the SQL strings and their
//! row-decoders close together — both are 80+ line beasts that don't
//! interact with the rest of the DuckDb API.

use super::DuckDb;
use crate::error::{AppError, AppResult};

impl DuckDb {
    /// Compute physical metrics per player using DuckDB window functions
    /// Optionally filters to specific time ranges (for annotation-based metrics)
    pub fn compute_physical_metrics(
        &self,
        project_id: &str,
        time_ranges: Option<Vec<(f64, f64)>>,
    ) -> AppResult<Vec<crate::models::PlayerPhysicalMetrics>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            // Build time range filter clause (validate floats to prevent SQL injection)
            let time_filter = if let Some(ref ranges) = time_ranges {
                if ranges.is_empty() {
                    return Ok(Vec::new());
                }
                for (start, end) in ranges {
                    if !start.is_finite() || !end.is_finite() {
                        return Err(AppError::Validation(
                            "Invalid time range: values must be finite".into(),
                        ));
                    }
                }
                let conditions: Vec<String> = ranges
                    .iter()
                    .map(|(start, end)| format!("(timestamp_ms BETWEEN {start} AND {end})"))
                    .collect();
                format!("WHERE ({})", conditions.join(" OR "))
            } else {
                String::new()
            };

            // Speed zone thresholds (m/s, converted from km/h):
            //   Walk:   0 - 1.944 m/s  (0 - 7 km/h)
            //   Jog:    1.944 - 3.889  (7 - 14 km/h)
            //   Run:    3.889 - 5.556  (14 - 20 km/h)
            //   HSR:    5.556 - 6.944  (20 - 25 km/h)
            //   Sprint: > 6.944        (> 25 km/h)
            // Data quality: max dt 500ms, speed cap 13.0 m/s
            let sql = format!(
                r#"
                WITH ordered AS (
                    -- The time-range filter deliberately does NOT belong here. A
                    -- sample's displacement comes from its predecessor in the full
                    -- series, so filtering before the LAG window would strand the
                    -- first sample of every range without one (a systematic
                    -- under-count) and let a sample whose true predecessor was
                    -- filtered out borrow a distant one instead (motion from
                    -- outside the range counted inside it). The filter is applied
                    -- to the finished per-sample rows further down.
                    SELECT
                        player_id, team_id, frame_id, timestamp_ms, x, y,
                        LAG(x) OVER w AS prev_x,
                        LAG(y) OVER w AS prev_y,
                        LAG(timestamp_ms) OVER w AS prev_ts
                    FROM provider_tracking_frames
                    WHERE project_id = ? AND dataset_id = ?
                    WINDOW w AS (PARTITION BY player_id ORDER BY frame_id)
                ),
                with_dt AS (
                    SELECT *,
                        CASE WHEN prev_ts IS NOT NULL
                            THEN timestamp_ms - prev_ts
                            ELSE NULL END AS dt_ms
                    FROM ordered
                ),
                with_speed AS (
                    SELECT *,
                        CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                            THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                                 / (dt_ms / 1000.0)
                            ELSE NULL END AS speed_ms,
                        -- Distance shares the speed plausibility gate (<= 13 m/s) so
                        -- the total equals the sum of the speed zones and excludes
                        -- teleport/identity-swap artifacts (see module docs).
                        CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                                AND SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                                    / (dt_ms / 1000.0) <= 13.0
                            THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                            ELSE 0 END AS dist_m
                    FROM with_dt
                )
                SELECT
                    player_id,
                    COALESCE(team_id, 'Unknown') AS team_id,
                    COALESCE(SUM(dist_m) / 1000.0, 0) AS total_distance_km,
                    -- 5 speed zones (km/h thresholds converted to m/s)
                    COALESCE(SUM(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 1.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS walk_distance_km,
                    COALESCE(SUM(CASE WHEN speed_ms > 1.944 AND speed_ms <= 3.889 THEN dist_m ELSE 0 END) / 1000.0, 0) AS jog_distance_km,
                    COALESCE(SUM(CASE WHEN speed_ms > 3.889 AND speed_ms <= 5.556 THEN dist_m ELSE 0 END) / 1000.0, 0) AS run_distance_km,
                    COALESCE(SUM(CASE WHEN speed_ms > 5.556 AND speed_ms <= 6.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS hsr_distance_km,
                    COALESCE(SUM(CASE WHEN speed_ms > 6.944 AND speed_ms <= 13.0 THEN dist_m ELSE 0 END) / 1000.0, 0) AS sprint_distance_km,
                    COALESCE(MAX(CASE WHEN speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS max_speed,
                    COALESCE(AVG(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS avg_speed
                FROM with_speed
                -- Each interval is attributed to the sample that ends it, matching
                -- how `compute_team_distance_timeline` buckets by minute.
                {time_filter}
                GROUP BY player_id, team_id
                ORDER BY player_id
                "#
            );

            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| AppError::Database(e.to_string()))?;

            // Sides come from the roster rather than from the grouped team id, so
            // this agrees with every other read path in the app.
            let sides = super::frames::roster_sides(conn, project_id, &dataset_id)?;

            let params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
            let metrics: Vec<crate::models::PlayerPhysicalMetrics> = stmt
                .query_map(params.as_slice(), |row| {
                    let team_id: String = row.get(1)?;
                    Ok(crate::models::PlayerPhysicalMetrics {
                        player_id: row.get(0)?,
                        side: sides.get(&team_id).copied(),
                        team_id,
                        total_distance_km: row.get(2)?,
                        walk_distance_km: row.get(3)?,
                        jog_distance_km: row.get(4)?,
                        run_distance_km: row.get(5)?,
                        hsr_distance_km: row.get(6)?,
                        sprint_distance_km: row.get(7)?,
                        max_speed: row.get(8)?,
                        avg_speed: row.get(9)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?;

            Ok(metrics)
        })
    }

    /// Compute cumulative team distance per minute for time-series chart
    pub fn compute_team_distance_timeline(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TeamDistanceTimeSeries>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            let sql = r#"
                WITH ts_bounds AS (
                    SELECT MIN(timestamp_ms) AS min_ts
                    FROM provider_tracking_frames
                    WHERE project_id = ? AND dataset_id = ?
                ),
                ordered AS (
                    SELECT
                        tf.player_id, tf.team_id, tf.frame_id, tf.timestamp_ms, tf.x, tf.y,
                        LAG(tf.x) OVER w AS prev_x,
                        LAG(tf.y) OVER w AS prev_y,
                        LAG(tf.timestamp_ms) OVER w AS prev_ts
                    FROM provider_tracking_frames tf
                    WHERE tf.project_id = ? AND tf.dataset_id = ?
                    WINDOW w AS (PARTITION BY tf.player_id ORDER BY tf.frame_id)
                ),
                with_dist AS (
                    SELECT
                        o.team_id,
                        CAST(FLOOR((o.timestamp_ms - b.min_ts) / 60000.0) AS INTEGER) AS minute,
                        -- Same <= 13 m/s plausibility gate as compute_physical_metrics,
                        -- so the timeline distance is consistent with the per-player totals.
                        CASE WHEN o.prev_ts IS NOT NULL
                                AND (o.timestamp_ms - o.prev_ts) > 0
                                AND (o.timestamp_ms - o.prev_ts) <= 500
                                AND SQRT(POW(o.x - o.prev_x, 2) + POW(o.y - o.prev_y, 2))
                                    / ((o.timestamp_ms - o.prev_ts) / 1000.0) <= 13.0
                            THEN SQRT(POW(o.x - o.prev_x, 2) + POW(o.y - o.prev_y, 2))
                            ELSE 0 END AS dist_m
                    FROM ordered o
                    CROSS JOIN ts_bounds b
                )
                SELECT
                    COALESCE(team_id, 'Unknown') AS team_id,
                    minute,
                    SUM(dist_m) / 1000.0 AS distance_km
                FROM with_dist
                GROUP BY team_id, minute
                ORDER BY team_id, minute
            "#;

            let mut stmt = conn
                .prepare(sql)
                .map_err(|e| AppError::Database(e.to_string()))?;

            let sides = super::frames::roster_sides(conn, project_id, &dataset_id)?;

            let params: Vec<&dyn duckdb::ToSql> =
                vec![&project_id, &dataset_id, &project_id, &dataset_id];
            let results: Vec<crate::models::TeamDistanceTimeSeries> = stmt
                .query_map(params.as_slice(), |row| {
                    let team_id: String = row.get(0)?;
                    Ok(crate::models::TeamDistanceTimeSeries {
                        side: sides.get(&team_id).copied(),
                        team_id,
                        minute: row.get(1)?,
                        distance_km: row.get(2)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?;

            Ok(results)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::provider::NewProviderDataset;
    use super::DuckDb;
    use crate::models::{
        BallPosition, ProviderBundleKind, ProviderFrameSample, ProviderPlayerSample,
    };

    /// One player's position at one sample, in metres on the data clock.
    struct Step {
        at_ms: i64,
        x: f64,
        y: f64,
    }

    /// Build an activated single-player dataset from an explicit path, so each
    /// test states the exact geometry its expectation is derived from.
    fn dataset_from(path: &[Step]) -> DuckDb {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::CanonicalCsv,
            match_id: None,
            frame_rate: 10.0,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();

        let frames = path
            .iter()
            .enumerate()
            .map(|(index, step)| ProviderFrameSample {
                frame_id: index as i64,
                provider_frame_id: format!("source-{index}"),
                timestamp_ms: step.at_ms,
                absolute_timestamp_ms: Some(1_700_000_000_000 + step.at_ms),
                period_id: 1,
                period_time_ms: step.at_ms,
                ball_status: Some("alive".to_string()),
                ball_possession: Some("home".to_string()),
                is_gap_fill: false,
                players: vec![ProviderPlayerSample {
                    player_id: "player-1".to_string(),
                    team_id: "home".to_string(),
                    jersey: Some(9),
                    is_goalkeeper: false,
                    x: step.x,
                    y: step.y,
                }],
                ball: Some(BallPosition {
                    x: 0.0,
                    y: 0.0,
                    z: Some(0.0),
                }),
            })
            .collect::<Vec<_>>();

        db.append_provider_frames("project", "dataset", &frames)
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "dataset",
            ProviderBundleKind::CanonicalCsv,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();
        db
    }

    /// A straight run along +x: `samples` positions, `interval_ms` apart,
    /// `step_m` between each.
    fn straight_line(samples: usize, interval_ms: i64, step_m: f64) -> Vec<Step> {
        (0..samples)
            .map(|index| Step {
                at_ms: index as i64 * interval_ms,
                x: index as f64 * step_m,
                y: 0.0,
            })
            .collect()
    }

    fn assert_close(actual: f64, expected: f64, what: &str) {
        assert!(
            (actual - expected).abs() < 1e-9,
            "{what}: expected {expected}, got {actual}"
        );
    }

    // ── Distance and speed ──────────────────────────────────────────────

    #[test]
    fn total_distance_is_the_sum_of_the_sampled_displacements() {
        // 51 samples 100 ms apart, 0.2 m each → 50 intervals → 10 m.
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let metrics = db.compute_physical_metrics("project", None).unwrap();

        assert_eq!(metrics.len(), 1);
        assert_close(metrics[0].total_distance_km, 0.010, "total distance");
    }

    #[test]
    fn distance_lands_in_the_speed_zone_the_pace_belongs_to() {
        // 0.2 m per 100 ms = 2.0 m/s → jog (1.944 < v <= 3.889).
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];

        assert_close(m.jog_distance_km, 0.010, "jog distance");
        assert_close(m.walk_distance_km, 0.0, "walk distance");
        assert_close(m.run_distance_km, 0.0, "run distance");
        assert_close(m.hsr_distance_km, 0.0, "hsr distance");
        assert_close(m.sprint_distance_km, 0.0, "sprint distance");
        assert_close(m.max_speed, 2.0, "max speed");
        assert_close(m.avg_speed, 2.0, "average speed");
    }

    #[test]
    fn each_zone_gets_its_own_share_of_a_mixed_pace() {
        // Three legs of 10 intervals each at 100 ms: 1 m/s (walk),
        // 5 m/s (run) and 7 m/s (sprint).
        let mut path = Vec::new();
        let mut x = 0.0;
        let mut at_ms = 0;
        path.push(Step { at_ms, x, y: 0.0 });
        for step_m in [0.1, 0.5, 0.7] {
            for _ in 0..10 {
                x += step_m;
                at_ms += 100;
                path.push(Step { at_ms, x, y: 0.0 });
            }
        }
        let db = dataset_from(&path);
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];

        assert_close(m.walk_distance_km, 0.001, "walk distance");
        assert_close(m.run_distance_km, 0.005, "run distance");
        assert_close(m.sprint_distance_km, 0.007, "sprint distance");
        assert_close(m.total_distance_km, 0.013, "total distance");
        assert_close(m.max_speed, 7.0, "max speed");
    }

    // ── The data-quality gates ──────────────────────────────────────────

    #[test]
    fn a_teleport_is_excluded_from_the_total_and_from_every_zone() {
        // Ten honest 0.2 m steps, then a 100 m jump in 100 ms (1000 m/s),
        // then ten more honest steps.
        let mut path = straight_line(11, 100, 0.2);
        let jump_from = path.last().unwrap().x;
        path.push(Step {
            at_ms: 1_100,
            x: jump_from + 100.0,
            y: 0.0,
        });
        for index in 1..=10 {
            path.push(Step {
                at_ms: 1_100 + index * 100,
                x: jump_from + 100.0 + index as f64 * 0.2,
                y: 0.0,
            });
        }

        let db = dataset_from(&path);
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];

        // 20 honest intervals of 0.2 m; the 100 m artifact contributes nothing.
        assert_close(m.total_distance_km, 0.004, "total distance");
        let zones = m.walk_distance_km
            + m.jog_distance_km
            + m.run_distance_km
            + m.hsr_distance_km
            + m.sprint_distance_km;
        assert_close(zones, m.total_distance_km, "zones must sum to the total");
        assert!(
            m.max_speed <= 13.0,
            "the implausible speed must not surface as max_speed, got {}",
            m.max_speed
        );
    }

    #[test]
    fn a_gap_longer_than_the_dt_gate_contributes_no_distance() {
        // Two 0.2 m steps, then a 600 ms hole, then two more.
        let path = vec![
            Step {
                at_ms: 0,
                x: 0.0,
                y: 0.0,
            },
            Step {
                at_ms: 100,
                x: 0.2,
                y: 0.0,
            },
            Step {
                at_ms: 700,
                x: 0.4,
                y: 0.0,
            },
            Step {
                at_ms: 800,
                x: 0.6,
                y: 0.0,
            },
        ];
        let db = dataset_from(&path);
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];

        // Only the two intervals inside the gate count: 0.2 + 0.2 = 0.4 m.
        assert_close(m.total_distance_km, 0.0004, "total distance");
    }

    #[test]
    fn a_stationary_player_reports_no_distance_and_no_speed() {
        let db = dataset_from(&straight_line(20, 100, 0.0));
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];

        assert_close(m.total_distance_km, 0.0, "total distance");
        assert_close(m.max_speed, 0.0, "max speed");
        assert_close(m.avg_speed, 0.0, "average speed");
    }

    #[test]
    fn a_project_without_an_active_dataset_reports_nothing() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();

        assert!(db
            .compute_physical_metrics("project", None)
            .unwrap()
            .is_empty());
        assert!(db
            .compute_team_distance_timeline("project")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn an_empty_time_range_list_reports_nothing() {
        let db = dataset_from(&straight_line(51, 100, 0.2));
        assert!(db
            .compute_physical_metrics("project", Some(Vec::new()))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_non_finite_time_range_is_rejected() {
        let db = dataset_from(&straight_line(51, 100, 0.2));
        assert!(db
            .compute_physical_metrics("project", Some(vec![(0.0, f64::INFINITY)]))
            .is_err());
        assert!(db
            .compute_physical_metrics("project", Some(vec![(f64::NAN, 1.0)]))
            .is_err());
    }

    // ── Annotation-scoped ranges ────────────────────────────────────────
    //
    // The displacement of a sample belongs to the interval that ends at it, so
    // it has to be computed over the whole ordered series and only then
    // filtered. Applying the range filter before the LAG window instead means
    // the first sample of every range loses its predecessor (a systematic
    // under-count that grows with how finely the analyst coded the match), and
    // a sample whose true predecessor was filtered out silently borrows a
    // distant one instead (motion from outside the range counted inside it).

    #[test]
    fn a_range_keeps_the_displacement_of_its_own_first_sample() {
        // 0.2 m per 100 ms from t=0. The range [1000, 2000] ms holds the 11
        // samples 1000..2000, and every one of them has a predecessor in the
        // full series — including 1000, whose predecessor is 900.
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let m = &db
            .compute_physical_metrics("project", Some(vec![(1000.0, 2000.0)]))
            .unwrap()[0];

        assert_close(m.total_distance_km, 0.0022, "11 intervals x 0.2 m");
    }

    #[test]
    fn a_range_does_not_absorb_motion_from_the_gap_before_it() {
        // Two ranges with three samples excluded between them (1300, 1400 are
        // outside both). The sample at 1500 must take its displacement from
        // 1400, not from 1200 — otherwise 300 ms of motion that happened
        // between the ranges is counted inside the second one.
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let m = &db
            .compute_physical_metrics("project", Some(vec![(1000.0, 1200.0), (1500.0, 1700.0)]))
            .unwrap()[0];

        // 3 samples per range, each contributing one 0.2 m interval.
        assert_close(m.total_distance_km, 0.0012, "6 intervals x 0.2 m");
        // And the borrowed interval would have been 0.6 m over 300 ms, which
        // still reads as 2 m/s — so the total is the only place it shows.
        assert_close(m.max_speed, 2.0, "max speed");
    }

    #[test]
    fn contiguous_ranges_sum_to_the_unfiltered_total() {
        // Splitting the match into adjacent ranges must not change the answer.
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let whole = db.compute_physical_metrics("project", None).unwrap()[0].total_distance_km;

        // [100, 2500] and [2600, 5000] together cover every interval except the
        // very first sample, which has no predecessor at all.
        let split = db
            .compute_physical_metrics("project", Some(vec![(100.0, 2500.0), (2600.0, 5000.0)]))
            .unwrap()[0]
            .total_distance_km;

        assert_close(
            split,
            whole,
            "a split range must not lose or invent distance",
        );
    }

    #[test]
    fn a_range_that_selects_nothing_reports_no_player_rows() {
        let db = dataset_from(&straight_line(51, 100, 0.2));
        assert!(db
            .compute_physical_metrics("project", Some(vec![(90_000.0, 95_000.0)]))
            .unwrap()
            .is_empty());
    }

    // ── Timeline ────────────────────────────────────────────────────────

    #[test]
    fn the_team_timeline_buckets_distance_by_minute_from_the_first_sample() {
        // 0.2 m per 100 ms for 90 s → 2 m/s, so 120 m in each of the first two
        // minutes minus the one interval each bucket boundary consumes.
        let db = dataset_from(&straight_line(901, 100, 0.2));
        let timeline = db.compute_team_distance_timeline("project").unwrap();

        assert_eq!(timeline.len(), 2, "90 s spans minute 0 and minute 1");
        assert_eq!(timeline[0].minute, 0);
        assert_eq!(timeline[1].minute, 1);
        assert_eq!(timeline[0].team_id, "home");
        // An interval is attributed to the minute of its *later* sample, so the
        // one straddling the boundary counts towards minute 1.
        // Minute 0 holds the 600 samples at 0.0..59.9 s; the very first has no
        // predecessor, leaving 599 x 0.2 m = 119.8 m.
        assert_close(timeline[0].distance_km, 0.1198, "minute 0 distance");
        // Minute 1 holds the 301 samples at 60.0..90.0 s, every one of which
        // has a predecessor: 301 x 0.2 m = 60.2 m.
        assert_close(timeline[1].distance_km, 0.0602, "minute 1 distance");
        // 900 intervals in total, matching the 901 samples.
        assert_close(
            timeline[0].distance_km + timeline[1].distance_km,
            0.1800,
            "timeline total",
        );
    }

    #[test]
    fn the_timeline_totals_agree_with_the_per_player_total() {
        let db = dataset_from(&straight_line(901, 100, 0.2));
        let per_player = db.compute_physical_metrics("project", None).unwrap();
        let timeline = db.compute_team_distance_timeline("project").unwrap();

        let timeline_total: f64 = timeline.iter().map(|row| row.distance_km).sum();
        let player_total: f64 = per_player.iter().map(|row| row.total_distance_km).sum();
        assert_close(
            timeline_total,
            player_total,
            "the two queries share a data-quality gate and must agree",
        );
    }
}
