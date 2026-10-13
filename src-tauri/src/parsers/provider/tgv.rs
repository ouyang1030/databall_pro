//! The Opta Match XML + TGV tracking adapter.
//!
//! The Match XML carries roster, periods and pitch dimensions; the TGV text
//! file carries the tracking stream with its own period clock. Cadence is
//! probed from the data (and cross-checked against the file name) because the
//! same format ships at 10 Hz and 25 Hz.

use super::*;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct TgvCadence {
    pub(super) kind: ProviderBundleKind,
    pub(super) frame_rate: f64,
    pub(super) interval_ms: i64,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PitchDimensions {
    pub(super) length_m: f64,
    pub(super) width_m: f64,
}

pub(super) fn parse_tgv_clock(line: &str) -> AppResult<(i64, i64, i32)> {
    let prefix = line.split(':').next().unwrap_or_default();
    let mut prefix_parts = prefix.split(';');
    let epoch = prefix_parts
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV epoch".to_string()))?;
    let clock_fields = prefix_parts
        .next()
        .unwrap_or_default()
        .split(',')
        .collect::<Vec<_>>();
    let period_time_ms = clock_fields
        .first()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV period clock".to_string()))?;
    let period_id = clock_fields
        .get(1)
        .and_then(|value| value.parse::<i32>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV period ID".to_string()))?;
    Ok((epoch, period_time_ms, period_id))
}

pub(super) fn filename_tgv_interval_ms(path: &Path) -> AppResult<Option<i64>> {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let declares_10 = name.contains("10fps");
    let declares_25 = name.contains("25fps");
    match (declares_10, declares_25) {
        (true, true) => Err(AppError::Validation(format!(
            "TGV filename declares both 10 and 25 FPS: {}",
            path.display()
        ))),
        (true, false) => Ok(Some(100)),
        (false, true) => Ok(Some(40)),
        (false, false) => Ok(None),
    }
}

pub(super) fn filename_tgv_match_id(path: &Path) -> Option<String> {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .split(|character: char| !character.is_ascii_digit())
        .rfind(|segment| segment.len() >= 6)
        .map(str::to_string)
}

pub(super) fn probe_tgv_cadence(path: &Path) -> AppResult<TgvCadence> {
    let file = File::open(path)?;
    let mut previous = None;
    let mut measured_interval = None;
    let mut measured_samples = 0_usize;

    // A dropped frame shows up as a delta that is an exact multiple of the
    // cadence, so the probe keeps the smallest observed delta as the interval
    // and only rejects deltas that are not multiples of it.
    let mut deltas = Vec::new();
    for line in BufReader::new(file).lines().take(512) {
        let line = line?;
        let current = parse_tgv_clock(&line)?;
        if let Some((previous_epoch, previous_clock, previous_period)) = previous {
            if current.2 == previous_period {
                let epoch_delta = current.0 - previous_epoch;
                let clock_delta = current.1 - previous_clock;
                if epoch_delta <= 0 || clock_delta <= 0 || epoch_delta != clock_delta {
                    return Err(AppError::Validation(format!(
                        "TGV cadence probe mismatch: epoch delta {epoch_delta} ms, \
                         period-clock delta {clock_delta} ms"
                    )));
                }
                deltas.push(epoch_delta);
                measured_interval = Some(
                    measured_interval
                        .map_or(epoch_delta, |smallest: i64| smallest.min(epoch_delta)),
                );
                measured_samples += 1;
                if measured_samples >= 32 {
                    break;
                }
            }
        }
        previous = Some(current);
    }
    if let Some(interval) = measured_interval {
        if let Some(irregular) = deltas.iter().find(|delta| *delta % interval != 0) {
            return Err(AppError::Validation(format!(
                "TGV cadence probe found a {irregular} ms step that is not a multiple \
                 of the {interval} ms cadence"
            )));
        }
    }

    let interval_ms = measured_interval.ok_or_else(|| {
        AppError::Validation(
            "TGV cadence requires at least two consecutive frames in one period".to_string(),
        )
    })?;
    let cadence = match interval_ms {
        100 => TgvCadence {
            kind: ProviderBundleKind::OptaMatchTgv10,
            frame_rate: 10.0,
            interval_ms,
        },
        40 => TgvCadence {
            kind: ProviderBundleKind::OptaMatchTgv25,
            frame_rate: 25.0,
            interval_ms,
        },
        _ => {
            return Err(AppError::Validation(format!(
                "Unsupported TGV cadence {interval_ms} ms; expected 100 ms (10 Hz) or 40 ms (25 Hz)"
            )));
        }
    };
    if let Some(declared_interval) = filename_tgv_interval_ms(path)? {
        if declared_interval != cadence.interval_ms {
            return Err(AppError::Validation(format!(
                "TGV filename cadence is {} ms but measured clocks use {} ms",
                declared_interval, cadence.interval_ms
            )));
        }
    }
    Ok(cadence)
}

pub(super) fn parse_match_preflight(path: &Path) -> AppResult<PreflightMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = PreflightMetadata::default();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Match" => {
                let attrs = attr_map(&event);
                result.match_id = attrs.get("IdMatch").cloned();
                result.match_date = attrs.get("DateAndTime").cloned();
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                match attrs.get("Type").map(String::as_str) {
                    Some("HomeTeam") => result.home_team = attrs.get("Name").cloned(),
                    Some("AwayTeam") => result.away_team = attrs.get("Name").cloned(),
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Ok(result)
}

pub(super) fn parse_match_roster(path: &Path) -> AppResult<ParsedProviderMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = ParsedProviderMetadata::default();
    let mut current_team: Option<ProviderTeamMetadata> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                let side = match attrs.get("Type").map(String::as_str) {
                    Some("HomeTeam") => Some("Home"),
                    Some("AwayTeam") => Some("Away"),
                    _ => None,
                };
                current_team = side.map(|side| ProviderTeamMetadata {
                    team_id: attrs.get("IdTeam").cloned().unwrap_or_default(),
                    side: side.to_string(),
                    name: attrs.get("Name").filter(|value| !value.is_empty()).cloned(),
                });
                if let Some(team) = current_team.as_ref() {
                    result.teams.push(team.clone());
                }
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Actor" => {
                let Some(team) = current_team.as_ref() else {
                    continue;
                };
                let attrs = attr_map(&event);
                if attrs
                    .get("Occupation")
                    .is_none_or(|value| value != "Player")
                {
                    continue;
                }
                let Some(player_id) = attrs.get("IdActor").cloned() else {
                    continue;
                };
                let name = [
                    attrs
                        .get("UsualFirstName")
                        .filter(|value| !value.is_empty()),
                    attrs.get("NickName").filter(|value| !value.is_empty()),
                ]
                .into_iter()
                .flatten()
                .cloned()
                .collect::<Vec<_>>()
                .join(" ");
                let position = attrs.get("Position").cloned();
                let jersey = attrs
                    .get("JerseyNumber")
                    .and_then(|value| value.parse().ok());
                let is_goalkeeper = position
                    .as_ref()
                    .is_some_and(|value| value.to_lowercase().contains("goalkeeper"));
                result.players.push(ProviderPlayerMetadata {
                    player_id: player_id.clone(),
                    team_id: team.team_id.clone(),
                    side: team.side.clone(),
                    name: (!name.is_empty()).then_some(name.clone()),
                    jersey,
                    is_goalkeeper,
                });
                result.roster.push(ProviderRosterEntry {
                    roster_entry_id: format!("opta_match:{player_id}"),
                    source_system: "opta_match".to_string(),
                    source_player_id: player_id.clone(),
                    canonical_player_id: Some(player_id),
                    team_id: team.team_id.clone(),
                    side: team.side.clone(),
                    display_name: (!name.is_empty()).then_some(name),
                    jersey,
                    position,
                    is_starting: attrs
                        .get("Status")
                        .map(|value| value.eq_ignore_ascii_case("Start")),
                    is_goalkeeper,
                    active_from_period_id: None,
                    active_from_ms: None,
                    active_to_period_id: None,
                    active_to_ms: None,
                    provenance_json: json!({"source": "opta_match"}).to_string(),
                });
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Team" => {
                current_team = None;
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(result)
}

/// Period bounds in the source's own clock. Canonical frame ids are deliberately
/// absent: `stream_tgv` inserts gap-fill frames for dropped source frames, so a
/// line index is not a canonical frame id once a feed drops anything. The import
/// pipeline backfills the ids from the frames it actually persisted
/// (`reconcile_provider_period_frame_bounds`), exactly as the TRACAB adapter,
/// which has always left them empty here.
pub(super) fn parse_tgv_periods(path: &Path) -> AppResult<Vec<ProviderPeriodMetadata>> {
    #[derive(Debug)]
    struct Bounds {
        start_epoch: i64,
        end_epoch: i64,
        start_period_time_ms: i64,
        end_period_time_ms: i64,
    }

    let file = File::open(path)?;
    let mut periods = BTreeMap::<i32, Bounds>::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let prefix = line.split(':').next().unwrap_or_default();
        let mut prefix_parts = prefix.split(';');
        let epoch = prefix_parts
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV epoch".to_string()))?;
        let clock = prefix_parts.next().unwrap_or_default();
        let mut clock_fields = clock.split(',');
        let period_time_ms = clock_fields
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV period clock".to_string()))?;
        let period_id = clock_fields
            .next()
            .and_then(|value| value.parse::<i32>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV period ID".to_string()))?;
        periods
            .entry(period_id)
            .and_modify(|bounds| {
                bounds.end_epoch = epoch;
                bounds.end_period_time_ms = period_time_ms;
            })
            .or_insert(Bounds {
                start_epoch: epoch,
                end_epoch: epoch,
                start_period_time_ms: period_time_ms,
                end_period_time_ms: period_time_ms,
            });
    }

    Ok(periods
        .into_iter()
        .map(|(period_id, bounds)| ProviderPeriodMetadata {
            period_id,
            source_period_id: period_id.to_string(),
            start_frame_id: None,
            end_frame_id: None,
            start_provider_frame_id: Some(bounds.start_epoch.to_string()),
            end_provider_frame_id: Some(bounds.end_epoch.to_string()),
            start_period_time_ms: bounds.start_period_time_ms,
            end_period_time_ms: Some(bounds.end_period_time_ms),
            start_absolute_timestamp_ms: Some(bounds.start_epoch),
            end_absolute_timestamp_ms: Some(bounds.end_epoch),
            is_playing_period: true,
            provenance_json: json!({"source": "tgv_period_clock"}).to_string(),
        })
        .collect())
}

pub(super) fn parse_match_pitch_dimensions(path: &Path) -> AppResult<(f64, f64, bool)> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Match" =>
            {
                let attrs = attr_map(&event);
                let length = ["PitchLength", "FieldLength", "PitchSizeX"]
                    .iter()
                    .find_map(|key| attrs.get(*key).and_then(|value| value.parse().ok()));
                let width = ["PitchWidth", "FieldWidth", "PitchSizeY"]
                    .iter()
                    .find_map(|key| attrs.get(*key).and_then(|value| value.parse().ok()));
                return Ok(match (length, width) {
                    (Some(length), Some(width)) => {
                        let dimensions_are_centimetres = length > 1_000.0 && width > 1_000.0;
                        let dimensions_are_metres = length <= 200.0 && width <= 200.0;
                        if !dimensions_are_centimetres && !dimensions_are_metres {
                            return Err(AppError::Validation(format!(
                                "Ambiguous Match pitch dimensions {length} x {width}"
                            )));
                        }
                        let (length_m, width_m) = if dimensions_are_centimetres {
                            (length / 100.0, width / 100.0)
                        } else {
                            (length, width)
                        };
                        if !(80.0..=130.0).contains(&length_m) || !(40.0..=100.0).contains(&width_m)
                        {
                            return Err(AppError::Validation(format!(
                                "Invalid Match pitch dimensions {length_m} x {width_m} m"
                            )));
                        }
                        (length_m, width_m, true)
                    }
                    _ => (105.0, 68.0, false),
                });
            }
            Ok(Event::Eof) => return Ok((105.0, 68.0, false)),
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
}

