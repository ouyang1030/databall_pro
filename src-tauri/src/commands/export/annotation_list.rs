//! Annotation List: one row per chosen annotation, where the other annotation
//! exports write one row per frame.

use super::{is_json_output, read_export_inputs, QualifierColumns, VideoClock};
use crate::commands::project::require_target_project_id;
use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, FifaRowKind, TeamSide};
use crate::parsers::fifa_timeline::{scheme_version, CODER_ID};
use crate::utils::fs::write_atomically;
use crate::utils::path::{validate_parent_path, validate_path};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};
use specta::Type;
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use tauri::Manager;

/// The active dataset's team names by side.
type TeamNames = HashMap<TeamSide, String>;

/// Where an annotation comes from, as `exportSource` in
/// `annotationSelection.ts` tells them apart.
fn source_of(annotation: &Annotation) -> &'static str {
    if annotation.coder_id != CODER_ID {
        return "my_annotations";
    }
    [
        (FifaRowKind::Phase, "fifa_phase"),
        (FifaRowKind::Event, "fifa_event"),
        (FifaRowKind::Player, "fifa_player"),
    ]
    .into_iter()
    .find(|(kind, _)| scheme_version(*kind) == annotation.scheme_version)
    // FIFA's first import format, before the kind was in the scheme.
    .map_or("fifa_legacy", |(_, source)| source)
}

/// Whether the annotation has a length, is a moment, or has no known end. An
/// end not after the start makes a moment, as in the other exports; FIFA's
/// moments have no end frame, while the user's without one were never ended.
/// `spanOf` in `annotationSelection.ts` is the same rule.
fn span_of(annotation: &Annotation) -> &'static str {
    match annotation.end_frame {
        Some(end) if end > annotation.start_frame => "interval",
        Some(_) => "point",
        None if annotation.coder_id == CODER_ID => "point",
        None => "open",
    }
}

/// The columns before the qualifiers, in file order.
fn fields(
    annotation: &Annotation,
    clock: &VideoClock,
    team_names: &TeamNames,
) -> Vec<(&'static str, Value)> {
    let seconds = |value: f64| json!((value * 10000.0).round() / 10000.0);
    let source = source_of(annotation);
    let span = span_of(annotation);
    let start = clock.seconds_of_frame(f64::from(annotation.start_frame));
    let end = annotation
        .end_frame
        .map(|end| clock.seconds_of_frame(f64::from(end.max(annotation.start_frame))));
    // As Descriptive Statistics names a FIFA player's action.
    let action = annotation
        .qualifiers
        .first()
        .filter(|_| source == "fifa_player")
        .map(|first| first.group.as_ref().unwrap_or(&first.text));
    vec![
        ("project_id", json!(annotation.project_id)),
        ("annotation_id", json!(annotation.id)),
        ("source", json!(source)),
        ("coder_id", json!(annotation.coder_id)),
        ("scheme_version", json!(annotation.scheme_version)),
        ("team", json!(annotation.team.map(TeamSide::as_str))),
        (
            "team_name",
            json!(annotation.team.and_then(|team| team_names.get(&team))),
        ),
        ("category", json!(annotation.category)),
        ("subcategory", json!(annotation.subcategory)),
        ("label", json!(annotation.label)),
        ("action", json!(action)),
        ("kind", json!(span)),
        ("start_frame", json!(annotation.start_frame)),
        ("end_frame", json!(annotation.end_frame)),
        ("start_s", seconds(start)),
        ("end_s", end.map_or(Value::Null, seconds)),
        (
            "duration_s",
            match span {
                "open" => Value::Null,
                _ => seconds(end.unwrap_or(start) - start),
            },
        ),
        ("notes", json!(annotation.notes)),
    ]
}

/// A CSV cell: text as it is, an absent value empty.
fn cell(value: Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text,
        other => other.to_string(),
    }
}

