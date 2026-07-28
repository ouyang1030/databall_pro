//! Tests for `parsers::provider`.
//!
//! Split out of the module file so the 3,700 lines of adapter code are not
//! read through 1,000 lines of fixtures. This is the body of
//! `parsers::provider::tests` — `super` is the parser module.

use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use tempfile::tempdir;

fn fixture_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/provider")
}

fn write_utf16le_fixture(source: &Path, destination: &Path) {
    let xml = fs::read_to_string(source).expect("read UTF-8 fixture template");
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
    fs::write(destination, bytes).expect("write UTF-16LE fixture");
}

fn fixture_summary(
    bundle: &DetectedProviderBundle,
) -> (Value, ParsedProviderEvents, Vec<ProviderFrameSample>) {
    let metadata = parse_provider_metadata(bundle).expect("parse fixture metadata");
    let events = parse_provider_events(bundle).expect("parse fixture events");
    let mut frames = Vec::new();
    let stats = stream_provider_tracking(bundle, |batch| {
        frames.extend_from_slice(batch);
        Ok(())
    })
    .expect("parse fixture tracking");
    let mut canonical_counts = BTreeMap::<String, u64>::new();
    for event in &events.canonical {
        *canonical_counts
            .entry(event.event_type.as_str().to_string())
            .or_default() += 1;
    }
    let periods = frames
        .iter()
        .map(|frame| frame.period_id)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let source_frame_ids = frames
        .iter()
        .map(|frame| frame.provider_frame_id.clone())
        .collect::<Vec<_>>();
    (
        json!({
            "adapter": bundle.kind.as_str(),
            "match_id": bundle.preflight.match_id,
            "frame_rate": bundle.preflight.frame_rate,
            "teams": metadata.teams.len(),
            "roster_players": metadata.players.len(),
            "period_metadata": metadata.periods.len(),
            "roster_entries": metadata.roster.len(),
            "identity_links": metadata.identity_links.len(),
            "coordinate_transforms": metadata.transforms.len(),
            "raw_events": events.raw.len(),
            "canonical_events": canonical_counts,
            "unmapped_types": events.unmapped_types,
            "source_frames": stats.frame_count,
            "player_rows": stats.player_rows,
            "ball_frames": stats.ball_frames,
            "periods": periods,
            "source_frame_ids": source_frame_ids,
        }),
        events,
        frames,
    )
}

#[test]
fn sanitized_f24_tracab_bundle_matches_golden_summary() {
    let fixture = fixture_root().join("f24_tracab");
    let bundle =
        detect_provider_bundle(std::slice::from_ref(&fixture)).expect("detect F24 fixture");
    let (actual, events, frames) = fixture_summary(&bundle);
    let expected: Value =
        serde_json::from_reader(File::open(fixture.join("golden.json")).expect("open F24 golden"))
            .expect("parse F24 golden");

    assert_eq!(actual, expected);
    assert_eq!(frames[0].ball_status.as_deref(), Some("Alive"));
    assert!(frames[1].is_gap_fill);
    assert!(frames[1].players.is_empty());
    assert!(frames[1].ball.is_none());
    assert_eq!(
        frames
            .iter()
            .map(|frame| frame.provider_frame_id.as_str())
            .collect::<Vec<_>>(),
        ["100", "101", "102", "200", "201"]
    );
    let pass = events
        .canonical
        .iter()
        .find(|event| event.event_type == CanonicalEventType::Pass)
        .expect("canonical pass");
    assert!((pass.end_x.expect("pass end x") - 10.6).abs() < 1e-9);
    assert!((pass.end_y.expect("pass end y") - 3.45).abs() < 1e-9);
    let raw_pass = events
        .raw
        .iter()
        .find(|event| event.source_event_id == "pass-1")
        .expect("raw pass");
    assert!(raw_pass.raw_payload.contains("\"qualifier_id\":\"15\""));
    let metadata = parse_provider_metadata(&bundle).expect("parse F7 and TRACAB metadata");
    let f7_starter = metadata
        .roster
        .iter()
        .find(|entry| entry.source_system == "opta_f7" && entry.source_player_id == "opta-h9")
        .expect("F7 starter");
    assert_eq!(f7_starter.is_starting, Some(true));
    assert_eq!(f7_starter.active_from_period_id, Some(1));
    assert_eq!(f7_starter.active_from_ms, Some(0));
    assert_eq!(f7_starter.display_name.as_deref(), Some("Home Nine"));
    assert_eq!(f7_starter.jersey, Some(9));
    assert!(metadata.transforms.iter().any(|transform| {
        transform.transform_id == "f24-events-home"
            && transform.pitch_length_m == 106.0
            && transform.pitch_width_m == 69.0
    }));
    assert_eq!(metadata.identity_links.len(), 2);
    assert!(metadata
        .identity_links
        .iter()
        .all(|link| link.method == "jersey" && link.status == "proposed"));
}

