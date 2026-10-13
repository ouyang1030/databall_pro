//! F24/TRACAB event-to-frame sequence alignment.
//!
//! This ports the DataBallPy 0.7.3 default workflow: align each period's first
//! pass/shot to the first live frame plus one second, split work between
//! live/dead intervals, calculate event-aware frame similarity, and use a
//! Needleman–Wunsch dynamic program to preserve event order.
//!
//! The dynamic program itself follows the later upstream correction
//! (DataBallPy 36907e3): f64 scores with the per-frame gap removed. Upstream's
//! optional frame-window pruning is not ported.

use super::DuckDb;
use crate::error::{AppError, AppResult};
use duckdb::Connection;
use std::collections::HashMap;

/// Names this recurrence, similarity and batching together. Datasets imported
/// before the f64 recurrence carry `databallpy_0_7_3_needleman_wunsch`; a
/// change that can move a link needs a new name.
const SYNC_METHOD: &str = "databallpy_nw_stable_v1";
const INITIAL_EVENT_OFFSET_MS: i64 = 1_000;
const GAP_EVENT: f64 = -10.0;
const GAP_FRAME: f64 = 0.2;

#[derive(Debug, Clone)]
struct SyncFrame {
    frame_id: i64,
    period_time_ms: i64,
    alive: bool,
    ball: Option<(f64, f64)>,
    ball_acceleration: Option<f64>,
}

#[derive(Debug, Clone)]
struct SyncEvent {
    event_id: i64,
    event_type: String,
    period_time_ms: i64,
    aligned_time_ms: i64,
    player_id: Option<String>,
    start: Option<(f64, f64)>,
    team_side: Option<String>,
}

#[derive(Debug)]
struct SyncMatch {
    event_id: i64,
    frame_id: i64,
    offset_ms: i64,
    confidence: f64,
}

fn sigmoid(x: f64, d: f64, e: f64) -> f64 {
    let exponent = (d * -(x - e)).clamp(-700.0, 700.0);
    1.0 / (1.0 + exponent.exp())
}

fn mean_cost(costs: impl IntoIterator<Item = Option<f64>>) -> f64 {
    let mut sum = 0.0;
    let mut count = 0;
    for cost in costs.into_iter().flatten() {
        if cost.is_finite() {
            sum += cost;
            count += 1;
        }
    }
    if count == 0 {
        1.0
    } else {
        sum / count as f64
    }
}

fn smallest_angle(first: (f64, f64), second: (f64, f64)) -> Option<f64> {
    let first_norm = first.0.hypot(first.1);
    let second_norm = second.0.hypot(second.1);
    if first_norm == 0.0 || second_norm == 0.0 {
        return None;
    }
    Some(
        ((first.0 * second.0 + first.1 * second.1) / (first_norm * second_norm))
            .clamp(-1.0, 1.0)
            .acos(),
    )
}

fn add_ball_acceleration(frames: &mut [SyncFrame]) {
    let mut previous_speed = None;
    for index in 1..frames.len() {
        let dt_sec =
            (frames[index].period_time_ms - frames[index - 1].period_time_ms) as f64 / 1_000.0;
        if dt_sec <= 0.0 {
            previous_speed = None;
            continue;
        }
        let speed = frames[index - 1]
            .ball
            .zip(frames[index].ball)
            .map(|(previous, current)| {
                (current.0 - previous.0).hypot(current.1 - previous.1) / dt_sec
            })
            .filter(|speed| *speed < 50.0);
        frames[index].ball_acceleration = previous_speed
            .zip(speed)
            .map(|(previous, current): (f64, f64)| (current - previous).abs() / dt_sec)
            .filter(|acceleration| *acceleration < 150.0);
        previous_speed = speed;
    }
}

