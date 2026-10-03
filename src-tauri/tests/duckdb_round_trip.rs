//! Integration test for the DuckDB tracking layer.
//!
//! Exercises the full chain: schema init → bulk-insert tracking
//! frames → compute_physical_metrics → ensure the player totals
//! match an independent hand calculation.  Catches regressions like
//! the recent `clear_ai_tracking_rows` race that unit tests in
//! `duckdb.rs` itself can't (they'd cover the function, but not the
//! interaction with the metrics pipeline).

use std::collections::HashMap;

use databallpro_lib::db::{AiTrackedFrame, DuckDb, NewProviderDataset};
use databallpro_lib::models::{
    BallPosition, PlayerPosition, ProviderBundleKind, ProviderFrameSample, ProviderPlayerSample,
    TeamSide, TrackingFrame,
};
use databallpro_lib::sidecar::protocol::{TrackedDetection, TrackedFrame};

/// Whole-dataset reads only these tests need; production reads go through the
/// windowed APIs.
trait TestQueries {
    fn get_all_imported_tracking_frames(
        &self,
        project_id: &str,
    ) -> Result<Vec<TrackingFrame>, String>;
    fn get_ai_detection_frames_for_video(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> Result<Vec<TrackedFrame>, String>;
}

impl TestQueries for DuckDb {
    fn get_all_imported_tracking_frames(
        &self,
        project_id: &str,
    ) -> Result<Vec<TrackingFrame>, String> {
        self.get_imported_tracking_frames_between(project_id, i64::MIN, i64::MAX)
            .map_err(|e| e.to_string())
    }