#[test]
fn sanitized_match_tgv_bundle_matches_golden_summary() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary Match fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::copy(
        fixture.join("tracking_tgv_10fps_fixture.txt"),
        directory.path().join("tracking_tgv_10fps_fixture.txt"),
    )
    .expect("copy TGV fixture");
    let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect("detect Match/TGV fixture");
    let (actual, events, frames) = fixture_summary(&bundle);
    let expected: Value = serde_json::from_reader(
        File::open(fixture.join("golden.json")).expect("open Match/TGV golden"),
    )
    .expect("parse Match/TGV golden");

    assert_eq!(actual, expected);
    assert!(frames[2].ball.is_none());
    assert!(frames
        .iter()
        .flat_map(|frame| &frame.players)
        .any(|player| player.player_id == "away-1" && player.is_goalkeeper));
    let metadata = parse_provider_metadata(&bundle).expect("parse Match actor metadata");
    assert_eq!(
        metadata
            .players
            .iter()
            .find(|player| player.player_id == "home-9")
            .and_then(|player| player.jersey),
        Some(9)
    );
    let second_half_home = frames[2]
        .players
        .iter()
        .find(|player| player.player_id == "home-9")
        .expect("second-half home player");
    assert_eq!(second_half_home.jersey, Some(9));
    assert!((second_half_home.x + 0.2).abs() < 1e-9);
    let pass = events
        .canonical
        .iter()
        .find(|event| event.event_type == CanonicalEventType::Pass)
        .expect("canonical pass");
    assert_eq!(pass.receiver_id.as_deref(), Some("home-9"));
    assert!(pass.provenance_json.contains("next_same_team_reception"));
    assert!(events.raw.iter().any(|event| event.original_type == "Foul"));
}

#[test]
fn sanitized_match_tgv_25hz_bundle_matches_golden_summary() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary Match fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::copy(
        fixture.join("tracking_tgv_25fps_fixture.txt"),
        directory.path().join("tracking_tgv_25fps_fixture.txt"),
    )
    .expect("copy 25 Hz TGV fixture");
    let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect("detect 25 Hz Match/TGV fixture");
    let (actual, _, frames) = fixture_summary(&bundle);
    let expected: Value = serde_json::from_reader(
        File::open(fixture.join("golden_25.json")).expect("open 25 Hz Match/TGV golden"),
    )
    .expect("parse 25 Hz Match/TGV golden");

    assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv25);
    assert_eq!(bundle.preflight.frame_rate, 25.0);
    assert_eq!(actual, expected);
    assert_eq!(frames[1].timestamp_ms - frames[0].timestamp_ms, 40);
    assert_eq!(frames[3].period_time_ms - frames[2].period_time_ms, 40);
}

fn match_event_start(period_id: i32, flip_coordinates: bool) -> (Option<f64>, Option<f64>) {
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();
    finalize_match_event(
        HashMap::from([
            ("EventName".to_string(), "Pass".to_string()),
            ("Time".to_string(), "100".to_string()),
            ("IdActor1".to_string(), "home-9".to_string()),
            ("LocationX".to_string(), "1000".to_string()),
            ("LocationY".to_string(), "2000".to_string()),
        ]),
        period_id,
        flip_coordinates,
        &HashMap::from([(
            "home-9".to_string(),
            ("home".to_string(), "Home".to_string()),
        )]),
        &mut raw,
        &mut canonical,
        &mut unmapped,
    );
    (canonical[0].start_x, canonical[0].start_y)
}

#[test]
fn match_second_half_event_coordinates_follow_tracking_orientation() {
    assert_eq!(match_event_start(2, true), (Some(-10.0), Some(-20.0)));
}

#[test]
fn match_first_half_event_coordinates_are_the_mirror_of_the_second_half() {
    assert_eq!(match_event_start(1, false), (Some(10.0), Some(20.0)));
}

#[test]
fn match_event_orientation_follows_the_inferred_flip_not_the_period_number() {
    // A period-2 frame whose tracking shows the home team still attacking
    // towards +x must not be mirrored, and a period-1 frame that shows the
    // opposite must be.
    assert_eq!(match_event_start(2, false), (Some(10.0), Some(20.0)));
    assert_eq!(match_event_start(1, true), (Some(-10.0), Some(-20.0)));
}

#[test]
fn assumed_period_flip_mirrors_every_change_of_ends() {
    assert!(!assumed_period_direction_flip(1));
    assert!(assumed_period_direction_flip(2));
    assert!(!assumed_period_direction_flip(3));
    assert!(assumed_period_direction_flip(4));
}

#[test]
fn period_zero_is_never_mirrored_by_the_change_of_ends_assumption() {
    // Frames outside every declared period land on period 0, which is not a
    // playing period; the "even period" branch must not claim it.
    assert!(!assumed_period_direction_flip(0));
    assert!(!period_direction_flip(&HashMap::new(), 0).0);
}

