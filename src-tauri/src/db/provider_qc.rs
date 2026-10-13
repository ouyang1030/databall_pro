//! DataBallPy-compatible quality checks for staged native provider datasets.
//!
//! DataBallPy 0.7.3 emits warnings for missing/implausible ball and player
//! samples, but only disables default event synchronization when more than
//! 30 seconds of live-ball frames lack seven home players, seven away players,
//! or a usable ball position. Keep that distinction explicit here: warnings
//! remain diagnostic while `synchronization_allowed` is the hard gate.

use super::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::{ProviderQualityReport, ProviderQualityWarning};
use duckdb::Connection;

pub const PROVIDER_QC_THRESHOLDS_VERSION: &str = "databallpy-0.7.3-qc-v1";

const BALL_MISSING_WARN_PCT: f64 = 1.0;
const BALL_GAP_WARN_SEC: f64 = 1.0;
/// Fastest a ball can plausibly travel. Above it a sample is a tracking
/// artefact — a ball swapped at a restart — not a kick; QC counts it and the
/// exports leave its speed empty.
pub(crate) const BALL_SPEED_MAX_MS: f64 = 50.0;
const BALL_SPEED_INVALID_WARN_PCT: f64 = 1.0;
const PLAYER_SPEED_MAX_MS: f64 = 12.0;
const PLAYER_SPEED_INVALID_WARN_PCT: f64 = 0.5;
const PLAYER_GAP_WARN_SEC: f64 = 1.0;
const LIVE_MISSING_SYNC_GATE_SEC: f64 = 30.0;
const KICKOFF_CENTER_LIMIT_M: f64 = 10.0;
/// Shots a side must have in a period before their mean position is allowed to
/// judge that period's event orientation.
const MIN_ORIENTATION_SHOTS: i64 = 3;
/// How far from the halfway line a side's mean shot position must sit before it
/// counts as evidence of which way that side attacked.
const ORIENTATION_SHOT_MARGIN_M: f64 = 5.0;

#[derive(Debug)]
struct FrameQualitySample {
    timestamp_ms: i64,
    period_id: i32,
    status_alive: bool,
    ball_x: Option<f64>,
    ball_y: Option<f64>,
    home_players: i64,
    away_players: i64,
    home_mean_x: Option<f64>,
    away_mean_x: Option<f64>,
}

#[derive(Default)]
struct FrameQualityAccumulator {
    evaluated_frames: i64,
    evaluated_alive_frames: i64,
    missing_ball_frames: i64,
    longest_missing_ball_run: i64,
    missing_ball_run: i64,
    invalid_ball_speed_frames: i64,
    ball_speed_frames: i64,
    longest_invalid_ball_speed_run: i64,
    invalid_ball_speed_run: i64,
    missing_home_alive_frames: i64,
    missing_away_alive_frames: i64,
    missing_ball_alive_frames: i64,
    kickoff_periods_checked: i64,
    kickoff_periods_near_center: i64,
    orientation_periods_checked: i64,
    orientation_periods_home_in_own_half: i64,
    previous_period_id: Option<i32>,
    previous_timestamp_ms: Option<i64>,
    previous_ball: Option<(f64, f64)>,
}

