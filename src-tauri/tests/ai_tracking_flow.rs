//! AI tracking persistence flow — the data-layer side of the
//! consume_job_events loop.
//!
//! Exercises the actual state transitions a real tracking job drives:
//!
//!   1. insert_ai_frames → rows land with source='ai-raw'
//!   2. apply_smoothed_tracks → those rows get UPDATEd to source='ai'
//!      with smoother bbox values (F36 two-state design).
//!   3. ai_tracking_checkpoint round-trips through update_ai_tracking_checkpoint.
//!   4. replace_ai_tracking_with_first_batch removes that clip's ai-* rows
//!      but preserves csv.
//!   5. The bug we already fixed in production: clearing-then-failing
//!      shouldn't leave the DB worse than before.
//!
//! Out of scope: the Tauri-managed AppHandle / broadcast channel side.
//! Those need a Tauri test harness (`tauri::test::mock_app`) and are
//! covered indirectly by the Frontend's useVfxPersistence integration
//! test plus the real-world bug-report trail.

use databallpro_lib::db::{AiTrackedFrame, AiTrackingCheckpoint, DuckDb};
use databallpro_lib::sidecar::protocol::{
    SmoothedTrack, SmoothedTrackPoint, TrackedDetection, TrackedFrame,
};

fn detection(track_id: Option<u32>, cls: &str, bbox: [f64; 4]) -> TrackedDetection {
    TrackedDetection {
        track_id,
        cls: cls.into(),
        bbox,
        conf: 0.9,
        team: track_id.map(|_| 0),
    }
}

fn frame(frame_idx: u64, ts_ms: u64, dets: Vec<TrackedDetection>) -> TrackedFrame {
    TrackedFrame {
        frame_idx,
        ts_ms,
        detections: dets,
    }
}

/// Read-side queries only these tests need; production reads go through the
/// windowed APIs.
trait TestQueries {
    fn count_ai_tracking_rows(
        &self,
        project_id: &str,
        video_id: &str,
        source: &str,
    ) -> Result<i64, String>;
    fn get_ai_detection_frames_for_video(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> Result<Vec<TrackedFrame>, String>;
}

impl TestQueries for DuckDb {
    fn count_ai_tracking_rows(
        &self,
        project_id: &str,
        video_id: &str,
        source: &str,
    ) -> Result<i64, String> {
        self.with_conn(|conn| {
            Ok(conn
                .query_row(
                    "SELECT COUNT(*) FROM tracking_frames \
                     WHERE project_id = ? AND video_id = ? AND source = ?",
                    duckdb::params![project_id, video_id, source],
                    |row| row.get::<_, i64>(0),
                )
                .expect("count AI tracking rows"))
        })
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

fn setup() -> DuckDb {
    let db = DuckDb::new();
    db.connect(":memory:").expect("connect");
    db.init_schema().expect("init_schema");
    db
}

#[test]
fn insert_ai_frames_lands_rows_as_ai_raw() {
    // Single frame, two tracked detections — both should persist as
    // 'ai-raw' awaiting the post-job smoother UPDATE.
    let db = setup();
    let frames = [frame(
        0,
        0,
        vec![
            detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0]),
            detection(Some(2), "player", [100.0, 200.0, 30.0, 60.0]),
        ],
    )];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let raw = db
        .count_ai_tracking_rows("proj", "clip-A", "ai-raw")
        .expect("count raw");
    let smoothed = db
        .count_ai_tracking_rows("proj", "clip-A", "ai")
        .expect("count smoothed");
    assert_eq!(raw, 2, "two tracked detections → two ai-raw rows");
    assert_eq!(smoothed, 0, "no smoother UPDATE yet → no ai rows");
}

#[test]
fn first_batch_replacement_rolls_back_the_clear_when_insert_fails() {
    let db = setup();
    let previous = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
    )];
    let previous_rows: Vec<AiTrackedFrame> = previous.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &previous_rows)
        .expect("seed previous generation");

    let invalid = [frame(
        0,
        0,
        vec![
            detection(Some(2), "player", [20.0, 20.0, 30.0, 60.0]),
            detection(Some(2), "player", [21.0, 20.0, 30.0, 60.0]),
        ],
    )];
    let invalid_rows: Vec<AiTrackedFrame> = invalid.iter().map(AiTrackedFrame::from).collect();
    assert!(db
        .replace_ai_tracking_with_first_batch("proj", "clip-A", &invalid_rows)
        .is_err());

    let loaded = db
        .get_ai_detection_frames_for_video("proj", "clip-A")
        .expect("load rows after rollback");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].detections[0].track_id, Some(1));
}

