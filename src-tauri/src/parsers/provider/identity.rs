//! Matching players across the two feeds a bundle carries.
//!
//! An F24/F7 bundle names its players in the event feed and again in the
//! tracking metadata, with different ids and often different spellings. These
//! helpers pair them up — exactly by id, then by jersey, then by fuzzy name —
//! and hand the leftovers to the user as candidates to resolve by hand.

use super::*;

pub(super) fn roster_from_players(
    players: &[ProviderPlayerMetadata],
    source_system: &str,
    canonical_identity: bool,
) -> Vec<ProviderRosterEntry> {
    players
        .iter()
        .map(|player| ProviderRosterEntry {
            roster_entry_id: format!("{source_system}:{}", player.player_id),
            source_system: source_system.to_string(),
            source_player_id: player.player_id.clone(),
            canonical_player_id: canonical_identity.then(|| player.player_id.clone()),
            team_id: player.team_id.clone(),
            side: player.side.clone(),
            display_name: player.name.clone(),
            jersey: player.jersey,
            position: player.is_goalkeeper.then(|| "Goalkeeper".to_string()),
            is_starting: None,
            is_goalkeeper: player.is_goalkeeper,
            active_from_period_id: None,
            active_from_ms: None,
            active_to_period_id: None,
            active_to_ms: None,
            provenance_json: json!({"source": source_system}).to_string(),
        })
        .collect()
}

pub(super) fn match_f7_tracab_identities(
    roster: &mut [ProviderRosterEntry],
) -> Vec<ProviderIdentityLink> {
    let tracab = roster
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.source_system == "tracab")
        .map(|(index, entry)| (index, entry.clone()))
        .collect::<Vec<_>>();
    let f7 = roster
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.source_system == "opta_f7")
        .map(|(index, entry)| (index, entry.clone()))
        .collect::<Vec<_>>();
    let mut links = Vec::new();

    for (f7_index, source) in f7 {
        let same_side = tracab
            .iter()
            .filter(|(_, candidate)| candidate.side == source.side)
            .collect::<Vec<_>>();
        let direct = same_side
            .iter()
            .filter(|(_, candidate)| {
                normalized_provider_id(&candidate.source_player_id)
                    == normalized_provider_id(&source.source_player_id)
            })
            .copied()
            .collect::<Vec<_>>();
        let jersey = same_side
            .iter()
            .filter(|(_, candidate)| source.jersey.is_some() && candidate.jersey == source.jersey)
            .copied()
            .collect::<Vec<_>>();
        let exact_name = same_side
            .iter()
            .filter(|(_, candidate)| {
                source
                    .display_name
                    .as_deref()
                    .zip(candidate.display_name.as_deref())
                    .is_some_and(|(left, right)| {
                        normalized_player_name(left) == normalized_player_name(right)
                    })
            })
            .copied()
            .collect::<Vec<_>>();

        let (candidates, method, confidence, automatic) = if !direct.is_empty() {
            let automatic = direct.len() == 1;
            (direct, "provider_id", 1.0, automatic)
        } else if !jersey.is_empty() {
            (jersey, "jersey", 0.9, false)
        } else if !exact_name.is_empty() {
            (exact_name, "exact_name", 0.85, false)
        } else {
            let fuzzy = best_fuzzy_name_candidates(&source, &same_side);
            if fuzzy.is_empty() {
                continue;
            }
            (fuzzy, "fuzzy_name", 0.75, false)
        };
        let status = if automatic {
            "automatic"
        } else if candidates.len() == 1 {
            "proposed"
        } else {
            "ambiguous"
        };

        for (_, candidate) in candidates {
            let canonical_player_id = candidate.source_player_id.clone();
            links.push(ProviderIdentityLink {
                identity_link_id: format!(
                    "opta_f7:{}--tracab:{}",
                    source.source_player_id, candidate.source_player_id
                ),
                left_source_system: "opta_f7".to_string(),
                left_player_id: source.source_player_id.clone(),
                right_source_system: "tracab".to_string(),
                right_player_id: candidate.source_player_id.clone(),
                canonical_player_id: Some(canonical_player_id.clone()),
                team_id: Some(candidate.team_id.clone()),
                method: method.to_string(),
                confidence: Some(if method == "fuzzy_name" {
                    player_name_similarity(
                        source.display_name.as_deref().unwrap_or_default(),
                        candidate.display_name.as_deref().unwrap_or_default(),
                    )
                } else {
                    confidence
                }),
                status: status.to_string(),
                user_confirmed: false,
                evidence_json: json!({
                    "left_jersey": source.jersey,
                    "right_jersey": candidate.jersey,
                    "left_name": source.display_name.as_deref(),
                    "right_name": candidate.display_name.as_deref()
                })
                .to_string(),
            });
            if automatic {
                roster[f7_index].canonical_player_id = Some(canonical_player_id);
            }
        }
    }

    links
}