impl FrameQualityAccumulator {
    fn push(&mut self, frame: &FrameQualitySample, has_alive_status: bool) {
        if frame.period_id <= 0 {
            return;
        }
        self.evaluated_frames += 1;
        let period_changed = self.previous_period_id != Some(frame.period_id);
        if period_changed {
            self.kickoff_periods_checked += 1;
            let ball_near_center = frame.ball_x.zip(frame.ball_y).is_some_and(|(x, y)| {
                x.abs() < KICKOFF_CENTER_LIMIT_M && y.abs() < KICKOFF_CENTER_LIMIT_M
            });
            let teams_on_opposite_halves = frame
                .home_mean_x
                .zip(frame.away_mean_x)
                .is_some_and(|(home, away)| home * away < 0.0);
            if ball_near_center && teams_on_opposite_halves {
                self.kickoff_periods_near_center += 1;
            }
            // Every adapter normalizes to `home_attacks_left_to_right`, so a
            // period that opens with the teams in their own halves must show the
            // home side at negative x; a positive mean means that period was
            // normalized the wrong way round and is mirrored.
            //
            // Only periods that actually show that shape can be judged. A
            // penalty shootout puts both teams in the same half, which says
            // nothing about attacking direction and must not be reported as a
            // mirrored period.
            if teams_on_opposite_halves {
                self.orientation_periods_checked += 1;
                if frame.home_mean_x.is_some_and(|home| home < 0.0) {
                    self.orientation_periods_home_in_own_half += 1;
                }
            }
            self.missing_ball_run = 0;
            self.invalid_ball_speed_run = 0;
            self.previous_timestamp_ms = None;
            self.previous_ball = None;
        }

        let evaluated_as_alive = if has_alive_status {
            frame.status_alive
        } else {
            true
        };
        if !evaluated_as_alive {
            self.missing_ball_run = 0;
            self.invalid_ball_speed_run = 0;
            self.previous_period_id = Some(frame.period_id);
            self.previous_timestamp_ms = Some(frame.timestamp_ms);
            self.previous_ball = frame.ball_x.zip(frame.ball_y);
            return;
        }

        self.evaluated_alive_frames += 1;
        let ball_missing = frame.ball_x.is_none() || frame.ball_y.is_none();
        if ball_missing {
            self.missing_ball_frames += 1;
            self.missing_ball_alive_frames += 1;
            self.missing_ball_run += 1;
            self.longest_missing_ball_run =
                self.longest_missing_ball_run.max(self.missing_ball_run);
        } else {
            self.missing_ball_run = 0;
        }
        if frame.home_players < 7 {
            self.missing_home_alive_frames += 1;
        }
        if frame.away_players < 7 {
            self.missing_away_alive_frames += 1;
        }

        if let Some(previous_timestamp_ms) = self.previous_timestamp_ms {
            if frame.timestamp_ms > previous_timestamp_ms {
                self.ball_speed_frames += 1;
                let invalid = match (self.previous_ball, frame.ball_x.zip(frame.ball_y)) {
                    (Some((previous_x, previous_y)), Some((x, y))) => {
                        let dt_sec = (frame.timestamp_ms - previous_timestamp_ms) as f64 / 1000.0;
                        (x - previous_x).hypot(y - previous_y) / dt_sec >= BALL_SPEED_MAX_MS
                    }
                    _ => true,
                };
                if invalid {
                    self.invalid_ball_speed_frames += 1;
                    self.invalid_ball_speed_run += 1;
                    self.longest_invalid_ball_speed_run = self
                        .longest_invalid_ball_speed_run
                        .max(self.invalid_ball_speed_run);
                } else {
                    self.invalid_ball_speed_run = 0;
                }
            }
        }

        self.previous_period_id = Some(frame.period_id);
        self.previous_timestamp_ms = Some(frame.timestamp_ms);
        self.previous_ball = frame.ball_x.zip(frame.ball_y);
    }
}

#[derive(Default)]
struct PlayerQualityAccumulator {
    current_player_id: Option<String>,
    previous_period_id: Option<i32>,
    previous_timestamp_ms: Option<i64>,
    previous_x: f64,
    previous_y: f64,
    speed_samples: i64,
    invalid_speed_samples: i64,
    longest_gap_sec: f64,
    players_over_speed_threshold: i64,
    players_with_long_tracking_gap: i64,
    global_longest_gap_sec: f64,
}

impl PlayerQualityAccumulator {
    fn finish_player(&mut self) {
        if self.current_player_id.is_none() {
            return;
        }
        let invalid_pct = percentage(self.invalid_speed_samples, self.speed_samples);
        if invalid_pct > PLAYER_SPEED_INVALID_WARN_PCT {
            self.players_over_speed_threshold += 1;
        }
        if self.longest_gap_sec >= PLAYER_GAP_WARN_SEC {
            self.players_with_long_tracking_gap += 1;
        }
        self.global_longest_gap_sec = self.global_longest_gap_sec.max(self.longest_gap_sec);
        self.speed_samples = 0;
        self.invalid_speed_samples = 0;
        self.longest_gap_sec = 0.0;
        self.previous_period_id = None;
        self.previous_timestamp_ms = None;
    }

