use crate::commands::blocking;
use crate::commands::project::require_target_project_id;
use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::models::{
    Annotation, CreateAnnotation, Qualifier, SetAnnotationQualifiers,
    SetAnnotationQualifiersResult, SetAnnotationTeam, SetAnnotationTeamResult, TeamSide,
};
use crate::utils::path::{
    absolute_path_file_name, from_project_relative, to_project_relative, validate_path,
};
use rusqlite::params;
use specta::specta;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

/// The stored qualifiers of an annotation; NULL, as rows from before them
/// hold, is none.
pub(crate) fn parse_annotation_qualifiers(
    raw: Option<String>,
    column_index: usize,
) -> rusqlite::Result<Vec<Qualifier>> {
    match raw {
        Some(raw) => serde_json::from_str(&raw).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                column_index,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        }),
        None => Ok(Vec::new()),
    }
}

/// Separates simultaneous annotations in exported cells (`"; "`); the
/// Reliability tools split on it. A tag containing it would be read back as
/// two tags, so tag text may not contain it.
pub(crate) const TAG_SEPARATOR: char = ';';

/// Reject tag text (category, subcategory, label) containing the export
/// separator. Notes are not tags and are not checked.
pub(crate) fn validate_tag_text(field: &str, value: &str) -> AppResult<()> {
    if value.contains(TAG_SEPARATOR) {
        return Err(AppError::Validation(format!(
            "{field} \"{value}\" must not contain '{TAG_SEPARATOR}': exports use it to separate simultaneous annotations"
        )));
    }
    Ok(())
}

/// Separates the qualifiers of one annotation in exported cells (`" | "`).
pub(crate) const QUALIFIER_SEPARATOR: char = '|';

/// Reject a qualifier's group or text containing either export separator.
pub(crate) fn validate_qualifier_text(field: &str, value: &str) -> AppResult<()> {
    if let Some(separator) = [TAG_SEPARATOR, QUALIFIER_SEPARATOR]
        .into_iter()
        .find(|separator| value.contains(*separator))
    {
        return Err(AppError::Validation(format!(
            "Qualifier {field} \"{value}\" must not contain '{separator}': exports use it to separate annotations and qualifiers"
        )));
    }
    Ok(())
}

/// Qualifiers as they are stored: trimmed, a blank group as none, each group
/// and text once, in the order given. A blank text or a separator is refused.
pub(crate) fn normalize_qualifiers(qualifiers: Vec<Qualifier>) -> AppResult<Vec<Qualifier>> {
    let mut normalized: Vec<Qualifier> = Vec::with_capacity(qualifiers.len());
    for qualifier in qualifiers {
        let text = qualifier.text.trim().to_string();
        if text.is_empty() {
            return Err(AppError::Validation("A qualifier needs a text".into()));
        }
        validate_qualifier_text("text", &text)?;
        let group = qualifier
            .group
            .map(|group| group.trim().to_string())
            .filter(|group| !group.is_empty());
        if let Some(group) = group.as_deref() {
            validate_qualifier_text("group", group)?;
        }
        let qualifier = Qualifier { group, text };
        if !normalized.contains(&qualifier) {
            normalized.push(qualifier);
        }
    }
    Ok(normalized)
}

/// The columns `annotation_from_row` reads, in its order.
pub(crate) const ANNOTATION_COLUMNS: &str =
    "id, project_id, category, subcategory, label, start_frame, \
     end_frame, coder_id, scheme_version, notes, qualifiers, clip_path, created_at, updated_at, \
     team";

pub(crate) fn annotation_from_row(row: &rusqlite::Row) -> rusqlite::Result<Annotation> {
    Ok(Annotation {
        id: row.get(0)?,
        project_id: row.get(1)?,
        category: row.get(2)?,
        subcategory: row.get(3)?,
        label: row.get(4)?,
        start_frame: row.get(5)?,
        end_frame: row.get(6)?,
        coder_id: row.get(7)?,
        scheme_version: row.get(8)?,
        notes: row.get(9)?,
        qualifiers: parse_annotation_qualifiers(row.get(10)?, 10)?,
        clip_path: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        team: team_from_row(row.get(14)?),
    })
}

/// A stored team: `home`, `away`, or none.
pub(crate) fn team_from_row(team: Option<String>) -> Option<TeamSide> {
    team.as_deref().and_then(TeamSide::from_roster)
}

/// One stored annotation, as it is in the database.
fn read_annotation(
    conn: &rusqlite::Connection,
    id: &str,
    project_id: &str,
) -> AppResult<Annotation> {
    conn.query_row(
        &format!("SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE id = ?1 AND project_id = ?2"),
        params![id, project_id],
        annotation_from_row,
    )
    .map_err(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => AppError::NotFound("Annotation not found".into()),
        error => AppError::from(error),
    })
}

/// Tell every window that a project's annotations changed. The commit has
/// already succeeded, so a delivery failure is only logged: reporting it as a
/// failed mutation would invite a duplicate retry.
pub(crate) fn broadcast_annotation_changed(app: &AppHandle, project_path: &str, project_id: &str) {
    if let Err(error) = app.emit(
        "cross:annotation-changed",
        serde_json::json!({ "projectDir": project_path, "projectId": project_id }),
    ) {
        log::warn!("Failed to broadcast an annotation change: {error}");
    }
}

fn validate_annotation_tag(tag: &crate::models::AnnotationTag) -> AppResult<()> {
    validate_tag_text("Category", &tag.category)?;
    if let Some(subcategory) = tag.subcategory.as_deref() {
        validate_tag_text("Subcategory", subcategory)?;
    }
    validate_tag_text("Label", &tag.label)
}

/// Validate the project path and resolve the database expected to be active.
fn project_db_path(project_path: &str) -> AppResult<PathBuf> {
    Ok(project_database(&validate_path(project_path)?))
}

pub(crate) fn project_database(project_root: &Path) -> PathBuf {
    project_root.join("project.sqlite")
}