#[test]
fn an_undecided_period_falls_back_to_the_change_of_ends_assumption() {
    let flips = HashMap::from([(1, true)]);
    // An inferred period keeps its inference and is reported as inferred.
    assert_eq!(period_direction_flip(&flips, 1), (true, true));
    // An undecided period falls back, and says so.
    assert_eq!(period_direction_flip(&flips, 2), (true, false));
    assert_eq!(period_direction_flip(&flips, 3), (false, false));
}

/// One TRACAB tracking line: `frame:objects:ball:`, where each object is
/// `team,target,jersey,x,y,speed` with x/y in centimetres.
fn tracab_line(frame: i64, home_x_cm: &[i64]) -> String {
    let objects = home_x_cm
        .iter()
        .enumerate()
        .map(|(index, x)| format!("1,0,{},{x},0,0", index + 1))
        .collect::<Vec<_>>()
        .join(";");
    format!("{frame}:{objects};:0,0,0;\n")
}

fn tracab_flips(lines: &str, periods: Vec<(i32, i64, i64)>) -> HashMap<i32, bool> {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking.dat");
    std::fs::write(&path, lines).expect("failed to write fixture");
    let metadata = TracabMetadata {
        periods,
        ..TracabMetadata::default()
    };
    tracab_period_direction_flips(&path, &metadata).expect("infer flips")
}

#[test]
fn tracab_direction_flips_are_inferred_from_the_home_teams_own_half() {
    let flips = tracab_flips(
        &format!(
            "{}{}",
            tracab_line(1, &[-3_000, -2_000]),
            tracab_line(1_000, &[3_000, 2_000])
        ),
        vec![(1, 1, 999), (2, 1_000, 2_000)],
    );
    assert_eq!(flips.get(&1).copied(), Some(false));
    assert_eq!(flips.get(&2).copied(), Some(true));
}

#[test]
fn tracab_direction_inference_stays_undecided_near_the_centre_line() {
    // Two metres from the centre line is noise, not a kick-off shape. This
    // used to decide the whole period from the sign alone, and the caller
    // then took `false` as if it had been inferred.
    let flips = tracab_flips(&tracab_line(1, &[100, 300]), vec![(1, 1, 999)]);
    assert!(flips.is_empty());
}

#[test]
fn tracab_direction_inference_keeps_looking_past_an_undecided_frame() {
    // The first frame of a period is not always a kick-off shape; the
    // inference must fall through to a later frame that is one instead of
    // locking in whatever the first frame happened to show.
    let flips = tracab_flips(
        &format!(
            "{}{}",
            tracab_line(1, &[100, -200]),
            tracab_line(2, &[3_000, 2_000])
        ),
        vec![(1, 1, 999)],
    );
    assert_eq!(flips.get(&1).copied(), Some(true));
}

#[test]
fn tracab_transforms_record_which_rule_decided_each_period() {
    let transforms = f24_tracab_transforms(
        105.0,
        68.0,
        &[(1, 1, 999), (2, 1_000, 2_000)],
        &HashMap::from([(1, false)]),
    );
    let tracking = |period: i32| {
        transforms
            .iter()
            .find(|transform| transform.transform_id == format!("tracab-tracking-period-{period}"))
            .expect("tracking transform")
    };
    assert!(tracking(1)
        .provenance_json
        .contains("home_mean_x_at_period_start"));
    // Period 2 was never settled by the frames, so it falls back to the
    // change-of-ends assumption — and the transform says so rather than
    // claiming an inference that never happened.
    assert!(tracking(2)
        .provenance_json
        .contains("even_period_change_of_ends_assumption"));
    assert!(tracking(2).source_to_canonical_json.contains("-0.01"));
}

#[test]
fn tgv_direction_flips_are_inferred_from_the_home_teams_own_half() {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking_tgv_10fps.txt");
    // Period 1: home (actor codes 0/3) stands at x≈20 m, i.e. left of the
    // centre line on a 105 m pitch, so it attacks +x and needs no flip.
    // Period 2: the same team stands at x≈85 m and must be mirrored.
    std::fs::write(
        &path,
        "1700000000000;0,1:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n\
         1700000000100;100,1:0,home-9,9,21,34;3,home-1,1,11,34;:52.5,34,0;\n\
         1700000060100;0,2:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n",
    )
    .expect("failed to write fixture");

    let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
    assert_eq!(flips.get(&1).copied(), Some(false));
    assert_eq!(flips.get(&2).copied(), Some(true));
}

