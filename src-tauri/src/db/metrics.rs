//! DuckDB physical-metric queries.
//!
//! Two analytical SQL workflows live here:
//!   - `compute_physical_metrics` — per-player distance, speed-zone
//!     breakdown, and max/avg speed summary, optionally scoped to a
//!     time range (for annotation-derived metrics). (No acceleration
//!     or metabolic-power model is computed — kept as descriptive
//!     distance/speed measures only.)
//!   - `compute_team_distance_timeline` — per-team distance in every
//!     minute of every period, for time-series visualization.
//!
//! ## Scope: active provider dataset
//!
//! Native imports read `provider_tracking_frames` through the active
//! `provider_datasets` record. Projects without an active provider dataset
//! return no metrics and need re-import. Video-AI rows are never included.
//!
//! ## Data-quality gate (shared by both queries)
//!
//! A per-frame displacement is only counted when the previous sample
//! for that player is `dt_ms` in `(0, 500]` **and** the implied speed
//! is `<= 12.42 m/s` (44.72 km/h, the fastest a human has run). The
//! speed bound rejects tracking artifacts (identity swaps, camera-cut
//! teleports) that would otherwise be integrated into the distance
//! total. Applying it to the distance sum — not just the speed columns
//! — keeps `total_distance` equal to the sum of the speed-zone
//! distances and stops noise from systematically inflating totals.
//!
//! ## Maximum speed
//!
//! The highest speed held for half a second: the distance between two samples
//! half a second apart, over a stretch in which every step passes the gate. A
//! single step is no measure of it. Optical suppliers correct a position by
//! some decimetres from one frame to the next, and 0.5 m in 40 ms reads as
//! 45 km/h for a player who stands still. Against the supplier's own speeds in
//! four TRACAB matches (122 players), the fastest single step was 6.1 km/h too
//! high on average and up to 19.7; half a second is off by 0.3.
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
//! and then clipped proportionally to the union of half-open windows.
//! Splitting a match into adjacent ranges therefore yields the same total as
//! not scoping at all.
//!
//! Extracted from `db/duckdb.rs` to keep the SQL strings and their
//! row-decoders close together — both are 80+ line beasts that don't
//! interact with the rest of the DuckDb API.

use super::DuckDb;
use crate::error::{AppError, AppResult};

/// Above this a step is high-speed running or sprinting (20 km/h).
pub(super) const FAST_MS: f64 = 5.556;

// All adapters assign consecutive internal frame IDs. Keep invalid rows until
// after LAG so a missing player, period change or fill breaks both sides.
pub(super) const MOTION: &str = r#"
    WITH ordered AS (
        SELECT t.player_id, t.team_id, t.frame_id, t.timestamp_ms, t.x, t.y,
            m.period_id, COALESCE(m.is_gap_fill, false) AS filled,
            LAG(t.x) OVER w AS prev_x, LAG(t.y) OVER w AS prev_y,
            LAG(t.timestamp_ms) OVER w AS prev_ts,
            LAG(t.frame_id) OVER w AS prev_frame,
            LAG(m.period_id) OVER w AS prev_period,
            LAG(COALESCE(m.is_gap_fill, false)) OVER w AS prev_filled
        FROM provider_tracking_frames t
        JOIN provider_frame_metadata m USING(project_id, dataset_id, frame_id)
        JOIN provider_datasets d USING(project_id, dataset_id)
        WHERE t.project_id = ? AND t.dataset_id = ?
            AND (m.period_id > 0 OR d.format = 'canonical_csv')
        WINDOW w AS (PARTITION BY t.player_id, t.team_id ORDER BY t.frame_id)
    ), steps AS (
        SELECT *, timestamp_ms - prev_ts AS dt_ms,
            SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2)) AS metres
        FROM ordered
    ), motion AS (
        SELECT *, CASE WHEN dt_ms BETWEEN 1 AND 500 AND frame_id = prev_frame + 1
            AND period_id = prev_period AND NOT filled AND NOT prev_filled
            AND metres <= 0.0124222 * dt_ms
            THEN metres / (dt_ms / 1000.0) END AS speed_ms
        FROM steps
    )
"#;