/// Writes `annotations` in their order, atomically like the other exports.
fn write_annotation_list(
    annotations: &[Annotation],
    output_path: &Path,
    clock: &VideoClock,
    team_names: &TeamNames,
) -> AppResult<()> {
    if !clock.is_usable() {
        return Err(AppError::Validation("FPS must be greater than zero".into()));
    }
    if is_json_output(output_path) {
        return write_atomically(output_path, |writer| {
            writer.write_all(b"[")?;
            for (index, annotation) in annotations.iter().enumerate() {
                if index > 0 {
                    writer.write_all(b",")?;
                }
                writer.write_all(b"\n  ")?;
                let mut row = fields(annotation, clock, team_names);
                row.push(("qualifiers", json!(annotation.qualifiers)));
                // A map of its own would sort the keys.
                serde_json::Serializer::new(&mut *writer).collect_map(row)?;
            }
            writer.write_all(b"\n]\n")?;
            Ok(())
        });
    }

    // The CSV header comes from the first row. Never overwrite an existing
    // file with an empty export when a caller bypasses the dialog.
    if annotations.is_empty() {
        return Err(AppError::Validation("No annotations selected".into()));
    }
    let qualifier_columns = QualifierColumns::of(annotations);
    write_atomically(output_path, |writer| {
        let mut wtr = csv::Writer::from_writer(writer);
        for (index, annotation) in annotations.iter().enumerate() {
            let row = fields(annotation, clock, team_names);
            if index == 0 {
                let mut header: Vec<String> =
                    row.iter().map(|(name, _)| (*name).to_string()).collect();
                header.extend(qualifier_columns.headers());
                // The joined columns lose the order, and a `|` in a text.
                header.push("qualifiers_json".into());
                wtr.write_record(header)?;
            }
            let mut record: Vec<String> = row.into_iter().map(|(_, value)| cell(value)).collect();
            record.extend(qualifier_columns.cells(&[annotation]));
            record.push(serde_json::to_string(&annotation.qualifiers)?);
            wtr.write_record(record)?;
        }
        wtr.flush()?;
        Ok(())
    })
}

/// The annotations `ids`, in that order. All of them, or none: a list that
/// lost an annotation is no longer the one the user looked at.
fn chosen(annotations: Vec<Annotation>, ids: &[String]) -> AppResult<Vec<Annotation>> {
    let mut by_id: HashMap<String, Annotation> = annotations
        .into_iter()
        .map(|annotation| (annotation.id.clone(), annotation))
        .collect();
    ids.iter()
        .map(|id| {
            by_id
                .remove(id)
                .ok_or_else(|| AppError::NotFound(format!("Annotation {id} is not in the project")))
        })
        .collect()
}

fn team_names(project_db: &DuckDb, project_id: &str) -> AppResult<TeamNames> {
    let Some(dataset_id) = project_db.active_provider_dataset_id(project_id)? else {
        return Ok(TeamNames::new());
    };
    project_db.with_conn(|connection| {
        let database = |error: duckdb::Error| AppError::Database(error.to_string());
        let mut statement = connection
            .prepare(
                "SELECT side, name FROM provider_teams WHERE project_id = ? AND dataset_id = ?",
            )
            .map_err(database)?;
        let rows = statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            })
            .map_err(database)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database)?;
        Ok(rows
            .into_iter()
            .filter_map(|(side, name)| {
                let name = name?.trim().to_string();
                Some((TeamSide::from_roster(&side?)?, name)).filter(|(_, name)| !name.is_empty())
            })
            .collect())
    })
}

/// Export the annotations `annotation_ids`, one row each, in that order.
#[tauri::command]
#[specta::specta]
pub async fn export_annotation_list(
    app: tauri::AppHandle,
    project_dir: String,
    output_path: String,
    annotation_ids: Vec<String>,
    video_fps: f64,
) -> AppResult<()> {
    crate::commands::blocking::run(app, move |app| {
        let output_path = validate_parent_path(&output_path)?;
        let mut inputs = read_export_inputs(&app.state::<SqliteDb>(), &project_dir)?;
        let annotations = chosen(std::mem::take(&mut inputs.annotations), &annotation_ids)?;
        write_annotation_list(
            &annotations,
            &output_path,
            &inputs.clock(video_fps),
            &team_names(&app.state::<DuckDb>(), &inputs.project_id)?,
        )?;
        log::info!("Exported {} annotations to a list", annotations.len());
        Ok(())
    })
    .await
}