/// What is stored for an auto-clip the window names by its absolute path: the
/// path relative to the project folder, so the annotation still finds its clip
/// after the folder is moved or copied to another computer.
pub(crate) fn stored_clip_path(project_path: &str, clip_path: &str) -> String {
    to_project_relative(Path::new(project_path), clip_path)
}

/// Where an annotation's auto-clip is now, as the absolute path the window
/// opens it by.
///
/// A row from an earlier build holds an absolute path instead of a relative
/// one. That path is right until the project is moved, possibly to a computer
/// whose system writes paths differently; after that the file it names is
/// gone, and the clip is where auto-clips have always been written — `clips/`
/// in the project — under the same name. If it is not there either, the stored
/// path is returned and the window reports the clip as missing.
fn clip_location(project_root: &Path, stored: &str) -> String {
    let stored_path = Path::new(stored);
    // `is_absolute` goes by this system's rules: Windows would look for
    // `/Users/…` on whichever drive is current.
    let still_there = stored_path.is_absolute() && stored_path.exists();
    if !still_there {
        let moved = absolute_path_file_name(stored)
            .map(|name| project_root.join("clips").join(name))
            .filter(|moved| moved.exists());
        if let Some(moved) = moved {
            return moved.to_string_lossy().into_owned();
        }
    }
    from_project_relative(project_root, stored)
        .to_string_lossy()
        .into_owned()
}

/// An annotation as the window receives it. Reading never rewrites the row.
pub(crate) fn with_clip_location(project_root: &Path, mut annotation: Annotation) -> Annotation {
    annotation.clip_path = annotation
        .clip_path
        .map(|stored| clip_location(project_root, &stored));
    annotation
}

#[tauri::command]
#[specta]
pub async fn create_annotation(
    app: AppHandle,
    project_path: String,
    input: CreateAnnotation,
) -> AppResult<Annotation> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;
        validate_annotation_tag(&crate::models::AnnotationTag {
            category: input.category.clone(),
            subcategory: input.subcategory.clone(),
            label: input.label.clone(),
        })?;

        let id = input
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let qualifiers = normalize_qualifiers(input.qualifiers.unwrap_or_default())?;
        let qualifiers_json = serde_json::to_string(&qualifiers)?;

        sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "INSERT INTO annotations (
                    id, project_id, category, subcategory, label,
                    start_frame, end_frame, coder_id, scheme_version, notes, qualifiers, clip_path,
                    team, live_start_ms
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    id,
                    input.project_id,
                    input.category,
                    input.subcategory,
                    input.label,
                    input.start_frame,
                    input.end_frame,
                    input.coder_id,
                    input.scheme_version,
                    input.notes,
                    qualifiers_json,
                    Option::<String>::None, // clip_path is None on create, set later via auto_clip
                    input.team.map(TeamSide::as_str),
                    input.live_start_ms,
                ],
            )
            .map_err(|e| AppError::Database(format!("Failed to insert annotation: {}", e)))?;
            Ok(())
        })?;

        Ok(Annotation {
            id,
            project_id: input.project_id,
            category: input.category,
            subcategory: input.subcategory,
            label: input.label,
            start_frame: input.start_frame,
            end_frame: input.end_frame,
            coder_id: input.coder_id,
            scheme_version: input.scheme_version,
            notes: input.notes,
            qualifiers,
            team: input.team,
            clip_path: None,
            created_at: chrono::Local::now().to_rfc3339(),
            updated_at: chrono::Local::now().to_rfc3339(),
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn get_project_annotations(
    app: AppHandle,
    project_path: String,
    project_id: String,
) -> AppResult<Vec<Annotation>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_root = validate_path(&project_path)?;

        sqlite.with_conn_at(project_database(&project_root), |conn| {
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT {ANNOTATION_COLUMNS} FROM annotations
                     WHERE project_id = ?1
                     ORDER BY start_frame ASC"
                ))
                .map_err(|e| AppError::Database(e.to_string()))?;

            let rows = stmt
                .query_map(params![project_id], annotation_from_row)
                .map_err(|e| AppError::Database(e.to_string()))?;

            let mut annotations = Vec::new();
            for row in rows {
                let annotation = row.map_err(|e| AppError::Database(e.to_string()))?;
                annotations.push(with_clip_location(&project_root, annotation));
            }

            Ok(annotations)
        })
    })
    .await
}

/// Once the completed recording has an index, replace live estimates with
/// actual source frames. A project can be closed before its index is ready.
#[tauri::command]
#[specta]
pub async fn resolve_live_tag_frames(
    app: AppHandle,
    project_dir: String,
    video_path: String,
) -> AppResult<bool> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let root = validate_path(&project_dir)?;
        let project = super::project::load_project(sqlite, &root)?;
        let db_path = project_database(&root);
        let pending: bool = sqlite.with_conn_at(&db_path, |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM annotations WHERE project_id = ?1
                 AND (live_start_ms IS NOT NULL OR live_end_ms IS NOT NULL))",
                [&project.id],
                |row| row.get(0),
            )?)
        })?;
        if !pending || project.video_path != video_path {
            return Ok(false);
        }
        let video = validate_path(&video_path)?;
        let index = super::frame_index::cached_frame_index(&root, &video)
            .filter(|index| !index.pts_ms.is_empty())
            .ok_or_else(|| AppError::Io("Recording frame index unavailable".into()))?;
        sqlite.with_conn_at(&db_path, |conn| {
            resolve_tag_times(conn, &project.id, &index.pts_ms)
        })
    })
    .await
}

