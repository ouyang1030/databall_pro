//! Integration test for the DuckDB tracking layer.
//!
//! Exercises the full chain: schema init → bulk-insert tracking
//! frames → compute_physical_metrics → ensure the player totals
//! match an independent hand calculation.  Catches regressions like
//! the recent `clear_ai_tracking_rows` race that unit tests in
//! `duckdb.rs` itself can't (they'd cover the function, but not the
//! interaction with the metrics pipeline).

use std::collections::HashMap;

use databallpro_lib::db::DuckDb;
use databallpro_lib::models::{BallPosition, PlayerPosition, TrackingFrame};

/// Build a tracking frame with two players, one ball.
fn frame(frame_id: i32, timestamp: f64, p1: (f64, f64), p2: (f64, f64)) -> TrackingFrame {
    TrackingFrame {
        frame_id,
        timestamp,
        players: vec![
            PlayerPosition {
                player_id: "p1".into(),
                team_id: "home".into(),
                x: p1.0,
                y: p1.1,
            },
            PlayerPosition {
                player_id: "p2".into(),
                team_id: "away".into(),
                x: p2.0,
                y: p2.1,
            },
        ],
        ball: Some(BallPosition {
            x: 50.0,
            y: 30.0,
            z: None,
        }),
        attributes: HashMap::new(),
    }
}

#[test]
fn tracking_round_trip_then_metrics() {
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    // 10 frames 100 ms apart (10 Hz — within the metric SQL's
    // dt_ms <= 500 ms quality gate).  p1 stays still; p2 moves 0.5 m
    // east per frame ⇒ 5 m/s ≈ 18 km/h (run zone 14–20 km/h).
    // Cumulative p2 distance after 9 deltas = 9 × 0.5 m = 4.5 m = 0.0045 km.
    let mut frames = Vec::new();
    for i in 0..10 {
        let t = i as f64 * 0.1;
        let p2x = i as f64 * 0.5;
        frames.push(frame(i, t, (0.0, 0.0), (p2x, 0.0)));
    }
    db.insert_tracking_data("proj_metrics", &frames)
        .expect("insert");

    let metrics = db
        .compute_physical_metrics("proj_metrics", None)
        .expect("metrics");
    assert_eq!(metrics.len(), 2, "one row per player");

    let by_id: HashMap<_, _> = metrics
        .into_iter()
        .map(|m| (m.player_id.clone(), m))
        .collect();
    let p1 = by_id.get("p1").expect("p1 present");
    let p2 = by_id.get("p2").expect("p2 present");

    assert!(
        p1.total_distance_km < 1e-6,
        "p1 stationary, got {} km",
        p1.total_distance_km
    );

    // Expect ~0.0045 km, allow 1mm slack for f64→i64 ms truncation in storage.
    assert!(
        (p2.total_distance_km - 0.0045).abs() < 1e-4,
        "p2 expected ~0.0045 km, got {}",
        p2.total_distance_km
    );
    assert!(
        p2.max_speed > 4.5 && p2.max_speed < 5.5,
        "p2 max speed expected ~5 m/s, got {}",
        p2.max_speed
    );
    // 5 m/s ≈ 18 km/h falls in the run zone (14–20 km/h = 3.889–5.556 m/s).
    assert!(
        p2.run_distance_km > 0.0,
        "p2 should land in run zone, got run={} sprint={}",
        p2.run_distance_km,
        p2.sprint_distance_km
    );
}

#[test]
fn empty_tracking_data_round_trips() {
    // Regression: earlier versions panicked on empty inserts during
    // sync-skip transitions.  Insert nothing, query metrics, expect empty.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");
    db.insert_tracking_data("empty_proj", &[])
        .expect("insert []");
    let metrics = db
        .compute_physical_metrics("empty_proj", None)
        .expect("metrics on empty");
    assert!(metrics.is_empty());
}

#[test]
fn time_range_filter_narrows_metrics() {
    // 10 Hz over 1.0 s.  p1 moves 0.1 m/frame east; time window halves it.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    let mut frames = vec![];
    for i in 0..=10 {
        let t = i as f64 * 0.1;
        let p1x = i as f64 * 0.1;
        frames.push(frame(i, t, (p1x, 0.0), (0.0, 0.0)));
    }
    db.insert_tracking_data("range_proj", &frames)
        .expect("insert");

    let full = db
        .compute_physical_metrics("range_proj", None)
        .expect("full metrics");
    let windowed = db
        .compute_physical_metrics("range_proj", Some(vec![(0.0, 0.5)]))
        .expect("windowed metrics");

    let full_p1 = full.iter().find(|m| m.player_id == "p1").expect("p1");
    let win_p1 = windowed
        .iter()
        .find(|m| m.player_id == "p1")
        .expect("p1 in window");

    assert!(
        win_p1.total_distance_km < full_p1.total_distance_km,
        "window {} km should be < full {} km",
        win_p1.total_distance_km,
        full_p1.total_distance_km
    );
    assert!(full_p1.total_distance_km > 0.0, "non-empty full metrics");
}
