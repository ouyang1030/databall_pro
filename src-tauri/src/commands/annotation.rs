use crate::commands::blocking;
use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, CreateAnnotation};
use crate::utils::path::validate_path;
use rusqlite::params;
use specta::specta;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};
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

fn validate_annotation_tag(tag: &crate::models::AnnotationTag) -> AppResult<()> {
    validate_tag_text("Category", &tag.category)?;
    if let Some(subcategory) = tag.subcategory.as_deref() {
        validate_tag_text("Subcategory", subcategory)?;
    }
    validate_tag_text("Label", &tag.label)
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
        validate_annotation_tag(&crate::models::AnnotationTag {
            category: input.category.clone(),
            subcategory: input.subcategory.clone(),
            label: input.label.clone(),
        })?;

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
        if let Some(label) = input.label.as_deref() {
            validate_tag_text("Label", label)?;
        }

        sqlite.with_conn_at(&db_path, |conn| {
            let transaction = conn.unchecked_transaction()?;
            let mut existing: Annotation = transaction
                .query_row(
                    "SELECT category, subcategory, label, start_frame, end_frame, coder_id, scheme_version, notes, tags, clip_path, created_at
                     FROM annotations WHERE id = ?1 AND project_id = ?2",
                    params![input.id, input.project_id],
                    |row| {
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
                    },
                )
                .map_err(|e| AppError::Database(format!("Annotation not found: {e}")))?;
            existing.start_frame = input.start_frame.unwrap_or(existing.start_frame);
            existing.end_frame = input.end_frame.or(existing.end_frame);
            existing.label = input.label.unwrap_or(existing.label);
            existing.notes = input.notes.or(existing.notes);
            existing.updated_at = chrono::Local::now().to_rfc3339();

            let affected = transaction.execute(
                "UPDATE annotations SET
                    start_frame = ?1,
                    end_frame = ?2,
                    label = ?3,
                    notes = ?4,
                    updated_at = ?5
                 WHERE id = ?6 AND project_id = ?7",
                params![
                    existing.start_frame,
                    existing.end_frame,
                    existing.label,
                    existing.notes,
                    existing.updated_at,
                    existing.id,
                    existing.project_id
                ],
            )
            .map_err(|e| AppError::Database(format!("Failed to update annotation: {e}")))?;
            if affected != 1 {
                return Err(AppError::NotFound("Annotation disappeared during update".into()));
            }
            transaction.commit()?;
            Ok(existing)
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
        let db_path = project_db_path(&project_path)?;
        sqlite.with_conn_at(&db_path, |conn| {
            restore_annotation_at(conn, &annotation)?;
            Ok(annotation)
        })
    })
    .await
}

fn restore_annotation_at(conn: &rusqlite::Connection, annotation: &Annotation) -> AppResult<()> {
    conn.execute(
        "INSERT INTO annotations (
                    id, project_id, category, subcategory, label,
                    start_frame, end_frame, coder_id, scheme_version,
                    notes, tags, clip_path, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET
                    project_id = excluded.project_id,
                    category = excluded.category,
                    subcategory = excluded.subcategory,
                    label = excluded.label,
                    start_frame = excluded.start_frame,
                    end_frame = excluded.end_frame,
                    coder_id = excluded.coder_id,
                    scheme_version = excluded.scheme_version,
                    notes = excluded.notes,
                    tags = excluded.tags,
                    clip_path = excluded.clip_path,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at",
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
            serde_json::to_string(&annotation.tags)?,
            annotation.clip_path,
            annotation.created_at,
            annotation.updated_at,
        ],
    )?;
    Ok(())
}

/// Read, compare and replace in one transaction. Other annotation fields remain untouched.
fn retag_at(
    conn: &rusqlite::Connection,
    input: crate::models::RetagAnnotation,
) -> AppResult<crate::models::RetagAnnotationResult> {
    validate_annotation_tag(&input.tag)?;
    let transaction = conn.unchecked_transaction()?;
    let mut annotation = transaction
        .query_row(
            "SELECT id, project_id, category, subcategory, label, start_frame, end_frame,
                coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
         FROM annotations WHERE id = ?1 AND project_id = ?2",
            params![input.id, input.project_id],
            |row| {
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
            },
        )
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("Annotation not found".into())
            }
            error => AppError::from(error),
        })?;
    let previous_tag = crate::models::AnnotationTag::from(&annotation);
    if previous_tag != input.expected_tag {
        return Err(AppError::Validation(
            "Annotation tag changed; select the label again".into(),
        ));
    }
    let changed = previous_tag != input.tag;
    if changed {
        annotation.updated_at = chrono::Local::now().to_rfc3339();
        transaction.execute(
            "UPDATE annotations SET category = ?1, subcategory = ?2, label = ?3, updated_at = ?4
             WHERE id = ?5 AND project_id = ?6",
            params![
                input.tag.category,
                input.tag.subcategory,
                input.tag.label,
                annotation.updated_at,
                input.id,
                input.project_id
            ],
        )?;
        annotation.category = input.tag.category;
        annotation.subcategory = input.tag.subcategory;
        annotation.label = input.tag.label;
    }
    transaction.commit()?;
    Ok(crate::models::RetagAnnotationResult {
        annotation,
        previous_tag,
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
        let db_path = project_db_path(&project_path)?;
        let result = sqlite.with_conn_at(&db_path, |conn| retag_at(conn, input))?;
        if result.changed {
            // The commit already succeeded. An event delivery failure must not report a
            // failed mutation and encourage a duplicate retry.
            if let Err(error) = events.emit(
                "cross:annotation-changed",
                serde_json::json!({
                    "projectDir": project_path, "projectId": result.annotation.project_id,
                }),
            ) {
                log::warn!("Failed to broadcast annotation replacement: {error}");
            }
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
    use super::{parse_annotation_tags, validate_annotation_tag, validate_tag_text};
    use crate::error::AppError;
    use crate::models::AnnotationTag;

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

#[cfg(test)]
mod retag_tests {
    use super::{restore_annotation_at, retag_at};
    use crate::models::{Annotation, AnnotationTag, RetagAnnotation};
    use rusqlite::Connection;

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE annotations (
            id TEXT PRIMARY KEY, project_id TEXT, category TEXT, subcategory TEXT, label TEXT,
            start_frame INTEGER, end_frame INTEGER, coder_id TEXT, scheme_version TEXT,
            notes TEXT, tags TEXT, clip_path TEXT, created_at TEXT, updated_at TEXT
        ); INSERT INTO annotations VALUES ('a','p','Attack','Set play','Corner',100,200,
            'coder','v7','keep notes','[\"aux\"]','clip.mp4','created','updated');",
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
        }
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
        assert_eq!(a.tags, vec!["aux"]);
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
                'coder','v7',NULL,'[]',NULL,'next-created','next-updated')",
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
            tags: vec!["aux".into()],
            clip_path: Some("clip.mp4".into()),
            created_at: "original-created".into(),
            updated_at: "original-updated".into(),
        };

        conn.execute("DELETE FROM annotations WHERE id = 'a'", [])
            .unwrap();
        restore_annotation_at(&conn, &snapshot).unwrap();

        let restored = conn
            .query_row(
                "SELECT end_frame, notes, tags, clip_path, created_at, updated_at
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
                "[\"aux\"]".into(),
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
}