fn resolve_tag_times(conn: &rusqlite::Connection, project: &str, pts: &[i64]) -> AppResult<bool> {
    let tx = conn.unchecked_transaction()?;
    let frame = |ms: i64| pts.partition_point(|&time| time <= ms).saturating_sub(1) as i32;
    let mut changed = false;
    {
        let mut read = tx.prepare(
            "SELECT id, live_start_ms, live_end_ms FROM annotations WHERE project_id = ?1
             AND (live_start_ms IS NOT NULL OR live_end_ms IS NOT NULL)",
        )?;
        let mut write = tx.prepare(
            "UPDATE annotations SET start_frame = COALESCE(?1, start_frame),
             end_frame = CASE WHEN end_frame IS NOT NULL THEN COALESCE(?2, end_frame) END,
             live_start_ms = NULL, live_end_ms = NULL WHERE id = ?3",
        )?;
        let mut rows = read.query([project])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let start: Option<i64> = row.get(1)?;
            let end: Option<i64> = row.get(2)?;
            write.execute(params![start.map(frame), end.map(frame), id])?;
            changed = true;
        }
    }
    tx.commit()?;
    Ok(changed)
}

#[tauri::command]
#[specta]
pub async fn update_annotation(
    app: AppHandle,
    project_path: String,
    input: crate::models::UpdateAnnotation,
) -> AppResult<Annotation> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_root = validate_path(&project_path)?;
        if let Some(label) = input.label.as_deref() {
            validate_tag_text("Label", label)?;
        }

        sqlite.with_conn_at(project_database(&project_root), |conn| {
            let transaction = conn.unchecked_transaction()?;
            let mut existing = read_annotation(&transaction, &input.id, &input.project_id)?;
            existing.start_frame = input.start_frame.unwrap_or(existing.start_frame);
            existing.end_frame = input.end_frame.or(existing.end_frame);
            existing.label = input.label.unwrap_or(existing.label);
            existing.notes = input.notes.or(existing.notes);
            existing.updated_at = chrono::Local::now().to_rfc3339();

            let affected = transaction
                .execute(
                    "UPDATE annotations SET
                    start_frame = ?1,
                    end_frame = ?2,
                    label = ?3,
                    notes = ?4,
                    updated_at = ?5,
                    live_start_ms = CASE WHEN ?8 IS NULL THEN live_start_ms END,
                    live_end_ms = CASE WHEN ?9 IS NULL THEN live_end_ms ELSE ?10 END
                 WHERE id = ?6 AND project_id = ?7",
                    params![
                        existing.start_frame,
                        existing.end_frame,
                        existing.label,
                        existing.notes,
                        existing.updated_at,
                        existing.id,
                        existing.project_id,
                        input.start_frame,
                        input.end_frame,
                        input.live_end_ms
                    ],
                )
                .map_err(|e| AppError::Database(format!("Failed to update annotation: {e}")))?;
            if affected != 1 {
                return Err(AppError::NotFound(
                    "Annotation disappeared during update".into(),
                ));
            }
            transaction.commit()?;
            Ok(with_clip_location(&project_root, existing))
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn restore_annotation(
    app: AppHandle,
    project_path: String,
    annotation: Annotation,
) -> AppResult<Annotation> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let root = validate_path(&project_path)?;
        // The window holds the clip's absolute path; the row keeps the form
        // clip paths are stored in.
        let stored = Annotation {
            clip_path: annotation
                .clip_path
                .as_deref()
                .map(|clip_path| stored_clip_path(&project_path, clip_path)),
            ..annotation.clone()
        };
        sqlite.with_conn_at(project_database(&root), |conn| {
            let project_id = require_target_project_id(conn, &root)?;
            restore_annotation_at(conn, &project_id, &stored)?;
            Ok(annotation)
        })
    })
    .await
}

pub(crate) fn restore_annotation_at(
    conn: &rusqlite::Connection,
    project_id: &str,
    annotation: &Annotation,
) -> AppResult<()> {
    if annotation.project_id != project_id {
        return Err(AppError::Validation(
            "Annotation belongs to another project".into(),
        ));
    }
    // Undo must restore exactly what the window holds, including qualifier order
    // and tags from before `;` was refused in them.
    if normalize_qualifiers(annotation.qualifiers.clone())? != annotation.qualifiers {
        return Err(AppError::Validation("Invalid annotation qualifiers".into()));
    }
    let written = conn.execute(
        "INSERT INTO annotations (
                    id, project_id, category, subcategory, label,
                    start_frame, end_frame, coder_id, scheme_version,
                    notes, qualifiers, clip_path, created_at, updated_at, team
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                 ON CONFLICT(id) DO UPDATE SET
                    category = excluded.category,
                    subcategory = excluded.subcategory,
                    label = excluded.label,
                    start_frame = excluded.start_frame,
                    end_frame = excluded.end_frame,
                    coder_id = excluded.coder_id,
                    scheme_version = excluded.scheme_version,
                    notes = excluded.notes,
                    qualifiers = excluded.qualifiers,
                    clip_path = excluded.clip_path,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at,
                    team = excluded.team
                 WHERE annotations.project_id = excluded.project_id",
        params![
            annotation.id,
            annotation.project_id,
            annotation.category,
            annotation.subcategory,
            annotation.label,
            annotation.start_frame,
            annotation.end_frame,
            annotation.coder_id,
            annotation.scheme_version,
            annotation.notes,
            serde_json::to_string(&annotation.qualifiers)?,
            annotation.clip_path,
            annotation.created_at,
            annotation.updated_at,
            annotation.team.map(TeamSide::as_str),
        ],
    )?;
    if written == 0 {
        return Err(AppError::Validation(
            "Annotation belongs to another project".into(),
        ));
    }
    Ok(())
}