#[test]
fn untracked_detections_are_dropped_on_insert() {
    // Regression: untracked detections used to collide on the
    // (project_id, frame_id, player_id) PK because ai-track-None ⇒
    // every dropped detection shared the same synthesized id.
    let db = setup();
    let frames = [frame(
        0,
        0,
        vec![
            detection(None, "ball", [50.0, 50.0, 8.0, 8.0]), // untracked
            detection(Some(7), "player", [10.0, 20.0, 30.0, 60.0]),
        ],
    )];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let raw = db
        .count_ai_tracking_rows("proj", "clip-A", "ai-raw")
        .expect("count raw");
    assert_eq!(raw, 1, "untracked detection dropped, only player kept");
}

#[test]
fn ai_detection_window_returns_only_requested_timestamps() {
    let db = setup();
    let frames = [
        frame(
            0,
            0,
            vec![detection(Some(7), "player", [0.0, 0.0, 10.0, 20.0])],
        ),
        frame(
            1,
            1_000,
            vec![detection(Some(7), "player", [1.0, 0.0, 10.0, 20.0])],
        ),
        frame(
            2,
            2_000,
            vec![detection(Some(7), "player", [2.0, 0.0, 10.0, 20.0])],
        ),
    ];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let window = db
        .get_ai_detection_frame_window("proj", "clip-A", 500, 1_500)
        .expect("window");

    assert_eq!(window.len(), 1);
    assert_eq!(window[0].frame_idx, 1);
    assert_eq!(window[0].ts_ms, 1_000);
    assert!(db
        .get_ai_detection_frame_window("proj", "clip-A", 2_000, 1_000)
        .is_err());
}

#[test]
fn apply_smoothed_tracks_promotes_ai_raw_to_ai() {
    // Round-trip: insert ai-raw, then UPDATE via apply_smoothed_tracks,
    // then assert source='ai' takes over.  This is the central F36
    // two-state design we'd lose if a future smoother refactor broke
    // the UPDATE matching.
    let db = setup();
    let frames = [
        frame(
            0,
            0,
            vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
        ),
        frame(
            1,
            40,
            vec![detection(Some(1), "player", [11.0, 21.0, 30.0, 60.0])],
        ),
    ];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let smoothed = vec![SmoothedTrack {
        track_id: 1,
        points: vec![
            SmoothedTrackPoint {
                frame_idx: 0,
                ts_ms: 0,
                cls: "player".into(),
                bbox: [10.5, 20.5, 30.0, 60.0],
                conf: 0.9,
                team: Some(0),
            },
            SmoothedTrackPoint {
                frame_idx: 1,
                ts_ms: 40,
                cls: "player".into(),
                bbox: [10.7, 20.7, 30.0, 60.0],
                conf: 0.9,
                team: Some(0),
            },
        ],
    }];
    let (_, _, updated, bridged) = db
        .apply_smoothed_tracks("proj", "clip-A", &[], &smoothed)
        .expect("smooth");
    assert_eq!(updated, 2, "both raw rows UPDATEd to ai");
    assert_eq!(bridged, 0, "no gaps to bridge in a contiguous track");

    let raw_after = db
        .count_ai_tracking_rows("proj", "clip-A", "ai-raw")
        .expect("count raw");
    let ai_after = db
        .count_ai_tracking_rows("proj", "clip-A", "ai")
        .expect("count ai");
    assert_eq!(raw_after, 0, "ai-raw drained after smoother");
    assert_eq!(ai_after, 2, "ai rows populated");
}