pub(super) fn parse_match_events(
    path: &Path,
    direction_flips: &HashMap<i32, bool>,
) -> AppResult<ParsedProviderEvents> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut current_period = 0;
    let mut current_team: Option<(String, String)> = None;
    let mut actor_team = HashMap::new();
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                if let (Some(id), Some(kind)) = (attrs.get("IdTeam"), attrs.get("Type")) {
                    let side = match kind.as_str() {
                        "HomeTeam" => "Home",
                        "AwayTeam" => "Away",
                        _ => "",
                    };
                    if !side.is_empty() {
                        current_team = Some((id.clone(), side.to_string()));
                    }
                }
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Team" => {
                current_team = None;
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Actor" => {
                if let Some((team_id, side)) = current_team.as_ref() {
                    let attrs = attr_map(&event);
                    if attrs
                        .get("Occupation")
                        .is_some_and(|value| value == "Player")
                    {
                        if let Some(actor_id) = attrs.get("IdActor") {
                            actor_team.insert(actor_id.clone(), (team_id.clone(), side.clone()));
                        }
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"EventsHalf" => {
                current_period = attr_map(&event)
                    .get("IdHalf")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Event" => {
                let attrs = attr_map(&event);
                let (flip, _) = period_direction_flip(direction_flips, current_period);
                finalize_match_event(
                    attrs,
                    current_period,
                    flip,
                    &actor_team,
                    &mut raw,
                    &mut canonical,
                    &mut unmapped,
                );
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    enrich_passes_from_receptions(&mut canonical);
    Ok(ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    })
}

pub(super) fn finalize_match_event(
    attrs: HashMap<String, String>,
    period_id: i32,
    flip_coordinates: bool,
    actor_team: &HashMap<String, (String, String)>,
    raw: &mut Vec<RawProviderEvent>,
    canonical: &mut Vec<CanonicalProviderEvent>,
    unmapped: &mut BTreeSet<String>,
) {
    let ordinal = raw.len() as i64;
    let source_event_id = format!("{period_id}-{ordinal}");
    let original_type = attrs.get("EventName").cloned().unwrap_or_default();
    let period_time_ms = attrs
        .get("Time")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let player_id = attrs
        .get("IdActor1")
        .filter(|value| !value.is_empty())
        .cloned();
    let team_id = player_id
        .as_ref()
        .and_then(|id| actor_team.get(id))
        .map(|(id, _)| id.clone());
    raw.push(RawProviderEvent {
        source_event_id: source_event_id.clone(),
        ordinal,
        period_id,
        period_time_ms,
        original_type: original_type.clone(),
        team_id: team_id.clone(),
        player_id: player_id.clone(),
        raw_payload: serde_json::to_string(&attrs).unwrap_or_else(|_| "{}".to_string()),
    });

    let duel_type = attrs.get("DuelType").cloned().unwrap_or_default();
    let mapping = match original_type.as_str() {
        "Pass" => Some((CanonicalEventType::Pass, None)),
        "Cross" => Some((CanonicalEventType::Pass, Some("cross".to_string()))),
        "Pass assist" => Some((CanonicalEventType::Pass, Some("assist".to_string()))),
        "Shot on target" => Some((CanonicalEventType::Shot, Some("on_target".to_string()))),
        "Shot not on target" => Some((CanonicalEventType::Shot, Some("off_target".to_string()))),
        "Goal" => Some((CanonicalEventType::Shot, Some("goal".to_string()))),
        // Real Match XML feeds spell this "Own Goal"; the lowercase form is
        // kept for bundles written against the earlier mapping.
        "Own Goal" | "Own goal" => Some((CanonicalEventType::OwnGoal, None)),
        "Running with ball" if duel_type.is_empty() => Some((CanonicalEventType::Carry, None)),
        "Running with ball" => Some((
            CanonicalEventType::Dribble,
            Some(duel_type.to_lowercase().replace(' ', "_")),
        )),
        "Reception" => Some((CanonicalEventType::Reception, None)),
        "Tackle" => Some((CanonicalEventType::Tackle, None)),
        "Interception" => Some((
            CanonicalEventType::Recovery,
            Some("interception".to_string()),
        )),
        "Ball recovery" => Some((
            CanonicalEventType::Recovery,
            Some("ball_recovery".to_string()),
        )),
        "Clearance" => Some((CanonicalEventType::Clearance, None)),
        "Clearance uncontrolled" => Some((
            CanonicalEventType::Clearance,
            Some("uncontrolled".to_string()),
        )),
        _ => None,
    };
    let Some((event_type, subtype)) = mapping else {
        unmapped.insert(original_type);
        return;
    };
    let mut start_x = value_f64(&attrs, "LocationX").map(|value| value / 100.0);
    let mut start_y = value_f64(&attrs, "LocationY").map(|value| value / 100.0);
    if flip_coordinates {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
    }
    let mut event = base_canonical(CanonicalSeed {
        ordinal,
        source_event_id,
        event_type,
        subtype,
        period_id,
        period_time_ms,
        team_id,
        player_id,
        start_x,
        start_y,
    });
    event.opponent_id = attrs
        .get("IdActor2")
        .filter(|value| !value.is_empty())
        .cloned();
    // `is_successful` means the same as in the F24 adapter: a shot succeeds
    // only by scoring, a pass by reaching a team-mate. `Blocked="False"` says
    // neither — a shot wide is not blocked either — so it decides nothing here;
    // an unblocked pass is settled by the reception that follows it, in
    // `enrich_passes_from_receptions`. The attribute itself stays in the facets.
    let blocked = attrs.get("Blocked").is_some_and(|value| value == "True");
    event.outcome = match event.event_type {
        CanonicalEventType::Shot => Some(original_type == "Goal"),
        CanonicalEventType::OwnGoal => Some(true),
        CanonicalEventType::Pass if blocked => Some(false),
        CanonicalEventType::Pass if original_type == "Pass assist" => Some(true),
        _ => None,
    };
    let mut facets = Map::new();
    for key in [
        "DuelType",
        "DuelInitiative",
        "DuelWinner",
        "BodyPart",
        "PhaseType",
        "StartOfPlay",
        "AssistType",
        "Blocked",
    ] {
        if let Some(value) = attrs.get(key).filter(|value| !value.is_empty()) {
            facets.insert(key.to_string(), Value::String(value.clone()));
        }
    }
    event.facets_json = Value::Object(facets).to_string();
    canonical.push(event);
}

pub(super) fn enrich_passes_from_receptions(events: &mut [CanonicalProviderEvent]) {
    for index in 0..events.len() {
        if events[index].event_type != CanonicalEventType::Pass || events[index].end_x.is_some() {
            continue;
        }
        let period = events[index].period_id;
        let time = events[index].period_time_ms;
        let team = events[index].team_id.clone();
        let candidate = events
            .get(index + 1)
            .filter(|event| {
                event.period_id == period
                    && (0..=8_000).contains(&(event.period_time_ms - time))
                    && event.event_type == CanonicalEventType::Reception
                    && event.team_id == team
            })
            .map(|event| {
                (
                    event.player_id.clone(),
                    event.start_x,
                    event.start_y,
                    event.event_id,
                )
            });
        if let Some((receiver, x, y, reception_id)) = candidate {
            events[index].receiver_id = receiver;
            events[index].end_x = x;
            events[index].end_y = y;
            // A team-mate received it. A pass the feed marked blocked keeps
            // that verdict; one with no reception stays unknown, because the
            // feed does not record every reception.
            let outcome_derived = events[index].outcome.is_none();
            if outcome_derived {
                events[index].outcome = Some(true);
            }
            events[index].provenance_json = json!({
                "type": "provided",
                "time": "provided",
                "start": "provided",
                "end": "derived",
                "receiver": "derived",
                "outcome": if outcome_derived { "derived" } else { "provided" },
                "derivation": "next_same_team_reception",
                "reception_event_id": reception_id
            })
            .to_string();
        }
    }
}

pub(super) fn stream_tgv<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let expected_interval_ms = match bundle.kind {
        ProviderBundleKind::OptaMatchTgv10 => 100,
        ProviderBundleKind::OptaMatchTgv25 => 40,
        _ => {
            return Err(AppError::Validation(
                "TGV stream requires a Match/TGV adapter".to_string(),
            ));
        }
    };
    let measured_interval_ms = (1_000.0 / bundle.preflight.frame_rate).round() as i64;
    if measured_interval_ms != expected_interval_ms {
        return Err(AppError::Validation(format!(
            "TGV adapter expects {expected_interval_ms} ms but preflight records \
             {measured_interval_ms} ms"
        )));
    }
    let match_path = bundle
        .match_xml
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
    let (pitch_length_m, pitch_width_m, _) = parse_match_pitch_dimensions(match_path)?;
    let tracking_path = bundle
        .tgv_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
    let direction_flips = tgv_period_direction_flips(tracking_path, pitch_length_m, None)?;
    let match_metadata = parse_match_roster(match_path)?;
    let home_team_id = match_metadata
        .teams
        .iter()
        .find(|team| team.side == "Home")
        .map(|team| team.team_id.clone())
        .unwrap_or_else(|| "Home".to_string());
    let away_team_id = match_metadata
        .teams
        .iter()
        .find(|team| team.side == "Away")
        .map(|team| team.team_id.clone())
        .unwrap_or_else(|| "Away".to_string());
    let file = File::open(
        bundle
            .tgv_tracking
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?,
    )?;
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    let mut stats = TrackingStreamStats::default();
    let mut first_epoch: Option<i64> = None;
    let mut previous_epoch: Option<i64> = None;
    let mut previous_period_id = None;
    let mut previous_period_time_ms = None;
    let mut period_transition_count = 0;
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let _prefix = sections.next().unwrap_or_default();
        let actors = sections.next().unwrap_or_default();
        let ball_text = sections.next().unwrap_or_default();
        let (epoch, period_time_ms, period_id) = parse_tgv_clock(&line)?;
        // Periods 3-5 are extra time and penalties. Rejecting them made every
        // knockout-stage TGV file unimportable, so the stream now accepts any
        // regulation-or-later period and only insists that they arrive in order.
        if !matches!(period_id, 1..=MAX_TGV_PERIOD_ID) {
            return Err(AppError::Validation(format!(
                "Unexpected TGV period ID {period_id}"
            )));
        }
        if let (Some(previous_epoch), Some(previous_period), Some(previous_period_time)) =
            (previous_epoch, previous_period_id, previous_period_time_ms)
        {
            let epoch_delta = epoch - previous_epoch;
            if epoch_delta <= 0 {
                return Err(AppError::Validation(
                    "TGV epochs must be strictly increasing".to_string(),
                ));
            }
            if period_id == previous_period {
                let clock_delta = period_time_ms - previous_period_time;
                if epoch_delta != clock_delta || epoch_delta % expected_interval_ms != 0 {
                    return Err(AppError::Validation(format!(
                        "TGV cadence changed: epoch delta {epoch_delta} ms, \
                         period-clock delta {clock_delta} ms, \
                         expected a multiple of {expected_interval_ms} ms"
                    )));
                }
                // Dropped frames are a normal tracking-feed artefact: keep the
                // timeline continuous with empty gap-fill frames instead of
                // rejecting the whole match, exactly as the TRACAB stream does.
                let missing = epoch_delta / expected_interval_ms - 1;
                if missing > MAX_GAP_FILL_FRAMES {
                    return Err(AppError::Validation(format!(
                        "TGV gap of {missing} frames exceeds the {MAX_GAP_FILL_FRAMES} \
                         frame limit; the source clock is unusable"
                    )));
                }
                let base_epoch = *first_epoch.get_or_insert(previous_epoch);
                for step in 1..=missing {
                    let offset = step * expected_interval_ms;
                    let missing_epoch = previous_epoch + offset;
                    let gap_fill = ProviderFrameSample {
                        frame_id: stats.frame_count + batch.len() as i64,
                        provider_frame_id: missing_epoch.to_string(),
                        timestamp_ms: missing_epoch - base_epoch,
                        absolute_timestamp_ms: Some(missing_epoch),
                        period_id,
                        period_time_ms: previous_period_time + offset,
                        ball_status: None,
                        ball_possession: None,
                        is_gap_fill: true,
                        players: Vec::new(),
                        ball: None,
                    };
                    push_tracking_frame(gap_fill, &mut batch, &mut stats, &mut append_batch)?;
                }
            } else {
                period_transition_count += 1;
                if period_id != previous_period + 1
                    || !(0..=expected_interval_ms).contains(&period_time_ms)
                {
                    return Err(AppError::Validation(format!(
                        "Invalid TGV period transition {previous_period}->{period_id} \
                         at period clock {period_time_ms} ms"
                    )));
                }
            }
        }
        previous_epoch = Some(epoch);
        previous_period_id = Some(period_id);
        previous_period_time_ms = Some(period_time_ms);
        let (flip, _) = period_direction_flip(&direction_flips, period_id);
        let base_epoch = *first_epoch.get_or_insert(epoch);
        let mut players = Vec::with_capacity(22);
        for actor in actors.split(';').filter(|value| !value.is_empty()) {
            let fields = actor.split(',').collect::<Vec<_>>();
            if fields.len() < 5 {
                continue;
            }
            let (team_id, is_goalkeeper) = match fields[0] {
                "0" => (home_team_id.as_str(), false),
                "1" => (away_team_id.as_str(), false),
                "3" => (home_team_id.as_str(), true),
                "4" => (away_team_id.as_str(), true),
                _ => continue,
            };
            let Some(mut x) = fields[3]
                .parse::<f64>()
                .ok()
                .map(|value| value - pitch_length_m / 2.0)
            else {
                continue;
            };
            let Some(mut y) = fields[4]
                .parse::<f64>()
                .ok()
                .map(|value| value - pitch_width_m / 2.0)
            else {
                continue;
            };
            if flip {
                x = -x;
                y = -y;
            }
            players.push(ProviderPlayerSample {
                player_id: fields[1].to_string(),
                team_id: team_id.to_string(),
                jersey: fields[2].parse().ok(),
                is_goalkeeper,
                x,
                y,
            });
        }
        let ball_fields = ball_text
            .trim_end_matches(';')
            .split(',')
            .collect::<Vec<_>>();
        let ball = if ball_fields.len() >= 3 {
            ball_fields[0]
                .parse::<f64>()
                .ok()
                .zip(ball_fields[1].parse::<f64>().ok())
                .map(|(source_x, source_y)| {
                    let mut x = source_x - pitch_length_m / 2.0;
                    let mut y = source_y - pitch_width_m / 2.0;
                    if flip {
                        x = -x;
                        y = -y;
                    }
                    BallPosition {
                        x,
                        y,
                        z: ball_fields[2].parse().ok(),
                    }
                })
        } else {
            None
        };
        let frame = ProviderFrameSample {
            frame_id: stats.frame_count + batch.len() as i64,
            provider_frame_id: epoch.to_string(),
            timestamp_ms: epoch - base_epoch,
            absolute_timestamp_ms: Some(epoch),
            period_id,
            period_time_ms,
            ball_status: None,
            ball_possession: None,
            is_gap_fill: false,
            players,
            ball,
        };
        push_tracking_frame(frame, &mut batch, &mut stats, &mut append_batch)?;
    }
    if !batch.is_empty() {
        update_stats(&mut stats, &batch);
        append_batch(&batch)?;
    }
    // A full match always contains at least the first-to-second-half break.
    // Extra time and penalties add further transitions, so only the absence of
    // any transition still means the file is a fragment rather than a match.
    if stats.frame_count > 0 && period_transition_count == 0 {
        return Err(AppError::Validation(
            "Expected at least one TGV period transition, found none".to_string(),
        ));
    }
    Ok(stats)
}

