//! VFX effect persistence (E2-γ.4).
//!
//! User-drawn arrows / text / zones on telestration clips are stored as
//! JSON blobs keyed by clip path. Schema evolves on the TypeScript side
//! (VfxEffect discriminated union); Rust only stores and round-trips the
//! payload string, so adding new effect kinds in v2.1 needs no SQL
//! migration.

use crate::commands::blocking;
use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::utils::path::validate_path;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use specta::specta;
use tauri::AppHandle;

/// The project's database path, for `SqliteDb::with_conn_at`.
///
/// The commands here used `with_conn`, which writes to whichever project the
/// singleton connection holds. The Telestration window flushes an old clip's
/// pending edits when its project changes, and by then the connection can
/// already be the new project's — the old project's effects landed in the new
/// project's `vfx_effects`. `with_conn_at` refuses instead.
fn project_db_path(project_path: &str) -> AppResult<std::path::PathBuf> {
    let db_path = validate_path(project_path)?.join("project.sqlite");
    if !db_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    Ok(db_path)
}

#[derive(Serialize, Deserialize, specta::Type, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StoredVfxEffect {
    pub id: String,
    /// Discriminator copied from the payload for cheap filtering / debug
    /// queries (e.g. counting arrows per clip without parsing every blob).
    pub kind: String,
    /// JSON-encoded effect mirroring the TS `VfxEffect` discriminated union.
    pub payload_json: String,
}

#[tauri::command]
#[specta]
pub async fn list_vfx_effects(
    app: AppHandle,
    project_path: String,
    clip_path: String,
) -> AppResult<Vec<StoredVfxEffect>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, kind, payload_json
                     FROM vfx_effects
                     WHERE clip_path = ?1
                     ORDER BY created_at ASC",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            let rows = stmt
                .query_map(params![clip_path], |row| {
                    Ok(StoredVfxEffect {
                        id: row.get(0)?,
                        kind: row.get(1)?,
                        payload_json: row.get(2)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?;

            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn save_vfx_effect(
    app: AppHandle,
    project_path: String,
    clip_path: String,
    effect: StoredVfxEffect,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(clip_path, id) DO UPDATE SET
                     kind = excluded.kind,
                     payload_json = excluded.payload_json",
                params![clip_path, effect.id, effect.kind, effect.payload_json],
            )
            .map_err(|e| AppError::Database(format!("Failed to save VFX effect: {e}")))?;
            Ok(())
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn delete_vfx_effect(
    app: AppHandle,
    project_path: String,
    clip_path: String,
    effect_id: String,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "DELETE FROM vfx_effects WHERE clip_path = ?1 AND id = ?2",
                params![clip_path, effect_id],
            )
            .map_err(|e| AppError::Database(format!("Failed to delete VFX effect: {e}")))?;
            Ok(())
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn clear_vfx_effects(
    app: AppHandle,
    project_path: String,
    clip_path: String,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "DELETE FROM vfx_effects WHERE clip_path = ?1",
                params![clip_path],
            )
            .map_err(|e| AppError::Database(format!("Failed to clear VFX effects: {e}")))?;
            Ok(())
        })
    })
    .await
}

/// Load the freeze-frame hold segments blob for a clip. `None` = the clip
/// has no holds (never had any, or they were all removed).
#[tauri::command]
#[specta]
pub async fn load_vfx_holds(
    app: AppHandle,
    project_path: String,
    clip_path: String,
) -> AppResult<Option<String>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            conn.query_row(
                "SELECT payload_json FROM vfx_holds WHERE clip_path = ?1",
                params![clip_path],
                |row| row.get::<_, String>(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(AppError::Database(other.to_string())),
            })
        })
    })
    .await
}