#[test]
fn smoother_bridges_frames_the_track_was_missing_from() {
    // The regression this exists for: the tracker abstains (or the player is
    // occluded) for a couple of frames, so no `ai-raw` row is ever written for
    // them. The smoother interpolates those frames back, but an UPDATE-only
    // pass matched nothing and dropped them — leaving a hole in the persisted
    // track. The telestration overlay looks a bound track up per frame, so a
    // hole makes the effect blink out exactly when two players converge.
    let db = setup();
    let frames = [
        frame(
            0,
            0,
            vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
        ),
        // frames 1 and 2: the track abstained — nothing persisted at all.
        frame(
            3,
            120,
            vec![detection(Some(1), "player", [16.0, 26.0, 30.0, 60.0])],
        ),
    ];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    // What `smoother::interpolate_tracks` hands back: the two real frames plus
    // the bridge across the gap.
    let points: Vec<SmoothedTrackPoint> = (0..4)
        .map(|k| SmoothedTrackPoint {
            frame_idx: k,
            ts_ms: k * 40,
            cls: "player".into(),
            bbox: [10.0 + 2.0 * k as f64, 20.0 + 2.0 * k as f64, 30.0, 60.0],
            conf: 0.9,
            team: Some(0),
        })
        .collect();
    let smoothed = vec![SmoothedTrack {
        track_id: 1,
        points,
    }];

    let (_, _, updated, bridged) = db
        .apply_smoothed_tracks("proj", "clip-A", &[], &smoothed)
        .expect("smooth");
    assert_eq!(updated, 2, "the two rows that existed are UPDATEd");
    assert_eq!(bridged, 2, "the two gap frames are INSERTed, not dropped");

    // The overlay's view: every frame of the track is now present.
    let window = db
        .get_ai_detection_frame_window("proj", "clip-A", 0, 200)
        .expect("window");
    assert_eq!(window.len(), 4, "track has a hole the overlay would see");
    for (k, f) in window.iter().enumerate() {
        assert_eq!(f.frame_idx, k as u64);
        assert_eq!(
            f.detections.len(),
            1,
            "frame {k} lost its detection in persistence"
        );
        assert_eq!(f.detections[0].track_id, Some(1));
    }
}

#[test]
fn re_smoothing_rewrites_an_already_smoothed_row() {
    // A Re-smooth runs over rows an earlier pass already promoted to 'ai'. It
    // has to actually rewrite them: when the UPDATE was restricted to 'ai-raw'
    // it matched nothing, the bridge INSERT then hit `ON CONFLICT DO NOTHING`,
    // and the whole pass reported success while changing nothing at all.
    // Repeating it must still leave exactly one row — rewritten, not
    // duplicated, and never a primary-key error.
    let db = setup();
    let frames = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
    )];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let smoothed = vec![SmoothedTrack {
        track_id: 1,
        points: vec![SmoothedTrackPoint {
            frame_idx: 0,
            ts_ms: 0,
            cls: "player".into(),
            bbox: [10.5, 20.5, 30.0, 60.0],
            conf: 0.9,
            team: Some(0),
        }],
    }];
    let first = db
        .apply_smoothed_tracks("proj", "clip-A", &[], &smoothed)
        .expect("smooth");
    assert_eq!(first, (0, 0, 1, 0));

    // A second pass carrying *different* values — the only way to tell a
    // rewrite from a silent skip, since both leave one 'ai' row behind.
    let mut retuned = smoothed.clone();
    retuned[0].points[0].bbox = [99.0, 88.0, 30.0, 60.0];
    let second = db
        .apply_smoothed_tracks("proj", "clip-A", &[], &retuned)
        .expect("re-smooth");
    assert_eq!(
        second,
        (0, 0, 1, 0),
        "a re-smooth must rewrite the row, not silently skip it"
    );
    assert_eq!(
        db.count_ai_tracking_rows("proj", "clip-A", "ai")
            .expect("count ai"),
        1,
        "rewritten in place, not duplicated"
    );
    let window = db
        .get_ai_detection_frame_window("proj", "clip-A", 0, 100)
        .expect("window");
    assert_eq!(
        window[0].detections[0].bbox,
        [99.0, 88.0, 30.0, 60.0],
        "the second pass's values are the ones that stuck"
    );
}

