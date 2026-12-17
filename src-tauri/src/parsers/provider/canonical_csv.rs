//! The canonical CSV adapter (databallpy-shaped wide tracking export).
//!
//! One file holds tracking, possession and — in a single `databallpy_event`
//! column — the events, so every phase of the import reads the same rows. The
//! frame ids are renumbered on the way in, which is why events and frames must
//! agree on the numbering rule defined here.

use super::*;

/// Canonical frame id for row `row_index` of a canonical-CSV tracking stream.
///
/// A canonical CSV carries the provider's own frame counter (match-clock values
/// in the millions, and not necessarily contiguous). Tracking import renumbers
/// frames to a dense 0-based sequence and keeps the original in
/// `provider_frame_id`, so events parsed from the *same* CSV must be numbered
/// the same way — otherwise `provider_events.frame_id` points at a frame id that
/// exists nowhere in `provider_frame_metadata`, every event-to-frame join misses
/// and analyses like Event Distribution silently render nothing.
///
/// Both sides go through this function so the rule has a single definition.
pub(super) fn canonical_csv_frame_id(row_index: usize) -> i64 {
    row_index as i64
}

/// Team a canonical-CSV event is attributed to, from the frame's possession.
///
/// A canonical CSV has no per-event team column — `team_possession` is the only
/// team signal on the row the event sits on — so the team is derived rather than
/// provided, and every event says so in its provenance. Without it the whole
/// dataset reaches the analysis dialogs with a NULL team, which reads there as
/// "not the home team" and puts every event in the away bucket.
///
/// The ids returned are the ones `parse_provider_metadata` registers for a CSV
/// bundle, so the analysis join resolves them to a side.
///
/// One caveat this cannot fix: a tackle is made by the team *out* of possession,
/// but possession has usually already flipped by the frame the tackle is stamped
/// on, so no per-type inversion is applied — guessing per event type would trade
/// a knowable error for an unknowable one.
pub(super) fn canonical_csv_team_id(possession: &str) -> Option<String> {
    match possession.trim().to_ascii_lowercase().as_str() {
        "home" | "0" => Some("Home".to_string()),
        "away" | "1" => Some("Away".to_string()),
        _ => None,
    }
}

/// Frame-relative event clock for a canonical CSV.
///
/// `stream_provider_tracking` stores `period_time_ms` relative to the first
/// frame's timestamp; events must use the same origin so the period-clock
/// fallback in the analysis query stays comparable with frame timestamps.
pub(super) fn canonical_csv_period_time_ms(timestamp: f64, epoch: f64) -> i64 {
    ((timestamp - epoch) * 1000.0).round() as i64
}

/// Period a canonical-CSV row belongs to, read from the optional `period_id`
/// column.
///
/// Both the tracking stream and the event stream go through here so the two
/// cannot drift: the tracking side used to hard-code `0` for every row while
/// the event side read the column, which left every CSV dataset claiming a
/// single period covering the whole match. `provider_export` gates ball
/// velocity on `previous.period_id == period_id`, so with one flat period it
/// differentiated straight across the half-time break instead of restarting
/// after it.
///
/// Files without the column keep the single-period reading, as `1` rather than
/// `0` so it matches the event side and reads as "first period" rather than as
/// a sentinel.
///
/// Note that `period_time_ms` deliberately stays relative to the first frame of
/// the file rather than restarting each period: it is the shared origin the
/// event clock is aligned to (see `canonical_csv_period_time_ms`).
pub(super) fn canonical_csv_period_id(attributes: &HashMap<String, String>) -> i32 {
    attributes
        .get("period_id")
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(1)
}

fn canonical_csv_attribute(attributes: &HashMap<String, String>, key: &str) -> Option<String> {
    attributes
        .get(key)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("nan"))
        .map(str::to_string)
}

fn canonical_csv_event_types(attributes: &HashMap<String, String>) -> Vec<String> {
    let mut types = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for key in ["databallpy_event", "databallpro_event"] {
        let Some(value) = canonical_csv_attribute(attributes, key) else {
            continue;
        };
        for raw_type in value.split([';', ',']) {
            let raw_type = raw_type.trim().to_lowercase();
            if !raw_type.is_empty() && seen.insert(raw_type.clone()) {
                types.push(raw_type);
            }
        }
    }
    types
}

