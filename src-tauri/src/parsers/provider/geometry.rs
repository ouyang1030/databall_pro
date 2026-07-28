//! Pitch geometry: which way each period is played, and how source coordinates
//! map onto the canonical pitch.
//!
//! Providers disagree on units, origin and axis direction, and none of them
//! states which way a team attacks in a given period. Both are settled here —
//! the direction from the tracking data itself where possible, with a recorded
//! provenance for every decision.

use super::*;

/// Decides a period's orientation from the home team's shape in a single frame,
/// given their x positions in **metres relative to the pitch centre**.
///
/// A team lined up in its own half sits tens of metres from the centre, so a
/// frame that puts them closer describes something other than a kick-off shape
/// and must not be allowed to pick a direction — the caller keeps looking at
/// later frames instead of letting noise decide. Both tracking adapters share
/// this rule so a TRACAB bundle is judged exactly as strictly as a TGV one.
pub(super) fn kickoff_direction_flip(home_x_from_centre_m: &[f64]) -> Option<bool> {
    if home_x_from_centre_m.is_empty() {
        return None;
    }
    let mean_x = home_x_from_centre_m.iter().sum::<f64>() / home_x_from_centre_m.len() as f64;
    (mean_x.abs() >= MIN_KICKOFF_HALF_MARGIN_M).then_some(mean_x > 0.0)
}

pub(super) fn tracab_period_direction_flips(
    tracking_path: &Path,
    metadata: &TracabMetadata,
) -> AppResult<HashMap<i32, bool>> {
    let file = File::open(tracking_path)?;
    let mut flips = HashMap::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let Some(source_frame) = sections.next().and_then(|value| value.parse::<i64>().ok()) else {
            continue;
        };
        let Some((period_id, _, _)) = metadata
            .periods
            .iter()
            .find(|(_, start, end)| source_frame >= *start && source_frame <= *end)
        else {
            continue;
        };
        if flips.contains_key(period_id) {
            continue;
        }
        let objects = sections.next().unwrap_or_default();
        // TRACAB positions are centimetres already centred on the pitch centre.
        let home_x = objects
            .split(';')
            .filter(|object| !object.is_empty())
            .filter_map(|object| {
                // Reading the two fields off the iterator keeps this loop
                // allocation-free; it runs once per object per line.
                let mut fields = object.split(',');
                (fields.next() == Some("1"))
                    .then(|| fields.nth(2)?.parse::<f64>().ok())
                    .flatten()
            })
            .map(|centimetres| centimetres / 100.0)
            .collect::<Vec<_>>();
        if let Some(flip) = kickoff_direction_flip(&home_x) {
            flips.insert(*period_id, flip);
        }
        if flips.len() == metadata.periods.len() {
            break;
        }
    }
    Ok(flips)
}

/// Fallback orientation when the tracking data cannot settle a period's
/// direction: teams change ends at half-time, so even periods are mirrored.
/// This is the rule the Match/TGV adapter previously applied unconditionally,
/// extended to extra time.
///
/// Period 0 is not a playing period — TRACAB frames outside every declared
/// period land there — so it must stay unmirrored rather than fall into the
/// "even period" branch.
pub(super) fn assumed_period_direction_flip(period_id: i32) -> bool {
    period_id >= 1 && period_id % 2 == 0
}

/// The orientation a period is normalized with, and where that decision came
/// from. Recording the provenance is what makes an inferred flip auditable
/// against the assumed one in `provider_coordinate_transforms`.
pub(super) fn period_direction_flip(
    direction_flips: &HashMap<i32, bool>,
    period_id: i32,
) -> (bool, bool) {
    match direction_flips.get(&period_id).copied() {
        Some(flip) => (flip, true),
        None => (assumed_period_direction_flip(period_id), false),
    }
}

pub(super) fn direction_inference_provenance(inferred: bool) -> &'static str {
    if inferred {
        "home_mean_x_at_period_start"
    } else {
        "even_period_change_of_ends_assumption"
    }
}

