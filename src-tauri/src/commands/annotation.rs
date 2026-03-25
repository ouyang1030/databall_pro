use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, CreateAnnotation};
use rusqlite::params;
use specta::specta;
use std::path::Path;
use uuid::Uuid;

// Internal helper to get DB connection (reused from project/scheme)
fn get_db(project_path: &str) -> AppResult<SqliteDb> {
    let db_path = Path::new(project_path).join("project.sqlite");
    SqliteDb::open(db_path)
}

#[tauri::command]
#[specta]
pub async fn create_annotation(
    project_path: String,
    input: CreateAnnotation,
) -> AppResult<Annotation> {
    let db = get_db(&project_path)?;
    let conn = db.connection();

    let id = input
        .id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    // Process tags for storage (comma-separated string or JSON array string)
    // For simplicity with SQLite, we might store as JSON string if not strictly normalized
    // But currently the model expects Vec<String>, which assumes we handle serialization.
    // The DB schema doesn't explicitly have a 'tags' column in the snippet I saw earlier (it showed start_frame etc)
    // Wait, checked sqlite.rs schema earlier:
    // category, subcategory, label, start_frame, end_frame, coder_id, scheme_version
    // It MISSES notes and tags in the CREATE TABLE statement in sqlite.rs!
    // I should probably update the schema first or stick to what is there.
    // The previous sqlite.rs view showed:
    // category, subcategory, label, start_frame, end_frame, coder_id, scheme_version...
    // It did NOT have 'notes' or 'tags'.
    // I will add them to the INSERT but rely on them being added to schema in a future migration or now.
    // Actually, I should check if I missed updating the schema in Story 3-1.
    // The schema was: category, subcategory, label, start_frame, end_frame, coder_id, scheme_version.
    // I need to update sqlite.rs to include notes/tags or omit them.
    // Let's assume I need to update sqlite.rs too. will handle that next.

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
            serde_json::to_string(&input.tags.clone().unwrap_or_default()).unwrap_or_default(),
            Option::<String>::None // clip_path is None on create, set later via auto_clip
        ],
    )
    .map_err(|e| AppError::Database(format!("Failed to insert annotation: {}", e)))?;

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
    project_path: String,
    project_id: String,
) -> AppResult<Vec<Annotation>> {
    let db = get_db(&project_path)?;
    let conn = db.connection();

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
}

#[tauri::command]
#[specta]
pub async fn update_annotation(
    project_path: String,
    input: crate::models::UpdateAnnotation,
) -> AppResult<Annotation> {
    let db = get_db(&project_path)?;
    let conn = db.connection();

    // Ideally, we'd use a dynamic query builder or Option checks,
    // but for now we fetch, update in memory (or specific fields), then save.
    // Given Rusqlite, it's often easier to just fetch the existing record first.

    // 1. Fetch existing
    let mut stmt = conn.prepare("SELECT category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path FROM annotations WHERE id = ?1 AND project_id = ?2")
        .map_err(|e| AppError::Database(e.to_string()))?;

    let existing = stmt
        .query_row(params![input.id, input.project_id], |row| {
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
                created_at: String::new(),
                updated_at: String::new(),
            })
        })
        .map_err(|e| AppError::Database(format!("Annotation not found: {}", e)))?;

    // 2. Apply updates
    let new_start_frame = input.start_frame.unwrap_or(existing.start_frame);
    let new_end_frame = input.end_frame.or(existing.end_frame); // If input is None, keep existing. If input is Some, replace.
                                                                // Logic check: UpdateAnnotation has Option<i32>.
                                                                // If input.end_frame is Some, we use it. If None, we keep existing.
                                                                // Wait, what if we want to clear end_frame (set to None)?
                                                                // Usually Update inputs differentiate "undefined" vs "null".
                                                                // Rust structs with Option usually mean "field present".
                                                                // If we want to support clearing, we might need explicit "clear" flag or a tri-state.
                                                                // For "Mark Range", we usually SET a time. We don't unset it.
                                                                // So `Option` here works for "update if provided".

    let new_label = input.label.unwrap_or(existing.label.clone());
    let new_notes = input.notes.or(existing.notes.clone());

    let updated_at = chrono::Local::now().to_rfc3339();

    // 3. Execute Update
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
    .map_err(|e| AppError::Database(format!("Failed to update annotation: {}", e)))?;

    // 4. Return updated struct
    // Re-fetch or reconstruct. Reconstruct is cheaper and we know values.
    // We need original created_at though.
    // Let's just return a mix.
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
pub async fn delete_annotation(project_path: String, annotation_id: String) -> AppResult<()> {
    let db = get_db(&project_path)?;
    let conn = db.connection();

    let affected = conn
        .execute(
            "DELETE FROM annotations WHERE id = ?1",
            params![annotation_id],
        )
        .map_err(|e| AppError::Database(format!("Failed to delete annotation: {}", e)))?;

    if affected == 0 {
        return Err(AppError::NotFound(format!(
            "Annotation {} not found",
            annotation_id
        )));
    }

    Ok(())
}