/// A declared period count lets the scan stop at the last kick-off instead
/// of reading the rest of the match. The trailing line would decide period
/// 3, so seeing period 3 absent proves the loop really stopped.
#[test]
fn a_declared_period_count_stops_the_tgv_scan_at_the_last_kickoff() {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking_tgv_10fps.txt");
    std::fs::write(
        &path,
        "1700000000000;0,1:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n\
         1700000060100;0,2:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n\
         1700000120100;0,3:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n",
    )
    .expect("failed to write fixture");

    let stopped = tgv_period_direction_flips(&path, 105.0, Some(2)).expect("infer flips");
    assert_eq!(stopped.len(), 2, "the scan must stop once both are decided");
    assert_eq!(stopped.get(&3).copied(), None);

    let full = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
    assert_eq!(full.get(&3).copied(), Some(false));
}

#[test]
fn tgv_direction_flips_detect_a_first_half_attacking_towards_minus_x() {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking_tgv_10fps.txt");
    std::fs::write(
        &path,
        "1700000000000;0,1:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n\
         1700000060100;0,2:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n",
    )
    .expect("failed to write fixture");

    let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
    // The hard-coded "period 2 is mirrored" rule would have produced the
    // exact opposite and mirrored the whole match.
    assert_eq!(flips.get(&1).copied(), Some(true));
    assert_eq!(flips.get(&2).copied(), Some(false));
}

#[test]
fn tgv_periods_leave_canonical_frame_ids_to_the_stream() {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking_tgv_10fps.txt");
    // The third line is the fourth *frame*: one frame was dropped, so the
    // stream inserts a gap fill and every later canonical id shifts by one.
    std::fs::write(
        &path,
        "1700000000000;0,1:0,home-9,9,20,34;:52.5,34,0;\n\
         1700000000200;200,1:0,home-9,9,21,34;:52.5,34,0;\n\
         1700000060200;0,2:0,home-9,9,85,34;:52.5,34,0;\n",
    )
    .expect("failed to write fixture");

    let periods = parse_tgv_periods(&path).expect("parse periods");
    assert_eq!(periods.len(), 2);
    for period in &periods {
        assert_eq!(period.start_frame_id, None);
        assert_eq!(period.end_frame_id, None);
    }
    // The source clock is still fully described.
    assert_eq!(periods[0].start_period_time_ms, 0);
    assert_eq!(periods[0].end_period_time_ms, Some(200));
    assert_eq!(
        periods[1].start_absolute_timestamp_ms,
        Some(1_700_000_060_200)
    );
}

#[test]
fn tgv_direction_inference_stays_undecided_near_the_centre_line() {
    let directory = tempdir().expect("failed to create temp dir");
    let path = directory.path().join("tracking_tgv_10fps.txt");
    // Home players standing on the centre line say nothing about direction.
    std::fs::write(
        &path,
        "1700000000000;0,1:0,home-9,9,52.5,34;3,home-1,1,53.0,34;:52.5,34,0;\n",
    )
    .expect("failed to write fixture");

    let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
    assert!(flips.is_empty());
}

#[test]
fn f24_period_start_minutes_cover_extra_time_and_penalties() {
    assert_eq!(f24_period_start_minutes(1), 0.0);
    assert_eq!(f24_period_start_minutes(2), 45.0);
    assert_eq!(f24_period_start_minutes(3), 90.0);
    assert_eq!(f24_period_start_minutes(4), 105.0);
    assert_eq!(f24_period_start_minutes(5), 120.0);
}

#[test]
fn f24_extra_time_events_use_a_period_relative_clock() {
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();
    finalize_f24_event(
        HashMap::from([
            ("id".to_string(), "9001".to_string()),
            ("type_id".to_string(), "1".to_string()),
            ("period_id".to_string(), "3".to_string()),
            ("min".to_string(), "92".to_string()),
            ("sec".to_string(), "30".to_string()),
            ("team_id".to_string(), "home".to_string()),
            ("x".to_string(), "50.0".to_string()),
            ("y".to_string(), "50.0".to_string()),
        ]),
        Vec::new(),
        "away",
        PitchDimensions {
            length_m: 105.0,
            width_m: 68.0,
        },
        &mut raw,
        &mut canonical,
        &mut unmapped,
    )
    .expect("finalize extra-time event");

    // 92:30 in the first extra-time half is 2:30 into period 3, not 92:30.
    assert_eq!(canonical[0].period_time_ms, 150_000);
    assert_eq!(raw[0].period_time_ms, 150_000);
}