/// The id each event type on a row was exported under, when the file lists
/// them: `databallpro_event_ids` runs parallel to `databallpro_event`. Files
/// written before the ids lost their `event-` prefix are read the same way.
fn canonical_csv_event_ids(attributes: &HashMap<String, String>) -> HashMap<String, i64> {
    let (Some(types), Some(ids)) = (
        canonical_csv_attribute(attributes, "databallpro_event"),
        canonical_csv_attribute(attributes, "databallpro_event_ids"),
    ) else {
        return HashMap::new();
    };
    let types = types.split([';', ',']).collect::<Vec<_>>();
    let ids = ids.split([';', ',']).collect::<Vec<_>>();
    if types.len() != ids.len() {
        return HashMap::new();
    }
    let mut by_type = HashMap::new();
    for (raw_type, id) in types.into_iter().zip(ids) {
        let id = id.trim();
        if let Ok(id) = id.strip_prefix("event-").unwrap_or(id).parse::<i64>() {
            by_type.entry(raw_type.trim().to_lowercase()).or_insert(id);
        }
    }
    by_type
}

fn canonical_csv_event_type(raw_type: &str) -> Option<CanonicalEventType> {
    match raw_type {
        "pass" => Some(CanonicalEventType::Pass),
        "shot" => Some(CanonicalEventType::Shot),
        "own_goal" | "own goal" | "owngoal" => Some(CanonicalEventType::OwnGoal),
        "dribble" => Some(CanonicalEventType::Dribble),
        "tackle" => Some(CanonicalEventType::Tackle),
        "carry" => Some(CanonicalEventType::Carry),
        "reception" => Some(CanonicalEventType::Reception),
        "recovery" => Some(CanonicalEventType::Recovery),
        "clearance" => Some(CanonicalEventType::Clearance),
        "block" => Some(CanonicalEventType::Block),
        "duel" => Some(CanonicalEventType::Duel),
        "foul" => Some(CanonicalEventType::Foul),
        "offside" => Some(CanonicalEventType::Offside),
        "free_kick" => Some(CanonicalEventType::FreeKick),
        "corner" => Some(CanonicalEventType::Corner),
        "goal_kick" => Some(CanonicalEventType::GoalKick),
        "kick_off" => Some(CanonicalEventType::KickOff),
        "save" => Some(CanonicalEventType::Save),
        "pressure" => Some(CanonicalEventType::Pressure),
        "offer" => Some(CanonicalEventType::Offer),
        _ => None,
    }
}

