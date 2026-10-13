use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use super::align_period;
use super::store::{UncoveredEventSync, SYNC_METHOD};
use super::types::{
    Ball, EventKind, PeriodInput, Profile, SyncAborted, SyncEvent, SyncStatus, TrackFrame,
};

use crate::db::{DuckDb, NewProviderDataset};
use crate::error::AppError;
use crate::models::{
    BallPosition, CanonicalEventType, CanonicalProviderEvent, ProviderBundleKind,
    ProviderFrameSample, ProviderPlayerSample, RawProviderEvent,
};

const FRAME_MS: i64 = 40;
/// Four players on the corners of a 15 m square.
const SPOTS: [(f64, f64); 4] = [(0.0, 0.0), (15.0, 0.0), (15.0, 15.0), (0.0, 15.0)];

fn player(index: usize) -> String {
    format!("p{index}")
}

/// A period in which the ball travels in straight lines between `touches`
/// (frame index, player), resting with a player who touches twice in a row.
fn period(touches: &[(usize, usize)], frame_count: usize) -> PeriodInput {
    let ball_at = |frame: usize| -> (f64, f64) {
        let next = touches.partition_point(|(at, _)| *at <= frame);
        if next == 0 {
            return SPOTS[touches[0].1];
        }
        let (from_frame, from) = touches[next - 1];
        let Some(&(to_frame, to)) = touches.get(next) else {
            return SPOTS[from];
        };
        let share = (frame - from_frame) as f64 / (to_frame - from_frame) as f64;
        (
            SPOTS[from].0 + (SPOTS[to].0 - SPOTS[from].0) * share,
            SPOTS[from].1 + (SPOTS[to].1 - SPOTS[from].1) * share,
        )
    };
    let frames = (0..frame_count)
        .map(|frame| {
            let (x, y) = ball_at(frame);
            TrackFrame {
                frame_id: 1_000 + frame as i64,
                time_ms: frame as i64 * FRAME_MS,
                alive: Some(true),
                usable: true,
                ball: Some(Ball { x, y, z: Some(0.1) }),
            }
        })
        .collect();
    let players = (0..SPOTS.len())
        .map(|index| (player(index), vec![Some(SPOTS[index]); frame_count]))
        .collect::<HashMap<_, _>>();
    PeriodInput {
        frames,
        players,
        events: Vec::new(),
    }
}

fn event(ordinal: usize, kind: EventKind, time_ms: i64, actor: Option<usize>) -> SyncEvent {
    SyncEvent {
        id: format!("e{ordinal}"),
        ordinal: ordinal as i64,
        kind,
        time_ms,
        actor: actor.map(player),
    }
}

/// Thirty one-touch passes round the square, two seconds apart, keyed on an
/// event clock that runs `offset_ms` behind tracking and only knows whole
/// seconds — as F24 minute/second fields do.
fn passing_drill(offset_ms: i64) -> (PeriodInput, Vec<usize>) {
    let touches: Vec<(usize, usize)> = (0..31).map(|k| (100 + k * 50, k % 4)).collect();
    let mut input = period(&touches, 100 + 31 * 50 + 100);
    let touch_frames: Vec<usize> = touches.iter().take(30).map(|(frame, _)| *frame).collect();
    input.events = touches
        .iter()
        .take(30)
        .enumerate()
        .map(|(k, (frame, actor))| {
            let keyed = (*frame as i64 * FRAME_MS - offset_ms) / 1_000 * 1_000;
            event(k, EventKind::Outgoing, keyed, Some(*actor))
        })
        .collect();
    (input, touch_frames)
}

fn run(input: &PeriodInput) -> super::types::PeriodOutcome {
    align_period(input, &Profile::f24_tracab_25(), &AtomicBool::new(false)).expect("completes")
}

#[test]
fn passes_land_on_the_touch_frame_despite_a_shifted_whole_second_clock() {
    let (input, touch_frames) = passing_drill(700);
    let outcome = run(&input);
    assert!(outcome.clock.resolved);
    // Keying truncates to the second, so the fitted offset absorbs up to 1 s.
    assert!(
        (700..=1_700).contains(&outcome.clock.offset_ms),
        "{:?}",
        outcome.clock
    );
    for (result, touch) in outcome.results.iter().zip(&touch_frames) {
        assert_eq!(result.status, SyncStatus::Accepted, "{result:?}");
        let frame = result.frame_id.expect("accepted frame") - 1_000;
        assert!((frame - *touch as i64).abs() <= 1, "{frame} vs {touch}");
    }
}