pub(super) fn union_ms(mut ranges: Vec<(f64, f64)>) -> AppResult<Vec<(f64, f64)>> {
    if ranges.iter().any(|(a, b)| !a.is_finite() || !b.is_finite()) {
        return Err(AppError::Validation("Time ranges must be finite".into()));
    }
    ranges.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut result: Vec<(f64, f64)> = Vec::new();
    for (a, b) in ranges {
        if a >= b {
            continue;
        }
        if let Some(last) = result.last_mut().filter(|last| last.1 >= a) {
            last.1 = last.1.max(b);
        } else {
            result.push((a, b));
        }
    }
    Ok(result)
}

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
            let scope = if let Some(ranges) = time_ranges {
                let ranges = union_ms(ranges)?;
                if ranges.is_empty() { return Ok(Vec::new()); }
                let values = ranges.iter().map(|(a,b)| format!("({a}::DOUBLE,{b}::DOUBLE)")).collect::<Vec<_>>().join(",");
                format!("SELECT *, least(timestamp_ms, hi) - greatest(prev_ts, lo) AS elapsed
                    FROM held JOIN (VALUES {values}) AS scopes(lo,hi)
                    ON prev_ts < hi AND timestamp_ms > lo WHERE speed_ms IS NOT NULL")
            } else {
                "SELECT *, dt_ms AS elapsed FROM held".to_owned()
            };

            // Speed zone thresholds (m/s, converted from km/h):
            //   Walk:   0 - 1.944 m/s  (0 - 7 km/h)
            //   Jog:    1.944 - 3.889  (7 - 14 km/h)
            //   Run:    3.889 - 5.556  (14 - 20 km/h)
            //   HSR:    5.556 - 6.944  (20 - 25 km/h)
            //   Sprint: > 6.944        (> 25 km/h)
            //
            // `held` looks half a second back from every sample. The step into its
            // first sample lies outside, and a stretch is whole when one more
            // step would not have fitted.
            let sql = format!(
                r#"
                {MOTION}, held AS (
                    SELECT *, CASE WHEN COUNT(*) OVER half - COUNT(speed_ms) OVER half
                            = (FIRST_VALUE(speed_ms) OVER half IS NULL)::INT
                        AND timestamp_ms - FIRST_VALUE(timestamp_ms) OVER half + dt_ms >= 500
                        THEN SQRT(POW(x - FIRST_VALUE(x) OVER half, 2) + POW(y - FIRST_VALUE(y) OVER half, 2))
                            * 1000 / NULLIF(timestamp_ms - FIRST_VALUE(timestamp_ms) OVER half, 0)
                        END AS held_ms
                    FROM motion
                    WINDOW half AS (PARTITION BY player_id, team_id, period_id
                        ORDER BY timestamp_ms RANGE BETWEEN 500 PRECEDING AND CURRENT ROW)
                ), scoped AS ({scope}), with_speed AS (
                    SELECT *, COALESCE(speed_ms * elapsed / 1000.0, 0) AS dist_m
                    FROM scoped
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
                    COALESCE(SUM(CASE WHEN speed_ms > 6.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS sprint_distance_km,
                    COALESCE(MAX(held_ms), 0) AS max_speed,
                    COALESCE(SUM(dist_m) * 1000 / NULLIF(SUM(elapsed) FILTER (WHERE speed_ms IS NOT NULL), 0), 0) AS avg_speed
                FROM with_speed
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

    /// Each team's distance in every minute, counted from its period's start.
    pub fn compute_team_distance_timeline(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TeamDistanceTimeSeries>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            // A valid step spans at most one minute boundary. Split it once.
            let sql = format!(r#"
                {MOTION}, relative AS (
                    -- A step without a speed may come from an earlier period.
                    SELECT *, MIN(timestamp_ms) OVER (PARTITION BY period_id) AS origin,
                        CASE WHEN speed_ms IS NULL THEN timestamp_ms ELSE prev_ts END AS since
                    FROM motion
                ), buckets AS (
                    SELECT *, CAST(FLOOR((since-origin)/60000.0) AS INTEGER) AS bucket
                    FROM relative
                ), parts AS (
                    SELECT *, timestamp_ms - (origin + (bucket+1)*60000) AS tail_ms
                    FROM buckets
                ), distances AS (
                    SELECT team_id, period_id, bucket AS minute, COALESCE(speed_ms * (dt_ms - greatest(0,tail_ms)),0) AS mm FROM parts
                    UNION ALL
                    SELECT team_id, period_id, bucket+1, speed_ms * tail_ms FROM parts
                    WHERE tail_ms > 0 AND speed_ms IS NOT NULL
                )
                SELECT COALESCE(team_id,'Unknown'), period_id, minute, SUM(mm)/1000000.0
                FROM distances GROUP BY team_id, period_id, minute
                ORDER BY team_id, period_id, minute
            "#);
            let mut stmt = conn.prepare(&sql).map_err(|e| AppError::Database(e.to_string()))?;

            let sides = super::frames::roster_sides(conn, project_id, &dataset_id)?;

            let params: Vec<&dyn duckdb::ToSql> =
                vec![&project_id, &dataset_id];
            let results: Vec<crate::models::TeamDistanceTimeSeries> = stmt
                .query_map(params.as_slice(), |row| {
                    let team_id: String = row.get(0)?;
                    Ok(crate::models::TeamDistanceTimeSeries {
                        side: sides.get(&team_id).copied(),
                        team_id,
                        period: row.get(1)?,
                        minute: row.get(2)?,
                        distance_km: row.get(3)?,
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
pub(super) mod tests {
    use super::super::provider::NewProviderDataset;
    use super::DuckDb;
    use crate::models::{
        BallPosition, ProviderBundleKind, ProviderFrameSample, ProviderPlayerSample,
    };

    /// One player's position at one sample, in metres on the data clock.
    pub(in crate::db) struct Step {
        pub at_ms: i64,
        pub x: f64,
        pub y: f64,
    }

    /// Build an activated single-player dataset from an explicit path, so each
    /// test states the exact geometry its expectation is derived from.
    pub(in crate::db) fn dataset_from(path: &[Step]) -> DuckDb {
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
    pub(in crate::db) fn straight_line(samples: usize, interval_ms: i64, step_m: f64) -> Vec<Step> {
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
        assert_close(m.max_speed, 2.0, "max speed");
    }

    #[test]
    fn a_corrected_position_is_no_maximum_speed() {
        // 25 Hz: still for 2 s, a correction of 0.48 m in one frame (12 m/s,
        // within the limit), still again, then 1 s at 8 m/s.
        let mut path = straight_line(51, 40, 0.0);
        let mut x = 0.48;
        for index in 51..151 {
            if index > 125 {
                x += 0.32;
            }
            path.push(Step {
                at_ms: index * 40,
                x,
                y: 0.0,
            });
        }
        let m = &dataset_from(&path)
            .compute_physical_metrics("project", None)
            .unwrap()[0];
        assert_close(m.max_speed, 8.0, "the sprint, not the correction");

        // Without the sprint, the correction is 0.48 m in 12 frames.
        let m = &dataset_from(&path[..120])
            .compute_physical_metrics("project", None)
            .unwrap()[0];
        assert_close(m.max_speed, 1.0, "max speed");
    }

    #[test]
    fn a_maximum_speed_is_held_for_half_a_second() {
        // Fast for 0.3 s only, between missing samples: too short to say.
        let mut path = straight_line(20, 100, 0.1);
        let x = path.last().unwrap().x;
        for index in 0..4 {
            path.push(Step {
                at_ms: 3_000 + index * 100,
                x: x + index as f64 * 0.9,
                y: 0.0,
            });
        }
        let m = &dataset_from(&path)
            .compute_physical_metrics("project", None)
            .unwrap()[0];
        assert_close(m.max_speed, 1.0, "max speed");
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
    #[test]
    fn single_player_and_summary_agree_on_clipped_seconds() {
        let db = dataset_from(&straight_line(51, 100, 0.6));
        let ranges = Some(vec![(1000., 1200.), (1050., 1200.)]);
        let summary = db
            .compute_physical_metrics("project", ranges.clone())
            .unwrap();
        let data = db
            .analyze_player(
                "project",
                crate::db::player_analysis::PlayerAnalysisRequest {
                    player_id: "player-1".into(),
                    scopes: vec![ranges, Some(vec![])],
                    regions: None,
                    confirm_csv: true,
                },
            )
            .unwrap();
        let json = serde_json::to_value(data).unwrap();
        let row = &json["rows"][0];
        assert_close(row["seconds"].as_f64().unwrap(), 0.2, "effective seconds");
        assert_close(
            row["fastMetres"].as_f64().unwrap(),
            summary[0].hsr_distance_km * 1000.,
            "HSR metres",
        );
        assert_eq!(json["rows"][1]["seconds"], 0.);
    }

    #[test]
    fn clipped_and_overlapping_ranges_preserve_original_speed() {
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let m = &db
            .compute_physical_metrics(
                "project",
                Some(vec![(155.0, 199.0), (125.0, 175.0), (240.0, 240.0)]),
            )
            .unwrap()[0];
        assert_close(m.total_distance_km, 0.000148, "74 ms at 2 m/s");
        assert_close(m.avg_speed, 2.0, "original speed");
    }

    #[test]
    fn gaps_missing_players_and_period_changes_break_motion() {
        let db = dataset_from(&straight_line(8, 100, 0.2));
        db.with_conn(|conn| {
            conn.execute_batch(
                "UPDATE provider_frame_metadata SET is_gap_fill=true WHERE frame_id=1;
                DELETE FROM provider_tracking_frames WHERE frame_id=4;
                UPDATE provider_frame_metadata SET period_id=2 WHERE frame_id>=6;",
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
        let m = &db.compute_physical_metrics("project", None).unwrap()[0];
        assert_close(m.total_distance_km, 0.0004, "only 2-3 and 6-7 remain");
    }

    #[test]
    fn a_range_excludes_motion_before_its_start() {
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let m = &db
            .compute_physical_metrics("project", Some(vec![(1000.0, 2000.0)]))
            .unwrap()[0];

        assert_close(m.total_distance_km, 0.002, "10 intervals x 0.2 m");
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

        // Two full steps per range.
        assert_close(m.total_distance_km, 0.0008, "4 intervals x 0.2 m");
        // And the borrowed interval would have been 0.6 m over 300 ms, which
        // still reads as 2 m/s — so the total is the only place it shows.
        assert_close(m.max_speed, 2.0, "max speed");
    }

    #[test]
    fn contiguous_ranges_sum_to_the_unfiltered_total() {
        // Splitting the match into adjacent ranges must not change the answer.
        let db = dataset_from(&straight_line(51, 100, 0.2));
        let whole = db.compute_physical_metrics("project", None).unwrap()[0].total_distance_km;

        let split = db
            .compute_physical_metrics("project", Some(vec![(0.0, 2550.0), (2550.0, 5000.0)]))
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
        let db = dataset_from(&straight_line(901, 100, 0.2));
        let timeline = db.compute_team_distance_timeline("project").unwrap();

        assert_eq!(timeline.len(), 2, "90 s spans minute 0 and minute 1");
        assert_eq!(timeline[0].minute, 0);
        assert_eq!(timeline[1].minute, 1);
        assert_eq!(timeline[0].team_id, "home");
        assert_close(timeline[0].distance_km, 0.120, "minute 0 distance");
        assert_close(timeline[1].distance_km, 0.060, "minute 1 distance");
        // 900 intervals in total, matching the 901 samples.
        assert_close(
            timeline[0].distance_km + timeline[1].distance_km,
            0.1800,
            "timeline total",
        );
    }

    #[test]
    fn the_team_timeline_counts_every_period_from_its_own_start() {
        let db = dataset_from(&straight_line(901, 100, 0.2));
        db.with_conn(|conn| {
            conn.execute_batch("UPDATE provider_frame_metadata SET period_id=2 WHERE frame_id>=750")
                .map_err(|e| crate::error::AppError::Database(e.to_string()))
        })
        .unwrap();
        let timeline = db.compute_team_distance_timeline("project").unwrap();

        let rows: Vec<_> = timeline
            .iter()
            .map(|row| (row.period, row.minute))
            .collect();
        assert_eq!(rows, [(1, 0), (1, 1), (2, 0)]);
        assert_close(timeline[1].distance_km, 0.0298, "149 steps to the break");
        assert_close(timeline[2].distance_km, 0.030, "150 steps after it");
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