fn smart_batches(frames: &[SyncFrame]) -> Vec<(usize, usize)> {
    if frames.is_empty() {
        return Vec::new();
    }
    let mut runs = Vec::<(usize, usize)>::new();
    let mut start = None;
    for (index, frame) in frames.iter().enumerate() {
        if frame.alive {
            start.get_or_insert(index);
        } else if let Some(run_start) = start.take() {
            runs.push((run_start, index));
        }
    }
    if let Some(run_start) = start {
        runs.push((run_start, frames.len()));
    }
    if runs.len() <= 1 {
        return vec![(0, frames.len())];
    }
    let mut batches = Vec::with_capacity(runs.len());
    let mut batch_start = 0;
    for pair in runs.windows(2) {
        let boundary = (pair[0].1 + pair[1].0) / 2;
        batches.push((batch_start, boundary));
        batch_start = boundary;
    }
    batches.push((batch_start, frames.len()));
    batches
}

fn player_distance_gradient(distances: &[Option<f64>], index: usize) -> Option<f64> {
    match distances.len() {
        0 => None,
        1 => Some(0.0),
        _ if index == 0 => distances[1]
            .zip(distances[0])
            .map(|(next, current)| next - current),
        length if index + 1 == length => distances[index]
            .zip(distances[index - 1])
            .map(|(current, previous)| current - previous),
        _ => distances[index + 1]
            .zip(distances[index - 1])
            .map(|(next, previous)| (next - previous) / 2.0),
    }
}

fn frame_event_similarity(
    frames: &[SyncFrame],
    event: &SyncEvent,
    player_distances: &[Option<f64>],
    frame_index: usize,
    pitch_length_m: f64,
) -> f64 {
    let frame = &frames[frame_index];
    let time_difference_sec =
        (frame.period_time_ms - event.aligned_time_ms).unsigned_abs() as f64 / 1_000.0;
    let time_cost = Some(sigmoid(time_difference_sec, 1.0, 5.0));
    let ball_event_cost = frame
        .ball
        .zip(event.start)
        .map(|(ball, start)| sigmoid((ball.0 - start.0).hypot(ball.1 - start.1), 5.0, 6.0));
    let ball_player_cost =
        player_distances[frame_index].map(|distance| sigmoid(distance, 5.0, 2.5));

    let is_pass_or_shot = matches!(event.event_type.as_str(), "pass" | "shot");
    let acceleration_cost = is_pass_or_shot
        .then(|| {
            frame
                .ball_acceleration
                .map(|acceleration| sigmoid(-acceleration, 0.2, -25.0))
        })
        .flatten();
    let player_distance_increase_cost = is_pass_or_shot
        .then(|| {
            player_distance_gradient(player_distances, frame_index)
                .map(|gradient| sigmoid(gradient, -8.0, 0.0))
        })
        .flatten();
    let goal_angle_cost = (event.event_type == "shot")
        .then(|| {
            let next = frames.get(frame_index + 1)?;
            let (ball, next_ball) = frame.ball.zip(next.ball)?;
            let motion = (next_ball.0 - ball.0, next_ball.1 - ball.1);
            let goal_x = if event.team_side.as_deref() == Some("away") {
                -pitch_length_m / 2.0
            } else {
                pitch_length_m / 2.0
            };
            smallest_angle(motion, (goal_x - ball.0, -ball.1))
                .map(|angle| sigmoid(angle, 6.0, 0.2 * std::f64::consts::PI))
        })
        .flatten();

    let components = [
        time_cost,
        ball_event_cost,
        ball_player_cost,
        acceleration_cost,
        player_distance_increase_cost,
        goal_angle_cost,
    ];
    let cost = mean_cost(components);
    (1.0 - cost).clamp(0.0, 1.0)
}