#[test]
fn a_pass_is_aligned_to_the_outgoing_touch_not_the_reception_before_it() {
    // p1 receives at frame 150, holds the ball, and plays it on at frame 175.
    let (mut input, _) = passing_drill(0);
    let mut touches: Vec<(usize, usize)> = (0..31).map(|k| (100 + k * 50, k % 4)).collect();
    touches.insert(2, (175, 1));
    let rebuilt = period(&touches, input.frames.len());
    input.frames = rebuilt.frames;
    let outcome = run(&input);
    let pass = &outcome.results[1];
    assert_eq!(pass.status, SyncStatus::Accepted, "{pass:?}");
    // Still at p1's feet in frame 175; frame 176 is the first to show it leave.
    assert_eq!(pass.frame_id, Some(1_176));
}

#[test]
fn a_contact_with_two_equal_touches_is_ambiguous_not_guessed() {
    let (mut input, _) = passing_drill(0);
    let mut touches: Vec<(usize, usize)> = (0..31).map(|k| (100 + k * 50, k % 4)).collect();
    touches.insert(2, (175, 1));
    input.frames = period(&touches, input.frames.len()).frames;
    // The same span keyed as a single contact, midway between the two
    // touches and with the next event gone: neither the clock nor a
    // neighbour can choose between them.
    input.events[1].kind = EventKind::Contact;
    input.events[1].time_ms = (150 + 175) / 2 * FRAME_MS;
    input.events[2].kind = EventKind::Unsupported;
    let outcome = run(&input);
    assert_eq!(outcome.results[1].status, SyncStatus::Ambiguous);
    assert_eq!(outcome.results[1].frame_id, None);
    assert!(!outcome.results[1].alternatives.is_empty());
}

#[test]
fn gap_fill_rows_are_neither_evidence_nor_a_published_frame() {
    let (mut input, touch_frames) = passing_drill(0);
    let hidden = touch_frames[10];
    for frame in &mut input.frames[hidden - 12..=hidden + 12] {
        frame.usable = false;
    }
    let outcome = run(&input);
    assert_ne!(outcome.results[10].status, SyncStatus::Accepted);
    for result in &outcome.results {
        if let Some(frame_id) = result.frame_id {
            let frame = &input.frames[(frame_id - 1_000) as usize];
            assert!(frame.usable);
        }
    }
    assert_eq!(outcome.results[9].status, SyncStatus::Accepted);
    assert_eq!(outcome.results[11].status, SyncStatus::Accepted);
}

#[test]
fn a_touch_deep_inside_a_dead_ball_spell_is_not_a_candidate() {
    let (mut input, touch_frames) = passing_drill(0);
    let dead = touch_frames[10];
    for frame in &mut input.frames[dead - 40..=dead + 40] {
        frame.alive = Some(false);
    }
    let outcome = run(&input);
    assert_ne!(outcome.results[10].status, SyncStatus::Accepted);
    assert_eq!(outcome.results[9].status, SyncStatus::Accepted);
}

#[test]
fn events_without_usable_identity_or_semantics_say_why() {
    let (mut input, _) = passing_drill(0);
    input.events[3].actor = None;
    input.events[4].actor = Some("nobody".to_string());
    input.events[5].kind = EventKind::Unsupported;
    let outcome = run(&input);
    assert_eq!(outcome.results[3].status, SyncStatus::MissingActor);
    assert_eq!(outcome.results[4].status, SyncStatus::ActorUntracked);
    assert_eq!(outcome.results[5].status, SyncStatus::Unsupported);
    assert!(outcome.results[3..=5]
        .iter()
        .all(|result| result.frame_id.is_none()));
    assert_eq!(outcome.results[6].status, SyncStatus::Accepted);
}

#[test]
fn too_few_anchors_leave_every_event_unresolved() {
    let (mut input, _) = passing_drill(0);
    input.events.truncate(5);
    let outcome = run(&input);
    assert!(!outcome.clock.resolved);
    assert!(outcome
        .results
        .iter()
        .all(|result| result.status == SyncStatus::ClockUnresolved && result.frame_id.is_none()));
}

#[test]
fn positions_that_are_not_numbers_are_treated_as_missing() {
    let (mut input, touch_frames) = passing_drill(0);
    let broken = touch_frames[10];
    for frame in &mut input.frames[broken - 1..=broken + 1] {
        frame.ball = Some(Ball {
            x: f64::NAN,
            y: 0.0,
            z: Some(0.1),
        });
    }
    let lost = player(11 % 4);
    for position in &mut input.players.get_mut(&lost).unwrap()[touch_frames[11] - 5..] {
        *position = Some((f64::INFINITY, 0.0));
    }
    let outcome = run(&input);
    for result in &outcome.results {
        for evidence in result.best.iter().chain(&result.alternatives) {
            assert!(evidence.score.is_finite() && evidence.motion.is_finite());
            assert!(evidence.actor_distance_m.is_finite() && evidence.delta_v.is_finite());
        }
    }
    // Whatever is still published sits on a frame where both are known.
    for (event, result) in input.events.iter().zip(&outcome.results) {
        let Some(frame_id) = result.frame_id else {
            continue;
        };
        let index = (frame_id - 1_000) as usize;
        let ball = input.frames[index].ball.expect("ball");
        let actor = input.players[event.actor.as_ref().unwrap()][index].expect("actor");
        assert!(ball.x.is_finite() && actor.0.is_finite(), "{result:?}");
    }
    assert_ne!(outcome.results[11].status, SyncStatus::Accepted);
    assert_eq!(outcome.results[9].status, SyncStatus::Accepted);
}