/// Read, compare and replace in one transaction. Other annotation fields remain untouched.
fn retag_at(
    conn: &rusqlite::Connection,
    input: crate::models::RetagAnnotation,
) -> AppResult<crate::models::RetagAnnotationResult> {
    validate_annotation_tag(&input.tag)?;
    let transaction = conn.unchecked_transaction()?;
    let mut annotation = read_annotation(&transaction, &input.id, &input.project_id)?;
    let previous_tag = crate::models::AnnotationTag::from(&annotation);
    let previous_team = annotation.team;
    if previous_tag != input.expected_tag || previous_team != input.expected_team {
        return Err(AppError::Validation(
            "Annotation tag changed; select the label again".into(),
        ));
    }
    let changed = previous_tag != input.tag || previous_team != input.team;
    if changed {
        annotation.updated_at = chrono::Local::now().to_rfc3339();
        transaction.execute(
            "UPDATE annotations SET category = ?1, subcategory = ?2, label = ?3, team = ?4,
                updated_at = ?5
             WHERE id = ?6 AND project_id = ?7",
            params![
                input.tag.category,
                input.tag.subcategory,
                input.tag.label,
                input.team.map(TeamSide::as_str),
                annotation.updated_at,
                input.id,
                input.project_id
            ],
        )?;
        annotation.category = input.tag.category;
        annotation.subcategory = input.tag.subcategory;
        annotation.label = input.tag.label;
        annotation.team = input.team;
    }
    transaction.commit()?;
    Ok(crate::models::RetagAnnotationResult {
        annotation,
        previous_tag,
        previous_team,
        changed,
    })
}

#[tauri::command]
#[specta]
pub async fn retag_annotation(
    app: AppHandle,
    project_path: String,
    input: crate::models::RetagAnnotation,
) -> AppResult<crate::models::RetagAnnotationResult> {
    let events = app.clone();
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_root = validate_path(&project_path)?;
        let mut result = sqlite.with_conn_at(project_database(&project_root), |conn| {
            retag_at(conn, input)
        })?;
        result.annotation = with_clip_location(&project_root, result.annotation);
        if result.changed {
            broadcast_annotation_changed(&events, &project_path, &result.annotation.project_id);
        }
        Ok(result)
    })
    .await
}

/// Read, compare and replace an annotation's qualifiers in one transaction.
/// Nothing but the qualifiers and the update time changes.
fn set_qualifiers_at(
    conn: &rusqlite::Connection,
    input: SetAnnotationQualifiers,
) -> AppResult<SetAnnotationQualifiersResult> {
    let qualifiers = normalize_qualifiers(input.qualifiers)?;
    let transaction = conn.unchecked_transaction()?;
    let mut annotation = read_annotation(&transaction, &input.id, &input.project_id)?;
    let previous = annotation.qualifiers.clone();
    if previous != input.expected {
        return Err(AppError::Validation(
            "Annotation qualifiers changed; try again".into(),
        ));
    }
    let changed = previous != qualifiers;
    if changed {
        annotation.updated_at = chrono::Local::now().to_rfc3339();
        transaction.execute(
            "UPDATE annotations SET qualifiers = ?1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4",
            params![
                serde_json::to_string(&qualifiers)?,
                annotation.updated_at,
                input.id,
                input.project_id
            ],
        )?;
        annotation.qualifiers = qualifiers;
    }
    transaction.commit()?;
    Ok(SetAnnotationQualifiersResult {
        annotation,
        previous,
        changed,
    })
}

#[tauri::command]
#[specta]
pub async fn set_annotation_qualifiers(
    app: AppHandle,
    project_path: String,
    input: SetAnnotationQualifiers,
) -> AppResult<SetAnnotationQualifiersResult> {
    let events = app.clone();
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_root = validate_path(&project_path)?;
        let mut result = sqlite.with_conn_at(project_database(&project_root), |conn| {
            set_qualifiers_at(conn, input)
        })?;
        result.annotation = with_clip_location(&project_root, result.annotation);
        if result.changed {
            broadcast_annotation_changed(&events, &project_path, &result.annotation.project_id);
        }
        Ok(result)
    })
    .await
}

/// Read, compare and replace an annotation's team in one transaction.
/// Nothing but the team and the update time changes.
fn set_team_at(
    conn: &rusqlite::Connection,
    input: SetAnnotationTeam,
) -> AppResult<SetAnnotationTeamResult> {
    let transaction = conn.unchecked_transaction()?;
    let mut annotation = read_annotation(&transaction, &input.id, &input.project_id)?;
    let previous = annotation.team;
    if previous != input.expected {
        return Err(AppError::Validation(
            "Annotation team changed; try again".into(),
        ));
    }
    let changed = previous != input.team;
    if changed {
        annotation.updated_at = chrono::Local::now().to_rfc3339();
        transaction.execute(
            "UPDATE annotations SET team = ?1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4",
            params![
                input.team.map(TeamSide::as_str),
                annotation.updated_at,
                input.id,
                input.project_id
            ],
        )?;
        annotation.team = input.team;
    }
    transaction.commit()?;
    Ok(SetAnnotationTeamResult {
        annotation,
        previous,
        changed,
    })
}

