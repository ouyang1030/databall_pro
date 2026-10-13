//! The Opta F24/F7 + TRACAB adapter.
//!
//! Three files describe one match from three angles: F24 the events, F7 the
//! roster and team names, TRACAB the tracking stream and its own metadata. The
//! frame clock comes from TRACAB, the event clock from F24's period minutes,
//! and reconciling the two is what most of this module is about.

use super::*;

#[derive(Debug, Default)]
pub(super) struct TracabMetadata {
    pub(super) match_id: Option<String>,
    pub(super) frame_rate: f64,
    pub(super) pitch_x: f64,
    pub(super) pitch_y: f64,
    pub(super) periods: Vec<(i32, i64, i64)>,
    pub(super) home_team_id: Option<String>,
    pub(super) away_team_id: Option<String>,
    pub(super) home_by_jersey: HashMap<i32, String>,
    pub(super) away_by_jersey: HashMap<i32, String>,
}

#[derive(Debug)]
pub(super) struct F7RosterSeed {
    pub(super) player_id: String,
    pub(super) team_id: String,
    pub(super) jersey: Option<i32>,
    pub(super) position: Option<String>,
    pub(super) status: Option<String>,
    pub(super) active_from_period_id: Option<i32>,
    pub(super) active_from_ms: Option<i64>,
    pub(super) active_to_period_id: Option<i32>,
    pub(super) active_to_ms: Option<i64>,
}

pub(super) fn parse_f7_match_id(path: &Path) -> AppResult<Option<String>> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"SoccerDocument" =>
            {
                return Ok(attr_map(&event)
                    .get("uID")
                    .map(|value| value.trim_start_matches('f').to_string()));
            }
            Ok(Event::Eof) => return Ok(None),
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
}

pub(super) fn parse_f24_preflight(path: &Path) -> AppResult<PreflightMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Game" =>
            {
                let attrs = attr_map(&event);
                return Ok(PreflightMetadata {
                    match_id: attrs.get("id").cloned(),
                    home_team: attrs.get("home_team_name").cloned(),
                    away_team: attrs.get("away_team_name").cloned(),
                    match_date: attrs.get("game_date_local").cloned(),
                });
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Err(AppError::InvalidFormat(
        "F24 Game metadata was not found".to_string(),
    ))
}

pub(super) fn parse_tracab_metadata(path: &Path) -> AppResult<TracabMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = TracabMetadata {
        frame_rate: 25.0,
        pitch_x: 105.0,
        pitch_y: 68.0,
        ..TracabMetadata::default()
    };
    let mut team = "";
    let mut player_id = None;
    let mut jersey = None;
    let mut current_text_target = "";
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"match" => {
                    let attrs = attr_map(&event);
                    result.match_id = attrs.get("iId").cloned();
                    result.frame_rate = attrs
                        .get("iFrameRateFps")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(25.0);
                    result.pitch_x = attrs
                        .get("fPitchXSizeMeters")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(105.0);
                    result.pitch_y = attrs
                        .get("fPitchYSizeMeters")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(68.0);
                }
                b"HomeTeam" => team = "Home",
                b"AwayTeam" => team = "Away",
                b"Player" => {
                    player_id = None;
                    jersey = None;
                }
                b"PlayerId" => current_text_target = "id",
                b"JerseyNo" => current_text_target = "jersey",
                b"TeamId" => current_text_target = "team_id",
                _ => {}
            },
            Ok(Event::Empty(event)) if event.name().as_ref() == b"period" => {
                let attrs = attr_map(&event);
                let id = attrs
                    .get("iId")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let start = attrs
                    .get("iStartFrame")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let end = attrs
                    .get("iEndFrame")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                if start > 0 && end >= start {
                    result.periods.push((id, start, end));
                }
            }
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).into_owned();
                if current_text_target == "id" {
                    player_id = Some(value);
                } else if current_text_target == "jersey" {
                    jersey = value.parse().ok();
                } else if current_text_target == "team_id" {
                    if team == "Home" {
                        result.home_team_id = Some(value);
                    } else if team == "Away" {
                        result.away_team_id = Some(value);
                    }
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                b"Player" => {
                    if let (Some(id), Some(number)) = (player_id.take(), jersey.take()) {
                        if team == "Home" {
                            result.home_by_jersey.insert(number, id);
                        } else if team == "Away" {
                            result.away_by_jersey.insert(number, id);
                        }
                    }
                }
                b"HomeTeam" | b"AwayTeam" => team = "",
                b"PlayerId" | b"JerseyNo" | b"TeamId" => current_text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Ok(result)
}