/// Order-preserving assignment of events to frames with the highest total
/// similarity, where an unassigned frame scores `GAP_FRAME` and an unassigned
/// event `GAP_EVENT`.
///
/// Scores are held as `h(frame, event) = f(frame, event) - frame * GAP_FRAME`.
/// Leaving a frame unassigned then adds nothing, so no rounding builds up along
/// a batch; in f32 with the gap added per frame it grew with the batch until it
/// outweighed a small difference between two candidate frames. Ties prefer an
/// unassigned frame, then a match, then an unassigned event.
fn needleman_wunsch<F>(n_frames: usize, n_events: usize, mut similarity: F) -> Vec<Option<usize>>
where
    F: FnMut(usize, usize) -> f64,
{
    if n_frames == 0 || n_events == 0 {
        return vec![None; n_events];
    }
    let columns = n_events + 1;
    let mut pointers = vec![0_u8; (n_frames + 1) * columns];
    for frame in 1..=n_frames {
        pointers[frame * columns] = 3;
    }
    for pointer in pointers.iter_mut().take(n_events + 1).skip(1) {
        *pointer = 4;
    }

    let mut previous = vec![0.0_f64; n_frames + 1];
    let mut current = vec![0.0_f64; n_frames + 1];
    for event_index in 0..n_events {
        current[0] = (event_index + 1) as f64 * GAP_EVENT;
        for frame_index in 0..n_frames {
            let matched = previous[frame_index] + similarity(frame_index, event_index) - GAP_FRAME;
            let frame_unassigned = current[frame_index];
            let event_unassigned = previous[frame_index + 1] + GAP_EVENT;
            let pointer_index = (frame_index + 1) * columns + event_index + 1;
            if frame_unassigned >= matched && frame_unassigned >= event_unassigned {
                current[frame_index + 1] = frame_unassigned;
                pointers[pointer_index] = 3;
            } else if matched >= event_unassigned {
                current[frame_index + 1] = matched;
                pointers[pointer_index] = 2;
            } else {
                current[frame_index + 1] = event_unassigned;
                pointers[pointer_index] = 4;
            }
        }
        std::mem::swap(&mut previous, &mut current);
    }

    let mut assignments = vec![None; n_events];
    let mut frame = n_frames;
    let mut event = n_events;
    while frame > 0 || event > 0 {
        match pointers[frame * columns + event] {
            3 if frame > 0 => frame -= 1,
            2 if frame > 0 && event > 0 => {
                assignments[event - 1] = Some(frame - 1);
                frame -= 1;
                event -= 1;
            }
            4 if event > 0 => event -= 1,
            _ => break,
        }
    }
    assignments
}