/// Teams and players for a canonical CSV.
///
/// The format names neither, so the two team ids are synthesised and the
/// player list is whatever position columns the file turned out to have; the
/// names come from what the user typed in the import dialog.
pub(super) fn parse_metadata(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderMetadata> {
    let mut teams = Vec::new();
    let mut players = Vec::new();

    let home_name = bundle.preflight.home_team.clone();
    let away_name = bundle.preflight.away_team.clone();

    teams.push(ProviderTeamMetadata {
        team_id: "Home".to_string(),
        side: "home".to_string(),
        name: home_name.clone(),
    });
    teams.push(ProviderTeamMetadata {
        team_id: "Away".to_string(),
        side: "away".to_string(),
        name: away_name.clone(),
    });

    if let Some(csv_path) = &bundle.csv {
        for (player_id, team_id) in crate::parsers::csv::csv_player_columns(csv_path)? {
            let side = if team_id.eq_ignore_ascii_case("home") {
                "home"
            } else {
                "away"
            };
            let team_name = if side == "home" {
                home_name.as_deref()
            } else {
                away_name.as_deref()
            };
            let jersey = player_id
                .split('_')
                .next_back()
                .and_then(|value| value.parse::<i32>().ok());
            let name = team_name.map(|team_name| {
                if let Some(jersey) = jersey {
                    format!("{team_name}_{jersey}")
                } else {
                    format!("{team_name}_{player_id}")
                }
            });
            players.push(ProviderPlayerMetadata {
                player_id,
                team_id,
                side: side.to_string(),
                name,
                jersey,
                is_goalkeeper: false,
            });
        }
    }

    Ok(ParsedProviderMetadata {
        teams,
        players,
        periods: Vec::new(),
        roster: Vec::new(),
        identity_links: Vec::new(),
        transforms: Vec::new(),
        warnings: Vec::new(),
    })
}

/// Events carried inline in the tracking rows (`databallpy_event`).
///
/// There is no separate event feed, so the same CSV is parsed again and every
/// row that names an event becomes one — numbered, timed and attributed the
/// way the tracking stream numbers, times and attributes that row.
pub(super) fn parse_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    let mut canonical = Vec::new();
    let mut raw = Vec::new();
    let mut unmapped = BTreeSet::new();
    if let Some(csv_path) = &bundle.csv {
        let mut event_ordinal = 1_i64;
        let mut row_index = 0_usize;
        let mut epoch = None;
        let mut seen_source_ids = std::collections::HashSet::new();
        let mut seen_event_ids = std::collections::HashSet::new();
        // Events whose id another event already holds: `(raw, canonical)`
        // positions, renumbered once the highest id in the file is known.
        let mut repeated = Vec::<(usize, Option<usize>)>::new();
        // Same parse, same order, same origin as the tracking stream:
        // event frame ids and clocks are derived exactly as
        // `stream_provider_tracking` derives them for these rows.
        crate::parsers::csv::stream_csv_tracking(csv_path, |frame| {
            let epoch = *epoch.get_or_insert(frame.timestamp);
            let period_id = canonical_csv_period_id(&frame.attributes);
            let period_time_ms = canonical_csv_period_time_ms(frame.timestamp, epoch);
            let event_id_attr = canonical_csv_attribute(&frame.attributes, "event_id");
            let team_id = frame
                .attributes
                .get("team_possession")
                .or_else(|| frame.attributes.get("ball_possession"))
                .and_then(|value| canonical_csv_team_id(value));
            let sync_confidence = canonical_csv_attribute(&frame.attributes, "sync_certainty")
                .and_then(|value| value.parse::<f64>().ok())
                .filter(|value| value.is_finite());

            let listed_ids = canonical_csv_event_ids(&frame.attributes);
            for raw_type in canonical_csv_event_types(&frame.attributes) {
                let listed_id = listed_ids.get(&raw_type).copied();
                let ordinal = listed_id
                    .or_else(|| {
                        event_id_attr
                            .as_deref()
                            .and_then(|value| value.parse::<i64>().ok())
                    })
                    .unwrap_or(event_ordinal);
                let is_repeated = !seen_event_ids.insert(ordinal);
                let base_source_id = listed_id
                    .map(|id| id.to_string())
                    .or_else(|| event_id_attr.clone())
                    .unwrap_or_else(|| format!("csv-{event_ordinal}"));
                let mut source_event_id = base_source_id.clone();
                let mut suffix = 1;
                while seen_source_ids.contains(&source_event_id) {
                    source_event_id = format!("{base_source_id}-{suffix}");
                    suffix += 1;
                }
                seen_source_ids.insert(source_event_id.clone());

                raw.push(RawProviderEvent {
                    source_event_id: source_event_id.clone(),
                    ordinal,
                    period_id,
                    period_time_ms,
                    original_type: raw_type.clone(),
                    team_id: team_id.clone(),
                    player_id: None,
                    raw_payload: json!({
                        "attributes": &frame.attributes,
                        "source_frame_id": frame.frame_id,
                        "raw_type": raw_type,
                    })
                    .to_string(),
                });

                let raw_index = raw.len() - 1;
                if is_repeated {
                    repeated.push((raw_index, None));
                }
                if let Some(canonical_type) = canonical_csv_event_type(&raw_type) {
                    if is_repeated {
                        repeated.last_mut().unwrap().1 = Some(canonical.len());
                    }
                    canonical.push(CanonicalProviderEvent {
                        event_id: ordinal,
                        source_event_id,
                        event_type: canonical_type,
                        subtype: None,
                        period_id,
                        period_time_ms,
                        team_id: team_id.clone(),
                        player_id: None,
                        opponent_id: None,
                        receiver_id: None,
                        start_x: frame.ball.as_ref().map(|ball| ball.x),
                        start_y: frame.ball.as_ref().map(|ball| ball.y),
                        end_x: None,
                        end_y: None,
                        outcome: Some(true),
                        facets_json: "{}".to_string(),
                        provenance_json: json!({
                            "type": "provided",
                            "frame": "renumbered",
                            "team": if team_id.is_some() {
                                "derived_from_possession"
                            } else {
                                "unknown"
                            },
                            "source_frame_id": frame.frame_id,
                        })
                        .to_string(),
                        frame_id: Some(canonical_csv_frame_id(row_index)),
                        sync_offset_ms: Some(0),
                        sync_method: Some("csv_direct".to_string()),
                        sync_confidence: sync_confidence.or(Some(1.0)),
                    });
                } else {
                    unmapped.insert(raw_type);
                }
                event_ordinal += 1;
            }
            row_index += 1;
            Ok(())
        })?;
        // An id is the event's identity within the dataset, so a file that
        // gives two events one id keeps it on the first and the rest take the
        // numbers after the highest.
        let first_free = seen_event_ids.iter().max().map_or(0, |highest| highest + 1);
        for (event_id, (raw_index, canonical_index)) in (first_free..).zip(repeated) {
            raw[raw_index].ordinal = event_id;
            if let Some(canonical_index) = canonical_index {
                canonical[canonical_index].event_id = event_id;
            }
        }
    }
    Ok(ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    })
}