pub fn provider_identity_candidates(
    metadata: &ParsedProviderMetadata,
) -> Vec<ProviderIdentityCandidate> {
    metadata
        .identity_links
        .iter()
        .filter(|link| link.status != "automatic")
        .filter_map(|link| {
            let left = metadata.roster.iter().find(|entry| {
                entry.source_system == link.left_source_system
                    && entry.source_player_id == link.left_player_id
            })?;
            let right = metadata.roster.iter().find(|entry| {
                entry.source_system == link.right_source_system
                    && entry.source_player_id == link.right_player_id
            })?;
            Some(ProviderIdentityCandidate {
                identity_link_id: link.identity_link_id.clone(),
                left_player_id: left.source_player_id.clone(),
                left_name: left.display_name.clone(),
                left_jersey: left.jersey,
                left_team_id: left.team_id.clone(),
                right_player_id: right.source_player_id.clone(),
                right_name: right.display_name.clone(),
                right_jersey: right.jersey,
                right_team_id: right.team_id.clone(),
                method: link.method.clone(),
                confidence: link.confidence,
                status: link.status.clone(),
            })
        })
        .collect()
}

pub fn apply_provider_identity_resolutions(
    metadata: &mut ParsedProviderMetadata,
    resolutions: &[ProviderIdentityResolution],
) -> AppResult<()> {
    let required_players = metadata
        .identity_links
        .iter()
        .filter(|link| link.status != "automatic")
        .map(|link| link.left_player_id.clone())
        .collect::<BTreeSet<_>>();
    let mut selected = HashMap::<String, Option<String>>::new();
    for resolution in resolutions {
        if selected
            .insert(
                resolution.left_player_id.clone(),
                resolution.right_player_id.clone(),
            )
            .is_some()
        {
            return Err(AppError::Validation(format!(
                "Player {} has more than one identity resolution",
                resolution.left_player_id
            )));
        }
    }
    for player_id in &required_players {
        if !selected.contains_key(player_id) {
            return Err(AppError::Validation(format!(
                "Player {player_id} requires identity confirmation"
            )));
        }
        if let Some(right_player_id) = selected.get(player_id).and_then(Option::as_ref) {
            let valid = metadata.identity_links.iter().any(|link| {
                link.left_player_id == *player_id && link.right_player_id == *right_player_id
            });
            if !valid {
                return Err(AppError::Validation(format!(
                    "Player {player_id} cannot be matched to {right_player_id}"
                )));
            }
        }
    }

    for link in &mut metadata.identity_links {
        if link.status == "automatic" {
            continue;
        }
        let chosen = selected
            .get(&link.left_player_id)
            .and_then(Option::as_ref)
            .is_some_and(|right_player_id| right_player_id == &link.right_player_id);
        link.status = if chosen { "confirmed" } else { "rejected" }.to_string();
        link.user_confirmed = chosen;
        if !chosen {
            link.canonical_player_id = None;
        }
    }
    for entry in &mut metadata.roster {
        if entry.source_system != "opta_f7" {
            continue;
        }
        entry.canonical_player_id = metadata
            .identity_links
            .iter()
            .find(|link| {
                link.left_player_id == entry.source_player_id
                    && (link.status == "automatic" || link.user_confirmed)
            })
            .and_then(|link| link.canonical_player_id.clone());
    }
    Ok(())
}

pub(super) fn normalized_provider_id(value: &str) -> String {
    let trimmed = value.trim();
    let without_prefix = trimmed
        .strip_prefix('p')
        .or_else(|| trimmed.strip_prefix('t'))
        .filter(|rest| rest.chars().all(|character| character.is_ascii_digit()))
        .unwrap_or(trimmed);
    without_prefix.to_lowercase()
}