    fn push(
        &mut self,
        player_id: String,
        period_id: i32,
        timestamp_ms: i64,
        x: f64,
        y: f64,
        expected_interval_sec: f64,
    ) {
        if self.current_player_id.as_deref() != Some(player_id.as_str()) {
            self.finish_player();
            self.current_player_id = Some(player_id);
        }
        if self.previous_period_id == Some(period_id) {
            if let Some(previous_timestamp_ms) = self.previous_timestamp_ms {
                let dt_sec = (timestamp_ms - previous_timestamp_ms) as f64 / 1000.0;
                if dt_sec > 0.0 {
                    self.speed_samples += 1;
                    let speed = (x - self.previous_x).hypot(y - self.previous_y) / dt_sec;
                    if speed >= PLAYER_SPEED_MAX_MS {
                        self.invalid_speed_samples += 1;
                    }
                    let missing_duration = (dt_sec - expected_interval_sec).max(0.0);
                    self.longest_gap_sec = self.longest_gap_sec.max(missing_duration);
                }
            }
        }
        self.previous_period_id = Some(period_id);
        self.previous_timestamp_ms = Some(timestamp_ms);
        self.previous_x = x;
        self.previous_y = y;
    }
}

/// One side's mean shot position within one period, in the normalized frame.
#[derive(Debug)]
struct ShotOrientationSample {
    period_id: i32,
    is_home: bool,
    shots: i64,
    mean_x: f64,
}

#[derive(Default)]
struct EventOrientationAccumulator {
    sides_checked: i64,
    sides_agreeing: i64,
    conflicting_periods: Vec<i32>,
}

impl EventOrientationAccumulator {
    /// Tracking is always normalized to `home_attacks_left_to_right`, so a side
    /// that shoots towards its own goal is the signature of events and tracking
    /// disagreeing about a period's orientation.
    ///
    /// This is the only cross-check the F24/TRACAB bundle gets: its events are
    /// oriented from the team the event is attributed to while its tracking is
    /// oriented from an inference over the frames, and nothing else forces the
    /// two to agree. A mismatch silently degrades event/tracking synchronization
    /// rather than failing, so it has to be reported.
    fn push(&mut self, sample: &ShotOrientationSample) {
        if sample.shots < MIN_ORIENTATION_SHOTS || sample.mean_x.abs() < ORIENTATION_SHOT_MARGIN_M {
            return;
        }
        self.sides_checked += 1;
        if (sample.mean_x > 0.0) == sample.is_home {
            self.sides_agreeing += 1;
        } else if !self.conflicting_periods.contains(&sample.period_id) {
            self.conflicting_periods.push(sample.period_id);
        }
    }

