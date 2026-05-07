use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, CreateAnnotation};
use crate::utils::path::validate_path;
use rusqlite::params;
use specta::specta;
use tauri::State;
use uuid::Uuid;

/// Internal helper: validate the project path and confirm the SQLite file
/// is on disk. The singleton itself was connected by `open_project`; this
/// helper just gatekeeps obviously-bad inputs (path traversal, missing DB)
/// before we delegate the actual work to the singleton.
fn ensure_project_db(project_path: &str) -> AppResult<()> {
    let canonical = validate_path(project_path)?;
    let db_path = canonical.join("project.sqlite");
    if !db_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    Ok(())
}

#[tauri::command]
#[specta]
pub async fn create_annotation(
    sqlite: State<'_, SqliteDb>,
    project_path: String,
    input: CreateAnnotation,
) -> AppResult<Annotation> {
    ensure_project_db(&project_path)?;

    let id = input
        .id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let tags_json =
        serde_json::to_string(&input.tags.clone().unwrap_or_default()).unwrap_or_default();

    sqlite.with_conn(|conn| {
        conn.execute(
            "INSERT INTO annotations (
                id, project_id, category, subcategory, label,
                start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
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
                tags_json,
                Option::<String>::None // clip_path is None on create, set later via auto_clip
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
        tags: input.tags.unwrap_or_default(),
        clip_path: None,
        created_at: chrono::Local::now().to_rfc3339(),
        updated_at: chrono::Local::now().to_rfc3339(),
    })
}

#[tauri::command]
#[specta]
pub async fn get_project_annotations(
    sqlite: State<'_, SqliteDb>,
    project_path: String,
    project_id: String,
) -> AppResult<Vec<Annotation>> {
    ensure_project_db(&project_path)?;

    sqlite.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, project_id, category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
             FROM annotations
             WHERE project_id = ?1
             ORDER BY start_frame ASC"
        ).map_err(|e| AppError::Database(e.to_string()))?;

        let rows = stmt
            .query_map(params![project_id], |row| {
                let tags_str: String = row.get(10).unwrap_or_default();
                let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();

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
                    tags,
                    clip_path: row.get(11)?,
                    created_at: row.get(12)?,
                    updated_at: row.get(13)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut annotations = Vec::new();
        for row in rows {
            annotations.push(row.map_err(|e| AppError::Database(e.to_string()))?);
        }

        Ok(annotations)
    })
}

#[tauri::command]
#[specta]
pub async fn update_annotation(
    sqlite: State<'_, SqliteDb>,
    project_path: String,
    input: crate::models::UpdateAnnotation,
) -> AppResult<Annotation> {
    ensure_project_db(&project_path)?;

    // Fetch existing record, apply partial updates, save back
    let existing: Annotation = sqlite.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path, created_at
             FROM annotations WHERE id = ?1 AND project_id = ?2"
        ).map_err(|e| AppError::Database(e.to_string()))?;

        stmt.query_row(params![input.id, input.project_id], |row| {
            let tags_str: String = row.get(8).unwrap_or_default();
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();

            Ok(Annotation {
                id: input.id.clone(),
                project_id: input.project_id.clone(),
                category: row.get(0)?,
                subcategory: row.get(1)?,
                label: row.get(2)?,
                start_frame: row.get(3)?,
                end_frame: row.get(4)?,
                coder_id: row.get(5)?,
                scheme_version: row.get(6)?,
                notes: row.get(7)?,
                tags,
                clip_path: row.get(9)?,
                created_at: row.get(10)?,
                updated_at: String::new(),
            })
        })
        .map_err(|e| AppError::Database(format!("Annotation not found: {e}")))
    })?;

    // Apply partial updates — None means "keep existing"
    let new_start_frame = input.start_frame.unwrap_or(existing.start_frame);
    let new_end_frame = input.end_frame.or(existing.end_frame);
    let new_label = input.label.unwrap_or(existing.label.clone());
    let new_notes = input.notes.or(existing.notes.clone());

    let updated_at = chrono::Local::now().to_rfc3339();

    sqlite.with_conn(|conn| {
        conn.execute(
            "UPDATE annotations SET
                start_frame = ?1,
                end_frame = ?2,
                label = ?3,
                notes = ?4,
                updated_at = ?5
             WHERE id = ?6 AND project_id = ?7",
            params![
                new_start_frame,
                new_end_frame,
                new_label,
                new_notes,
                updated_at,
                input.id,
                input.project_id
            ],
        )
        .map_err(|e| AppError::Database(format!("Failed to update annotation: {e}")))?;
        Ok(())
    })?;

    Ok(Annotation {
        id: existing.id,
        project_id: existing.project_id,
        category: existing.category,
        subcategory: existing.subcategory,
        label: new_label,
        start_frame: new_start_frame,
        end_frame: new_end_frame,
        coder_id: existing.coder_id,
        scheme_version: existing.scheme_version,
        notes: new_notes,
        tags: existing.tags,
        clip_path: existing.clip_path,
        created_at: existing.created_at,
        updated_at,
    })
}

#[tauri::command]
#[specta]
pub async fn delete_annotation(
    sqlite: State<'_, SqliteDb>,
    project_path: String,
    annotation_id: String,
) -> AppResult<()> {
    ensure_project_db(&project_path)?;

    let affected = sqlite.with_conn(|conn| {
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
}