pub(super) fn parse_tracab_roster(
    path: &Path,
    metadata: &TracabMetadata,
) -> AppResult<ParsedProviderMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = ParsedProviderMetadata::default();
    let mut side = String::new();
    let mut team_id = String::new();
    let mut team_name = None;
    let mut player_id = None;
    let mut jersey = None;
    let mut first_name = None;
    let mut last_name = None;
    let mut start_frame = None;
    let mut end_frame = None;
    let mut text_target = "";

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"HomeTeam" => {
                    side = "Home".to_string();
                    team_id.clear();
                    team_name = None;
                }
                b"AwayTeam" => {
                    side = "Away".to_string();
                    team_id.clear();
                    team_name = None;
                }
                b"Player" => {
                    player_id = None;
                    jersey = None;
                    first_name = None;
                    last_name = None;
                    start_frame = None;
                    end_frame = None;
                }
                b"TeamId" => text_target = "team_id",
                b"LongName" => text_target = "team_name",
                b"PlayerId" => text_target = "player_id",
                b"JerseyNo" => text_target = "jersey",
                b"FirstName" => text_target = "first_name",
                b"LastName" => text_target = "last_name",
                b"StartFrameCount" => text_target = "start_frame",
                b"EndFrameCount" => text_target = "end_frame",
                _ => {}
            },
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).trim().to_string();
                match text_target {
                    "team_id" => team_id = value,
                    "team_name" => {
                        if !value.is_empty() {
                            team_name = Some(value);
                        }
                    }
                    "player_id" => player_id = Some(value),
                    "jersey" => jersey = value.parse().ok(),
                    "first_name" => {
                        if !value.is_empty() {
                            first_name = Some(value);
                        }
                    }
                    "last_name" => {
                        if !value.is_empty() {
                            last_name = Some(value);
                        }
                    }
                    "start_frame" => start_frame = value.parse().ok(),
                    "end_frame" => end_frame = value.parse().ok(),
                    _ => {}
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                // TRACAB lists the match officials as `<Player>` entries of a
                // `<Referees>` block after the two teams. Only a player inside
                // a team block belongs to a roster.
                b"Player" if side.is_empty() => {
                    player_id = None;
                }
                b"Player" => {
                    if let Some(player_id) = player_id.take() {
                        let name = [first_name.take(), last_name.take()]
                            .into_iter()
                            .flatten()
                            .collect::<Vec<_>>()
                            .join(" ");
                        result.players.push(ProviderPlayerMetadata {
                            player_id: player_id.clone(),
                            team_id: team_id.clone(),
                            side: side.clone(),
                            name: (!name.is_empty()).then_some(name.clone()),
                            jersey,
                            is_goalkeeper: false,
                        });
                        let active_from =
                            start_frame.and_then(|frame| tracab_frame_period_time(metadata, frame));
                        let active_to =
                            end_frame.and_then(|frame| tracab_frame_period_time(metadata, frame));
                        result.roster.push(ProviderRosterEntry {
                            roster_entry_id: format!("tracab:{player_id}"),
                            source_system: "tracab".to_string(),
                            source_player_id: player_id.clone(),
                            canonical_player_id: Some(player_id),
                            team_id: team_id.clone(),
                            side: side.clone(),
                            display_name: (!name.is_empty()).then_some(name),
                            jersey,
                            position: None,
                            is_starting: start_frame.map(|frame| {
                                metadata
                                    .periods
                                    .first()
                                    .is_some_and(|(_, start, _)| frame <= *start)
                            }),
                            is_goalkeeper: false,
                            active_from_period_id: active_from.map(|(period, _)| period),
                            active_from_ms: active_from.map(|(_, time)| time),
                            active_to_period_id: active_to.map(|(period, _)| period),
                            active_to_ms: active_to.map(|(_, time)| time),
                            provenance_json: json!({
                                "source": "tracab_metadata",
                                "start_frame": start_frame,
                                "end_frame": end_frame
                            })
                            .to_string(),
                        });
                    }
                }
                b"HomeTeam" | b"AwayTeam" => {
                    if !team_id.is_empty() {
                        result.teams.push(ProviderTeamMetadata {
                            team_id: team_id.clone(),
                            side: side.clone(),
                            name: team_name.take(),
                        });
                    }
                    side.clear();
                    team_id.clear();
                }
                b"TeamId" | b"LongName" | b"PlayerId" | b"JerseyNo" | b"FirstName"
                | b"LastName" | b"StartFrameCount" | b"EndFrameCount" => text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(result)
}