#[test]
fn confirmed_fixture_identity_matches_merge_event_and_tracking_id_spaces() {
    let fixture = fixture_root().join("f24_tracab");
    let bundle = detect_provider_bundle(&[fixture]).expect("detect F24 fixture");
    let mut metadata = parse_provider_metadata(&bundle).expect("parse fixture metadata");
    let candidates = provider_identity_candidates(&metadata);
    assert_eq!(candidates.len(), 2);
    assert!(apply_provider_identity_resolutions(&mut metadata, &[]).is_err());

    apply_provider_identity_resolutions(
        &mut metadata,
        &candidates
            .iter()
            .map(|candidate| ProviderIdentityResolution {
                left_player_id: candidate.left_player_id.clone(),
                right_player_id: Some(candidate.right_player_id.clone()),
            })
            .collect::<Vec<_>>(),
    )
    .expect("confirm fixture identity candidates");
    assert!(metadata
        .identity_links
        .iter()
        .all(|link| link.user_confirmed && link.status == "confirmed"));

    let mut events = parse_provider_events(&bundle).expect("parse fixture events");
    merge_provider_game_identities(&metadata, &mut events);
    let pass = events
        .canonical
        .iter()
        .find(|event| event.event_type == CanonicalEventType::Pass)
        .expect("canonical pass");
    assert_eq!(pass.player_id.as_deref(), Some("tracking-h9"));
    assert_eq!(pass.team_id.as_deref(), Some("tracking-home"));
}

#[test]
fn sanitized_fixture_rejects_a_malformed_tgv_epoch() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary malformed fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::write(
        directory.path().join("tracking_tgv_10fps_fixture.txt"),
        "not-an-epoch;0,1:0,home-9,9,52.5,34::\n",
    )
    .expect("write malformed TGV fixture");
    let error = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect_err("reject malformed Match/TGV fixture during cadence probing");
    assert!(error.to_string().contains("Invalid TGV epoch"));
}

#[test]
fn sanitized_fixture_rejects_a_filename_cadence_mismatch() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary cadence-mismatch fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::copy(
        fixture.join("tracking_tgv_10fps_fixture.txt"),
        directory.path().join("tracking_tgv_25fps_fixture.txt"),
    )
    .expect("copy mismatched TGV fixture");

    let error = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect_err("reject filename/content cadence mismatch");
    assert!(error.to_string().contains("filename cadence"));
    assert!(error.to_string().contains("measured clocks"));
}

#[test]
fn sanitized_fixture_rejects_a_tgv_filename_match_id_mismatch() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary match-ID fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::copy(
        fixture.join("tracking_tgv_25fps_fixture.txt"),
        directory
            .path()
            .join("SOCCER_RAW_GAME_OPT_TGV_25FPS$999999.TXT"),
    )
    .expect("copy mismatched match-ID fixture");

    let error = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect_err("reject XML/TGV match-ID mismatch");
    assert!(error.to_string().contains("does not match TGV filename ID"));
}

#[test]
fn sanitized_fixture_rejects_an_invalid_tgv_period_reset() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary invalid-reset fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::write(
        directory.path().join("tracking_tgv_10fps_fixture.txt"),
        "1700000000000;0,1:0,home-9,9,52.5,34::\n\
         1700000000100;100,1:0,home-9,9,52.6,34::\n\
         1700000060100;500,2:0,home-9,9,52.7,34::\n",
    )
    .expect("write invalid-reset TGV fixture");
    let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect("detect invalid-reset Match/TGV fixture");

    let error =
        stream_provider_tracking(&bundle, |_| Ok(())).expect_err("reject invalid period reset");
    assert!(error.to_string().contains("Invalid TGV period transition"));
}

/// Tracking feeds drop frames. The stream must keep the timeline continuous
/// instead of rejecting the match, and must still reject a step that is not
/// a multiple of the cadence.
#[test]
fn sanitized_fixture_gap_fills_dropped_tgv_frames() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary dropped-frame fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::write(
        directory.path().join("tracking_tgv_10fps_fixture.txt"),
        "1700000000000;0,1:0,home-9,9,52.5,34::\n\
         1700000000100;100,1:0,home-9,9,52.6,34::\n\
         1700000000400;400,1:0,home-9,9,52.9,34::\n\
         1700000060400;0,2:0,home-9,9,52.7,34::\n",
    )
    .expect("write dropped-frame TGV fixture");
    let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect("detect dropped-frame Match/TGV fixture");

    let mut frames = Vec::new();
    let stats = stream_provider_tracking(&bundle, |batch| {
        frames.extend_from_slice(batch);
        Ok(())
    })
    .expect("stream a TGV file with dropped frames");

    assert_eq!(stats.gap_filled_frames, 2);
    assert_eq!(stats.frame_count, 6);
    let filled = frames
        .iter()
        .filter(|frame| frame.is_gap_fill)
        .collect::<Vec<_>>();
    assert_eq!(
        filled
            .iter()
            .map(|frame| frame.period_time_ms)
            .collect::<Vec<_>>(),
        vec![200, 300]
    );
    assert!(filled.iter().all(|frame| frame.players.is_empty()));
    assert!(filled.iter().all(|frame| frame.ball.is_none()));
    assert!(frames
        .windows(2)
        .all(|pair| pair[1].frame_id == pair[0].frame_id + 1));
}

