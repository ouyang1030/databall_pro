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
        if let Ok(frames) = crate::parsers::csv::parse_csv_tracking(csv_path) {
            let mut seen_players = std::collections::HashSet::new();
            for frame in &frames {
                for p in &frame.players {
                    if seen_players.insert(p.player_id.clone()) {
                        let side = if p.team_id.eq_ignore_ascii_case("home") {
                            "home"
                        } else {
                            "away"
                        };
                        let team_name = if side == "home" {
                            home_name.as_deref()
                        } else {
                            away_name.as_deref()
                        };
                        let jersey = p
                            .player_id
                            .split('_')
                            .next_back()
                            .and_then(|s| s.parse::<i32>().ok());
                        let name = team_name.map(|tn| {
                            if let Some(j) = jersey {
                                format!("{tn}_{j}")
                            } else {
                                format!("{tn}_{}", p.player_id)
                            }
                        });

                        players.push(ProviderPlayerMetadata {
                            player_id: p.player_id.clone(),
                            team_id: p.team_id.clone(),
                            side: side.to_string(),
                            name,
                            jersey,
                            is_goalkeeper: false,
                        });
                    }
                }
            }
        }
    }

    Ok(ParsedProviderMetadata {
        teams,
        players,
        periods: Vec::new(),
        roster: Vec::new(),
        identity_links: Vec::new(),
        transforms: Vec::new(),
    })
}

/// Events carried inline in the tracking rows (`databallpy_event`).
///
/// There is no separate event feed, so the same CSV is parsed again and every
/// row that names an event becomes one — numbered, timed and attributed the
/// way the tracking stream numbers, times and attributes that row.
pub(super) fn parse_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    let mut canonical = Vec::new();
    if let Some(csv_path) = &bundle.csv {
        if let Ok(frames) = crate::parsers::csv::parse_csv_tracking(csv_path) {
            let mut event_ordinal = 1;
            // Same parse, same order, same origin as the tracking stream:
            // event frame ids and clocks are derived exactly as
            // `stream_provider_tracking` derives them for these rows.
            let epoch = frames
                .first()
                .map(|frame| frame.timestamp)
                .unwrap_or_default();
            for (row_index, frame) in frames.iter().enumerate() {
                let databallpy_val = frame
                    .attributes
                    .get("databallpy_event")
                    .or_else(|| frame.attributes.get("databallpro_event"));
                if let Some(event_str) = databallpy_val {
                    let trimmed = event_str.trim();
                    if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("nan") {
                        for raw_type in trimmed.split([';', ',']) {
                            let raw_type = raw_type.trim().to_lowercase();
                            if raw_type.is_empty() {
                                continue;
                            }
                            let canonical_type = match raw_type.as_str() {
                                "pass" => CanonicalEventType::Pass,
                                "shot" => CanonicalEventType::Shot,
                                "own_goal" | "own goal" | "owngoal" => CanonicalEventType::OwnGoal,
                                "dribble" => CanonicalEventType::Dribble,
                                "tackle" => CanonicalEventType::Tackle,
                                "carry" => CanonicalEventType::Carry,
                                "reception" => CanonicalEventType::Reception,
                                "recovery" => CanonicalEventType::Recovery,
                                "clearance" => CanonicalEventType::Clearance,
                                _ => continue,
                            };

                            let period_id = canonical_csv_period_id(&frame.attributes);
                            let period_time_ms =
                                canonical_csv_period_time_ms(frame.timestamp, epoch);
                            let event_id_attr = frame.attributes.get("event_id").cloned();
                            let team_id = frame
                                .attributes
                                .get("team_possession")
                                .or_else(|| frame.attributes.get("ball_possession"))
                                .and_then(|value| canonical_csv_team_id(value));
                            let sync_confidence = frame
                                .attributes
                                .get("sync_certainty")
                                .and_then(|value| value.trim().parse::<f64>().ok());

                            canonical.push(CanonicalProviderEvent {
                                canonical_event_id: uuid::Uuid::new_v4().to_string(),
                                source_event_id: event_id_attr
                                    .unwrap_or_else(|| format!("csv-{event_ordinal}")),
                                event_type: canonical_type,
                                subtype: None,
                                period_id,
                                period_time_ms,
                                team_id: team_id.clone(),
                                player_id: None,
                                opponent_id: None,
                                receiver_id: None,
                                start_x: frame.ball.as_ref().map(|b| b.x),
                                start_y: frame.ball.as_ref().map(|b| b.y),
                                end_x: None,
                                end_y: None,
                                outcome: Some(true),
                                facets_json: "{}".to_string(),
                                // The CSV's own frame counter is not the
                                // stored frame id, so it is kept here as
                                // provenance rather than lost on renumber.
                                // The team is derived, not provided —
                                // see `canonical_csv_team_id`.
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
                            event_ordinal += 1;
                        }
                    }
                }
            }
        }
    }
    Ok(ParsedProviderEvents {
        raw: Vec::new(),
        canonical,
        unmapped_types: Vec::new(),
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
    let frames = crate::parsers::csv::parse_csv_tracking(
        bundle
            .csv
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("CSV file is missing".to_string()))?,
    )?;
    let epoch = frames
        .first()
        .map(|frame| frame.timestamp)
        .unwrap_or_default();
    let mut stats = TrackingStreamStats::default();
    for chunk in frames.chunks(FRAME_BATCH_SIZE) {
        let samples = chunk
            .iter()
            .enumerate()
            .map(|(offset, frame)| ProviderFrameSample {
                frame_id: canonical_csv_frame_id(stats.frame_count as usize + offset),
                provider_frame_id: frame.frame_id.to_string(),
                timestamp_ms: canonical_csv_period_time_ms(frame.timestamp, epoch),
                absolute_timestamp_ms: (frame.timestamp > 1_000_000_000.0)
                    .then_some((frame.timestamp * 1000.0).round() as i64),
                period_id: canonical_csv_period_id(&frame.attributes),
                period_time_ms: canonical_csv_period_time_ms(frame.timestamp, epoch),
                ball_status: frame.attributes.get("ball_status").cloned(),
                ball_possession: frame.attributes.get("ball_possession").cloned(),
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
            })
            .collect::<Vec<_>>();
        stats.player_rows += samples
            .iter()
            .map(|frame| frame.players.len() as i64)
            .sum::<i64>();
        stats.ball_frames += samples.iter().filter(|frame| frame.ball.is_some()).count() as i64;
        stats.frame_count += samples.len() as i64;
        append_batch(&samples)?;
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
}