/// Per-period orientation for a Match/TGV bundle, read from the tracking data
/// the same way the TRACAB adapter does it: at a period's first tracked frame
/// both teams stand in their own half, so the sign of the home side's mean x
/// says which way they attack.
///
/// This replaces an *assumption* rather than a known defect. The adapter used
/// to hard-code "period 2 is mirrored", which is correct only if the source
/// always presents the first half with the home team attacking +x — something
/// this codebase never verified, and which the TRACAB adapter pointedly does
/// not assume for its own feed. Inference only overrides the assumption on
/// clear evidence (`MIN_KICKOFF_HALF_MARGIN_M`), so a well-formed feed that did
/// satisfy the assumption reads back exactly as before; the recorded transform
/// provenance says which of the two decided each period.
///
/// Only the first usable frame of each period decides anything, so a caller
/// that already knows how many periods the file declares passes `period_count`
/// and the scan stops as soon as all of them are answered — everything after
/// the last kick-off, most of a full match, is dead weight. Callers that would
/// have to scan the file to learn that count pass `None` and read to the end,
/// which is what a second pass would have cost anyway.
pub(super) fn tgv_period_direction_flips(
    tracking_path: &Path,
    pitch_length_m: f64,
    period_count: Option<usize>,
) -> AppResult<HashMap<i32, bool>> {
    let file = File::open(tracking_path)?;
    let mut flips = HashMap::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let Ok((_, _, period_id)) = parse_tgv_clock(&line) else {
            continue;
        };
        if flips.contains_key(&period_id) {
            continue;
        }
        let mut sections = line.split(':');
        let _prefix = sections.next();
        let actors = sections.next().unwrap_or_default();
        let home_x = actors
            .split(';')
            .filter(|actor| !actor.is_empty())
            .filter_map(|actor| {
                // Actor codes 0 and 3 are the home outfielders and keeper.
                // Reading the two fields off the iterator keeps this loop
                // allocation-free; it runs once per actor per line.
                let mut fields = actor.split(',');
                matches!(fields.next(), Some("0") | Some("3"))
                    .then(|| fields.nth(2)?.parse::<f64>().ok())
                    .flatten()
            })
            .map(|x| x - pitch_length_m / 2.0)
            .collect::<Vec<_>>();
        if let Some(flip) = kickoff_direction_flip(&home_x) {
            flips.insert(period_id, flip);
        }
        if period_count.is_some_and(|count| flips.len() == count) {
            break;
        }
    }
    Ok(flips)
}

pub(super) struct AffineTransformSpec<'a> {
    pub(super) transform_id: String,
    pub(super) domain: &'a str,
    pub(super) period_id: Option<i32>,
    pub(super) source_system: &'a str,
    pub(super) source_units: &'a str,
    pub(super) pitch: PitchDimensions,
    pub(super) scale_x: f64,
    pub(super) offset_x: f64,
    pub(super) scale_y: f64,
    pub(super) offset_y: f64,
    pub(super) orientation_policy: &'a str,
    pub(super) provenance: Value,
}

pub(super) fn affine_transform(spec: AffineTransformSpec<'_>) -> ProviderCoordinateTransform {
    ProviderCoordinateTransform {
        transform_id: spec.transform_id,
        domain: spec.domain.to_string(),
        period_id: spec.period_id,
        source_system: spec.source_system.to_string(),
        source_units: spec.source_units.to_string(),
        source_origin: if spec.offset_x == 0.0 && spec.offset_y == 0.0 {
            "pitch_centre"
        } else {
            "provider_origin"
        }
        .to_string(),
        target_origin: "pitch_centre".to_string(),
        pitch_length_m: spec.pitch.length_m,
        pitch_width_m: spec.pitch.width_m,
        source_to_canonical_json: json!({
            "x": {"scale": spec.scale_x, "offset": spec.offset_x},
            "y": {"scale": spec.scale_y, "offset": spec.offset_y}
        })
        .to_string(),
        canonical_to_source_json: json!({
            "x": {
                "scale": 1.0 / spec.scale_x,
                "offset": -spec.offset_x / spec.scale_x
            },
            "y": {
                "scale": 1.0 / spec.scale_y,
                "offset": -spec.offset_y / spec.scale_y
            }
        })
        .to_string(),
        orientation_policy: spec.orientation_policy.to_string(),
        normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
        provenance_json: spec.provenance.to_string(),
    }
}