#[test]
fn a_period_with_events_but_no_frames_reports_instead_of_failing() {
    let (mut input, _) = passing_drill(0);
    input.frames.clear();
    for track in input.players.values_mut() {
        track.clear();
    }
    let outcome = run(&input);
    assert_eq!(outcome.results.len(), input.events.len());
    assert!(outcome
        .results
        .iter()
        .all(|result| result.frame_id.is_none()));
}

#[test]
fn a_25_hz_profile_links_nothing_on_10_hz_samples() {
    // The same drill sampled every 100 ms. The profile's windows assume a
    // sample at least every 60 ms, so no velocity change can be measured, no
    // touch anchors the clock, and every event says so instead of guessing.
    let (mut input, _) = passing_drill(0);
    for frame in &mut input.frames {
        frame.time_ms = frame.time_ms * 5 / 2;
    }
    for event in &mut input.events {
        event.time_ms = event.time_ms * 5 / 2;
    }
    let outcome = run(&input);
    assert!(!outcome.clock.resolved);
    assert_eq!(outcome.clock.anchors, 0);
    assert!(outcome
        .results
        .iter()
        .all(|result| result.status == SyncStatus::ClockUnresolved && result.frame_id.is_none()));
}

#[test]
fn cancellation_and_the_work_budget_abort_without_a_partial_result() {
    let (input, _) = passing_drill(0);
    let profile = Profile::f24_tracab_25();
    assert_eq!(
        align_period(&input, &profile, &AtomicBool::new(true)).err(),
        Some(SyncAborted::Cancelled)
    );
    let starved = Profile {
        max_work: 10,
        ..profile
    };
    assert_eq!(
        align_period(&input, &starved, &AtomicBool::new(false)).err(),
        Some(SyncAborted::ResourceLimit)
    );
}

/// The passing drill as a stored F24/TRACAB dataset whose events cycle
/// through pass, clearance and recovery. Passes carry a link from the legacy
/// alignment, and so does the first clearance.
fn stored_drill() -> (DuckDb, Vec<usize>) {
    let (input, touch_frames) = passing_drill(700);
    let db = DuckDb::new();
    db.connect(":memory:").unwrap();
    db.init_schema().unwrap();
    db.begin_provider_dataset(NewProviderDataset {
        project_id: "project",
        dataset_id: "dataset",
        kind: ProviderBundleKind::OptaF24Tracab25,
        match_id: Some("match"),
        frame_rate: 25.0,
        archive_path: "archive.zip",
        manifest_json: "{}",
    })
    .unwrap();
    let frames: Vec<ProviderFrameSample> = input
        .frames
        .iter()
        .map(|frame| ProviderFrameSample {
            frame_id: frame.frame_id,
            provider_frame_id: frame.frame_id.to_string(),
            timestamp_ms: frame.time_ms,
            absolute_timestamp_ms: None,
            period_id: 1,
            period_time_ms: frame.time_ms,
            ball_status: Some("Alive".to_string()),
            ball_possession: None,
            is_gap_fill: false,
            players: SPOTS
                .iter()
                .enumerate()
                .map(|(index, (x, y))| ProviderPlayerSample {
                    player_id: player(index),
                    team_id: "home".to_string(),
                    jersey: Some(index as i32 + 1),
                    is_goalkeeper: false,
                    x: *x,
                    y: *y,
                })
                .collect(),
            ball: frame.ball.map(|ball| BallPosition {
                x: ball.x,
                y: ball.y,
                z: ball.z,
            }),
        })
        .collect();
    db.append_provider_frames("project", "dataset", &frames)
        .unwrap();

    let (raw, canonical): (Vec<_>, Vec<_>) = input
        .events
        .iter()
        .enumerate()
        .map(|(k, event)| {
            let event_type = match k % 3 {
                0 => CanonicalEventType::Pass,
                1 => CanonicalEventType::Clearance,
                _ => CanonicalEventType::Recovery,
            };
            let legacy = k % 3 == 0 || k == 1;
            let raw = RawProviderEvent {
                source_event_id: format!("raw-{k}"),
                ordinal: k as i64,
                period_id: 1,
                period_time_ms: event.time_ms,
                original_type: event_type.as_str().to_string(),
                team_id: Some("home".to_string()),
                player_id: event.actor.clone(),
                raw_payload: "{}".to_string(),
            };
            let canonical = CanonicalProviderEvent {
                event_id: k as i64,
                source_event_id: raw.source_event_id.clone(),
                event_type,
                subtype: None,
                period_id: 1,
                period_time_ms: event.time_ms,
                team_id: Some("home".to_string()),
                player_id: event.actor.clone(),
                opponent_id: None,
                receiver_id: None,
                start_x: None,
                start_y: None,
                end_x: None,
                end_y: None,
                outcome: None,
                facets_json: "{}".to_string(),
                provenance_json: "{}".to_string(),
                frame_id: legacy.then_some(1_000),
                sync_offset_ms: legacy.then_some(-1),
                sync_method: legacy.then(|| "legacy".to_string()),
                sync_confidence: legacy.then_some(0.5),
            };
            (raw, canonical)
        })
        .unzip();
    db.insert_provider_events("project", "dataset", &raw, &canonical)
        .unwrap();
    (db, touch_frames)
}