#[test]
fn sanitized_fixture_rejects_a_tgv_step_off_the_cadence_grid() {
    let fixture = fixture_root().join("match_tgv");
    let directory = tempdir().expect("temporary off-grid fixture directory");
    write_utf16le_fixture(
        &fixture.join("Match_fixture.xml.template"),
        &directory.path().join("Match_fixture.xml"),
    );
    fs::write(
        directory.path().join("tracking_tgv_10fps_fixture.txt"),
        "1700000000000;0,1:0,home-9,9,52.5,34::\n\
         1700000000100;100,1:0,home-9,9,52.6,34::\n\
         1700000000250;250,1:0,home-9,9,52.9,34::\n\
         1700000060250;0,2:0,home-9,9,52.7,34::\n",
    )
    .expect("write off-grid TGV fixture");

    let error = detect_provider_bundle(&[directory.path().to_path_buf()])
        .expect_err("reject a step that is not a multiple of the cadence");
    assert!(error.to_string().contains("not a multiple"));
}

#[test]
fn canonical_profiles_keep_the_requested_names() {
    assert_eq!(crate::models::DATABALLPRO_PROFILE, "databallpro");
    assert_eq!(crate::models::DATABALLPY_PROFILE, "databallpy-0.7.3");
}

#[test]
fn extended_types_do_not_change_databallpy_membership() {
    assert!(CanonicalEventType::Pass.is_databallpy());
    assert!(!CanonicalEventType::Carry.is_databallpy());
    assert!(!CanonicalEventType::Reception.is_databallpy());
}

#[test]
fn detects_utf16le_match_xml_without_a_bom() {
    let directory = tempdir().unwrap();
    let match_path = directory.path().join("Match.xml");
    let tracking_path = directory.path().join("tracking_tgv_10fps.txt");
    let xml = r#"<?xml version="1.0"?><Match IdMatch="42" DateAndTime="2026-01-01"><Team IdTeam="1" Type="HomeTeam" Name="Home"/><Team IdTeam="2" Type="AwayTeam" Name="Away"/><Events/></Match>"#;
    let bytes = xml
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    fs::write(&match_path, bytes).unwrap();
    fs::write(
        &tracking_path,
        "0;0,1,0:0,1,9,0,0:0,0,0;\n100;100,1,0:0,1,9,0,0:0,0,0;\n",
    )
    .unwrap();

    let bundle = detect_provider_bundle(&[directory.path().to_path_buf()]).unwrap();
    assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
    assert_eq!(bundle.preflight.match_id.as_deref(), Some("42"));
}

#[test]
fn maps_f24_own_goal_and_pass_end_qualifiers() {
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();
    finalize_f24_event(
        HashMap::from([
            ("id".to_string(), "goal".to_string()),
            ("type_id".to_string(), "16".to_string()),
            ("period_id".to_string(), "1".to_string()),
            ("min".to_string(), "1".to_string()),
            ("sec".to_string(), "2".to_string()),
            ("team_id".to_string(), "home".to_string()),
            ("x".to_string(), "50".to_string()),
            ("y".to_string(), "50".to_string()),
        ]),
        vec![HashMap::from([
            ("qualifier_id".to_string(), "280".to_string()),
            ("value".to_string(), "OWN_GOAL".to_string()),
        ])],
        "away",
        PitchDimensions {
            length_m: 105.0,
            width_m: 68.0,
        },
        &mut raw,
        &mut canonical,
        &mut unmapped,
    )
    .unwrap();
    assert_eq!(canonical[0].event_type, CanonicalEventType::OwnGoal);

    finalize_f24_event(
        HashMap::from([
            ("id".to_string(), "pass".to_string()),
            ("type_id".to_string(), "1".to_string()),
            ("period_id".to_string(), "1".to_string()),
            ("team_id".to_string(), "home".to_string()),
            ("x".to_string(), "10".to_string()),
            ("y".to_string(), "20".to_string()),
        ]),
        vec![
            HashMap::from([
                ("qualifier_id".to_string(), "140".to_string()),
                ("value".to_string(), "80".to_string()),
            ]),
            HashMap::from([
                ("qualifier_id".to_string(), "141".to_string()),
                ("value".to_string(), "60".to_string()),
            ]),
        ],
        "away",
        PitchDimensions {
            length_m: 105.0,
            width_m: 68.0,
        },
        &mut raw,
        &mut canonical,
        &mut unmapped,
    )
    .unwrap();
    assert!(canonical[1].end_x.is_some());
    assert!(canonical[1].end_y.is_some());
    assert!(canonical[1]
        .provenance_json
        .contains("\"end\":\"provided\""));
}