/// Save (or clear) the freeze-frame hold segments blob for a clip. An empty
/// payload deletes the row so clips without holds stay zero-cost.
#[tauri::command]
#[specta]
pub async fn save_vfx_holds(
    app: AppHandle,
    project_path: String,
    clip_path: String,
    payload_json: Option<String>,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let db_path = project_db_path(&project_path)?;

        sqlite.with_conn_at(&db_path, |conn| {
            match &payload_json {
                Some(payload) => conn
                    .execute(
                        "INSERT INTO vfx_holds (clip_path, payload_json, updated_at)
                         VALUES (?1, ?2, datetime('now'))
                         ON CONFLICT(clip_path) DO UPDATE SET
                             payload_json = excluded.payload_json,
                             updated_at = excluded.updated_at",
                        params![clip_path, payload],
                    )
                    .map_err(|e| AppError::Database(format!("Failed to save VFX holds: {e}")))?,
                None => conn
                    .execute(
                        "DELETE FROM vfx_holds WHERE clip_path = ?1",
                        params![clip_path],
                    )
                    .map_err(|e| AppError::Database(format!("Failed to clear VFX holds: {e}")))?,
            };
            Ok(())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::SqliteDb;
    use tempfile::tempdir;

    /// Spin up a project-shaped SQLite at `dir/project.sqlite`, run all
    /// migrations, and return both the db handle and the project root path.
    fn setup_project_db() -> (SqliteDb, tempfile::TempDir) {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let db = SqliteDb::new();
        db.connect(&db_path).unwrap();
        db.init_schema().unwrap();
        (db, dir)
    }

    #[test]
    fn effects_are_only_written_to_the_project_they_belong_to() {
        // The Telestration window can flush an old project's pending edits
        // after the singleton connection has moved to a new project.
        // Connected by its canonical path, as `open_project` does.
        let current = tempdir().unwrap();
        std::fs::write(current.path().join("project.sqlite"), b"").unwrap();
        let current_db = project_db_path(&current.path().to_string_lossy()).unwrap();
        let db = SqliteDb::new();
        db.connect(&current_db).unwrap();
        let old_project = tempdir().unwrap();
        std::fs::write(old_project.path().join("project.sqlite"), b"").unwrap();

        let old_db = project_db_path(&old_project.path().to_string_lossy()).unwrap();
        assert!(db.with_conn_at(&old_db, |_| Ok(())).is_err());

        assert!(db.with_conn_at(&current_db, |_| Ok(())).is_ok());
    }

    #[test]
    fn test_save_and_list_roundtrip() {
        let (db, _dir) = setup_project_db();

        let effect = StoredVfxEffect {
            id: "e1".into(),
            kind: "arrow".into(),
            payload_json: r#"{"id":"e1","kind":"arrow","start":[0.1,0.2],"end":[0.3,0.4],"color":"rgba(250,204,21,0.95)","width":3}"#.into(),
        };

        // Manually run the same SQL the command would (avoids needing a
        // Tauri AppHandle in a unit test).
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO vfx_effects (id, clip_path, kind, payload_json) VALUES (?1, ?2, ?3, ?4)",
                params!["e1", "/abs/clip.mp4", "arrow", effect.payload_json],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let listed: Vec<StoredVfxEffect> = db
            .with_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT id, kind, payload_json FROM vfx_effects WHERE clip_path = ?1")
                    .unwrap();
                let rows = stmt
                    .query_map(params!["/abs/clip.mp4"], |row| {
                        Ok(StoredVfxEffect {
                            id: row.get(0)?,
                            kind: row.get(1)?,
                            payload_json: row.get(2)?,
                        })
                    })
                    .unwrap();
                Ok(rows.collect::<Result<Vec<_>, _>>().unwrap())
            })
            .unwrap();

        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "e1");
        assert_eq!(listed[0].kind, "arrow");
    }

    #[test]
    fn test_clear_scoped_to_clip_path() {
        let (db, _dir) = setup_project_db();

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO vfx_effects (id, clip_path, kind, payload_json) VALUES (?1, ?2, ?3, ?4)",
                params!["a", "/clipA.mp4", "arrow", "{}"],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO vfx_effects (id, clip_path, kind, payload_json) VALUES (?1, ?2, ?3, ?4)",
                params!["b", "/clipB.mp4", "text", "{}"],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM vfx_effects WHERE clip_path = ?1",
                params!["/clipA.mp4"],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let count: i64 = db
            .with_conn(|conn| {
                Ok(conn
                    .query_row("SELECT COUNT(*) FROM vfx_effects", [], |row| row.get(0))
                    .unwrap())
            })
            .unwrap();
        assert_eq!(count, 1, "Only clipB row should remain after scoped clear");
    }

    #[test]
    fn test_upsert_overwrites_existing_id_within_clip_only() {
        let (db, _dir) = setup_project_db();

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(clip_path, id) DO UPDATE SET kind = excluded.kind, payload_json = excluded.payload_json",
                params!["/c.mp4", "x", "arrow", "{\"v\":1}"],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(clip_path, id) DO UPDATE SET kind = excluded.kind, payload_json = excluded.payload_json",
                params!["/c.mp4", "x", "arrow", "{\"v\":2}"],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(clip_path, id) DO UPDATE SET kind = excluded.kind, payload_json = excluded.payload_json",
                params!["/other.mp4", "x", "arrow", "{\"v\":3}"],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let payload: String = db
            .with_conn(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT payload_json FROM vfx_effects
                         WHERE clip_path = ?1 AND id = ?2",
                        params!["/c.mp4", "x"],
                        |row| row.get(0),
                    )
                    .unwrap())
            })
            .unwrap();
        assert_eq!(payload, "{\"v\":2}");

        db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM vfx_effects WHERE clip_path = ?1 AND id = ?2",
                params!["/c.mp4", "x"],
            )?;
            let other_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM vfx_effects
                 WHERE clip_path = ?1 AND id = ?2",
                params!["/other.mp4", "x"],
                |row| row.get(0),
            )?;
            assert_eq!(other_count, 1);
            Ok(())
        })
        .unwrap();
    }
}
