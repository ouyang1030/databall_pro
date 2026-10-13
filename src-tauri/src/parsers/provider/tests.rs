//! Tests for `parsers::provider`.
//!
//! Split out of the module file so the adapter code is not read through a
//! thousand lines of fixtures. `super` is the parser module root.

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
fn an_f24_tackle_keeps_its_databallpy_label() {
    let source = tempdir().unwrap();
    for entry in std::fs::read_dir(fixture_root().join("f24_tracab")).unwrap() {
        let path = entry.unwrap().path();
        std::fs::copy(&path, source.path().join(path.file_name().unwrap())).unwrap();
    }
    let f24 = source.path().join("F24_fixture.xml");
    let xml = std::fs::read_to_string(&f24).unwrap().replace(
        "  </Game>",
        r#"    <Event id="tackle-1" type_id="7" period_id="2" min="45" sec="0.16"
           team_id="opta-away" player_id="opta-a4" x="30" y="40" outcome="1"/>
  </Game>"#,
    );
    std::fs::write(&f24, xml).unwrap();

    let bundle = detect_provider_bundle(&[source.path().to_path_buf()]).unwrap();
    let events = parse_provider_events(&bundle).unwrap();
    let tackle = events
        .canonical
        .iter()
        .find(|event| event.event_type == CanonicalEventType::Tackle)
        .expect("canonical tackle");
    assert_eq!(tackle.event_type.as_str(), "tackle");
    assert!(tackle.event_type.is_databallpy());
    assert!(crate::provider_export::is_databallpy_type("tackle"));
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
