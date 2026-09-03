use crate::commands::blocking;
use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, CreateAnnotation};
use crate::utils::path::validate_path;
use rusqlite::params;
use specta::specta;
use std::path::PathBuf;
use tauri::AppHandle;
use uuid::Uuid;

pub(crate) fn parse_annotation_tags(
    raw: Option<String>,
    column_index: usize,
) -> rusqlite::Result<Vec<String>> {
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

/// Validate the project path and resolve the database expected to be active.
fn project_db_path(project_path: &str) -> AppResult<PathBuf> {
    let canonical = validate_path(project_path)?;
    Ok(canonical.join("project.sqlite"))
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

        let id = input
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let tags = input.tags.unwrap_or_default();
        let tags_json = serde_json::to_string(&tags)?;

        sqlite.with_conn_at(&db_path, |conn| {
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
            tags,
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
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, project_id, category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
                 FROM annotations
                 WHERE project_id = ?1
                 ORDER BY start_frame ASC"
            ).map_err(|e| AppError::Database(e.to_string()))?;

            let rows = stmt
                .query_map(params![project_id], |row| {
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
                        tags: parse_annotation_tags(row.get(10)?, 10)?,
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
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn update_annotation(
    app: AppHandle,
    project_path: String,
    input: crate::models::UpdateAnnotation,
) -> AppResult<Annotation> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        // Fetch existing record, apply partial updates, save back
        let existing: Annotation = sqlite.with_conn_at(&db_path, |conn| {
            let mut stmt = conn.prepare(
                "SELECT category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path, created_at
                 FROM annotations WHERE id = ?1 AND project_id = ?2"
            ).map_err(|e| AppError::Database(e.to_string()))?;

            stmt.query_row(params![input.id, input.project_id], |row| {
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
                    tags: parse_annotation_tags(row.get(8)?, 8)?,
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

        sqlite.with_conn_at(&db_path, |conn| {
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
    use super::parse_annotation_tags;

    #[test]
    fn null_tags_remain_an_empty_business_value() {
        assert_eq!(
            parse_annotation_tags(None, 10).unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn malformed_tags_are_not_silently_replaced() {
        let error = parse_annotation_tags(Some("not-json".to_string()), 10).unwrap_err();
        assert!(matches!(
            error,
            rusqlite::Error::FromSqlConversionFailure(10, _, _)
        ));
    }
}