#[test]
fn track_merges_rewrite_persisted_rows_onto_one_identity() {
    // What the user sees when this works: an effect bound before an occlusion
    // still resolves after it, because the two fragments now share an id.
    let db = setup();
    let frames = [
        frame(
            0,
            0,
            vec![detection(Some(7), "player", [10.0, 20.0, 30.0, 60.0])],
        ),
        frame(
            1,
            40,
            vec![detection(Some(7), "player", [11.0, 21.0, 30.0, 60.0])],
        ),
        // The player reappears under a fresh identity after the occlusion.
        frame(
            5,
            200,
            vec![detection(Some(9), "player", [16.0, 26.0, 30.0, 60.0])],
        ),
    ];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let (rows, _, _, _) = db
        .apply_smoothed_tracks("proj", "clip-A", &[(9, 7)], &[])
        .expect("remap");
    assert_eq!(rows, 1, "the later fragment's row was re-keyed");

    let window = db
        .get_ai_detection_frame_window("proj", "clip-A", 0, 500)
        .expect("window");
    let ids: Vec<Option<u32>> = window
        .iter()
        .flat_map(|f| f.detections.iter().map(|d| d.track_id))
        .collect();
    assert_eq!(
        ids,
        vec![Some(7), Some(7), Some(7)],
        "one identity throughout"
    );
}

#[test]
fn a_short_overlap_drops_the_duplicate_row_instead_of_failing() {
    // `tracklet::can_merge` admits a brief overlap between coincident
    // fragments, because that is what a spare box from the NMS-free detector
    // looks like: two rows on one frame, a pixel apart, describing one player.
    // Exactly one can survive `(project, frame, player)`, so the merge drops
    // the old identity's row and keeps the survivor's.
    let db = setup();
    let frames = [
        frame(
            3,
            120,
            vec![
                detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0]),
                detection(Some(2), "player", [10.4, 20.3, 30.0, 60.0]),
            ],
        ),
        frame(
            4,
            160,
            vec![detection(Some(2), "player", [11.0, 21.0, 30.0, 60.0])],
        ),
    ];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    let (re_keyed, dropped, _, _) = db
        .apply_smoothed_tracks("proj", "clip-A", &[(2, 1)], &[])
        .expect("a one-frame overlap is within the duplicate-detection tolerance");
    assert_eq!(dropped, 1, "the duplicate row on frame 3 was not removed");
    assert_eq!(re_keyed, 1, "frame 4 adopted the surviving identity");

    let window = db
        .get_ai_detection_frame_window("proj", "clip-A", 0, 500)
        .expect("window");
    let ids: Vec<Option<u32>> = window
        .iter()
        .flat_map(|f| f.detections.iter().map(|d| d.track_id))
        .collect();
    assert_eq!(
        ids,
        vec![Some(1), Some(1)],
        "one identity, one row per frame"
    );
}

#[test]
fn a_colliding_merge_is_refused_rather_than_corrupting_the_key() {
    // Beyond the duplicate-detection tolerance an overlap is two *different*
    // players, and welding them is the worst thing this path can do. It stays a
    // named error rather than a primary-key violation with no context — the
    // safety net for `tracklet::can_merge`, which lives a module away.
    let db = setup();
    let frames: Vec<TrackedFrame> = (0..5)
        .map(|i| {
            frame(
                i,
                i * 40,
                vec![
                    detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0]),
                    detection(Some(2), "player", [80.0, 20.0, 30.0, 60.0]),
                ],
            )
        })
        .collect();
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    // The smoothed batch rides along, so this also pins the transaction
    // boundary: a refused merge must take the smoothing down with it. Applying
    // the smoothed points alone would insert this player's span a second time
    // under the surviving id, since those points already carry it.
    let smoothed = vec![SmoothedTrack {
        track_id: 1,
        points: vec![SmoothedTrackPoint {
            frame_idx: 3,
            ts_ms: 120,
            cls: "player".into(),
            bbox: [10.5, 20.5, 30.0, 60.0],
            conf: 0.9,
            team: Some(0),
        }],
    }];
    let err = db
        .apply_smoothed_tracks("proj", "clip-A", &[(2, 1)], &smoothed)
        .expect_err("merging two tracks that share five frames must not be allowed");
    let msg = err.to_string();
    assert!(msg.contains("share"), "unhelpful error: {msg}");
    assert_eq!(
        db.count_ai_tracking_rows("proj", "clip-A", "ai")
            .expect("count ai"),
        0,
        "the failed merge rolled back, so no row was promoted to 'ai' either"
    );
    assert_eq!(
        db.count_ai_tracking_rows("proj", "clip-A", "ai-raw")
            .expect("count raw"),
        10,
        "every raw row survives untouched, ready for a Re-smooth"
    );

    assert_eq!(
        db.apply_smoothed_tracks("proj", "clip-A", &[], &[])
            .expect("empty mapping is a no-op"),
        (0, 0, 0, 0)
    );
}