/// Teams, players, periods and transforms for a Match XML + TGV bundle.
///
/// Everything except the period orientation comes from the Match XML; the
/// orientation is inferred from the tracking stream.
pub(super) fn parse_metadata(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderMetadata> {
    let match_path = bundle
        .match_xml
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
    let mut result = parse_match_roster(match_path)?;
    if result.roster.is_empty() {
        result.roster = roster_from_players(&result.players, "opta_match", true);
    }
    let tracking_path = bundle
        .tgv_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
    result.periods = parse_tgv_periods(tracking_path)?;
    let (pitch_length, pitch_width, provided) = parse_match_pitch_dimensions(match_path)?;
    let direction_flips =
        tgv_period_direction_flips(tracking_path, pitch_length, Some(result.periods.len()))?;
    result.transforms = match_tgv_transforms(
        pitch_length,
        pitch_width,
        &result.periods,
        provided,
        &direction_flips,
    );
    Ok(result)
}

/// Match XML events, oriented with the same per-period flips the tracking
/// stream is normalised by.
pub(super) fn parse_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    let match_path = bundle
        .match_xml
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
    let tracking_path = bundle
        .tgv_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
    let (pitch_length, _, _) = parse_match_pitch_dimensions(match_path)?;
    // Events and tracking must share one orientation, so both read the
    // same inferred per-period flips instead of assuming period 2.
    let direction_flips = tgv_period_direction_flips(tracking_path, pitch_length, None)?;
    parse_match_events(match_path, &direction_flips)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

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
    fn match_own_goal_is_mapped_in_the_spelling_real_feeds_use() {
        for name in ["Own Goal", "Own goal"] {
            let mut raw = Vec::new();
            let mut canonical = Vec::new();
            let mut unmapped = BTreeSet::new();
            finalize_match_event(
                HashMap::from([
                    ("EventName".to_string(), name.to_string()),
                    ("Time".to_string(), "100".to_string()),
                    ("IdActor1".to_string(), "home-9".to_string()),
                ]),
                1,
                false,
                &HashMap::from([(
                    "home-9".to_string(),
                    ("home".to_string(), "Home".to_string()),
                )]),
                &mut raw,
                &mut canonical,
                &mut unmapped,
            );
            assert!(unmapped.is_empty(), "{name} fell through to unmapped");
            assert_eq!(canonical[0].event_type, CanonicalEventType::OwnGoal);
        }
    }

    /// The canonical events of a first half holding `events`, each given as
    /// `(EventName, actor, Blocked)`, 500 ms apart.
    fn match_half(events: &[(&str, &str, &str)]) -> Vec<CanonicalProviderEvent> {
        let actor_team = HashMap::from([
            ("h9".to_string(), ("home".to_string(), "Home".to_string())),
            ("h7".to_string(), ("home".to_string(), "Home".to_string())),
            ("a4".to_string(), ("away".to_string(), "Away".to_string())),
        ]);
        let mut raw = Vec::new();
        let mut canonical = Vec::new();
        let mut unmapped = BTreeSet::new();
        for (index, (name, actor, blocked)) in events.iter().enumerate() {
            finalize_match_event(
                HashMap::from([
                    ("EventName".to_string(), name.to_string()),
                    ("Time".to_string(), (index * 500).to_string()),
                    ("IdActor1".to_string(), actor.to_string()),
                    ("Blocked".to_string(), blocked.to_string()),
                    ("LocationX".to_string(), "0".to_string()),
                    ("LocationY".to_string(), "0".to_string()),
                ]),
                1,
                false,
                &actor_team,
                &mut raw,
                &mut canonical,
                &mut unmapped,
            );
        }
        assert!(unmapped.is_empty(), "{unmapped:?}");
        enrich_passes_from_receptions(&mut canonical);
        canonical
    }

    #[test]
    fn a_shot_succeeds_only_by_scoring() {
        let outcomes: Vec<Option<bool>> = match_half(&[
            ("Goal", "h9", ""),
            ("Shot on target", "h9", "False"),
            // Not blocked, and not a success either: it missed.
            ("Shot not on target", "h9", "False"),
            ("Shot not on target", "h9", "True"),
            ("Own Goal", "a4", ""),
        ])
        .iter()
        .map(|event| event.outcome)
        .collect();
        assert_eq!(
            outcomes,
            vec![
                Some(true),
                Some(false),
                Some(false),
                Some(false),
                Some(true)
            ]
        );
    }

    #[test]
    fn a_pass_succeeds_when_a_team_mate_receives_it() {
        let events = match_half(&[
            ("Pass", "h9", ""),
            ("Reception", "h7", ""),
            // Nobody on record received this one: unknown, not failed.
            ("Pass", "h7", ""),
            ("Reception", "a4", ""),
            ("Cross", "h9", "False"),
            ("Reception", "h7", ""),
            // Blocked stays blocked whatever is keyed after it.
            ("Cross", "h9", "True"),
            ("Reception", "h7", ""),
            ("Cross", "h9", "False"),
            ("Clearance", "a4", ""),
            ("Pass assist", "h7", ""),
        ]);
        let outcome = |index: usize| events[index].outcome;
        assert_eq!(outcome(0), Some(true));
        assert_eq!(events[0].receiver_id.as_deref(), Some("h7"));
        assert_eq!(outcome(2), None);
        assert_eq!(outcome(4), Some(true));
        assert_eq!(outcome(6), Some(false));
        assert_eq!(outcome(8), None);
        assert_eq!(outcome(10), Some(true));
        // Receptions and clearances carry no outcome of their own.
        assert_eq!((outcome(1), outcome(9)), (None, None));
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
}