/// One F24 goal at `x`/`y` percent, credited to `team_id`, with the given
/// qualifiers. The away team is always `"away"`.
fn f24_goal(
    team_id: &str,
    x: &str,
    y: &str,
    qualifiers: Vec<EventAttributes>,
) -> CanonicalProviderEvent {
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();
    finalize_f24_event(
        HashMap::from([
            ("id".to_string(), "goal".to_string()),
            ("type_id".to_string(), "16".to_string()),
            ("period_id".to_string(), "1".to_string()),
            ("team_id".to_string(), team_id.to_string()),
            ("x".to_string(), x.to_string()),
            ("y".to_string(), y.to_string()),
        ]),
        qualifiers,
        "away",
        PitchDimensions {
            length_m: 105.0,
            width_m: 68.0,
        },
        &mut raw,
        &mut canonical,
        &mut unmapped,
    )
    .unwrap();
    canonical.pop().expect("canonical goal")
}

fn own_goal_flag_qualifier() -> Vec<EventAttributes> {
    vec![HashMap::from([(
        "qualifier_id".to_string(),
        "28".to_string(),
    )])]
}

#[test]
fn f24_recognizes_the_valueless_own_goal_flag_qualifier() {
    // Opta's own-goal marker is the flag qualifier 28, which carries no
    // value. Only `280`/`OWN_GOAL` used to be recognized, so on a feed using
    // the flag every own goal became a plain shot credited — as a goal — to
    // the team that conceded it.
    let event = f24_goal("home", "2", "50", own_goal_flag_qualifier());
    assert_eq!(event.event_type, CanonicalEventType::OwnGoal);
    let event = f24_goal(
        "home",
        "2",
        "50",
        vec![HashMap::from([
            ("qualifier_id".to_string(), "280".to_string()),
            ("value".to_string(), "OWN_GOAL".to_string()),
        ])],
    );
    assert_eq!(event.event_type, CanonicalEventType::OwnGoal);
}

#[test]
fn a_goal_without_an_own_goal_qualifier_stays_a_shot() {
    let event = f24_goal("home", "98", "50", Vec::new());
    assert_eq!(event.event_type, CanonicalEventType::Shot);
    assert!(event.start_x.is_some_and(|x| x > 0.0));
    assert!(!event.provenance_json.contains("own_goal_location"));
}

#[test]
fn an_own_goal_is_placed_at_the_conceding_teams_goal() {
    // F24 reports the shot location in the scoring direction, so a home own
    // goal arrives at x≈98% and normalizes to the *away* goal. It belongs at
    // the home goal, i.e. negative x.
    let home = f24_goal("home", "98", "50", own_goal_flag_qualifier());
    assert!(
        home.start_x.is_some_and(|x| x < 0.0),
        "home own goal must sit at negative x: {:?}",
        home.start_x
    );
    assert!(home
        .provenance_json
        .contains("\"own_goal_location\":\"mirrored_to_conceding_goal\""));

    // The away team defends positive x, so its own goal mirrors the other
    // way. Away events are already rotated 180°, which puts the raw 98%
    // at negative x.
    let away = f24_goal("away", "98", "50", own_goal_flag_qualifier());
    assert!(
        away.start_x.is_some_and(|x| x > 0.0),
        "away own goal must sit at positive x: {:?}",
        away.start_x
    );
}

#[test]
fn an_own_goal_already_at_the_conceding_goal_is_left_alone() {
    // A feed that reports own goals in the conceding team's own frame needs
    // no correction, and the rule must be a no-op on it rather than
    // mirroring a correct location away.
    let event = f24_goal("home", "2", "50", own_goal_flag_qualifier());
    assert!(event.start_x.is_some_and(|x| x < 0.0));
    assert!(event
        .provenance_json
        .contains("\"own_goal_location\":\"as_provided\""));
}

#[test]
fn an_own_goal_near_the_halfway_line_keeps_its_location() {
    // A deflection around the centre circle says nothing about which goal
    // it went into, so guessing from its sign would be worse than leaving it.
    let event = f24_goal("home", "51", "50", own_goal_flag_qualifier());
    assert!(event.start_x.is_some_and(|x| x > 0.0 && x < 5.0));
    assert!(event
        .provenance_json
        .contains("\"own_goal_location\":\"as_provided\""));
}

#[test]
fn archives_and_verifies_original_provider_bytes() {
    let directory = tempdir().unwrap();
    let source = directory.path().join("tracking.csv");
    fs::write(&source, "frame_id,timestamp,player_id,x,y\n").unwrap();
    let bundle = detect_provider_bundle(std::slice::from_ref(&source)).unwrap();
    let archive = directory.path().join("sources.zip");
    let manifest = archive_provider_bundle(&bundle, &archive).unwrap();
    assert!(archive.is_file());
    assert!(manifest.contains("\"normalization_ruleset\":\"databallpro\""));
    assert!(manifest.contains("\"sha256\""));
}