#[test]
fn ai_detection_frames_load_scoped_to_video() {
    let db = setup();
    let frames_a = [frame(
        4,
        160,
        vec![detection(Some(9), "player", [10.0, 20.0, 30.0, 60.0])],
    )];
    let frames_b = [frame(
        4,
        160,
        vec![detection(Some(9), "player", [99.0, 20.0, 30.0, 60.0])],
    )];
    let ai_a: Vec<AiTrackedFrame> = frames_a.iter().map(AiTrackedFrame::from).collect();
    let ai_b: Vec<AiTrackedFrame> = frames_b.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_a)
        .expect("insert A");
    db.insert_ai_frames("proj", "clip-B", &ai_b)
        .expect("insert B");

    let loaded = db
        .get_ai_detection_frames_for_video("proj", "clip-A")
        .expect("load A");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].frame_idx, 4);
    assert_eq!(loaded[0].ts_ms, 160);
    assert_eq!(loaded[0].detections.len(), 1);
    assert_eq!(loaded[0].detections[0].bbox[0], 10.0);
}

#[test]
fn re_tracking_continues_ids_above_the_clips_high_water_mark() {
    // A telestration effect binds to a bare track id. Re-tracking used to mint
    // ids from 1 again, so every id a bound effect held was reassigned to
    // whichever player the new run founded in that position — the effect
    // silently followed a stranger. Continuing above the clip's highest id
    // makes the stale binding *dangle* instead, which is reportable.
    let db = setup();
    assert_eq!(
        db.highest_ai_track_id("proj", "clip-A")
            .expect("no rows yet"),
        0,
        "an untracked clip starts numbering from scratch"
    );

    let frames = [frame(
        0,
        0,
        vec![
            detection(Some(3), "player", [10.0, 20.0, 30.0, 60.0]),
            detection(Some(41), "player", [80.0, 20.0, 30.0, 60.0]),
        ],
    )];
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_frames)
        .expect("insert");

    assert_eq!(
        db.highest_ai_track_id("proj", "clip-A")
            .expect("high water"),
        41
    );
    assert_eq!(
        db.ai_track_ids_for_video("proj", "clip-A")
            .expect("track ids"),
        vec![3, 41],
        "the id set is what tells a stale binding from an occluded player"
    );
    // Scoped per clip, or one busy clip would push every other clip's
    // numbering up for no reason.
    assert_eq!(
        db.highest_ai_track_id("proj", "clip-B")
            .expect("other clip"),
        0
    );
}

#[test]
fn ai_tracking_row_counts_are_scoped_to_video() {
    let db = setup();
    let frames_a = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
    )];
    let frames_b = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [11.0, 22.0, 30.0, 60.0])],
    )];
    let ai_a: Vec<AiTrackedFrame> = frames_a.iter().map(AiTrackedFrame::from).collect();
    let ai_b: Vec<AiTrackedFrame> = frames_b.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_a)
        .expect("insert A");
    db.insert_ai_frames("proj", "clip-B", &ai_b)
        .expect("insert B");

    assert_eq!(
        db.count_ai_tracking_rows("proj", "clip-A", "ai-raw")
            .expect("count A"),
        1
    );
    assert_eq!(
        db.count_ai_tracking_rows("proj", "clip-B", "ai-raw")
            .expect("count B"),
        1
    );
    assert_eq!(
        db.count_ai_tracking_rows("proj", "missing", "ai-raw")
            .expect("count missing"),
        0
    );
}