    fn conflicting_periods_label(&self) -> String {
        self.conflicting_periods
            .iter()
            .map(|period| period.to_string())
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn compute_event_orientation(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<EventOrientationAccumulator> {
    let mut statement = conn
        .prepare(
            r#"
            SELECT event.period_id,
                   LOWER(team.side) = 'home' AS is_home,
                   COUNT(*) AS shots,
                   AVG(event.start_x) AS mean_x
              FROM provider_events AS event
              JOIN provider_teams AS team
                ON team.project_id = event.project_id
               AND team.dataset_id = event.dataset_id
               AND team.team_id = event.team_id
             WHERE event.project_id = ? AND event.dataset_id = ?
               AND event.period_id > 0
               AND event.event_type = 'shot'
               AND event.start_x IS NOT NULL
               AND LOWER(team.side) IN ('home', 'away')
             GROUP BY event.period_id, LOWER(team.side) = 'home'
            "#,
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok(ShotOrientationSample {
                period_id: row.get(0)?,
                is_home: row.get(1)?,
                shots: row.get(2)?,
                mean_x: row.get(3)?,
            })
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut accumulator = EventOrientationAccumulator::default();
    for row in rows {
        accumulator.push(&row.map_err(|error| AppError::Database(error.to_string()))?);
    }
    accumulator.conflicting_periods.sort_unstable();
    Ok(accumulator)
}

fn percentage(numerator: i64, denominator: i64) -> f64 {
    if denominator > 0 {
        numerator as f64 / denominator as f64 * 100.0
    } else {
        0.0
    }
}

fn seconds(frames: i64, frame_rate: f64) -> f64 {
    if frame_rate > 0.0 {
        frames as f64 / frame_rate
    } else {
        0.0
    }
}

fn compute_provider_quality(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    frame_rate: f64,
) -> AppResult<ProviderQualityReport> {
    if frame_rate <= 0.0 {
        return Err(AppError::Validation(
            "Provider QC requires a positive frame rate".to_string(),
        ));
    }
    let alive_status_count: i64 = conn
        .query_row(
            "SELECT COUNT(*)
               FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ?
                AND LOWER(COALESCE(ball_status, '')) = 'alive'",
            duckdb::params![project_id, dataset_id],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let has_alive_status = alive_status_count > 0;

    let mut frame_statement = conn
        .prepare(
            r#"
            WITH team_counts AS (
                SELECT tracking.project_id,
                       tracking.dataset_id,
                       tracking.frame_id,
                       SUM(CASE WHEN LOWER(team.side) = 'home' THEN 1 ELSE 0 END) AS home_players,
                       SUM(CASE WHEN LOWER(team.side) = 'away' THEN 1 ELSE 0 END) AS away_players,
                       AVG(CASE WHEN LOWER(team.side) = 'home' THEN tracking.x END) AS home_mean_x,
                       AVG(CASE WHEN LOWER(team.side) = 'away' THEN tracking.x END) AS away_mean_x
                  FROM provider_tracking_frames AS tracking
                  LEFT JOIN provider_teams AS team
                    ON team.project_id = tracking.project_id
                   AND team.dataset_id = tracking.dataset_id
                   AND team.team_id = tracking.team_id
                 WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                 GROUP BY tracking.project_id, tracking.dataset_id, tracking.frame_id
            )
            SELECT frame.timestamp_ms,
                   frame.period_id,
                   LOWER(COALESCE(frame.ball_status, '')) = 'alive' AS status_alive,
                   ball.x,
                   ball.y,
                   COALESCE(counts.home_players, 0),
                   COALESCE(counts.away_players, 0),
                   counts.home_mean_x,
                   counts.away_mean_x
              FROM provider_frame_metadata AS frame
              LEFT JOIN provider_ball_positions AS ball
                ON ball.project_id = frame.project_id
               AND ball.dataset_id = frame.dataset_id
               AND ball.frame_id = frame.frame_id
              LEFT JOIN team_counts AS counts
                ON counts.project_id = frame.project_id
               AND counts.dataset_id = frame.dataset_id
               AND counts.frame_id = frame.frame_id
             WHERE frame.project_id = ? AND frame.dataset_id = ?
             ORDER BY frame.frame_id
            "#,
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let frame_rows = frame_statement
        .query_map(
            duckdb::params![project_id, dataset_id, project_id, dataset_id],
            |row| {
                Ok(FrameQualitySample {
                    timestamp_ms: row.get(0)?,
                    period_id: row.get(1)?,
                    status_alive: row.get(2)?,
                    ball_x: row.get(3)?,
                    ball_y: row.get(4)?,
                    home_players: row.get(5)?,
                    away_players: row.get(6)?,
                    home_mean_x: row.get(7)?,
                    away_mean_x: row.get(8)?,
                })
            },
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut frame_quality = FrameQualityAccumulator::default();
    for frame in frame_rows {
        frame_quality.push(
            &frame.map_err(|error| AppError::Database(error.to_string()))?,
            has_alive_status,
        );
    }

    let mut player_statement = conn
        .prepare(
            "SELECT player_id, period_id, timestamp_ms, x, y
               FROM provider_tracking_frames
              WHERE project_id = ? AND dataset_id = ? AND period_id > 0
              ORDER BY player_id, frame_id",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let player_rows = player_statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i32>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, f64>(3)?,
                row.get::<_, f64>(4)?,
            ))
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut player_quality = PlayerQualityAccumulator::default();
    let expected_interval_sec = 1.0 / frame_rate;
    for row in player_rows {
        let (player_id, period_id, timestamp_ms, x, y) =
            row.map_err(|error| AppError::Database(error.to_string()))?;
        player_quality.push(
            player_id,
            period_id,
            timestamp_ms,
            x,
            y,
            expected_interval_sec,
        );
    }
    player_quality.finish_player();

    let event_orientation = compute_event_orientation(conn, project_id, dataset_id)?;

    let ball_missing_pct = percentage(
        frame_quality.missing_ball_frames,
        frame_quality.evaluated_alive_frames,
    );
    let ball_speed_invalid_pct = percentage(
        frame_quality.invalid_ball_speed_frames,
        frame_quality.ball_speed_frames,
    );
    let longest_ball_missing_sec = seconds(frame_quality.longest_missing_ball_run, frame_rate);
    let longest_ball_speed_invalid_sec =
        seconds(frame_quality.longest_invalid_ball_speed_run, frame_rate);
    let alive_home_under_seven_sec = seconds(frame_quality.missing_home_alive_frames, frame_rate);
    let alive_away_under_seven_sec = seconds(frame_quality.missing_away_alive_frames, frame_rate);
    let alive_ball_missing_sec = seconds(frame_quality.missing_ball_alive_frames, frame_rate);
    let synchronization_allowed = alive_home_under_seven_sec <= LIVE_MISSING_SYNC_GATE_SEC
        && alive_away_under_seven_sec <= LIVE_MISSING_SYNC_GATE_SEC
        && alive_ball_missing_sec <= LIVE_MISSING_SYNC_GATE_SEC;

    let mut warnings = Vec::new();
    let mut push_warning = |code: &str, params: &[(&str, String)]| {
        warnings.push(ProviderQualityWarning {
            code: code.to_string(),
            params: params
                .iter()
                .map(|(key, value)| (key.to_string(), value.clone()))
                .collect(),
        });
    };
    if ball_missing_pct > BALL_MISSING_WARN_PCT {
        push_warning(
            "ballMissing",
            &[("value", format!("{ball_missing_pct:.2}"))],
        );
    }
    if longest_ball_missing_sec >= BALL_GAP_WARN_SEC {
        push_warning(
            "ballGap",
            &[("value", format!("{longest_ball_missing_sec:.2}"))],
        );
    }
    if ball_speed_invalid_pct > BALL_SPEED_INVALID_WARN_PCT {
        push_warning(
            "ballSpeed",
            &[("value", format!("{ball_speed_invalid_pct:.2}"))],
        );
    }
    if longest_ball_speed_invalid_sec > BALL_GAP_WARN_SEC {
        push_warning(
            "ballSpeedGap",
            &[("value", format!("{longest_ball_speed_invalid_sec:.2}"))],
        );
    }
    if player_quality.players_over_speed_threshold > 0 {
        push_warning(
            "playerSpeed",
            &[(
                "value",
                player_quality.players_over_speed_threshold.to_string(),
            )],
        );
    }
    if player_quality.players_with_long_tracking_gap > 0 {
        push_warning(
            "playerGap",
            &[(
                "value",
                player_quality.players_with_long_tracking_gap.to_string(),
            )],
        );
    }
    if frame_quality.kickoff_periods_near_center < frame_quality.kickoff_periods_checked {
        push_warning(
            "kickoff",
            &[
                (
                    "value",
                    frame_quality.kickoff_periods_near_center.to_string(),
                ),
                ("total", frame_quality.kickoff_periods_checked.to_string()),
            ],
        );
    }
    if frame_quality.orientation_periods_home_in_own_half
        < frame_quality.orientation_periods_checked
    {
        push_warning(
            "orientation",
            &[
                (
                    "value",
                    frame_quality
                        .orientation_periods_home_in_own_half
                        .to_string(),
                ),
                (
                    "total",
                    frame_quality.orientation_periods_checked.to_string(),
                ),
            ],
        );
    }
    if event_orientation.sides_agreeing < event_orientation.sides_checked {
        push_warning(
            "eventOrientation",
            &[
                ("periods", event_orientation.conflicting_periods_label()),
                (
                    "value",
                    (event_orientation.sides_checked - event_orientation.sides_agreeing)
                        .to_string(),
                ),
                ("total", event_orientation.sides_checked.to_string()),
            ],
        );
    }
    if !synchronization_allowed {
        push_warning(
            "syncGate",
            &[
                ("home", format!("{alive_home_under_seven_sec:.2}")),
                ("away", format!("{alive_away_under_seven_sec:.2}")),
                ("ball", format!("{alive_ball_missing_sec:.2}")),
            ],
        );
    }

    Ok(ProviderQualityReport {
        thresholds_version: PROVIDER_QC_THRESHOLDS_VERSION.to_string(),
        evaluated_frame_count: frame_quality.evaluated_frames,
        evaluated_alive_frame_count: frame_quality.evaluated_alive_frames,
        ball_missing_pct_alive: ball_missing_pct,
        longest_ball_missing_sec_alive: longest_ball_missing_sec,
        ball_speed_invalid_pct_alive: ball_speed_invalid_pct,
        longest_ball_speed_invalid_sec_alive: longest_ball_speed_invalid_sec,
        players_over_speed_threshold: player_quality.players_over_speed_threshold,
        players_with_long_tracking_gap: player_quality.players_with_long_tracking_gap,
        longest_player_tracking_gap_sec: player_quality.global_longest_gap_sec,
        alive_home_under_seven_sec,
        alive_away_under_seven_sec,
        alive_ball_missing_sec,
        kickoff_periods_checked: frame_quality.kickoff_periods_checked,
        kickoff_periods_near_center: frame_quality.kickoff_periods_near_center,
        synchronization_allowed,
        warnings,
    })
}

impl DuckDb {
    pub fn compute_and_store_provider_quality(
        &self,
        project_id: &str,
        dataset_id: &str,
        frame_rate: f64,
    ) -> AppResult<ProviderQualityReport> {
        self.with_conn(|conn| {
            let report = compute_provider_quality(conn, project_id, dataset_id, frame_rate)?;
            let report_json = serde_json::to_string(&report)?;
            conn.execute(
                "DELETE FROM provider_quality_reports
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute(
                "INSERT INTO provider_quality_reports
                    (project_id, dataset_id, thresholds_version,
                     synchronization_allowed, report_json)
                 VALUES (?, ?, ?, ?, ?)",
                duckdb::params![
                    project_id,
                    dataset_id,
                    PROVIDER_QC_THRESHOLDS_VERSION,
                    report.synchronization_allowed,
                    report_json
                ],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(report)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::NewProviderDataset;
    use crate::models::{
        BallPosition, ProviderBundleKind, ProviderFrameSample, ProviderPlayerSample,
        ProviderTeamMetadata,
    };

    fn frame(
        timestamp_ms: i64,
        status_alive: bool,
        ball: Option<(f64, f64)>,
        home_players: i64,
        away_players: i64,
    ) -> FrameQualitySample {
        FrameQualitySample {
            timestamp_ms,
            period_id: 1,
            status_alive,
            ball_x: ball.map(|value| value.0),
            ball_y: ball.map(|value| value.1),
            home_players,
            away_players,
            home_mean_x: Some(-10.0),
            away_mean_x: Some(10.0),
        }
    }

    #[test]
    fn live_missing_counts_are_distinct_from_the_sync_gate() {
        let mut accumulator = FrameQualityAccumulator::default();
        for index in 0..302 {
            accumulator.push(&frame(index * 100, true, Some((0.0, 0.0)), 6, 11), true);
        }
        let missing_home_sec = seconds(accumulator.missing_home_alive_frames, 10.0);
        assert_eq!(missing_home_sec, 30.2);
        assert!(missing_home_sec > LIVE_MISSING_SYNC_GATE_SEC);
        assert_eq!(accumulator.missing_ball_frames, 0);
    }

    #[test]
    fn kickoff_and_ball_speed_thresholds_match_databallpy() {
        let mut accumulator = FrameQualityAccumulator::default();
        accumulator.push(&frame(0, true, Some((0.0, 0.0)), 11, 11), true);
        accumulator.push(&frame(100, true, Some((5.0, 0.0)), 11, 11), true);
        accumulator.push(&frame(200, true, Some((10.1, 0.0)), 11, 11), true);

        assert_eq!(accumulator.kickoff_periods_checked, 1);
        assert_eq!(accumulator.kickoff_periods_near_center, 1);
        assert_eq!(accumulator.ball_speed_frames, 2);
        assert_eq!(accumulator.invalid_ball_speed_frames, 2);
    }

    #[test]
    fn a_mirrored_period_fails_the_home_attacking_direction_check() {
        let mut accumulator = FrameQualityAccumulator::default();
        accumulator.push(&frame(0, true, Some((0.0, 0.0)), 11, 11), true);
        assert_eq!(accumulator.orientation_periods_checked, 1);
        assert_eq!(accumulator.orientation_periods_home_in_own_half, 1);

        // Same kick-off shape, but the home team sits in the positive half — the
        // signature of a period whose orientation was inferred backwards.
        let mut mirrored = frame(0, true, Some((0.0, 0.0)), 11, 11);
        mirrored.home_mean_x = Some(10.0);
        mirrored.away_mean_x = Some(-10.0);
        let mut accumulator = FrameQualityAccumulator::default();
        accumulator.push(&mirrored, true);
        // The DataBallPy kick-off check still passes, so only the direction
        // counter distinguishes a mirrored period from a healthy one.
        assert_eq!(accumulator.kickoff_periods_near_center, 1);
        assert_eq!(accumulator.orientation_periods_checked, 1);
        assert_eq!(accumulator.orientation_periods_home_in_own_half, 0);
    }

    /// A penalty shootout is a period with no kick-off shape: both teams stand
    /// in the same half, so its mean x says nothing about attacking direction.
    /// Judging it would flag every shootout as a mirrored period.
    #[test]
    fn a_period_without_a_kickoff_shape_is_not_judged_for_orientation() {
        let mut shootout = frame(0, true, Some((30.0, 0.0)), 11, 11);
        shootout.period_id = 5;
        shootout.home_mean_x = Some(25.0);
        shootout.away_mean_x = Some(30.0);

        let mut accumulator = FrameQualityAccumulator::default();
        accumulator.push(&shootout, true);

        assert_eq!(accumulator.kickoff_periods_checked, 1);
        assert_eq!(
            accumulator.orientation_periods_checked, 0,
            "a period both teams share cannot be judged for direction"
        );
        assert_eq!(accumulator.orientation_periods_home_in_own_half, 0);
    }

    fn shots(period_id: i32, is_home: bool, shots: i64, mean_x: f64) -> ShotOrientationSample {
        ShotOrientationSample {
            period_id,
            is_home,
            shots,
            mean_x,
        }
    }

    #[test]
    fn events_shooting_towards_the_right_goal_agree_with_tracking() {
        let mut accumulator = EventOrientationAccumulator::default();
        // Tracking is normalized to home-attacks-+x, so home shots belong at
        // positive x and away shots at negative x.
        accumulator.push(&shots(1, true, 8, 40.0));
        accumulator.push(&shots(1, false, 5, -38.0));
        assert_eq!(accumulator.sides_checked, 2);
        assert_eq!(accumulator.sides_agreeing, 2);
        assert!(accumulator.conflicting_periods.is_empty());
    }

    /// The F24/TRACAB failure mode: events are oriented from the team the event
    /// is attributed to, tracking from an inference over the frames, and nothing
    /// else forces the two to agree. A period the inference got backwards leaves
    /// both sides shooting at their own goal.
    #[test]
    fn events_shooting_towards_their_own_goal_are_reported_as_a_conflict() {
        let mut accumulator = EventOrientationAccumulator::default();
        accumulator.push(&shots(1, true, 8, 40.0));
        accumulator.push(&shots(1, false, 5, -38.0));
        accumulator.push(&shots(2, true, 6, -35.0));
        accumulator.push(&shots(2, false, 4, 30.0));
        assert_eq!(accumulator.sides_checked, 4);
        assert_eq!(accumulator.sides_agreeing, 2);
        assert_eq!(accumulator.conflicting_periods, vec![2]);
        assert_eq!(accumulator.conflicting_periods_label(), "2");
    }

    #[test]
    fn too_few_or_too_central_shots_do_not_judge_a_period() {
        let mut accumulator = EventOrientationAccumulator::default();
        // Two shots is not a direction; nor is a mean sitting on the halfway
        // line, which is what a period of blocked long-range efforts looks like.
        accumulator.push(&shots(1, true, 2, -40.0));
        accumulator.push(&shots(1, false, 9, 2.0));
        assert_eq!(accumulator.sides_checked, 0);
        assert!(accumulator.conflicting_periods.is_empty());
    }

    #[test]
    fn stored_quality_report_blocks_sync_after_thirty_seconds_without_seven_players() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.insert_provider_metadata(
            "project",
            "dataset",
            &[
                ProviderTeamMetadata {
                    team_id: "home".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home".to_string()),
                },
                ProviderTeamMetadata {
                    team_id: "away".to_string(),
                    side: "Away".to_string(),
                    name: Some("Away".to_string()),
                },
            ],
            &[],
        )
        .unwrap();

        let frames = (0..302)
            .map(|frame_id| {
                let mut players = (0..6)
                    .map(|index| ProviderPlayerSample {
                        player_id: format!("home-{index}"),
                        team_id: "home".to_string(),
                        jersey: Some(index),
                        is_goalkeeper: index == 0,
                        x: -10.0,
                        y: index as f64,
                    })
                    .collect::<Vec<_>>();
                players.extend((0..11).map(|index| ProviderPlayerSample {
                    player_id: format!("away-{index}"),
                    team_id: "away".to_string(),
                    jersey: Some(index),
                    is_goalkeeper: index == 0,
                    x: 10.0,
                    y: index as f64,
                }));
                ProviderFrameSample {
                    frame_id,
                    provider_frame_id: frame_id.to_string(),
                    timestamp_ms: frame_id * 100,
                    absolute_timestamp_ms: None,
                    period_id: 1,
                    period_time_ms: frame_id * 100,
                    ball_status: Some("alive".to_string()),
                    ball_possession: Some("home".to_string()),
                    is_gap_fill: false,
                    players,
                    ball: Some(BallPosition {
                        x: 0.0,
                        y: 0.0,
                        z: Some(0.0),
                    }),
                }
            })
            .collect::<Vec<_>>();
        db.append_provider_frames("project", "dataset", &frames)
            .unwrap();

        let report = db
            .compute_and_store_provider_quality("project", "dataset", 10.0)
            .unwrap();
        assert_eq!(report.alive_home_under_seven_sec, 30.2);
        assert!(!report.synchronization_allowed);
        assert_eq!(report.ball_missing_pct_alive, 0.0);
        let gate = report
            .warnings
            .iter()
            .find(|warning| warning.code == "syncGate")
            .unwrap();
        assert_eq!(gate.params.get("home").map(String::as_str), Some("30.20"));
        let encoded = serde_json::to_string(&report).unwrap();
        let decoded: ProviderQualityReport = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, report);

        let diagnostics = db
            .activate_provider_dataset(
                "project",
                "dataset",
                ProviderBundleKind::OptaMatchTgv10,
                Vec::new(),
                Vec::new(),
            )
            .unwrap();
        assert_eq!(
            diagnostics.quality.as_ref(),
            Some(&report),
            "the activation diagnostics must retain the exact gated QC report"
        );
    }
}