#[tauri::command]
#[specta]
pub async fn set_annotation_team(
    app: AppHandle,
    project_path: String,
    input: SetAnnotationTeam,
) -> AppResult<SetAnnotationTeamResult> {
    let events = app.clone();
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_root = validate_path(&project_path)?;
        let mut result = sqlite.with_conn_at(project_database(&project_root), |conn| {
            set_team_at(conn, input)
        })?;
        result.annotation = with_clip_location(&project_root, result.annotation);
        if result.changed {
            broadcast_annotation_changed(&events, &project_path, &result.annotation.project_id);
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn delete_annotation(
    app: AppHandle,
    project_path: String,
    annotation_id: String,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        let affected = sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "DELETE FROM annotations WHERE id = ?1",
                params![annotation_id],
            )
            .map_err(|e| AppError::Database(format!("Failed to delete annotation: {}", e)))
        })?;

        if affected == 0 {
            return Err(AppError::NotFound(format!(
                "Annotation {} not found",
                annotation_id
            )));
        }

        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    #[test]
    fn resolves_only_pending_live_boundaries_once_on_irregular_frames() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE annotations(id TEXT, project_id TEXT, start_frame INTEGER,
              end_frame INTEGER, live_start_ms INTEGER, live_end_ms INTEGER);
              INSERT INTO annotations VALUES ('a','p',30,60,1000,2010), ('b','p',1,NULL,500,700),
                  ('c','other',10,20,10,20), ('d','p',11,12,NULL,NULL);",
        )
        .unwrap();
        assert!(super::resolve_tag_times(&db, "p", &[0, 100, 440, 999, 1300, 2010]).unwrap());
        assert!(!super::resolve_tag_times(&db, "p", &[0, 1]).unwrap());
        let pair = |id| {
            db.query_row(
                "SELECT start_frame,end_frame FROM annotations WHERE id=?1",
                [id],
                |r| Ok((r.get::<_, i32>(0)?, r.get::<_, Option<i32>>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(pair("a"), (3, Some(5)));
        assert_eq!(pair("b"), (2, None));
        assert_eq!(pair("c"), (10, Some(20)));
        assert_eq!(pair("d"), (11, Some(12)));
    }
    use super::{
        normalize_qualifiers, parse_annotation_qualifiers, validate_annotation_tag,
        validate_tag_text,
    };
    use crate::error::AppError;
    use crate::models::{AnnotationTag, Qualifier};

    fn qualifier(group: Option<&str>, text: &str) -> Qualifier {
        Qualifier {
            group: group.map(str::to_string),
            text: text.to_string(),
        }
    }

    #[test]
    fn tag_text_may_not_contain_the_export_separator() {
        assert!(matches!(
            validate_tag_text("Label", "Pass; long"),
            Err(AppError::Validation(message)) if message.contains("Pass; long")
        ));
        assert!(validate_tag_text("Label", "Pass, long").is_ok());
        let tag = |subcategory: Option<&str>| AnnotationTag {
            category: "Attack".into(),
            subcategory: subcategory.map(str::to_string),
            label: "Pass".into(),
        };
        assert!(validate_annotation_tag(&tag(None)).is_ok());
        assert!(validate_annotation_tag(&tag(Some("Set; play"))).is_err());
    }

    #[test]
    fn null_qualifiers_are_none() {
        assert_eq!(
            parse_annotation_qualifiers(None, 10).unwrap(),
            Vec::<Qualifier>::new()
        );
    }

    #[test]
    fn qualifiers_are_trimmed_deduplicated_and_kept_in_order() {
        let normalized = normalize_qualifiers(vec![
            qualifier(Some(" Player "), " 10 "),
            qualifier(Some(""), "Won"),
            qualifier(Some("Player"), "10"),
            qualifier(None, "Won"),
            qualifier(Some("Player"), "7"),
        ])
        .unwrap();
        assert_eq!(
            normalized,
            vec![
                qualifier(Some("Player"), "10"),
                qualifier(None, "Won"),
                qualifier(Some("Player"), "7"),
            ]
        );
    }

    #[test]
    fn a_qualifier_needs_a_text_without_separators() {
        assert!(normalize_qualifiers(vec![qualifier(Some("Outcome"), "  ")]).is_err());
        for (group, text) in [
            (None, "Won; late"),
            (None, "10 | 7"),
            (Some("A;B"), "x"),
            (Some("A|B"), "x"),
        ] {
            assert!(matches!(
                normalize_qualifiers(vec![qualifier(group, text)]),
                Err(AppError::Validation(_))
            ));
        }
        assert!(normalize_qualifiers(vec![qualifier(
            Some("BLOCK - LOCATION"),
            "Final Third,Set Piece"
        )])
        .is_ok());
    }

    #[test]
    fn malformed_qualifiers_are_not_silently_replaced() {
        let error = parse_annotation_qualifiers(Some("not-json".to_string()), 10).unwrap_err();
        assert!(matches!(
            error,
            rusqlite::Error::FromSqlConversionFailure(10, _, _)
        ));
    }
}

#[cfg(test)]
mod retag_tests {
    use super::{restore_annotation_at, retag_at, set_qualifiers_at, set_team_at};
    use crate::models::{
        Annotation, AnnotationTag, Qualifier, RetagAnnotation, SetAnnotationQualifiers,
        SetAnnotationTeam, TeamSide,
    };
    use rusqlite::Connection;

    fn won() -> Qualifier {
        Qualifier {
            group: Some("Outcome".into()),
            text: "Won".into(),
        }
    }

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE annotations (
            id TEXT PRIMARY KEY, project_id TEXT, category TEXT, subcategory TEXT, label TEXT,
            start_frame INTEGER, end_frame INTEGER, coder_id TEXT, scheme_version TEXT,
            notes TEXT, tags TEXT, clip_path TEXT, created_at TEXT, updated_at TEXT,
            qualifiers TEXT, team TEXT
        ); INSERT INTO annotations VALUES ('a','p','Attack','Set play','Corner',100,200,
            'coder','v7','keep notes',NULL,'clip.mp4','created','updated',
            '[{\"group\":\"Outcome\",\"text\":\"Won\"}]',NULL);",
        )
        .unwrap();
        conn
    }

    fn original() -> AnnotationTag {
        AnnotationTag {
            category: "Attack".into(),
            subcategory: Some("Set play".into()),
            label: "Corner".into(),
        }
    }
    fn input(tag: AnnotationTag) -> RetagAnnotation {
        RetagAnnotation {
            id: "a".into(),
            project_id: "p".into(),
            expected_tag: original(),
            tag,
            expected_team: None,
            team: None,
        }
    }

    #[test]
    fn restore_brings_back_a_tag_from_before_the_separator_was_refused() {
        let conn = database();
        conn.execute("UPDATE annotations SET label = 'Pass; Shot'", [])
            .unwrap();
        let snapshot = super::read_annotation(&conn, "a", "p").unwrap();
        conn.execute("DELETE FROM annotations", []).unwrap();

        restore_annotation_at(&conn, "p", &snapshot).unwrap();

        let restored = super::read_annotation(&conn, "a", "p").unwrap();
        assert_eq!(restored.label, "Pass; Shot");
    }

    #[test]
    fn restore_rejects_invalid_snapshots_and_cannot_move_a_row_between_projects() {
        let conn = database();
        let original = super::read_annotation(&conn, "a", "p").unwrap();
        let mut snapshot;
        for text in ["  ", "A|B", "A;B", " Won "] {
            snapshot = original.clone();
            snapshot.qualifiers[0].text = text.into();
            assert!(restore_annotation_at(&conn, "p", &snapshot).is_err());
        }
        snapshot = original;
        snapshot.project_id = "other".into();
        assert!(restore_annotation_at(&conn, "p", &snapshot).is_err());
        assert!(restore_annotation_at(&conn, "other", &snapshot).is_err());
        let unchanged = super::read_annotation(&conn, "a", "p").unwrap();
        assert_eq!(unchanged.label, "Corner");
        assert_eq!(unchanged.qualifiers, [won()]);
    }

    #[test]
    fn replacement_clears_subcategory_and_preserves_non_tag_fields() {
        let conn = database();
        let result = retag_at(
            &conn,
            input(AnnotationTag {
                category: "Defense".into(),
                subcategory: None,
                label: "Press".into(),
            }),
        )
        .unwrap();
        assert!(result.changed);
        assert_eq!(result.previous_tag, original());
        let a = result.annotation;
        assert_eq!(a.id, "a");
        assert_eq!(a.project_id, "p");
        assert_eq!(a.category, "Defense");
        assert_eq!(a.subcategory, None);
        assert_eq!(a.label, "Press");
        assert_eq!((a.start_frame, a.end_frame), (100, Some(200)));
        assert_eq!(a.coder_id, "coder");
        assert_eq!(a.scheme_version, "v7");
        assert_eq!(a.notes.as_deref(), Some("keep notes"));
        assert_eq!(a.qualifiers, vec![won()]);
        assert_eq!(a.clip_path.as_deref(), Some("clip.mp4"));
        assert_eq!(a.created_at, "created");
        assert_ne!(a.updated_at, "updated");
        let subcategory: Option<String> = conn
            .query_row("SELECT subcategory FROM annotations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(subcategory, None);
    }

    #[test]
    fn a_separator_in_the_new_tag_is_rejected_without_writing() {
        let conn = database();
        let error = retag_at(
            &conn,
            input(AnnotationTag {
                category: "Attack".into(),
                subcategory: None,
                label: "Pass; long".into(),
            }),
        )
        .unwrap_err();
        assert!(matches!(error, crate::error::AppError::Validation(_)));
        let (label, updated): (String, String) = conn
            .query_row("SELECT label, updated_at FROM annotations", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((label.as_str(), updated.as_str()), ("Corner", "updated"));
    }

    #[test]
    fn no_op_does_not_write_timestamp() {
        let result = retag_at(&database(), input(original())).unwrap();
        assert!(!result.changed);
        assert_eq!(result.annotation.updated_at, "updated");
    }

    #[test]
    fn stale_expected_tag_rolls_back_without_overwriting() {
        let conn = database();
        let mut request = input(AnnotationTag {
            category: "Defense".into(),
            subcategory: None,
            label: "Press".into(),
        });
        request.expected_tag.label = "Stale".into();
        assert!(retag_at(&conn, request).is_err());
        let result = retag_at(&conn, input(original())).unwrap();
        assert!(!result.changed);
        assert_eq!(result.annotation.updated_at, "updated");
    }

    #[test]
    fn exact_restore_recovers_nulls_clip_and_timestamps_without_continuity_edits() {
        let conn = database();
        conn.execute(
            "INSERT INTO annotations VALUES ('next','p','Attack',NULL,'Next',300,NULL,
                'coder','v7',NULL,NULL,NULL,'next-created','next-updated','[]',NULL)",
            [],
        )
        .unwrap();
        let snapshot = Annotation {
            id: "a".into(),
            project_id: "p".into(),
            category: "Attack".into(),
            subcategory: Some("Set play".into()),
            label: "Corner".into(),
            start_frame: 100,
            end_frame: None,
            coder_id: "coder".into(),
            scheme_version: "v7".into(),
            notes: None,
            qualifiers: vec![won()],
            team: None,
            clip_path: Some("clip.mp4".into()),
            created_at: "original-created".into(),
            updated_at: "original-updated".into(),
        };

        conn.execute("DELETE FROM annotations WHERE id = 'a'", [])
            .unwrap();
        restore_annotation_at(&conn, "p", &snapshot).unwrap();

        let restored = conn
            .query_row(
                "SELECT end_frame, notes, qualifiers, clip_path, created_at, updated_at
                 FROM annotations WHERE id = 'a'",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            restored,
            (
                None,
                None,
                "[{\"group\":\"Outcome\",\"text\":\"Won\"}]".into(),
                Some("clip.mp4".into()),
                "original-created".into(),
                "original-updated".into(),
            )
        );
        let next_end: Option<i64> = conn
            .query_row(
                "SELECT end_frame FROM annotations WHERE id = 'next'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(next_end, None);
    }

    #[test]
    fn full_snapshots_support_undo_redo_without_layout() {
        let conn = database();
        let tag = AnnotationTag {
            category: "Transition".into(),
            subcategory: Some("Recovery".into()),
            label: String::new(),
        };
        let result = retag_at(&conn, input(tag.clone())).unwrap();
        let undone = retag_at(
            &conn,
            RetagAnnotation {
                id: "a".into(),
                project_id: "p".into(),
                expected_tag: tag.clone(),
                tag: result.previous_tag,
                expected_team: result.previous_team,
                team: result.previous_team,
            },
        )
        .unwrap();
        assert_eq!(AnnotationTag::from(&undone.annotation), original());
        let redone = retag_at(&conn, input(tag.clone())).unwrap();
        assert_eq!(AnnotationTag::from(&redone.annotation), tag);
    }

    #[test]
    fn wrong_project_cannot_modify_annotation() {
        let conn = database();
        let mut request = input(original());
        request.project_id = "other".into();
        assert!(retag_at(&conn, request).is_err());
        assert!(!retag_at(&conn, input(original())).unwrap().changed);
    }

    fn qualify(expected: Vec<Qualifier>, qualifiers: Vec<Qualifier>) -> SetAnnotationQualifiers {
        SetAnnotationQualifiers {
            id: "a".into(),
            project_id: "p".into(),
            expected,
            qualifiers,
        }
    }

    fn player(text: &str) -> Qualifier {
        Qualifier {
            group: Some("Player".into()),
            text: text.into(),
        }
    }

    #[test]
    fn qualifiers_change_alone_and_return_the_previous_list() {
        let conn = database();
        let result =
            set_qualifiers_at(&conn, qualify(vec![won()], vec![won(), player("10")])).unwrap();
        assert!(result.changed);
        assert_eq!(result.previous, vec![won()]);
        let a = result.annotation;
        assert_eq!(a.qualifiers, vec![won(), player("10")]);
        assert_eq!(AnnotationTag::from(&a), original());
        assert_eq!((a.start_frame, a.end_frame), (100, Some(200)));
        assert_eq!(a.notes.as_deref(), Some("keep notes"));
        assert_ne!(a.updated_at, "updated");
        let stored: String = conn
            .query_row(
                "SELECT qualifiers FROM annotations WHERE id = 'a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            stored,
            "[{\"group\":\"Outcome\",\"text\":\"Won\"},{\"group\":\"Player\",\"text\":\"10\"}]"
        );
    }

    #[test]
    fn a_stale_qualifier_list_is_refused_without_writing() {
        let conn = database();
        assert!(set_qualifiers_at(&conn, qualify(vec![], vec![player("10")])).is_err());
        let unchanged = set_qualifiers_at(&conn, qualify(vec![won()], vec![won()])).unwrap();
        assert!(!unchanged.changed);
        assert_eq!(unchanged.annotation.updated_at, "updated");
    }

    #[test]
    fn a_rejected_qualifier_writes_nothing() {
        let conn = database();
        let bad = Qualifier {
            group: None,
            text: "Won; late".into(),
        };
        assert!(set_qualifiers_at(&conn, qualify(vec![won()], vec![bad])).is_err());
        let unchanged = set_qualifiers_at(&conn, qualify(vec![won()], vec![won()])).unwrap();
        assert_eq!(unchanged.annotation.qualifiers, vec![won()]);
    }

    #[test]
    fn qualifier_undo_and_redo_round_trip() {
        let conn = database();
        let after = vec![player("7")];
        let done = set_qualifiers_at(&conn, qualify(vec![won()], after.clone())).unwrap();
        let undone = set_qualifiers_at(&conn, qualify(after.clone(), done.previous)).unwrap();
        assert_eq!(undone.annotation.qualifiers, vec![won()]);
        let redone = set_qualifiers_at(&conn, qualify(vec![won()], after.clone())).unwrap();
        assert_eq!(redone.annotation.qualifiers, after);
    }

    #[test]
    fn a_retag_keeps_qualifiers() {
        let conn = database();
        let result = retag_at(
            &conn,
            input(AnnotationTag {
                category: "Defense".into(),
                subcategory: None,
                label: "Press".into(),
            }),
        )
        .unwrap();
        assert_eq!(result.annotation.qualifiers, vec![won()]);
    }

    fn team(expected: Option<TeamSide>, team: Option<TeamSide>) -> SetAnnotationTeam {
        SetAnnotationTeam {
            id: "a".into(),
            project_id: "p".into(),
            expected,
            team,
        }
    }

    fn stored_team(conn: &Connection) -> Option<String> {
        conn.query_row("SELECT team FROM annotations WHERE id = 'a'", [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    #[test]
    fn the_team_changes_alone_and_undoes() {
        let conn = database();
        let set = set_team_at(&conn, team(None, Some(TeamSide::Away))).unwrap();
        assert!(set.changed);
        assert_eq!(set.previous, None);
        let a = &set.annotation;
        assert_eq!(a.team, Some(TeamSide::Away));
        assert_eq!(AnnotationTag::from(a), original());
        assert_eq!(a.qualifiers, vec![won()]);
        assert_eq!(a.notes.as_deref(), Some("keep notes"));
        assert_ne!(a.updated_at, "updated");
        assert_eq!(stored_team(&conn).as_deref(), Some("away"));

        let undone = set_team_at(&conn, team(Some(TeamSide::Away), set.previous)).unwrap();
        assert_eq!(undone.annotation.team, None);
        assert_eq!(stored_team(&conn), None);
    }

    #[test]
    fn a_stale_team_is_refused_without_writing() {
        let conn = database();
        assert!(set_team_at(&conn, team(Some(TeamSide::Home), Some(TeamSide::Away))).is_err());
        assert_eq!(stored_team(&conn), None);
        let unchanged = set_team_at(&conn, team(None, None)).unwrap();
        assert!(!unchanged.changed);
        assert_eq!(unchanged.annotation.updated_at, "updated");
    }

    #[test]
    fn a_retag_takes_the_buttons_team_and_undoes_it() {
        let conn = database();
        let tag = AnnotationTag {
            category: "Defense".into(),
            subcategory: None,
            label: "Press".into(),
        };
        let result = retag_at(
            &conn,
            RetagAnnotation {
                team: Some(TeamSide::Home),
                ..input(tag.clone())
            },
        )
        .unwrap();
        assert!(result.changed);
        assert_eq!(result.previous_team, None);
        assert_eq!(result.annotation.team, Some(TeamSide::Home));
        assert_eq!(stored_team(&conn).as_deref(), Some("home"));

        let undone = retag_at(
            &conn,
            RetagAnnotation {
                id: "a".into(),
                project_id: "p".into(),
                expected_tag: tag,
                tag: result.previous_tag,
                expected_team: Some(TeamSide::Home),
                team: result.previous_team,
            },
        )
        .unwrap();
        assert_eq!(AnnotationTag::from(&undone.annotation), original());
        assert_eq!(undone.annotation.team, None);
    }

    #[test]
    fn a_team_alone_is_a_retag_and_a_stale_team_refuses_it() {
        let conn = database();
        let same_tag = retag_at(
            &conn,
            RetagAnnotation {
                team: Some(TeamSide::Away),
                ..input(original())
            },
        )
        .unwrap();
        assert!(same_tag.changed);
        assert_eq!(same_tag.annotation.team, Some(TeamSide::Away));

        // The window still believes the annotation has no team.
        assert!(retag_at(&conn, input(original())).is_err());
        assert_eq!(stored_team(&conn).as_deref(), Some("away"));
    }
}

#[cfg(test)]
mod clip_path_tests {
    use super::{clip_location, restore_annotation_at, stored_clip_path, with_clip_location};
    use crate::models::Annotation;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use tempfile::tempdir;

    const CLIP: &str = "Attack_1000_5000_0a1b2c3d.mp4";

    /// A project folder with one auto-clip in `clips/`, by its resolved path.
    fn project(parent: &Path, name: &str) -> PathBuf {
        let root = parent.canonicalize().unwrap().join(name);
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips").join(CLIP), b"").unwrap();
        root
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn a_clip_is_stored_relative_and_found_under_the_moved_project() {
        let parent = tempdir().unwrap();
        let before = project(parent.path(), "match");
        let clip = before.join("clips").join(CLIP);
        let stored = stored_clip_path(&text(&before), &text(&clip));
        assert_eq!(stored, format!("clips/{CLIP}"));
        assert_eq!(clip_location(&before, &stored), text(&clip));

        let after = before.with_file_name("match-on-another-computer");
        std::fs::rename(&before, &after).unwrap();
        let found = clip_location(&after, &stored);
        assert_eq!(found, text(&after.join("clips").join(CLIP)));
        assert!(Path::new(&found).exists());
    }

    #[test]
    fn an_absolute_path_from_an_earlier_build_is_used_while_its_file_exists() {
        let parent = tempdir().unwrap();
        let root = project(parent.path(), "match");
        let stored = text(&root.join("clips").join(CLIP));
        assert_eq!(clip_location(&root, &stored), stored);

        // A clip kept somewhere else entirely is not second-guessed either.
        let elsewhere = tempdir().unwrap();
        let external = elsewhere.path().canonicalize().unwrap().join(CLIP);
        std::fs::write(&external, b"").unwrap();
        assert_eq!(clip_location(&root, &text(&external)), text(&external));
    }

    #[test]
    fn an_absolute_path_whose_file_is_gone_falls_back_to_the_projects_clips() {
        let parent = tempdir().unwrap();
        let before = project(parent.path(), "match");
        let stored_by_an_earlier_build = text(&before.join("clips").join(CLIP));

        let after = before.with_file_name("match-on-another-computer");
        std::fs::rename(&before, &after).unwrap();
        assert_eq!(
            clip_location(&after, &stored_by_an_earlier_build),
            text(&after.join("clips").join(CLIP))
        );

        // Nowhere to be found: the stored path is reported as it is.
        std::fs::remove_file(after.join("clips").join(CLIP)).unwrap();
        assert_eq!(
            clip_location(&after, &stored_by_an_earlier_build),
            stored_by_an_earlier_build
        );
    }

    #[test]
    fn an_absolute_path_another_system_wrote_falls_back_to_the_projects_clips() {
        let parent = tempdir().unwrap();
        let root = project(parent.path(), "match");
        let clip = root.join("clips").join(CLIP);
        let stored_elsewhere = [
            format!("/Users/x/match/clips/{CLIP}"),
            format!(r"C:\match\clips\{CLIP}"),
            format!(r"\\?\C:\match\clips\{CLIP}"),
            format!(r"\\server\share\match\clips\{CLIP}"),
        ];
        for stored in &stored_elsewhere {
            assert_eq!(clip_location(&root, stored), text(&clip), "{stored}");
        }

        // Nowhere to be found: reported as stored, not joined to the project.
        std::fs::remove_file(&clip).unwrap();
        for stored in &stored_elsewhere {
            assert_eq!(&clip_location(&root, stored), stored);
        }
    }

    #[test]
    fn undo_restores_the_clip_in_its_stored_form() {
        let parent = tempdir().unwrap();
        let root = project(parent.path(), "match");
        let clip = text(&root.join("clips").join(CLIP));
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE annotations (
                id TEXT PRIMARY KEY, project_id TEXT, category TEXT, subcategory TEXT,
                label TEXT, start_frame INTEGER, end_frame INTEGER, coder_id TEXT,
                scheme_version TEXT, notes TEXT, tags TEXT, clip_path TEXT,
                created_at TEXT, updated_at TEXT, qualifiers TEXT, team TEXT
            );",
        )
        .unwrap();
        // What the window holds: the clip by its absolute path.
        let held = Annotation {
            id: "a".into(),
            project_id: "p".into(),
            category: "Attack".into(),
            subcategory: None,
            label: "Corner".into(),
            start_frame: 25,
            end_frame: Some(125),
            coder_id: "coder".into(),
            scheme_version: "v7".into(),
            notes: None,
            qualifiers: Vec::new(),
            team: None,
            clip_path: Some(clip.clone()),
            created_at: "created".into(),
            updated_at: "updated".into(),
        };
        let stored = Annotation {
            clip_path: held
                .clip_path
                .as_deref()
                .map(|clip_path| stored_clip_path(&text(&root), clip_path)),
            ..held.clone()
        };
        restore_annotation_at(&conn, "p", &stored).unwrap();

        let row: Option<String> = conn
            .query_row("SELECT clip_path FROM annotations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(row, Some(format!("clips/{CLIP}")));
        // And the window gets the same file back.
        assert_eq!(with_clip_location(&root, stored).clip_path, Some(clip));
        // An annotation without a clip stays without one.
        let bare = Annotation {
            clip_path: None,
            ..held
        };
        assert_eq!(with_clip_location(&root, bare).clip_path, None);
    }
}