pub(super) fn normalized_player_name(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub(super) fn best_fuzzy_name_candidates<'a>(
    source: &ProviderRosterEntry,
    candidates: &[&'a (usize, ProviderRosterEntry)],
) -> Vec<&'a (usize, ProviderRosterEntry)> {
    let Some(source_name) = source.display_name.as_deref() else {
        return Vec::new();
    };
    let mut scored = candidates
        .iter()
        .filter_map(|candidate| {
            let name = candidate.1.display_name.as_deref()?;
            Some((*candidate, player_name_similarity(source_name, name)))
        })
        .filter(|(_, score)| *score >= 0.72)
        .collect::<Vec<_>>();
    scored.sort_by(|left, right| right.1.total_cmp(&left.1));
    let Some(best) = scored.first().map(|(_, score)| *score) else {
        return Vec::new();
    };
    scored
        .into_iter()
        .take_while(|(_, score)| best - score <= 0.03)
        .map(|(candidate, _)| candidate)
        .collect()
}

pub(super) fn player_name_similarity(left: &str, right: &str) -> f64 {
    let left = normalized_player_name(left);
    let right = normalized_player_name(right);
    let maximum = left.chars().count().max(right.chars().count());
    if maximum == 0 {
        return 0.0;
    }
    1.0 - levenshtein_distance(&left, &right) as f64 / maximum as f64
}

pub(super) fn levenshtein_distance(left: &str, right: &str) -> usize {
    let right = right.chars().collect::<Vec<_>>();
    let mut previous = (0..=right.len()).collect::<Vec<_>>();
    for (left_index, left_character) in left.chars().enumerate() {
        let mut current = vec![left_index + 1];
        for (right_index, right_character) in right.iter().enumerate() {
            current.push(
                (current[right_index] + 1)
                    .min(previous[right_index + 1] + 1)
                    .min(previous[right_index] + usize::from(left_character != *right_character)),
            );
        }
        previous = current;
    }
    previous[right.len()]
}

pub fn merge_provider_game_identities(
    metadata: &ParsedProviderMetadata,
    events: &mut ParsedProviderEvents,
) {
    let accepted_links = metadata
        .identity_links
        .iter()
        .filter(|link| link.status == "automatic" || link.user_confirmed)
        .filter_map(|link| {
            link.canonical_player_id
                .as_ref()
                .map(|canonical| (link, canonical))
        })
        .collect::<Vec<_>>();
    let mut player_crosswalk = HashMap::new();
    for (link, canonical) in &accepted_links {
        player_crosswalk.insert(link.left_player_id.clone(), (*canonical).clone());
        player_crosswalk.insert(
            normalized_provider_id(&link.left_player_id),
            (*canonical).clone(),
        );
    }
    let mut team_crosswalk = HashMap::<String, String>::new();
    for (link, _) in accepted_links {
        let left_team = metadata
            .roster
            .iter()
            .find(|entry| {
                entry.source_system == link.left_source_system
                    && entry.source_player_id == link.left_player_id
            })
            .map(|entry| entry.team_id.clone());
        let right_team = metadata
            .roster
            .iter()
            .find(|entry| {
                entry.source_system == link.right_source_system
                    && entry.source_player_id == link.right_player_id
            })
            .map(|entry| entry.team_id.clone());
        if let (Some(left_team), Some(right_team)) = (left_team, right_team) {
            team_crosswalk.insert(left_team, right_team);
        }
    }

    for event in &mut events.canonical {
        if let Some(team_id) = event.team_id.as_mut() {
            if let Some(canonical) = team_crosswalk.get(team_id) {
                team_id.clone_from(canonical);
            }
        }
        for player_id in [
            &mut event.player_id,
            &mut event.opponent_id,
            &mut event.receiver_id,
        ]
        .into_iter()
        .flatten()
        {
            if let Some(canonical) = player_crosswalk.get(player_id) {
                player_id.clone_from(canonical);
            } else if let Some(canonical) = player_crosswalk.get(&normalized_provider_id(player_id))
            {
                player_id.clone_from(canonical);
            }
        }
    }
}