#[test]
#[ignore = "requires the licensed F24/F7 provider sample"]
fn parses_full_f24_tracab_sample() {
    let sample = env::var("DATABALLPRO_F24_SAMPLE_DIR")
        .expect("DATABALLPRO_F24_SAMPLE_DIR must point to the sample directory");
    let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
    assert_eq!(bundle.kind, ProviderBundleKind::OptaF24Tracab25);
    assert_eq!(bundle.preflight.frame_rate, 25.0);

    let metadata = parse_provider_metadata(&bundle).unwrap();
    let mut events = parse_provider_events(&bundle).unwrap();
    merge_provider_game_identities(&metadata, &mut events);
    let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();

    assert_eq!(metadata.players.len(), 46);
    assert_eq!(metadata.periods.len(), 2);
    assert_eq!(metadata.transforms.len(), 4);
    assert_eq!(
        metadata
            .roster
            .iter()
            .filter(|entry| entry.source_system == "opta_f7")
            .count(),
        43
    );
    assert_eq!(
        metadata
            .identity_links
            .iter()
            .filter(|link| link.status == "automatic")
            .count(),
        43
    );
    let substituted_on = metadata
        .roster
        .iter()
        .find(|entry| entry.source_system == "opta_f7" && entry.source_player_id == "p549458")
        .expect("F7 substituted player");
    assert_eq!(substituted_on.team_id, "t215");
    assert_eq!(substituted_on.active_from_period_id, Some(2));
    assert_eq!(substituted_on.active_from_ms, Some(1_518_000));
    assert_eq!(events.raw.len(), 1_742);
    let databallpy_counts = events
        .canonical
        .iter()
        .filter(|event| event.event_type.is_databallpy())
        .fold(BTreeMap::<String, usize>::new(), |mut counts, event| {
            *counts
                .entry(event.event_type.as_str().to_string())
                .or_default() += 1;
            counts
        });
    assert_eq!(databallpy_counts.get("pass"), Some(&1_056));
    assert_eq!(databallpy_counts.get("shot"), Some(&21));
    assert_eq!(databallpy_counts.get("dribble"), Some(&31));
    assert_eq!(databallpy_counts.get("tackle"), Some(&31));
    assert_eq!(databallpy_counts.values().sum::<usize>(), 1_139);
    assert!(events
        .canonical
        .iter()
        .filter_map(|event| event.player_id.as_deref())
        .all(|player_id| !player_id.starts_with('p')));
    assert!(events.canonical.len() >= 1_100);
    assert_eq!(stats.frame_count, 168_829);
    assert!(stats.player_rows > 3_000_000);
    assert!(stats.ball_frames > 160_000);
}

#[test]
#[ignore = "requires the licensed 16TGV provider sample"]
fn parses_full_match_tgv_sample() {
    let sample = env::var("DATABALLPRO_TGV_SAMPLE_DIR")
        .expect("DATABALLPRO_TGV_SAMPLE_DIR must point to the sample directory");
    let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
    assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
    assert_eq!(bundle.preflight.frame_rate, 10.0);

    let events = parse_provider_events(&bundle).unwrap();
    let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();

    assert_eq!(events.raw.len(), 2_528);
    assert!(events.canonical.len() >= 2_300);
    assert_eq!(stats.frame_count, 61_591);
    assert!(stats.player_rows > 1_000_000);
    assert!(stats.ball_frames > 60_000);
}

#[test]
#[ignore = "requires the licensed 16TGV 25 Hz provider sample"]
fn parses_full_match_tgv_25hz_sample() {
    let sample = env::var("DATABALLPRO_TGV_25_SAMPLE_DIR")
        .expect("DATABALLPRO_TGV_25_SAMPLE_DIR must point to the sample directory");
    let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
    assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv25);
    assert_eq!(bundle.preflight.frame_rate, 25.0);

    let metadata = parse_provider_metadata(&bundle).unwrap();
    let events = parse_provider_events(&bundle).unwrap();
    let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();
    let canonical_counts =
        events
            .canonical
            .iter()
            .fold(BTreeMap::<String, usize>::new(), |mut counts, event| {
                *counts
                    .entry(event.event_type.as_str().to_string())
                    .or_default() += 1;
                counts
            });

    assert_eq!(metadata.teams.len(), 2);
    assert_eq!(metadata.periods.len(), 2);
    assert_eq!(events.raw.len(), 2_697);
    assert_eq!(events.canonical.len(), 2_541);
    assert_eq!(canonical_counts.get("pass"), Some(&982));
    assert_eq!(canonical_counts.get("shot"), Some(&39));
    assert_eq!(canonical_counts.get("carry"), Some(&689));
    assert_eq!(canonical_counts.get("dribble"), Some(&42));
    assert_eq!(canonical_counts.get("reception"), Some(&733));
    assert_eq!(canonical_counts.get("clearance"), Some(&56));
    assert_eq!(stats.frame_count, 147_002);
    assert_eq!(stats.player_rows, 3_234_029);
    assert_eq!(stats.ball_frames, 147_002);
}