/// How many rows the exports of the active dataset hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DataExportRows {
    /// Fused Data: the tracking frames.
    pub tracking_frames: i64,
    /// Event Data: the raw events, whether or not they map to a canonical one.
    pub provider_events: i64,
}

fn data_export_rows(project_db: &DuckDb, project_id: &str) -> AppResult<DataExportRows> {
    let tracking_frames = project_db
        .tracking_extent(project_id)?
        .map_or(0, |extent| extent.frame_count);
    let provider_events = match project_db.active_provider_dataset_id(project_id)? {
        None => 0,
        Some(dataset_id) => project_db.with_conn(|connection| {
            connection
                .query_row(
                    "SELECT COUNT(*) FROM provider_raw_events
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))
        })?,
    };
    Ok(DataExportRows {
        tracking_frames,
        provider_events,
    })
}

/// What the Data Export dialog can offer of the active dataset.
#[tauri::command]
#[specta::specta]
pub async fn load_data_export_rows(
    app: tauri::AppHandle,
    project_dir: String,
) -> AppResult<DataExportRows> {
    crate::commands::blocking::run(app, move |app| {
        let project_dir = validate_path(&project_dir)?;
        let project_id = app
            .state::<SqliteDb>()
            .with_conn_at(project_dir.join("project.sqlite"), |connection| {
                require_target_project_id(connection, &project_dir)
            })?;
        data_export_rows(&app.state::<DuckDb>(), &project_id)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::export::tests::setup_native_fused_fixture;
    use crate::models::Qualifier;
    use tempfile::tempdir;

    fn annotation(id: &str, start: i32, end: Option<i32>) -> Annotation {
        Annotation {
            id: id.into(),
            project_id: "p".into(),
            category: "In Possession".into(),
            subcategory: Some("Build up".into()),
            label: String::new(),
            start_frame: start,
            end_frame: end,
            coder_id: "me".into(),
            scheme_version: "codewindow-1.0".into(),
            notes: None,
            qualifiers: Vec::new(),
            team: None,
            clip_path: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn fifa(id: &str, scheme: &str, start: i32, end: Option<i32>) -> Annotation {
        Annotation {
            coder_id: CODER_ID.into(),
            scheme_version: scheme.into(),
            ..annotation(id, start, end)
        }
    }

    fn qualifier(group: Option<&str>, text: &str) -> Qualifier {
        Qualifier {
            group: group.map(str::to_string),
            text: text.into(),
        }
    }

    fn names() -> TeamNames {
        TeamNames::from([(TeamSide::Home, "Ajax".to_string())])
    }

    /// The rows of the CSV, each by column name.
    fn csv_rows(annotations: &[Annotation], clock: &VideoClock) -> Vec<HashMap<String, String>> {
        let dir = tempdir().unwrap();
        let path = dir.path().join("list.csv");
        write_annotation_list(annotations, &path, clock, &names()).unwrap();
        csv::Reader::from_path(&path)
            .unwrap()
            .deserialize()
            .map(Result::unwrap)
            .collect()
    }

    fn json_rows(annotations: &[Annotation], clock: &VideoClock) -> Vec<Value> {
        let dir = tempdir().unwrap();
        let path = dir.path().join("list.json");
        write_annotation_list(annotations, &path, clock, &names()).unwrap();
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()
    }

    #[test]
    fn a_row_keeps_the_annotation() {
        let home = Annotation {
            team: Some(TeamSide::Home),
            notes: Some("line 1\nline 2".into()),
            ..annotation("a", 100, Some(350))
        };
        let rows = csv_rows(&[home], &VideoClock::linear(25.0));
        for (column, value) in [
            ("project_id", "p"),
            ("annotation_id", "a"),
            ("source", "my_annotations"),
            ("coder_id", "me"),
            ("scheme_version", "codewindow-1.0"),
            ("team", "home"),
            ("team_name", "Ajax"),
            ("category", "In Possession"),
            ("subcategory", "Build up"),
            ("label", ""),
            ("action", ""),
            ("kind", "interval"),
            ("start_frame", "100"),
            ("end_frame", "350"),
            ("start_s", "4.0"),
            ("end_s", "14.0"),
            ("duration_s", "10.0"),
            ("notes", "line 1\nline 2"),
            ("qualifiers_json", "[]"),
        ] {
            assert_eq!(rows[0][column], value, "{column}");
        }
    }

    #[test]
    fn the_source_comes_from_the_coder_and_the_scheme() {
        let rows = csv_rows(
            &[
                annotation("own", 0, Some(1)),
                fifa("phase", "FIFA-phase-v2", 0, Some(1)),
                fifa("event", "FIFA-event-v2", 0, None),
                fifa("player", "FIFA-player-v2", 0, None),
                fifa("old", "FIFA-timeline-v1", 0, None),
                // Coded with a FIFA template, but by the user.
                Annotation {
                    scheme_version: "FIFA-phase-v2".into(),
                    ..annotation("template", 0, Some(1))
                },
            ],
            &VideoClock::linear(25.0),
        );
        let sources: Vec<&str> = rows.iter().map(|row| row["source"].as_str()).collect();
        assert_eq!(
            sources,
            [
                "my_annotations",
                "fifa_phase",
                "fifa_event",
                "fifa_player",
                "fifa_legacy",
                "my_annotations"
            ]
        );
    }

    #[test]
    fn a_team_without_a_name_and_no_team_stay_apart() {
        let away = Annotation {
            team: Some(TeamSide::Away),
            ..annotation("a", 0, Some(1))
        };
        let rows = csv_rows(
            &[away, annotation("b", 0, Some(1))],
            &VideoClock::linear(25.0),
        );
        assert_eq!(
            (rows[0]["team"].as_str(), rows[0]["team_name"].as_str()),
            ("away", "")
        );
        assert_eq!(
            (rows[1]["team"].as_str(), rows[1]["team_name"].as_str()),
            ("", "")
        );
    }

    #[test]
    fn a_missing_end_is_a_moment_of_fifas_and_unknown_of_the_users() {
        let rows = json_rows(
            &[
                fifa("moment", "FIFA-event-v2", 150, None),
                annotation("open", 150, None),
                annotation("zero", 150, Some(150)),
                annotation("reversed", 150, Some(100)),
            ],
            &VideoClock::linear(25.0),
        );
        let spans: Vec<Value> = rows
            .iter()
            .map(|row| {
                json!([
                    row["kind"],
                    row["end_frame"],
                    row["start_s"],
                    row["end_s"],
                    row["duration_s"]
                ])
            })
            .collect();
        assert_eq!(
            spans,
            [
                json!(["point", null, 6.0, null, 0.0]),
                json!(["open", null, 6.0, null, null]),
                json!(["point", 150, 6.0, 6.0, 0.0]),
                json!(["point", 100, 6.0, 6.0, 0.0]),
            ]
        );
    }

    #[test]
    fn times_follow_a_variable_frame_rate() {
        let clock = VideoClock::Pts {
            pts_ms: vec![0, 40, 200, 240],
            fps: 25.0,
        };
        let rows = json_rows(&[annotation("a", 1, Some(3))], &clock);
        assert_eq!(rows[0]["start_s"], 0.04);
        assert_eq!(rows[0]["end_s"], 0.24);
        assert_eq!(rows[0]["duration_s"], 0.2);
    }

    #[test]
    fn only_a_fifa_player_has_an_action() {
        let pass = vec![qualifier(Some("PASS"), "Short"), qualifier(None, "Left")];
        let rows = csv_rows(
            &[
                Annotation {
                    qualifiers: pass.clone(),
                    ..fifa("player", "FIFA-player-v2", 0, None)
                },
                Annotation {
                    qualifiers: vec![qualifier(None, "SHOT")],
                    ..fifa("ungrouped", "FIFA-player-v2", 0, None)
                },
                Annotation {
                    qualifiers: pass,
                    ..annotation("own", 0, Some(1))
                },
            ],
            &VideoClock::linear(25.0),
        );
        let actions: Vec<&str> = rows.iter().map(|row| row["action"].as_str()).collect();
        assert_eq!(actions, ["PASS", "SHOT", ""]);
    }

    #[test]
    fn qualifiers_come_back_from_either_file() {
        let qualifiers = vec![
            qualifier(Some("Outcome"), "Won | late"),
            qualifier(None, "Review"),
            qualifier(Some("Outcome"), "Lost; \"again\""),
        ];
        let annotations = [
            Annotation {
                qualifiers: qualifiers.clone(),
                ..annotation("a", 0, Some(1))
            },
            annotation("b", 0, Some(1)),
        ];
        let clock = VideoClock::linear(25.0);

        let csv = csv_rows(&annotations, &clock);
        assert_eq!(csv.len(), 2);
        assert_eq!(csv[0]["Qualifier_Outcome"], "Won | late | Lost; \"again\"");
        assert_eq!(csv[0]["Qualifier"], "Review");
        assert_eq!(csv[1]["Qualifier_Outcome"], "");
        let read: Vec<Qualifier> = serde_json::from_str(&csv[0]["qualifiers_json"]).unwrap();
        assert_eq!(read, qualifiers);

        let json = json_rows(&annotations, &clock);
        assert_eq!(json.len(), 2);
        let read: Vec<Qualifier> = serde_json::from_value(json[0]["qualifiers"].clone()).unwrap();
        assert_eq!(read, qualifiers);
    }

    #[test]
    fn json_keys_keep_the_columns_order() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("list.json");
        write_annotation_list(
            &[annotation("a", 0, Some(1))],
            &path,
            &VideoClock::linear(25.0),
            &names(),
        )
        .unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let positions: Vec<usize> = ["\"project_id\"", "\"source\"", "\"team\"", "\"qualifiers\""]
            .iter()
            .map(|key| text.find(key).unwrap())
            .collect();
        assert!(positions.is_sorted());
    }

    #[test]
    fn an_empty_selection_leaves_csv_untouched_and_is_a_valid_json_list() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("list.csv");
        std::fs::write(&path, "previous").unwrap();
        let clock = VideoClock::linear(25.0);
        assert!(matches!(
            write_annotation_list(&[], &path, &clock, &names()),
            Err(AppError::Validation(_))
        ));
        assert_eq!(std::fs::read_to_string(path).unwrap(), "previous");
        assert!(json_rows(&[], &clock).is_empty());
    }

    #[test]
    fn the_rows_are_the_chosen_ones_in_their_order() {
        let all = vec![
            annotation("a", 0, Some(1)),
            annotation("b", 0, Some(1)),
            annotation("c", 0, Some(1)),
        ];
        let ids = |ids: &[&str]| ids.iter().map(|id| (*id).to_string()).collect::<Vec<_>>();
        let rows = chosen(all.clone(), &ids(&["c", "a"])).unwrap();
        assert_eq!(
            rows.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["c", "a"]
        );

        let error = chosen(all, &ids(&["a", "gone"])).unwrap_err();
        assert!(matches!(error, AppError::NotFound(_)));
    }

    #[test]
    fn names_and_rows_come_from_the_active_dataset() {
        let dir = tempdir().unwrap();
        let duck = DuckDb::new();
        duck.connect(dir.path().join("project.duckdb")).unwrap();
        duck.init_schema().unwrap();
        let empty = DataExportRows {
            tracking_frames: 0,
            provider_events: 0,
        };
        assert_eq!(data_export_rows(&duck, "p").unwrap(), empty);
        assert!(team_names(&duck, "p").unwrap().is_empty());

        let sqlite = SqliteDb::new();
        sqlite.connect(dir.path().join("project.sqlite")).unwrap();
        sqlite.init_schema().unwrap();
        setup_native_fused_fixture(&duck, &sqlite, "p");
        assert_eq!(
            data_export_rows(&duck, "p").unwrap(),
            DataExportRows {
                tracking_frames: 3,
                provider_events: 2,
            }
        );
        let names = team_names(&duck, "p").unwrap();
        assert_eq!(names.get(&TeamSide::Home).unwrap(), "Home Team");
        assert_eq!(names.get(&TeamSide::Away), None);
    }
}