pub(super) fn tracab_frame_period_time(
    metadata: &TracabMetadata,
    frame: i64,
) -> Option<(i32, i64)> {
    metadata
        .periods
        .iter()
        .find(|(_, start, end)| frame >= *start && frame <= *end)
        .map(|(period_id, start, _)| {
            (
                *period_id,
                (((frame - start) as f64 / metadata.frame_rate) * 1000.0).round() as i64,
            )
        })
}

pub(super) fn parse_f7_roster(path: &Path) -> AppResult<ParsedProviderMetadata> {
    let mut reader = Reader::from_reader(BufReader::new(File::open(path)?));
    reader.config_mut().trim_text(true);
    let mut buffer = Vec::new();
    let mut team_sides = HashMap::<String, String>::new();
    let mut team_names = HashMap::<String, String>::new();
    let mut player_teams = HashMap::<String, String>::new();
    let mut player_names = HashMap::<String, String>::new();
    let mut roster = Vec::<F7RosterSeed>::new();
    let mut substitutions = Vec::<HashMap<String, String>>::new();
    let mut current_team_id = None;
    let mut current_match_team_id = None;
    let mut current_player_id = None;
    let mut player_name_parts = Vec::<String>::new();
    let mut text_target = "";

    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(event)) if event.name().as_ref() == b"TeamData" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("TeamRef").cloned() {
                    let side = attrs
                        .get("Side")
                        .map(|value| match value.to_lowercase().as_str() {
                            "home" | "hometeam" => "Home".to_string(),
                            "away" | "awayteam" => "Away".to_string(),
                            _ => value.clone(),
                        })
                        .unwrap_or_default();
                    if !side.is_empty() {
                        team_sides.insert(team_id.clone(), side);
                    }
                    current_match_team_id = Some(team_id);
                }
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"TeamData" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("TeamRef").cloned() {
                    let side = attrs
                        .get("Side")
                        .map(|value| match value.to_lowercase().as_str() {
                            "home" | "hometeam" => "Home".to_string(),
                            "away" | "awayteam" => "Away".to_string(),
                            _ => value.clone(),
                        })
                        .unwrap_or_default();
                    if !side.is_empty() {
                        team_sides.insert(team_id, side);
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                current_team_id = attr_map(&event).get("uID").cloned();
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("uID") {
                    if let Some(name) = attrs.get("Name").filter(|value| !value.is_empty()) {
                        team_names.insert(team_id.clone(), name.clone());
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Player" => {
                current_player_id = attr_map(&event).get("uID").cloned();
                player_name_parts.clear();
                if let (Some(team_id), Some(player_id)) =
                    (current_team_id.as_ref(), current_player_id.as_ref())
                {
                    player_teams.insert(player_id.clone(), team_id.clone());
                }
            }
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"MatchPlayer" =>
            {
                let attrs = attr_map(&event);
                if let (Some(player_id), Some(team_id)) = (
                    attrs.get("PlayerRef").cloned(),
                    attrs.get("TeamRef").cloned(),
                ) {
                    player_teams.entry(player_id).or_insert(team_id);
                }
                if let Some(player_id) = attrs.get("PlayerRef").cloned() {
                    let team_id = attrs
                        .get("TeamRef")
                        .cloned()
                        .or_else(|| current_match_team_id.clone())
                        .or_else(|| player_teams.get(&player_id).cloned())
                        .unwrap_or_default();
                    roster.push(F7RosterSeed {
                        player_id,
                        team_id,
                        jersey: attrs
                            .get("ShirtNumber")
                            .or_else(|| attrs.get("JerseyNumber"))
                            .and_then(|value| value.parse().ok()),
                        position: attrs.get("Position").cloned(),
                        status: attrs.get("Status").cloned(),
                        active_from_period_id: None,
                        active_from_ms: None,
                        active_to_period_id: None,
                        active_to_ms: None,
                    });
                }
            }
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Substitution" =>
            {
                substitutions.push(attr_map(&event));
            }
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"Name" if current_player_id.is_none() => text_target = "team_name",
                b"First" | b"Last" | b"Known" if current_player_id.is_some() => {
                    text_target = "player_name"
                }
                _ => {}
            },
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).trim().to_string();
                if !value.is_empty() {
                    match text_target {
                        "team_name" => {
                            if let Some(team_id) = current_team_id.as_ref() {
                                team_names.insert(team_id.clone(), value);
                            }
                        }
                        "player_name" => player_name_parts.push(value),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                b"TeamData" => current_match_team_id = None,
                b"Player" => {
                    if let Some(player_id) = current_player_id.take() {
                        let name = player_name_parts.join(" ");
                        if !name.is_empty() {
                            player_names.insert(player_id, name);
                        }
                    }
                    text_target = "";
                }
                b"Team" => {
                    current_team_id = None;
                    text_target = "";
                }
                b"Name" | b"First" | b"Last" | b"Known" => text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
        buffer.clear();
    }

    for substitution in substitutions {
        let period_id = substitution
            .get("Period")
            .or_else(|| substitution.get("PeriodId"))
            .and_then(|value| value.parse().ok())
            .unwrap_or(2);
        let raw_minutes = substitution
            .get("Min")
            .or_else(|| substitution.get("Time"))
            .and_then(|value| value.parse::<f64>().ok())
            .unwrap_or(0.0);
        let seconds = substitution
            .get("Sec")
            .and_then(|value| value.parse::<f64>().ok())
            .unwrap_or(0.0);
        let period_start_minutes = f24_period_start_minutes(period_id);
        let period_minutes = if raw_minutes >= period_start_minutes {
            raw_minutes - period_start_minutes
        } else {
            raw_minutes
        };
        let period_time_ms = (period_minutes * 60_000.0 + seconds * 1000.0).round() as i64;
        if let Some(player_id) = substitution
            .get("SubOn")
            .or_else(|| substitution.get("PlayerOnRef"))
        {
            if let Some(entry) = roster
                .iter_mut()
                .find(|entry| &entry.player_id == player_id)
            {
                entry.active_from_period_id = Some(period_id);
                entry.active_from_ms = Some(period_time_ms);
            }
        }
        if let Some(player_id) = substitution
            .get("SubOff")
            .or_else(|| substitution.get("PlayerOffRef"))
        {
            if let Some(entry) = roster
                .iter_mut()
                .find(|entry| &entry.player_id == player_id)
            {
                entry.active_to_period_id = Some(period_id);
                entry.active_to_ms = Some(period_time_ms);
            }
        }
    }

    let teams = team_sides
        .iter()
        .map(|(team_id, side)| ProviderTeamMetadata {
            team_id: team_id.clone(),
            side: side.clone(),
            name: team_names.get(team_id).cloned(),
        })
        .collect::<Vec<_>>();
    let roster = roster
        .into_iter()
        .map(|entry| {
            let side = team_sides.get(&entry.team_id).cloned().unwrap_or_default();
            let is_starting = entry.status.as_ref().map(|status| {
                matches!(
                    status.to_lowercase().as_str(),
                    "start" | "starter" | "starting"
                )
            });
            let active_from_period_id = entry
                .active_from_period_id
                .or_else(|| is_starting.is_some_and(|starting| starting).then_some(1));
            let active_from_ms = entry
                .active_from_ms
                .or_else(|| is_starting.is_some_and(|starting| starting).then_some(0));
            let is_goalkeeper = entry
                .position
                .as_ref()
                .is_some_and(|position| position.to_lowercase().contains("goalkeeper"));
            ProviderRosterEntry {
                roster_entry_id: format!("opta_f7:{}", entry.player_id),
                source_system: "opta_f7".to_string(),
                source_player_id: entry.player_id.clone(),
                canonical_player_id: None,
                team_id: entry.team_id,
                side,
                display_name: player_names.get(&entry.player_id).cloned(),
                jersey: entry.jersey,
                position: entry.position,
                is_starting,
                is_goalkeeper,
                active_from_period_id,
                active_from_ms,
                active_to_period_id: entry.active_to_period_id,
                active_to_ms: entry.active_to_ms,
                provenance_json: json!({"source": "opta_f7"}).to_string(),
            }
        })
        .collect();

    Ok(ParsedProviderMetadata {
        teams,
        roster,
        ..ParsedProviderMetadata::default()
    })
}

pub(super) fn tracab_local_midnight_ms(bundle: &DetectedProviderBundle) -> Option<i64> {
    let f24 = bundle.f24.as_deref()?;
    let xml = read_xml_text(f24).ok()?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Game" =>
            {
                let attrs = attr_map(&event);
                let local = attrs.get("game_date_local")?;
                let date = NaiveDate::parse_from_str(local.get(..10)?, "%Y-%m-%d").ok()?;
                let offset = attrs
                    .get("game_date_local_offset")
                    .map(String::as_str)
                    .unwrap_or("+00:00");
                let timestamp = format!("{}T00:00:00{offset}", date.format("%Y-%m-%d"));
                return DateTime::parse_from_rfc3339(&timestamp)
                    .ok()
                    .map(|value| value.timestamp_millis());
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

pub(super) fn parse_f24_events(
    path: &Path,
    pitch_length_m: f64,
    pitch_width_m: f64,
) -> AppResult<ParsedProviderEvents> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let mut away_team_id = String::new();
    let mut current: Option<F24EventBuffer> = None;
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Game" => {
                away_team_id = attr_map(&event)
                    .get("away_team_id")
                    .cloned()
                    .unwrap_or_default();
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Event" => {
                current = Some((attr_map(&event), Vec::new()));
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Event" => {
                finalize_f24_event(
                    attr_map(&event),
                    Vec::new(),
                    &away_team_id,
                    pitch,
                    &mut raw,
                    &mut canonical,
                    &mut unmapped,
                )?;
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Q" => {
                if let Some((_, qualifiers)) = current.as_mut() {
                    qualifiers.push(attr_map(&event));
                }
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Event" => {
                if let Some((attrs, qualifiers)) = current.take() {
                    finalize_f24_event(
                        attrs,
                        qualifiers,
                        &away_team_id,
                        pitch,
                        &mut raw,
                        &mut canonical,
                        &mut unmapped,
                    )?;
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    })
}

/// Opta counts `min` from kick-off of the match, so every period after the
/// first carries its predecessors' elapsed minutes. Only the second half used
/// to be normalized, which left extra-time events at 90+ minutes while the
/// tracking clock restarted at zero — no extra-time event could ever sync.
pub(super) fn f24_period_start_minutes(period_id: i32) -> f64 {
    crate::models::period_start_minutes(period_id) as f64
}

pub(super) fn finalize_f24_event(
    attrs: HashMap<String, String>,
    qualifiers: Vec<HashMap<String, String>>,
    away_team_id: &str,
    pitch: PitchDimensions,
    raw: &mut Vec<RawProviderEvent>,
    canonical: &mut Vec<CanonicalProviderEvent>,
    unmapped: &mut BTreeSet<String>,
) -> AppResult<()> {
    let ordinal = raw.len() as i64;
    let source_event_id = attrs
        .get("id")
        .or_else(|| attrs.get("event_id"))
        .cloned()
        .unwrap_or_else(|| ordinal.to_string());
    let period_id = attrs
        .get("period_id")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let minutes = attrs
        .get("min")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    let seconds = attrs
        .get("sec")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    let period_start_minutes = f24_period_start_minutes(period_id);
    let period_minutes = if minutes >= period_start_minutes {
        minutes - period_start_minutes
    } else {
        minutes
    };
    let period_time_ms = ((period_minutes * 60.0 + seconds) * 1000.0).round() as i64;
    let type_id = attrs
        .get("type_id")
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(-1);
    let original_type = f24_type_name(type_id).to_string();
    let team_id = attrs.get("team_id").cloned();
    let player_id = attrs.get("player_id").cloned();
    let qualifier_value = |id: &str| {
        qualifiers
            .iter()
            .find(|qualifier| {
                qualifier
                    .get("qualifier_id")
                    .is_some_and(|value| value == id)
            })
            .and_then(|qualifier| qualifier.get("value"))
            .cloned()
    };
    let end_x_percent = qualifier_value("140").and_then(|value| value.parse::<f64>().ok());
    let end_y_percent = qualifier_value("141").and_then(|value| value.parse::<f64>().ok());
    let own_goal_qualifier = qualifiers.iter().any(is_f24_own_goal_qualifier);
    let raw_payload = json!({"attributes": attrs, "qualifiers": qualifiers}).to_string();
    raw.push(RawProviderEvent {
        source_event_id: source_event_id.clone(),
        ordinal,
        period_id,
        period_time_ms,
        original_type: original_type.clone(),
        team_id: team_id.clone(),
        player_id: player_id.clone(),
        raw_payload,
    });

    let mapping = match type_id {
        1 | 2 => Some((CanonicalEventType::Pass, None)),
        3 => Some((CanonicalEventType::Dribble, Some("take_on".to_string()))),
        7 => Some((CanonicalEventType::Tackle, None)),
        8 => Some((
            CanonicalEventType::Recovery,
            Some("interception".to_string()),
        )),
        12 => Some((CanonicalEventType::Clearance, None)),
        13..=16 => Some((CanonicalEventType::Shot, None)),
        49 => Some((
            CanonicalEventType::Recovery,
            Some("ball_recovery".to_string()),
        )),
        _ => None,
    };
    let Some((event_type, subtype)) = mapping else {
        unmapped.insert(original_type);
        return Ok(());
    };
    let own_goal = type_id == 16 && own_goal_qualifier;
    let event_type = if own_goal {
        CanonicalEventType::OwnGoal
    } else {
        event_type
    };
    let is_away = team_id.as_deref() == Some(away_team_id);
    let mut start_x =
        value_f64(&attrs, "x").map(|value| value / 100.0 * pitch.length_m - pitch.length_m / 2.0);
    let mut start_y =
        value_f64(&attrs, "y").map(|value| value / 100.0 * pitch.width_m - pitch.width_m / 2.0);
    if is_away {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
    }
    let mut end_x =
        end_x_percent.map(|value| value / 100.0 * pitch.length_m - pitch.length_m / 2.0);
    let mut end_y = end_y_percent.map(|value| value / 100.0 * pitch.width_m - pitch.width_m / 2.0);
    if is_away {
        end_x = end_x.map(|value| -value);
        end_y = end_y.map(|value| -value);
    }
    // An own goal must sit at the goal of the side credited with it, which in
    // the normalized frame is negative x for the home team and positive x for
    // the away team. F24 records the shot location in the *scoring* direction,
    // so an own goal read through the rule above lands at the opposite end.
    // Mirroring it back is convention-agnostic: it is a no-op on a feed that
    // already reports own goals in the conceding team's frame, and idempotent
    // either way.
    let own_goal_mirrored = own_goal
        && start_x
            .is_some_and(|value| value.abs() >= OWN_GOAL_END_MARGIN_M && (value > 0.0) != is_away);
    if own_goal_mirrored {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
        end_x = end_x.map(|value| -value);
        end_y = end_y.map(|value| -value);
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
    event.end_x = end_x;
    event.end_y = end_y;
    if event.end_x.is_some() && event.end_y.is_some() {
        event.provenance_json = json!({
            "type": "provided",
            "time": "provided",
            "start": "provided",
            "end": "provided"
        })
        .to_string();
    }
    if own_goal {
        // Which branch of the own-goal rule above ran, so a licensed sample can
        // be audited without re-deriving it from the coordinates.
        let mut provenance: Value =
            serde_json::from_str(&event.provenance_json).unwrap_or_else(|_| json!({}));
        provenance["own_goal_location"] = json!(if own_goal_mirrored {
            "mirrored_to_conceding_goal"
        } else {
            "as_provided"
        });
        event.provenance_json = provenance.to_string();
    }
    event.outcome = attrs
        .get("outcome")
        .and_then(|value| value.parse::<i32>().ok())
        .map(|value| value == 1);
    if type_id == 16 {
        event.outcome = Some(true);
    } else if matches!(type_id, 13..=15) {
        event.outcome = Some(false);
    }
    canonical.push(event);
    Ok(())
}

/// Whether an F24 qualifier marks its goal as an own goal.
///
/// Opta's own-goal marker is the flag qualifier `28`, which carries no value.
/// Only the `280`/`OWN_GOAL` spelling used to be recognized, so on a feed using
/// the flag every own goal fell through to a plain `Shot` with `outcome = true`
/// and was credited to the team that conceded it. Accept both spellings rather
/// than betting on one.
pub(super) fn is_f24_own_goal_qualifier(qualifier: &EventAttributes) -> bool {
    match qualifier.get("qualifier_id").map(String::as_str) {
        Some("28") => true,
        Some("280") => qualifier
            .get("value")
            .is_some_and(|value| value.eq_ignore_ascii_case("own_goal")),
        _ => false,
    }
}

pub(super) fn f24_type_name(type_id: i32) -> &'static str {
    match type_id {
        1 => "pass",
        2 => "offside pass",
        3 => "take on",
        4 => "foul",
        5 => "out",
        6 => "corner awarded",
        7 => "tackle",
        8 => "interception",
        10 => "save",
        12 => "clearance",
        13 => "miss",
        14 => "post",
        15 => "attempt saved",
        16 => "goal",
        17 => "card",
        18 => "player off",
        19 => "player on",
        30 => "end",
        32 => "start",
        49 => "ball recovery",
        50 => "dispossessed",
        61 => "ball touch",
        74 => "blocked pass",
        _ => "unknown event",
    }
}

pub(super) fn stream_tracab<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let metadata = parse_tracab_metadata(
        bundle
            .tracab_metadata
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TRACAB metadata is missing".to_string()))?,
    )?;
    let tracking_path = bundle
        .tracab_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TRACAB tracking is missing".to_string()))?;
    let direction_flips = tracab_period_direction_flips(tracking_path, &metadata)?;
    let file = File::open(tracking_path)?;
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    let mut stats = TrackingStreamStats::default();
    let mut first_frame = None;
    let mut previous_source_period = None;
    let local_midnight_ms = tracab_local_midnight_ms(bundle);
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let source_frame = sections
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TRACAB frame ID".to_string()))?;
        let objects = sections.next().unwrap_or_default();
        let ball_text = sections.next().unwrap_or_default();
        let base_frame = *first_frame.get_or_insert(source_frame);
        let (period_id, period_start) = metadata
            .periods
            .iter()
            .find(|(_, start, end)| source_frame >= *start && source_frame <= *end)
            .map(|(id, start, _)| (*id, *start))
            .unwrap_or((0, base_frame));
        let (flip, _) = period_direction_flip(&direction_flips, period_id);
        if let Some((previous_source_frame, previous_period_id)) = previous_source_period {
            if previous_period_id == period_id && source_frame > previous_source_frame + 1 {
                let missing = source_frame - previous_source_frame - 1;
                if missing > MAX_GAP_FILL_FRAMES {
                    return Err(AppError::Validation(format!(
                        "TRACAB gap of {missing} frames exceeds the {MAX_GAP_FILL_FRAMES} \
                         frame limit; the source frame counter is unusable"
                    )));
                }
                for missing_source_frame in previous_source_frame + 1..source_frame {
                    let gap_fill = ProviderFrameSample {
                        frame_id: stats.frame_count + batch.len() as i64,
                        provider_frame_id: missing_source_frame.to_string(),
                        timestamp_ms: ((missing_source_frame - base_frame) as f64
                            / metadata.frame_rate
                            * 1000.0)
                            .round() as i64,
                        absolute_timestamp_ms: local_midnight_ms.map(|midnight| {
                            midnight
                                + (missing_source_frame as f64 / metadata.frame_rate * 1000.0)
                                    .round() as i64
                        }),
                        period_id,
                        period_time_ms: ((missing_source_frame - period_start) as f64
                            / metadata.frame_rate
                            * 1000.0)
                            .round() as i64,
                        ball_status: None,
                        ball_possession: None,
                        is_gap_fill: true,
                        players: Vec::new(),
                        ball: None,
                    };
                    push_tracking_frame(gap_fill, &mut batch, &mut stats, &mut append_batch)?;
                }
            }
        }
        previous_source_period = Some((source_frame, period_id));
        let mut players = Vec::with_capacity(22);
        for object in objects.split(';').filter(|value| !value.is_empty()) {
            let fields = object.split(',').collect::<Vec<_>>();
            if fields.len() < 6 {
                continue;
            }
            let jersey = fields[2].parse::<i32>().ok();
            let Some(jersey) = jersey.filter(|number| *number >= 0) else {
                continue;
            };
            let (team_id, roster) = match fields[0] {
                "1" => (
                    metadata.home_team_id.as_deref().unwrap_or("Home"),
                    &metadata.home_by_jersey,
                ),
                "0" => (
                    metadata.away_team_id.as_deref().unwrap_or("Away"),
                    &metadata.away_by_jersey,
                ),
                _ => continue,
            };
            let player_id = roster
                .get(&jersey)
                .cloned()
                .unwrap_or_else(|| format!("{team_id}_{jersey}"));
            let (Some(mut x), Some(mut y)) = (
                fields[3].parse::<f64>().ok().map(|value| value / 100.0),
                fields[4].parse::<f64>().ok().map(|value| value / 100.0),
            ) else {
                continue;
            };
            if flip {
                x = -x;
                y = -y;
            }
            players.push(ProviderPlayerSample {
                player_id,
                team_id: team_id.to_string(),
                jersey: Some(jersey),
                is_goalkeeper: false,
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
                    let mut x = source_x / 100.0;
                    let mut y = source_y / 100.0;
                    if flip {
                        x = -x;
                        y = -y;
                    }
                    BallPosition {
                        x,
                        y,
                        z: ball_fields[2]
                            .parse::<f64>()
                            .ok()
                            .map(|value| value / 100.0),
                    }
                })
        } else {
            None
        };
        let frame = ProviderFrameSample {
            frame_id: stats.frame_count + batch.len() as i64,
            provider_frame_id: source_frame.to_string(),
            timestamp_ms: ((source_frame - base_frame) as f64 / metadata.frame_rate * 1000.0)
                .round() as i64,
            absolute_timestamp_ms: local_midnight_ms.map(|midnight| {
                midnight + (source_frame as f64 / metadata.frame_rate * 1000.0).round() as i64
            }),
            period_id,
            period_time_ms: ((source_frame - period_start) as f64 / metadata.frame_rate * 1000.0)
                .round() as i64,
            ball_status: ball_fields.get(5).map(|value| (*value).to_string()),
            ball_possession: ball_fields.get(4).map(|value| (*value).to_string()),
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
    Ok(stats)
}

/// Teams, players, periods and transforms for an F24/F7 + TRACAB bundle.
///
/// TRACAB supplies the tracking-side roster and pitch, F7 the authoritative
/// team and player names; the two are then linked into one identity set.
pub(super) fn parse_metadata(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderMetadata> {
    let metadata_path = bundle
        .tracab_metadata
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TRACAB metadata is missing".to_string()))?;
    let tracab = parse_tracab_metadata(metadata_path)?;
    let mut result = parse_tracab_roster(metadata_path, &tracab)?;
    if result.roster.is_empty() {
        result.roster = roster_from_players(&result.players, "tracab", true);
    }

    let f7 = parse_f7_roster(
        bundle
            .f7
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("F7 file is missing".to_string()))?,
    )?;
    for team in &mut result.teams {
        if let Some(f7_team) = f7
            .teams
            .iter()
            .find(|candidate| candidate.side == team.side)
        {
            if f7_team.name.is_some() {
                team.name.clone_from(&f7_team.name);
            }
        }
    }
    result.roster.extend(f7.roster);
    result.identity_links = match_f7_tracab_identities(&mut result.roster);

    let midnight = tracab_local_midnight_ms(bundle);
    result.periods = tracab
        .periods
        .iter()
        .map(|(period_id, start, end)| ProviderPeriodMetadata {
            period_id: *period_id,
            source_period_id: period_id.to_string(),
            start_frame_id: None,
            end_frame_id: None,
            start_provider_frame_id: Some(start.to_string()),
            end_provider_frame_id: Some(end.to_string()),
            start_period_time_ms: 0,
            end_period_time_ms: Some(
                (((end - start) as f64 / tracab.frame_rate) * 1000.0).round() as i64,
            ),
            start_absolute_timestamp_ms: midnight
                .map(|value| value + ((*start as f64 / tracab.frame_rate) * 1000.0).round() as i64),
            end_absolute_timestamp_ms: midnight
                .map(|value| value + ((*end as f64 / tracab.frame_rate) * 1000.0).round() as i64),
            is_playing_period: true,
            provenance_json: json!({"source": "tracab_metadata"}).to_string(),
        })
        .collect();
    let direction_flips = tracab_period_direction_flips(
        bundle
            .tracab_tracking
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TRACAB tracking is missing".to_string()))?,
        &tracab,
    )?;
    result.transforms = f24_tracab_transforms(
        tracab.pitch_x,
        tracab.pitch_y,
        &tracab.periods,
        &direction_flips,
    );
    Ok(result)
}

/// F24 events, scaled with the pitch TRACAB declares.
pub(super) fn parse_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    let metadata = parse_tracab_metadata(
        bundle
            .tracab_metadata
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TRACAB metadata is missing".to_string()))?,
    )?;
    parse_f24_events(
        bundle
            .f24
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("F24 file is missing".to_string()))?,
        metadata.pitch_x,
        metadata.pitch_y,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn match_officials_in_tracab_metadata_are_not_players() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("metadata.xml");
        let player = |id: &str, shirt: u32| {
            format!(
                "<Player><PlayerId>{id}</PlayerId><FirstName>F</FirstName><LastName>{id}</LastName>\
                 <JerseyNo>{shirt}</JerseyNo><StartFrameCount>100</StartFrameCount>\
                 <EndFrameCount>200</EndFrameCount></Player>"
            )
        };
        std::fs::write(
            &path,
            format!(
                r#"<?xml version="1.0" encoding="utf-8"?>
<TracabMetaData sVersion="1.0">
  <match iId="1" iFrameRateFps="25" fPitchXSizeMeters="105.00" fPitchYSizeMeters="68.00">
    <period iId="1" iStartFrame="100" iEndFrame="200" />
  </match>
  <HomeTeam><LongName>Home</LongName><TeamId>10</TeamId><Players>{}</Players></HomeTeam>
  <AwayTeam><LongName>Away</LongName><TeamId>20</TeamId><Players>{}{}</Players></AwayTeam>
  <Referees>{}{}</Referees>
</TracabMetaData>"#,
                player("101", 1),
                player("201", 1),
                player("202", 2),
                // Officials reuse low shirt numbers, here the away keeper's.
                player("900", 0),
                player("901", 1),
            ),
        )
        .unwrap();
        let metadata = parse_tracab_metadata(&path).unwrap();
        let parsed = parse_tracab_roster(&path, &metadata).unwrap();
        let mut players: Vec<(&str, &str, &str)> = parsed
            .players
            .iter()
            .map(|player| {
                (
                    player.player_id.as_str(),
                    player.team_id.as_str(),
                    player.side.as_str(),
                )
            })
            .collect();
        players.sort_unstable();
        assert_eq!(
            players,
            vec![
                ("101", "10", "Home"),
                ("201", "20", "Away"),
                ("202", "20", "Away")
            ]
        );
        assert_eq!(parsed.roster.len(), 3);
        assert_eq!(parsed.teams.len(), 2);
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
}