type StoredLink = (
    String,
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<f64>,
);

/// `(event_type, frame_id, sync_offset_ms, sync_method, sync_confidence)` in
/// source order.
fn stored_links(db: &DuckDb) -> Vec<StoredLink> {
    db.with_conn(|conn| {
        let mut statement = conn
            .prepare(
                "SELECT event.event_type, event.frame_id, event.sync_offset_ms,
                        event.sync_method, event.sync_confidence
                   FROM provider_events AS event
                   JOIN provider_raw_events AS raw USING (project_id, dataset_id, source_event_id)
                  ORDER BY raw.ordinal",
            )
            .unwrap();
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        Ok(rows)
    })
    .unwrap()
}

#[test]
fn only_unlinked_clearances_and_recoveries_receive_a_frame() {
    let (db, touch_frames) = stored_drill();
    let before = stored_links(&db);
    let linked = db
        .synchronize_f24_tracab_uncovered_events("project", "dataset", &AtomicBool::new(false))
        .unwrap();
    let after = stored_links(&db);

    let mut published = 0;
    for (k, (was, now)) in before.iter().zip(&after).enumerate() {
        if was.1.is_some() {
            // Passes, and the clearance the legacy alignment had linked.
            assert_eq!(was, now, "event {k}");
            continue;
        }
        let (event_type, frame_id, offset_ms, method, confidence) = now;
        assert!(matches!(event_type.as_str(), "clearance" | "recovery"));
        let frame = frame_id.unwrap_or_else(|| panic!("event {k} has no frame")) - 1_000;
        assert!((frame - touch_frames[k] as i64).abs() <= 1, "event {k}");
        assert_eq!(method.as_deref(), Some(SYNC_METHOD));
        assert_eq!(method.as_deref(), Some("databallpro_v1"));
        // Keyed to the whole second, 700 ms behind tracking.
        assert!((700..1_800).contains(&offset_ms.unwrap()), "{offset_ms:?}");
        assert!((0.0..=1.0).contains(&confidence.unwrap()));
        published += 1;
    }
    assert_eq!(published, 19);
    assert_eq!(linked.linked, published);
    assert!(linked.skipped_periods.is_empty());

    // A second run finds nothing left to link and changes nothing.
    let again = db
        .synchronize_f24_tracab_uncovered_events("project", "dataset", &AtomicBool::new(false))
        .unwrap();
    assert_eq!(again.linked, 0);
    assert_eq!(stored_links(&db), after);
}

#[test]
fn a_period_over_its_work_budget_is_reported_and_left_unlinked() {
    let (db, _) = stored_drill();
    let before = stored_links(&db);
    let starved = Profile {
        max_work: 10,
        ..Profile::f24_tracab_25()
    };
    let outcome = db
        .synchronize_uncovered_events("project", "dataset", &starved, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(
        outcome,
        UncoveredEventSync {
            linked: 0,
            skipped_periods: vec![1],
        }
    );
    assert_eq!(stored_links(&db), before);
}

#[test]
fn a_cancelled_run_links_nothing() {
    let (db, _) = stored_drill();
    let before = stored_links(&db);
    let cancelled =
        db.synchronize_f24_tracab_uncovered_events("project", "dataset", &AtomicBool::new(true));
    assert!(matches!(cancelled, Err(AppError::Cancelled(_))));
    assert_eq!(stored_links(&db), before);
}