#[test]
fn replacing_a_clip_scopes_to_that_clip_and_keeps_csv() {
    // Regression for the "switching videos wipes all AI data" bug:
    //   - Two clips' AI rows coexist in the same project
    //   - Clearing clip-A's AI rows must NOT touch clip-B's or any csv rows
    // Without per-video scoping, the consume_job_events first-batch clear
    // wiped the project flat each time the user switched clips.
    let db = setup();
    let frames_a = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [10.0, 20.0, 30.0, 60.0])],
    )];
    let frames_b = [frame(
        0,
        0,
        vec![detection(Some(1), "player", [11.0, 22.0, 30.0, 60.0])],
    )];
    let ai_a: Vec<AiTrackedFrame> = frames_a.iter().map(AiTrackedFrame::from).collect();
    let ai_b: Vec<AiTrackedFrame> = frames_b.iter().map(AiTrackedFrame::from).collect();
    db.insert_ai_frames("proj", "clip-A", &ai_a)
        .expect("insert A");
    // Same project, same frame_id=0, same track_id=1 — without per-video
    // encoded player_id, this would collide on the (project_id, frame_id,
    // player_id) PK and fail.
    db.insert_ai_frames("proj", "clip-B", &ai_b)
        .expect("insert B");

    // Seed a CSV row to make sure clear-for-video doesn't touch CSV imports.
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tracking_frames \
             (project_id, frame_id, timestamp_ms, player_id, x, y, source) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            duckdb::params!["proj", 100_i64, 4000_i64, "csv-p1", 0.0_f64, 0.0_f64, "csv"],
        )
        .unwrap_or_else(|e| panic!("seed csv insert failed: {e}"));
        Ok(())
    })
    .expect("seed");

    assert!(
        db.has_ai_tracking_for_video("proj", "clip-A")
            .expect("has A"),
        "clip-A populated"
    );
    assert!(
        db.has_ai_tracking_for_video("proj", "clip-B")
            .expect("has B"),
        "clip-B populated"
    );

    let removed = db
        .replace_ai_tracking_with_first_batch("proj", "clip-A", &[])
        .expect("clear A");
    assert_eq!(removed, 1, "only clip-A's single ai-raw row removed");

    assert!(
        !db.has_ai_tracking_for_video("proj", "clip-A")
            .expect("has A"),
        "clip-A wiped"
    );
    assert!(
        db.has_ai_tracking_for_video("proj", "clip-B")
            .expect("has B"),
        "clip-B survives clip-A's clear"
    );

    // The clear must be scoped to the clip's AI rows: anything else sharing the
    // table has to survive untouched.
    let mut non_ai_rows: i64 = 0;
    db.with_conn(|conn| {
        non_ai_rows = conn
            .query_row(
                "SELECT COUNT(*) FROM tracking_frames
                  WHERE project_id = 'proj' AND COALESCE(source, '') NOT IN ('ai', 'ai-raw')",
                [],
                |row| row.get(0),
            )
            .unwrap_or_else(|e| panic!("count non-AI rows failed: {e}"));
        Ok(())
    })
    .expect("count non-AI rows");
    assert_eq!(non_ai_rows, 1, "non-AI rows survive an AI clear");
}

#[test]
fn ai_tracking_checkpoint_round_trips() {
    let db = setup();
    assert!(
        db.ai_tracking_checkpoint("proj", "clip-1")
            .expect("read")
            .is_none(),
        "no checkpoint before write"
    );

    db.update_ai_tracking_checkpoint("proj", "clip-1", "job-abc", 75, 3000)
        .expect("update");

    let cp: AiTrackingCheckpoint = db
        .ai_tracking_checkpoint("proj", "clip-1")
        .expect("read")
        .expect("present after update");
    assert_eq!(cp.job_id, "job-abc");
    assert_eq!(cp.last_frame_id, 75);
    assert_eq!(cp.last_timestamp_ms, 3000);
}

#[test]
fn checkpoint_updates_overwrite_in_place() {
    // Same (project_id, video_id) pair → second update REPLACES, doesn't
    // append.  Otherwise the resume info command would surface stale
    // job IDs from previous runs.
    let db = setup();
    db.update_ai_tracking_checkpoint("p", "c", "job-1", 10, 400)
        .expect("first");
    db.update_ai_tracking_checkpoint("p", "c", "job-2", 50, 2000)
        .expect("second");

    let cp = db
        .ai_tracking_checkpoint("p", "c")
        .expect("read")
        .expect("present");
    assert_eq!(cp.job_id, "job-2", "second update wins");
    assert_eq!(cp.last_frame_id, 50);
}