    fn get_ai_detection_frames_for_video(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> Result<Vec<TrackedFrame>, String> {
        self.get_ai_detection_frame_window(project_id, video_id, 0, i64::MAX)
            .map_err(|e| e.to_string())
    }
}

/// Build a tracking frame with two players, one ball.
fn frame(frame_id: i32, timestamp: f64, p1: (f64, f64), p2: (f64, f64)) -> TrackingFrame {
    TrackingFrame {
        frame_id,
        timestamp,
        players: vec![
            PlayerPosition {
                player_id: "p1".into(),
                team_id: "home".into(),
                side: Some(TeamSide::Home),
                x: p1.0,
                y: p1.1,
            },
            PlayerPosition {
                player_id: "p2".into(),
                team_id: "away".into(),
                side: Some(TeamSide::Away),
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

/// Stage `frames` as an active CSV-import dataset, mirroring what
/// `stream_provider_tracking` does for the CanonicalCsv adapter: timestamps are
/// normalized against the earliest frame and no coordinate transform is
/// recorded, so rows read back unscaled.
fn stage_csv_import(db: &DuckDb, project_id: &str, frames: &[TrackingFrame]) {
    // A fresh id per call so a replacement import supersedes the previous one
    // instead of reusing its rows, exactly as a real import does.
    static NEXT_DATASET: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let dataset_id = format!(
        "csv-dataset-{}",
        NEXT_DATASET.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    db.begin_provider_dataset(NewProviderDataset {
        project_id,
        dataset_id: &dataset_id,
        kind: ProviderBundleKind::CanonicalCsv,
        match_id: None,
        frame_rate: 0.0,
        archive_path: "sources.zip",
        manifest_json: "{}",
    })
    .expect("begin dataset");
    let epoch = frames
        .iter()
        .map(|frame| frame.timestamp)
        .fold(f64::INFINITY, f64::min);
    let epoch = if epoch.is_finite() { epoch } else { 0.0 };
    let samples = frames
        .iter()
        .map(|frame| {
            let timestamp_ms = ((frame.timestamp - epoch) * 1000.0).round() as i64;
            ProviderFrameSample {
                frame_id: frame.frame_id as i64,
                provider_frame_id: frame.frame_id.to_string(),
                timestamp_ms,
                absolute_timestamp_ms: None,
                period_id: 0,
                period_time_ms: timestamp_ms,
                ball_status: None,
                ball_possession: None,
                is_gap_fill: false,
                players: frame
                    .players
                    .iter()
                    .map(|player| ProviderPlayerSample {
                        player_id: player.player_id.clone(),
                        team_id: player.team_id.clone(),
                        jersey: None,
                        is_goalkeeper: false,
                        x: player.x,
                        y: player.y,
                    })
                    .collect(),
                ball: frame.ball.clone(),
            }
        })
        .collect::<Vec<_>>();
    db.append_provider_frames(project_id, &dataset_id, &samples)
        .expect("append frames");
    if !samples.is_empty() {
        db.activate_provider_dataset(
            project_id,
            &dataset_id,
            ProviderBundleKind::CanonicalCsv,
            Vec::new(),
            Vec::new(),
        )
        .expect("activate dataset");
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
    stage_csv_import(&db, "proj_metrics", &frames);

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

    // Expect ~0.0045 km, allow 1mm slack for f64 seconds → i64 ms rounding.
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
fn provider_reads_and_reimport_stay_isolated_from_per_video_ai() {
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    let provider_frames = vec![
        frame(0, 10.0, (1.0, 2.0), (3.0, 4.0)),
        frame(1, 10.04, (1.5, 2.5), (3.5, 4.5)),
    ];
    stage_csv_import(&db, "isolated_proj", &provider_frames);

    let clip_a = [TrackedFrame {
        frame_idx: 0,
        ts_ms: 0,
        detections: vec![TrackedDetection {
            track_id: Some(7),
            cls: "player".into(),
            bbox: [10.0, 20.0, 30.0, 60.0],
            conf: 0.9,
            team: Some(0),
        }],
    }];
    let clip_b = [TrackedFrame {
        frame_idx: 0,
        ts_ms: 0,
        detections: vec![TrackedDetection {
            track_id: Some(7),
            cls: "player".into(),
            bbox: [110.0, 120.0, 30.0, 60.0],
            conf: 0.8,
            team: Some(1),
        }],
    }];
    let clip_a_rows: Vec<AiTrackedFrame> = clip_a.iter().map(AiTrackedFrame::from).collect();
    let clip_b_rows: Vec<AiTrackedFrame> = clip_b.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("isolated_proj", "clip-A", &clip_a_rows)
        .expect("insert clip A AI");
    db.insert_ai_frames("isolated_proj", "clip-B", &clip_b_rows)
        .expect("insert clip B AI");
    db.update_ai_tracking_checkpoint("isolated_proj", "clip-A", "job-A", 25, 1000)
        .expect("checkpoint");

    let loaded = db
        .get_all_imported_tracking_frames("isolated_proj")
        .expect("load provider frames");
    assert_eq!(loaded.len(), 2);
    assert!(loaded
        .iter()
        .all(|f| f.attributes.get("source").map(String::as_str) == Some("csv")));
    assert!(loaded
        .iter()
        .flat_map(|f| &f.players)
        .all(|p| !p.player_id.contains("ai-track")));
    assert!(loaded.iter().all(|f| f.ball.is_some()));

    assert!(
        loaded.iter().all(|f| f.players.len() == 2),
        "AI detections must not be merged"
    );

    let replacement = vec![frame(10, 20.0, (9.0, 8.0), (7.0, 6.0))];
    stage_csv_import(&db, "isolated_proj", &replacement);

    let reloaded = db
        .get_all_imported_tracking_frames("isolated_proj")
        .expect("reload provider frames");
    assert_eq!(reloaded.len(), 1);
    assert_eq!(reloaded[0].frame_id, 10);
    assert_eq!(reloaded[0].players.len(), 2);

    let ai_a = db
        .get_ai_detection_frames_for_video("isolated_proj", "clip-A")
        .expect("load clip A AI");
    let ai_b = db
        .get_ai_detection_frames_for_video("isolated_proj", "clip-B")
        .expect("load clip B AI");
    assert_eq!(ai_a.len(), 1);
    assert_eq!(ai_a[0].detections[0].bbox[0], 10.0);
    assert_eq!(ai_b.len(), 1);
    assert_eq!(ai_b[0].detections[0].bbox[0], 110.0);

    let checkpoint = db
        .ai_tracking_checkpoint("isolated_proj", "clip-A")
        .expect("load checkpoint")
        .expect("checkpoint survives provider reimport");
    assert_eq!(checkpoint.job_id, "job-A");
    assert_eq!(checkpoint.last_frame_id, 25);

    let (player_rows, distinct_frames, ball_rows) = db
        .imported_tracking_summary("isolated_proj")
        .expect("provider diagnostics");
    assert_eq!((player_rows, distinct_frames, ball_rows), (2, 1, 1));

    let ai_summary = db
        .ai_tracking_rows_by_video("isolated_proj")
        .expect("AI diagnostics");
    assert_eq!(
        ai_summary.iter().map(|row| row.2).sum::<i64>(),
        2,
        "diagnostics report AI rows separately"
    );
}

#[test]
fn implausible_jump_excluded_from_distance_and_zones_match_total() {
    // A tracking artifact (identity swap / camera-cut teleport) produces a
    // huge displacement within a valid dt. It must NOT be integrated into the
    // distance total, and the total must equal the sum of the speed zones.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    // p1: 5 frames 100 ms apart, moving 0.5 m/frame (5 m/s, run zone) for the
    // first 3 deltas, then a single 20 m teleport in 100 ms (= 200 m/s, well
    // above the 13 m/s gate), then one more normal 0.5 m step.
    //   x: 0.0, 0.5, 1.0, 1.5, 21.5, 22.0
    //   deltas: 0.5, 0.5, 0.5 (plausible) | 20.0 (artifact) | 0.5 (plausible)
    // Plausible distance = 4 × 0.5 = 2.0 m = 0.002 km. The 20 m jump is dropped.
    let xs = [0.0, 0.5, 1.0, 1.5, 21.5, 22.0];
    let mut frames = Vec::new();
    for (i, &x) in xs.iter().enumerate() {
        let t = i as f64 * 0.1;
        frames.push(frame(i as i32, t, (x, 0.0), (0.0, 0.0)));
    }
    stage_csv_import(&db, "jump_proj", &frames);

    let metrics = db
        .compute_physical_metrics("jump_proj", None)
        .expect("metrics");
    let p1 = metrics
        .iter()
        .find(|m| m.player_id == "p1")
        .expect("p1 present");

    // Total excludes the 20 m artifact: ~0.002 km, NOT ~0.022 km.
    assert!(
        (p1.total_distance_km - 0.002).abs() < 1e-4,
        "p1 total should exclude the teleport (~0.002 km), got {} km",
        p1.total_distance_km
    );

    // Total must equal the sum of the five speed-zone distances (the zones
    // partition [0, 13] m/s, and distance now shares that plausibility gate).
    let zone_sum = p1.walk_distance_km
        + p1.jog_distance_km
        + p1.run_distance_km
        + p1.hsr_distance_km
        + p1.sprint_distance_km;
    assert!(
        (p1.total_distance_km - zone_sum).abs() < 1e-6,
        "total {} km should equal zone sum {} km",
        p1.total_distance_km,
        zone_sum
    );

    // The teleport must not leak into max speed either.
    assert!(
        p1.max_speed <= 13.0,
        "max speed should be gated at 13 m/s, got {}",
        p1.max_speed
    );
}

#[test]
fn tracking_qc_reports_rate_coverage_and_range() {
    // Two players over 10 frames at 10 Hz. p1 present every frame; p2 present
    // only on even frames (5/10 → 50% coverage, ~5 Hz effective).
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    let mut frames = Vec::new();
    for i in 0..10 {
        let t = i as f64 * 0.1;
        // Reuse the two-player frame, then drop p2 on odd frames below.
        let mut f = frame(i, t, (i as f64, 5.0), (-(i as f64), -5.0));
        if i % 2 == 1 {
            f.players.retain(|p| p.player_id != "p2");
        }
        frames.push(f);
    }
    stage_csv_import(&db, "qc_proj", &frames);

    let qc = db.compute_tracking_qc("qc_proj").expect("qc");

    assert_eq!(qc.total_frames, 10);
    assert_eq!(qc.num_players, 2);
    // 10 frames × p1 + 5 frames × p2 = 15 rows.
    assert_eq!(qc.total_player_rows, 15);
    assert!(
        (qc.nominal_hz - 10.0).abs() < 1e-6,
        "nominal Hz ~10, got {}",
        qc.nominal_hz
    );
    assert_eq!(qc.out_of_order_frames, 0);
    assert_eq!(qc.gap_count, 0);

    let p1 = qc.players.iter().find(|p| p.player_id == "p1").unwrap();
    let p2 = qc.players.iter().find(|p| p.player_id == "p2").unwrap();
    assert!((p1.coverage_pct - 100.0).abs() < 1e-6);
    assert!(
        (p2.coverage_pct - 50.0).abs() < 1e-6,
        "p2 coverage ~50%, got {}",
        p2.coverage_pct
    );
    // Dataset coordinate range: p1 x ∈ [0,9]; p2 present only on even frames so
    // its most-negative x is -8 (frame 8), not -9. y spans [-5, 5].
    assert!(
        (qc.min_x + 8.0).abs() < 1e-6 && (qc.max_x - 9.0).abs() < 1e-6,
        "x range [{}, {}]",
        qc.min_x,
        qc.max_x
    );
    assert!((qc.min_y + 5.0).abs() < 1e-6 && (qc.max_y - 5.0).abs() < 1e-6);
}

#[test]
fn physical_metrics_exclude_ai_tracking_rows() {
    // Physical metrics treat CSV import as ground truth; AI-tracker rows
    // (source='ai-raw') must not surface as extra players.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    let mut csv_frames = Vec::new();
    for i in 0..5 {
        csv_frames.push(frame(
            i,
            i as f64 * 0.1,
            (i as f64, 0.0),
            (-(i as f64), 0.0),
        ));
    }
    stage_csv_import(&db, "mm_proj", &csv_frames);

    let ai_frames_src: Vec<TrackedFrame> = (0..3)
        .map(|f| TrackedFrame {
            frame_idx: f,
            ts_ms: f * 40,
            detections: (1..=4)
                .map(|tid| TrackedDetection {
                    track_id: Some(tid),
                    cls: "player".into(),
                    bbox: [10.0, 20.0, 30.0, 60.0],
                    conf: 0.9,
                    team: Some(0),
                })
                .collect(),
        })
        .collect();
    let ai_frames: Vec<AiTrackedFrame> = ai_frames_src.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("mm_proj", "clip-A", &ai_frames)
        .expect("ai insert");

    let metrics = db
        .compute_physical_metrics("mm_proj", None)
        .expect("metrics");
    assert_eq!(metrics.len(), 2, "only the two CSV players, no AI tracks");
    assert!(
        metrics.iter().all(|m| !m.player_id.contains("ai-track")),
        "no ai-track player ids: {:?}",
        metrics.iter().map(|m| &m.player_id).collect::<Vec<_>>()
    );

    // Team distance timeline is likewise CSV-only (2 real teams, no AI team).
    let timeline = db
        .compute_team_distance_timeline("mm_proj")
        .expect("timeline");
    assert!(
        timeline
            .iter()
            .all(|t| t.team_id == "home" || t.team_id == "away"),
        "timeline teams should be the CSV teams only: {:?}",
        timeline.iter().map(|t| &t.team_id).collect::<Vec<_>>()
    );
}

#[test]
fn tracking_qc_excludes_ai_tracking_rows() {
    // tracking_frames holds both CSV-imported rows (source='csv') and AI-tracker
    // output (source='ai-raw', synthetic `{video}::ai-track-N` ids, 0,0 coords).
    // The Import Data Quality report must count only the CSV players.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");

    // 5 CSV frames, two real players.
    let mut csv_frames = Vec::new();
    for i in 0..5 {
        csv_frames.push(frame(
            i,
            i as f64 * 0.1,
            (i as f64, 5.0),
            (-(i as f64), -5.0),
        ));
    }
    stage_csv_import(&db, "mix_proj", &csv_frames);

    // AI-tracker rows for the same project: 3 synthetic tracks over 2 frames.
    let ai_frames_src: Vec<TrackedFrame> = (0..2)
        .map(|f| TrackedFrame {
            frame_idx: f,
            ts_ms: f * 40,
            detections: (1..=3)
                .map(|tid| TrackedDetection {
                    track_id: Some(tid),
                    cls: "player".into(),
                    bbox: [10.0, 20.0, 30.0, 60.0],
                    conf: 0.9,
                    team: Some(0),
                })
                .collect(),
        })
        .collect();
    let ai_frames: Vec<AiTrackedFrame> = ai_frames_src.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("mix_proj", "clip-A", &ai_frames)
        .expect("ai insert");

    let qc = db.compute_tracking_qc("mix_proj").expect("qc");

    // Only the two CSV players — the three ai-track-* rows are excluded.
    assert_eq!(qc.num_players, 2, "AI tracks must not appear in QC");
    assert!(
        qc.players.iter().all(|p| !p.player_id.contains("ai-track")),
        "no ai-track player ids: {:?}",
        qc.players.iter().map(|p| &p.player_id).collect::<Vec<_>>()
    );
    // CSV coordinate range is intact (not collapsed toward the 0,0 AI rows).
    assert!((qc.max_x - 4.0).abs() < 1e-6 && (qc.max_y - 5.0).abs() < 1e-6);
}

#[test]
fn empty_tracking_data_round_trips() {
    // Regression: earlier versions panicked on empty inserts during
    // sync-skip transitions.  Insert nothing, query metrics, expect empty.
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");
    stage_csv_import(&db, "empty_proj", &[]);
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
    stage_csv_import(&db, "range_proj", &frames);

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