/// Streams the CSV's tracking rows, renumbering frames onto a dense 0-based
/// sequence and keeping the provider's own counter as `provider_frame_id`.
pub(super) fn stream_tracking<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let csv_path = bundle
        .csv
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("CSV file is missing".to_string()))?;
    let mut epoch = None;
    let mut stats = TrackingStreamStats::default();
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    // A date-time without an offset is a local clock — what a Match XML + TGV
    // export writes. It still orders the frames, but storing it as absolute
    // time would let a later export present it as a UTC instant.
    let clock_is_instant = !crate::parsers::csv::csv_clock_is_local(csv_path)?;
    crate::parsers::csv::stream_csv_tracking(csv_path, |frame| {
        let epoch = *epoch.get_or_insert(frame.timestamp);
        batch.push(ProviderFrameSample {
            frame_id: canonical_csv_frame_id(stats.frame_count as usize + batch.len()),
            provider_frame_id: frame.frame_id.to_string(),
            timestamp_ms: canonical_csv_period_time_ms(frame.timestamp, epoch),
            absolute_timestamp_ms: (clock_is_instant && frame.timestamp > 1_000_000_000.0)
                .then_some((frame.timestamp * 1_000.0).round() as i64),
            period_id: canonical_csv_period_id(&frame.attributes),
            period_time_ms: canonical_csv_period_time_ms(frame.timestamp, epoch),
            ball_status: frame.attributes.get("ball_status").cloned(),
            ball_possession: frame
                .attributes
                .get("team_possession")
                .or_else(|| frame.attributes.get("ball_possession"))
                .cloned(),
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
            ball: frame.ball,
        });
        if batch.len() == FRAME_BATCH_SIZE {
            stats.player_rows += batch
                .iter()
                .map(|frame| frame.players.len() as i64)
                .sum::<i64>();
            stats.ball_frames += batch.iter().filter(|frame| frame.ball.is_some()).count() as i64;
            stats.frame_count += batch.len() as i64;
            append_batch(&batch)?;
            batch.clear();
        }
        Ok(())
    })?;
    if !batch.is_empty() {
        stats.player_rows += batch
            .iter()
            .map(|frame| frame.players.len() as i64)
            .sum::<i64>();
        stats.ball_frames += batch.iter().filter(|frame| frame.ball.is_some()).count() as i64;
        stats.frame_count += batch.len() as i64;
        append_batch(&batch)?;
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::provider::{
        detect_provider_bundle, stream_provider_tracking, DetectedProviderBundle,
    };
    use std::io::Write;

    /// Write a minimal wide-format tracking CSV and detect it as a bundle.
    fn csv_bundle(dir: &std::path::Path, body: &str) -> DetectedProviderBundle {
        let path = dir.join("tracking-25fps.csv");
        let mut file = std::fs::File::create(&path).expect("write csv");
        file.write_all(body.as_bytes()).expect("write csv body");
        drop(file);
        detect_provider_bundle(&[path]).expect("detect bundle")
    }

    fn stream_period_ids(bundle: &DetectedProviderBundle) -> Vec<i32> {
        let mut periods = Vec::new();
        stream_provider_tracking(bundle, |batch| {
            periods.extend(batch.iter().map(|frame| frame.period_id));
            Ok(())
        })
        .expect("stream tracking");
        periods
    }

    #[test]
    fn every_canonical_type_name_reads_back_as_its_own_type() {
        // An exported dataset of any adapter must import again with the same
        // types, the ones FIFA data added included.
        for event_type in [
            CanonicalEventType::Pass,
            CanonicalEventType::Shot,
            CanonicalEventType::OwnGoal,
            CanonicalEventType::Dribble,
            CanonicalEventType::Tackle,
            CanonicalEventType::Carry,
            CanonicalEventType::Reception,
            CanonicalEventType::Recovery,
            CanonicalEventType::Clearance,
            CanonicalEventType::Block,
            CanonicalEventType::Duel,
            CanonicalEventType::Foul,
            CanonicalEventType::Offside,
            CanonicalEventType::FreeKick,
            CanonicalEventType::Corner,
            CanonicalEventType::GoalKick,
            CanonicalEventType::KickOff,
            CanonicalEventType::Save,
            CanonicalEventType::Pressure,
            CanonicalEventType::Offer,
        ] {
            assert_eq!(
                canonical_csv_event_type(event_type.as_str()),
                Some(event_type.clone()),
                "{}",
                event_type.as_str()
            );
        }
    }

    #[test]
    fn only_a_clock_with_an_offset_becomes_absolute_time() {
        let dir = tempfile::tempdir().unwrap();
        let absolute_and_relative = |datetimes: [&str; 2]| {
            let bundle = csv_bundle(
                dir.path(),
                &format!(
                    "frame,datetime,home_1_x,home_1_y\n0,{},0,0\n1,{},1,1\n",
                    datetimes[0], datetimes[1]
                ),
            );
            let mut frames = Vec::new();
            stream_provider_tracking(&bundle, |batch| {
                frames.extend(
                    batch
                        .iter()
                        .map(|frame| (frame.absolute_timestamp_ms, frame.period_time_ms)),
                );
                Ok(())
            })
            .expect("stream tracking");
            frames
        };
        let first_ms = 1_732_046_403_800;
        assert_eq!(
            absolute_and_relative([
                "2024-11-19T20:00:03.800+00:00",
                "2024-11-19T20:00:03.840+00:00"
            ]),
            vec![(Some(first_ms), 0), (Some(first_ms + 40), 40)]
        );
        // The local clock a Match XML + TGV export writes: the frames keep
        // their spacing and claim no instant.
        assert_eq!(
            absolute_and_relative(["2024-11-19T20:00:03.800", "2024-11-19T20:00:03.840"]),
            vec![(None, 0), (None, 40)]
        );
    }

    #[test]
    fn tracking_rows_carry_the_period_id_column() {
        // Two frames either side of half time. The tracking stream used to
        // hard-code period_id = 0 for every row while the event stream in this
        // same file read the column, so a CSV dataset claimed one flat period
        // covering the whole match.
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,period_id,ball_x,ball_y,home_1_x,home_1_y,away_1_x,away_1_y\n\
             0,0.00,1,0,0,-10,0,10,0\n\
             1,0.04,1,1,0,-9,0,11,0\n\
             2,2700.00,2,0,0,-10,0,10,0\n\
             3,2700.04,2,1,0,-9,0,11,0\n",
        );

        assert_eq!(stream_period_ids(&bundle), vec![1, 1, 2, 2]);
    }

    #[test]
    fn a_file_without_the_column_reads_as_a_single_first_period() {
        // Not zero: zero is a sentinel, and the event stream in this file has
        // always defaulted to 1.
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,ball_x,ball_y,home_1_x,home_1_y,away_1_x,away_1_y\n\
             0,0.00,0,0,-10,0,10,0\n\
             1,0.04,1,0,-9,0,11,0\n",
        );

        assert_eq!(stream_period_ids(&bundle), vec![1, 1]);
    }

    #[test]
    fn an_unparseable_period_falls_back_to_the_first_period() {
        let mut attributes = HashMap::new();
        assert_eq!(canonical_csv_period_id(&attributes), 1);

        attributes.insert("period_id".to_string(), "  2 ".to_string());
        assert_eq!(canonical_csv_period_id(&attributes), 2);

        attributes.insert("period_id".to_string(), "second half".to_string());
        assert_eq!(canonical_csv_period_id(&attributes), 1);
    }

    #[test]
    fn team_possession_is_preserved_in_the_provider_frame() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,team_possession,home_1_x,home_1_y\n\
             0,0.00,home,0,0\n",
        );
        let mut possession = Vec::new();
        stream_provider_tracking(&bundle, |batch| {
            possession.extend(batch.iter().map(|frame| frame.ball_possession.clone()));
            Ok(())
        })
        .expect("stream tracking");

        assert_eq!(possession, vec![Some("home".to_string())]);
    }

    #[test]
    fn canonical_csv_events_populate_both_raw_and_canonical_records() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,databallpy_event,event_id,sync_certainty,team_possession,home_1_x,home_1_y\n\
             0,0.00,pass,42,0.95,home,0,0\n\
             1,0.04,shot,43,1.0,away,1,1\n",
        );
        let parsed = parse_events(&bundle).expect("parse events");
        assert_eq!(parsed.raw.len(), 2);
        assert_eq!(parsed.canonical.len(), 2);

        assert_eq!(parsed.raw[0].ordinal, 42);
        assert_eq!(parsed.raw[0].original_type, "pass");
        assert_eq!(parsed.raw[0].source_event_id, "42");
        assert_eq!(parsed.canonical[0].source_event_id, "42");
        assert_eq!(parsed.canonical[0].event_type, CanonicalEventType::Pass);
        assert_eq!(parsed.canonical[0].sync_confidence, Some(0.95));

        assert_eq!(parsed.raw[1].ordinal, 43);
        assert_eq!(parsed.raw[1].original_type, "shot");
        assert_eq!(parsed.raw[1].source_event_id, "43");
        assert_eq!(parsed.canonical[1].source_event_id, "43");
        assert_eq!(parsed.canonical[1].event_type, CanonicalEventType::Shot);
        assert_eq!(parsed.canonical[1].sync_confidence, Some(1.0));
    }

    #[test]
    fn canonical_csv_events_fill_missing_id_and_sync_certainty() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,databallpy_event,event_id,sync_certainty,home_1_x,home_1_y\n\
             0,0.00,pass,,,0,0\n",
        );
        let parsed = parse_events(&bundle).expect("parse events");

        assert_eq!(parsed.raw.len(), 1);
        assert_eq!(parsed.raw[0].source_event_id, "csv-1");
        assert_eq!(parsed.raw[0].ordinal, 1);
        assert_eq!(parsed.canonical[0].source_event_id, "csv-1");
        assert_eq!(parsed.canonical[0].sync_confidence, Some(1.0));
    }

    #[test]
    fn canonical_csv_keeps_unmapped_raw_events_and_merges_both_event_columns() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,databallpy_event,databallpro_event,event_id,home_1_x,home_1_y\n\
             0,0.00,\"pass;vendor_event\",\"pass;carry\",42,0,0\n",
        );
        let parsed = parse_events(&bundle).expect("parse events");

        assert_eq!(
            parsed
                .raw
                .iter()
                .map(|event| event.original_type.as_str())
                .collect::<Vec<_>>(),
            vec!["pass", "vendor_event", "carry"]
        );
        assert_eq!(
            parsed
                .canonical
                .iter()
                .map(|event| &event.event_type)
                .collect::<Vec<_>>(),
            vec![&CanonicalEventType::Pass, &CanonicalEventType::Carry]
        );
        assert_eq!(parsed.unmapped_types, vec!["vendor_event"]);
    }

    fn event_ids(parsed: &ParsedProviderEvents) -> Vec<(&str, i64)> {
        parsed
            .canonical
            .iter()
            .map(|event| (event.event_type.as_str(), event.event_id))
            .collect()
    }

    #[test]
    fn events_on_one_row_take_the_ids_the_row_lists_for_them() {
        let dir = tempfile::tempdir().unwrap();
        // The second spelling is what files exported before the prefix was
        // dropped carry.
        for listed in ["106;107", "event-106;event-107"] {
            let bundle = csv_bundle(
                dir.path(),
                &format!(
                    "frame,timestamp,databallpy_event,event_id,databallpro_event,databallpro_event_ids,home_1_x,home_1_y\n\
                     0,0.00,pass,107,recovery;pass,{listed},0,0\n"
                ),
            );
            let parsed = parse_events(&bundle).expect("parse events");
            assert_eq!(event_ids(&parsed), vec![("pass", 107), ("recovery", 106)]);
            assert_eq!(
                parsed
                    .raw
                    .iter()
                    .map(|event| (event.source_event_id.as_str(), event.ordinal))
                    .collect::<Vec<_>>(),
                vec![("107", 107), ("106", 106)]
            );
        }
    }

    #[test]
    fn events_given_one_id_between_them_stay_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = csv_bundle(
            dir.path(),
            "frame,timestamp,databallpy_event,databallpro_event,event_id,home_1_x,home_1_y\n\
             0,0.00,pass,pass;carry,42,0,0\n\
             1,0.04,shot,shot,43,1,1\n",
        );
        let parsed = parse_events(&bundle).expect("parse events");
        // The pass keeps 42; the carry takes the number after the highest.
        assert_eq!(
            event_ids(&parsed),
            vec![("pass", 42), ("carry", 44), ("shot", 43)]
        );
        assert_eq!(
            parsed
                .raw
                .iter()
                .map(|event| event.ordinal)
                .collect::<Vec<_>>(),
            vec![42, 44, 43]
        );
    }
}