pub(super) fn f24_tracab_transforms(
    pitch_length_m: f64,
    pitch_width_m: f64,
    periods: &[(i32, i64, i64)],
    direction_flips: &HashMap<i32, bool>,
) -> Vec<ProviderCoordinateTransform> {
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let mut transforms = vec![
        affine_transform(AffineTransformSpec {
            transform_id: "f24-events-home".to_string(),
            domain: "events_home",
            period_id: None,
            source_system: "opta_f24",
            source_units: "percentage",
            pitch,
            scale_x: pitch_length_m / 100.0,
            offset_x: -pitch_length_m / 2.0,
            scale_y: pitch_width_m / 100.0,
            offset_y: -pitch_width_m / 2.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({"pitch_dimensions": "tracab_metadata"}),
        }),
        affine_transform(AffineTransformSpec {
            transform_id: "f24-events-away".to_string(),
            domain: "events_away",
            period_id: None,
            source_system: "opta_f24",
            source_units: "percentage",
            pitch,
            scale_x: -pitch_length_m / 100.0,
            offset_x: pitch_length_m / 2.0,
            scale_y: -pitch_width_m / 100.0,
            offset_y: pitch_width_m / 2.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({"pitch_dimensions": "tracab_metadata"}),
        }),
    ];
    transforms.extend(periods.iter().map(|(period_id, _, _)| {
        let (flip, inferred) = period_direction_flip(direction_flips, *period_id);
        let sign = if flip { -1.0 } else { 1.0 };
        affine_transform(AffineTransformSpec {
            transform_id: format!("tracab-tracking-period-{period_id}"),
            domain: "tracking",
            period_id: Some(*period_id),
            source_system: "tracab",
            source_units: "centimetres",
            pitch,
            scale_x: sign * 0.01,
            offset_x: 0.0,
            scale_y: sign * 0.01,
            offset_y: 0.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({
                "pitch_dimensions": "tracab_metadata",
                "direction_inference": direction_inference_provenance(inferred)
            }),
        })
    }));
    transforms
}

pub(super) fn match_tgv_transforms(
    pitch_length_m: f64,
    pitch_width_m: f64,
    periods: &[ProviderPeriodMetadata],
    pitch_dimensions_provided: bool,
    direction_flips: &HashMap<i32, bool>,
) -> Vec<ProviderCoordinateTransform> {
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let pitch_provenance = if pitch_dimensions_provided {
        "match_xml"
    } else {
        "standard_pitch_fallback"
    };
    periods
        .iter()
        .flat_map(|period| {
            let (flip, inferred) = period_direction_flip(direction_flips, period.period_id);
            let sign = if flip { -1.0 } else { 1.0 };
            let provenance = json!({
                "pitch_dimensions": pitch_provenance,
                "direction_inference": direction_inference_provenance(inferred)
            });
            [
                affine_transform(AffineTransformSpec {
                    transform_id: format!("match-events-period-{}", period.period_id),
                    domain: "events",
                    period_id: Some(period.period_id),
                    source_system: "opta_match",
                    source_units: "centimetres",
                    pitch,
                    scale_x: sign * 0.01,
                    offset_x: 0.0,
                    scale_y: sign * 0.01,
                    offset_y: 0.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance: provenance.clone(),
                }),
                affine_transform(AffineTransformSpec {
                    transform_id: format!("tgv-tracking-period-{}", period.period_id),
                    domain: "tracking",
                    period_id: Some(period.period_id),
                    source_system: "tgv",
                    source_units: "metres",
                    pitch,
                    scale_x: sign,
                    offset_x: -sign * pitch_length_m / 2.0,
                    scale_y: sign,
                    offset_y: -sign * pitch_width_m / 2.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance: provenance.clone(),
                }),
            ]
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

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
                .find(|transform| {
                    transform.transform_id == format!("tracab-tracking-period-{period}")
                })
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
}