fn load_periods(conn: &Connection, project_id: &str, dataset_id: &str) -> AppResult<Vec<i32>> {
    let mut statement = conn
        .prepare(
            "SELECT DISTINCT period_id
               FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ? AND period_id > 0
              ORDER BY period_id",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    statement
        .query_map(duckdb::params![project_id, dataset_id], |row| row.get(0))
        .map_err(|error| AppError::Database(error.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| AppError::Database(error.to_string()))
}

fn load_frames(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    period_id: i32,
) -> AppResult<Vec<SyncFrame>> {
    let mut statement = conn
        .prepare(
            "SELECT frame.frame_id,
                    frame.period_time_ms,
                    LOWER(COALESCE(frame.ball_status, '')) = 'alive',
                    ball.x,
                    ball.y
               FROM provider_frame_metadata AS frame
               LEFT JOIN provider_ball_positions AS ball
                 ON ball.project_id = frame.project_id
                AND ball.dataset_id = frame.dataset_id
                AND ball.frame_id = frame.frame_id
              WHERE frame.project_id = ? AND frame.dataset_id = ?
                AND frame.period_id = ?
              ORDER BY frame.frame_id",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut frames = statement
        .query_map(duckdb::params![project_id, dataset_id, period_id], |row| {
            Ok(SyncFrame {
                frame_id: row.get(0)?,
                period_time_ms: row.get(1)?,
                alive: row.get(2)?,
                ball: row
                    .get::<_, Option<f64>>(3)?
                    .zip(row.get::<_, Option<f64>>(4)?),
                ball_acceleration: None,
            })
        })
        .map_err(|error| AppError::Database(error.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| AppError::Database(error.to_string()))?;
    add_ball_acceleration(&mut frames);
    Ok(frames)
}

fn load_events(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    period_id: i32,
    first_alive_time_ms: i64,
) -> AppResult<Vec<SyncEvent>> {
    let mut statement = conn
        .prepare(
            "SELECT event.event_id,
                    event.event_type,
                    event.period_time_ms,
                    event.player_id,
                    event.start_x,
                    event.start_y,
                    LOWER(team.side)
               FROM provider_events AS event
               LEFT JOIN provider_teams AS team
                 ON team.project_id = event.project_id
                AND team.dataset_id = event.dataset_id
                AND team.team_id = event.team_id
              WHERE event.project_id = ? AND event.dataset_id = ?
                AND event.period_id = ?
                AND event.event_type IN ('pass','shot','own_goal','dribble','tackle')
              ORDER BY event.period_time_ms, event.event_id",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let raw = statement
        .query_map(duckdb::params![project_id, dataset_id, period_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<f64>>(4)?,
                row.get::<_, Option<f64>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(|error| AppError::Database(error.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| AppError::Database(error.to_string()))?;
    let Some(first_event_time_ms) = raw
        .iter()
        .find(|(_, event_type, ..)| matches!(event_type.as_str(), "pass" | "shot"))
        .map(|(_, _, period_time_ms, ..)| *period_time_ms)
    else {
        return Ok(Vec::new());
    };
    Ok(raw
        .into_iter()
        .map(
            |(event_id, event_type, period_time_ms, player_id, x, y, team_side)| SyncEvent {
                event_id,
                event_type,
                period_time_ms,
                aligned_time_ms: first_alive_time_ms
                    + (period_time_ms - first_event_time_ms)
                    + INITIAL_EVENT_OFFSET_MS,
                player_id,
                start: x.zip(y),
                team_side,
            },
        )
        .collect())
}

fn load_player_positions(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    first_frame_id: i64,
    last_frame_id: i64,
) -> AppResult<HashMap<(i64, String), (f64, f64)>> {
    let mut statement = conn
        .prepare(
            "SELECT frame_id, player_id, x, y
               FROM provider_tracking_frames
              WHERE project_id = ? AND dataset_id = ?
                AND frame_id BETWEEN ? AND ?",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(
            duckdb::params![project_id, dataset_id, first_frame_id, last_frame_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, f64>(3)?,
                ))
            },
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut positions = HashMap::new();
    for row in rows {
        let (frame_id, player_id, x, y) =
            row.map_err(|error| AppError::Database(error.to_string()))?;
        positions.insert((frame_id, player_id), (x, y));
    }
    Ok(positions)
}

fn pitch_length(conn: &Connection, project_id: &str, dataset_id: &str) -> AppResult<f64> {
    conn.query_row(
        "SELECT COALESCE(MAX(pitch_length_m), 105.0)
           FROM provider_coordinate_transforms
          WHERE project_id = ? AND dataset_id = ?",
        duckdb::params![project_id, dataset_id],
        |row| row.get(0),
    )
    .map_err(|error| AppError::Database(error.to_string()))
}

/// Aligns every period of a dataset. The connection is taken for each read
/// and released again, so the alignment between them keeps nobody else's
/// query waiting.
fn synchronize(db: &DuckDb, project_id: &str, dataset_id: &str) -> AppResult<Vec<SyncMatch>> {
    let (pitch_length_m, periods) = db.with_conn(|conn| {
        Ok((
            pitch_length(conn, project_id, dataset_id)?,
            load_periods(conn, project_id, dataset_id)?,
        ))
    })?;
    let mut matches = Vec::new();
    for period_id in periods {
        let frames = db.with_conn(|conn| load_frames(conn, project_id, dataset_id, period_id))?;
        let Some(first_alive_time_ms) = frames
            .iter()
            .find(|frame| frame.alive)
            .map(|frame| frame.period_time_ms)
        else {
            continue;
        };
        let events = db.with_conn(|conn| {
            load_events(conn, project_id, dataset_id, period_id, first_alive_time_ms)
        })?;
        if events.is_empty() {
            continue;
        }
        for (batch_start, batch_end) in smart_batches(&frames) {
            let batch_frames = &frames[batch_start..batch_end];
            if batch_frames.is_empty() {
                continue;
            }
            let batch_end_time = batch_frames
                .last()
                .map(|frame| frame.period_time_ms)
                .unwrap_or(i64::MAX);
            let previous_end_time = batch_start
                .checked_sub(1)
                .and_then(|index| frames.get(index))
                .map(|frame| frame.period_time_ms)
                .unwrap_or(i64::MIN);
            let batch_events = events
                .iter()
                .filter(|event| {
                    event.aligned_time_ms > previous_end_time
                        && event.aligned_time_ms <= batch_end_time
                })
                .collect::<Vec<_>>();
            if batch_events.is_empty() {
                continue;
            }
            let positions = db.with_conn(|conn| {
                load_player_positions(
                    conn,
                    project_id,
                    dataset_id,
                    batch_frames[0].frame_id,
                    batch_frames[batch_frames.len() - 1].frame_id,
                )
            })?;
            let player_distances = batch_events
                .iter()
                .map(|event| {
                    batch_frames
                        .iter()
                        .map(|frame| {
                            event
                                .player_id
                                .as_ref()
                                .and_then(|player_id| {
                                    positions.get(&(frame.frame_id, player_id.clone()))
                                })
                                .copied()
                                .zip(frame.ball)
                                .map(|(player, ball)| (player.0 - ball.0).hypot(player.1 - ball.1))
                        })
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>();
            let assignments = needleman_wunsch(
                batch_frames.len(),
                batch_events.len(),
                |frame_index, event_index| {
                    frame_event_similarity(
                        batch_frames,
                        batch_events[event_index],
                        &player_distances[event_index],
                        frame_index,
                        pitch_length_m,
                    )
                },
            );
            for (event_index, frame_index) in assignments.into_iter().enumerate() {
                let Some(frame_index) = frame_index else {
                    continue;
                };
                let event = batch_events[event_index];
                let frame = &batch_frames[frame_index];
                matches.push(SyncMatch {
                    event_id: event.event_id,
                    frame_id: frame.frame_id,
                    offset_ms: frame.period_time_ms - event.period_time_ms,
                    confidence: frame_event_similarity(
                        batch_frames,
                        event,
                        &player_distances[event_index],
                        frame_index,
                        pitch_length_m,
                    ),
                });
            }
        }
    }
    Ok(matches)
}

impl DuckDb {
    pub fn synchronize_f24_tracab_events_needleman_wunsch(
        &self,
        project_id: &str,
        dataset_id: &str,
    ) -> AppResult<()> {
        let matches = synchronize(self, project_id, dataset_id)?;
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE provider_events
                    SET frame_id = NULL,
                        sync_offset_ms = NULL,
                        sync_method = NULL,
                        sync_confidence = NULL
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch(
                "DROP TABLE IF EXISTS provider_nw_sync_results;
                 CREATE TEMP TABLE provider_nw_sync_results (
                    event_id BIGINT NOT NULL,
                    frame_id BIGINT NOT NULL,
                    offset_ms BIGINT NOT NULL,
                    confidence DOUBLE NOT NULL
                 );",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            {
                let mut appender = conn
                    .appender("provider_nw_sync_results")
                    .map_err(|error| AppError::Database(error.to_string()))?;
                for matched in matches {
                    appender
                        .append_row(duckdb::params![
                            matched.event_id,
                            matched.frame_id,
                            matched.offset_ms,
                            matched.confidence
                        ])
                        .map_err(|error| AppError::Database(error.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|error| AppError::Database(error.to_string()))?;
            }
            conn.execute(
                r#"
                UPDATE provider_events AS event
                   SET frame_id = matched.frame_id,
                       sync_offset_ms = matched.offset_ms,
                       sync_method = ?,
                       sync_confidence = matched.confidence
                  FROM provider_nw_sync_results AS matched
                 WHERE event.project_id = ?
                   AND event.dataset_id = ?
                   AND event.event_id = matched.event_id
                "#,
                duckdb::params![SYNC_METHOD, project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch("DROP TABLE provider_nw_sync_results;")
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn needleman_wunsch_preserves_event_order() {
        let similarities = [
            [0.9, 0.1, 0.0],
            [0.8, 0.2, 0.0],
            [0.1, 0.9, 0.1],
            [0.0, 0.8, 0.2],
            [0.0, 0.1, 0.95],
        ];
        let assignments = needleman_wunsch(5, 3, |frame, event| similarities[frame][event]);
        assert_eq!(assignments, vec![Some(0), Some(2), Some(4)]);
    }

    /// Score of an alignment under the objective the dynamic program maximises.
    fn objective(
        n_frames: usize,
        assignments: &[Option<usize>],
        similarity: &dyn Fn(usize, usize) -> f64,
    ) -> f64 {
        let matched = assignments.iter().flatten().count();
        assignments
            .iter()
            .enumerate()
            .map(|(event, frame)| frame.map_or(GAP_EVENT, |frame| similarity(frame, event)))
            .sum::<f64>()
            + (n_frames - matched) as f64 * GAP_FRAME
    }

    /// Best score over every order-preserving alignment, by enumeration.
    fn best_by_enumeration(
        n_frames: usize,
        n_events: usize,
        similarity: &dyn Fn(usize, usize) -> f64,
    ) -> f64 {
        fn extend(
            assignments: &mut Vec<Option<usize>>,
            next_frame: usize,
            n_frames: usize,
            n_events: usize,
            similarity: &dyn Fn(usize, usize) -> f64,
            best: &mut f64,
        ) {
            if assignments.len() == n_events {
                *best = best.max(objective(n_frames, assignments, similarity));
                return;
            }
            assignments.push(None);
            extend(
                assignments,
                next_frame,
                n_frames,
                n_events,
                similarity,
                best,
            );
            for frame in next_frame..n_frames {
                *assignments.last_mut().unwrap() = Some(frame);
                extend(assignments, frame + 1, n_frames, n_events, similarity, best);
            }
            assignments.pop();
        }
        let mut best = f64::NEG_INFINITY;
        extend(
            &mut Vec::new(),
            0,
            n_frames,
            n_events,
            similarity,
            &mut best,
        );
        best
    }

    #[test]
    fn a_long_batch_links_the_higher_scoring_frame() {
        for (n_frames, better, worse) in [(1_000, 100, 900), (72_000, 1_000, 70_000)] {
            let assignments = needleman_wunsch(n_frames, 1, |frame, _| {
                if frame == better {
                    0.900
                } else if frame == worse {
                    0.899
                } else {
                    0.0
                }
            });
            assert_eq!(assignments, vec![Some(better)], "{n_frames} frames");
        }
    }

    #[test]
    fn the_alignment_is_optimal_on_batches_small_enough_to_enumerate() {
        let mut state = 0x2545_f491_4f6c_dd1d_u64;
        for n_frames in 1..=6 {
            for n_events in 1..=4 {
                for _ in 0..25 {
                    let similarities = (0..n_frames * n_events)
                        .map(|_| {
                            state ^= state << 13;
                            state ^= state >> 7;
                            state ^= state << 17;
                            // Three decimals, so equal scores do occur.
                            (state % 1_001) as f64 / 1_000.0
                        })
                        .collect::<Vec<_>>();
                    let similarity =
                        |frame: usize, event: usize| similarities[frame * n_events + event];
                    let assignments = needleman_wunsch(n_frames, n_events, similarity);

                    let linked = assignments.iter().flatten().copied().collect::<Vec<_>>();
                    assert!(linked.windows(2).all(|pair| pair[0] < pair[1]));
                    assert_eq!(linked.len(), n_frames.min(n_events));
                    let score = objective(n_frames, &assignments, &similarity);
                    let best = best_by_enumeration(n_frames, n_events, &similarity);
                    assert!(
                        (score - best).abs() < 1e-9,
                        "{n_frames} frames, {n_events} events: {score} against {best}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_batch_without_frames_or_events_links_nothing() {
        assert_eq!(needleman_wunsch(0, 2, |_, _| 1.0), vec![None, None]);
        assert_eq!(
            needleman_wunsch(3, 0, |_, _| 1.0),
            Vec::<Option<usize>>::new()
        );
    }

    #[test]
    fn the_first_frame_of_a_batch_can_be_linked() {
        let assignments = needleman_wunsch(4, 1, |frame, _| [0.9, 0.3, 0.2, 0.1][frame]);
        assert_eq!(assignments, vec![Some(0)]);
    }

    #[test]
    fn equal_similarities_link_the_earlier_frame() {
        let assignments = needleman_wunsch(5, 1, |frame, _| [0.1, 0.7, 0.1, 0.7, 0.1][frame]);
        assert_eq!(assignments, vec![Some(1)]);
    }

    #[test]
    fn more_events_than_frames_leaves_the_surplus_unassigned() {
        let assignments = needleman_wunsch(2, 4, |_, _| 0.5);
        let linked = assignments.iter().flatten().copied().collect::<Vec<_>>();
        assert_eq!(linked, vec![0, 1]);
        assert_eq!(assignments.len(), 4);
    }

    #[test]
    fn extreme_cost_inputs_stay_finite() {
        assert_eq!(sigmoid(f64::MAX, 5.0, 6.0), 1.0);
        let floor = sigmoid(f64::MIN, 5.0, 6.0);
        assert!(floor.is_finite() && (0.0..1e-300).contains(&floor));
        assert_eq!(mean_cost([Some(f64::NAN), Some(0.25), None]), 0.25);
        assert_eq!(mean_cost([Some(f64::INFINITY), None]), 1.0);
    }

    #[test]
    fn smart_batches_split_between_live_intervals() {
        let frames = [true, true, false, false, false, true, true]
            .into_iter()
            .enumerate()
            .map(|(index, alive)| SyncFrame {
                frame_id: index as i64,
                period_time_ms: index as i64 * 40,
                alive,
                ball: Some((0.0, 0.0)),
                ball_acceleration: None,
            })
            .collect::<Vec<_>>();
        assert_eq!(smart_batches(&frames), vec![(0, 3), (3, 7)]);
    }

    #[test]
    fn exact_time_and_location_produce_high_similarity() {
        let frames = vec![
            SyncFrame {
                frame_id: 0,
                period_time_ms: 1_000,
                alive: true,
                ball: Some((0.0, 0.0)),
                ball_acceleration: Some(30.0),
            },
            SyncFrame {
                frame_id: 1,
                period_time_ms: 1_040,
                alive: true,
                ball: Some((1.0, 0.0)),
                ball_acceleration: Some(30.0),
            },
        ];
        let event = SyncEvent {
            event_id: 0,
            event_type: "pass".to_string(),
            period_time_ms: 0,
            aligned_time_ms: 1_000,
            player_id: Some("player".to_string()),
            start: Some((0.0, 0.0)),
            team_side: Some("home".to_string()),
        };
        let player_distances = vec![Some(0.2), Some(1.2)];
        assert!(frame_event_similarity(&frames, &event, &player_distances, 0, 105.0) > 0.65);
    }
}
