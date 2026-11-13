//! VFX effect persistence (E2-γ.4).
//!
//! User-drawn arrows / text / zones on telestration clips are stored as
//! JSON blobs keyed by clip. Schema evolves on the TypeScript side
//! (VfxEffect discriminated union); Rust only stores and round-trips the
//! payload string, so adding new effect kinds in v2.1 needs no SQL
//! migration.
//!
//! A clip's key is its path relative to the project folder (`clips/a.mp4`),
//! so effects and holds follow the folder when it is moved or copied to
//! another computer. A clip the analyst opened from a folder outside the
//! project has no such path and keeps its absolute one. The `clip_path`
//! column holds that key. Rows an earlier build wrote under an absolute path
//! for an in-project clip are not read by the commands here; opening the
//! project moves them to the relative key ([`relativize_clip_keys`]).

use crate::commands::blocking;
use crate::db::SqliteDb;
use crate::error::{AppError, AppResult};
use crate::utils::path::{to_project_relative, validate_path};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::specta;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

/// The project's database path, for `SqliteDb::with_conn_at`.
///
/// The commands here used `with_conn`, which writes to whichever project the
/// singleton connection holds. The Telestration window flushes an old clip's
/// pending edits when its project changes, and by then the connection can
/// already be the new project's — the old project's effects landed in the new
/// project's `vfx_effects`. `with_conn_at` refuses instead.
fn project_db_path(project_path: &str) -> AppResult<PathBuf> {
    let db_path = validate_path(project_path)?.join("project.sqlite");
    if !db_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    Ok(db_path)
}

/// Where a clip's rows are: the project database, and the clip's key in it.
struct ClipRows {
    db_path: PathBuf,
    clip_key: String,
}

/// Every command goes through here, so a clip has one key whichever of them
/// reads or writes it.
fn clip_rows(project_path: &str, clip_path: &str) -> AppResult<ClipRows> {
    Ok(ClipRows {
        db_path: project_db_path(project_path)?,
        clip_key: to_project_relative(Path::new(project_path), clip_path),
    })
}

/// Move rows an earlier build keyed by an in-project clip's absolute path to
/// the key [`clip_rows`] derives now, so their effects and holds show again.
/// `open_project` runs it on every open; once a project's rows have moved it
/// finds nothing to do.
///
/// A row whose new key is already taken stays where it is: that one was
/// written after keys became relative, so it is the newer of the two, and
/// overwriting it would lose an edit. Returns how many rows moved.
pub(crate) fn relativize_clip_keys(conn: &Connection, project_root: &Path) -> AppResult<usize> {
    let mut moved = 0;
    for table in ["vfx_effects", "vfx_holds"] {
        let keys = conn
            .prepare(&format!("SELECT DISTINCT clip_path FROM {table}"))?
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        for key in keys {
            let relative = to_project_relative(project_root, &key);
            if relative != key {
                moved += conn.execute(
                    &format!("UPDATE OR IGNORE {table} SET clip_path = ?1 WHERE clip_path = ?2"),
                    params![relative, key],
                )?;
            }
        }
    }
    Ok(moved)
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

fn list_effects(conn: &Connection, clip_key: &str) -> AppResult<Vec<StoredVfxEffect>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, payload_json
             FROM vfx_effects
             WHERE clip_path = ?1
             ORDER BY created_at ASC",
        )
        .map_err(|e| AppError::Database(e.to_string()))?;

    let rows = stmt
        .query_map(params![clip_key], |row| {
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
}

fn save_effect(conn: &Connection, clip_key: &str, effect: &StoredVfxEffect) -> AppResult<()> {
    conn.execute(
        "INSERT INTO vfx_effects (clip_path, id, kind, payload_json)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(clip_path, id) DO UPDATE SET
             kind = excluded.kind,
             payload_json = excluded.payload_json",
        params![clip_key, effect.id, effect.kind, effect.payload_json],
    )
    .map_err(|e| AppError::Database(format!("Failed to save VFX effect: {e}")))?;
    Ok(())
}

fn delete_effect(conn: &Connection, clip_key: &str, effect_id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM vfx_effects WHERE clip_path = ?1 AND id = ?2",
        params![clip_key, effect_id],
    )
    .map_err(|e| AppError::Database(format!("Failed to delete VFX effect: {e}")))?;
    Ok(())
}

fn load_holds(conn: &Connection, clip_key: &str) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT payload_json FROM vfx_holds WHERE clip_path = ?1",
        params![clip_key],
        |row| row.get::<_, String>(0),
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(AppError::Database(other.to_string())),
    })
}

fn save_holds(conn: &Connection, clip_key: &str, payload_json: Option<&str>) -> AppResult<()> {
    match payload_json {
        Some(payload) => conn
            .execute(
                "INSERT INTO vfx_holds (clip_path, payload_json, updated_at)
                 VALUES (?1, ?2, datetime('now'))
                 ON CONFLICT(clip_path) DO UPDATE SET
                     payload_json = excluded.payload_json,
                     updated_at = excluded.updated_at",
                params![clip_key, payload],
            )
            .map_err(|e| AppError::Database(format!("Failed to save VFX holds: {e}")))?,
        None => conn
            .execute(
                "DELETE FROM vfx_holds WHERE clip_path = ?1",
                params![clip_key],
            )
            .map_err(|e| AppError::Database(format!("Failed to clear VFX holds: {e}")))?,
    };
    Ok(())
}

#[tauri::command]
#[specta]
pub async fn list_vfx_effects(
    app: AppHandle,
    project_path: String,
    clip_path: String,
) -> AppResult<Vec<StoredVfxEffect>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let ClipRows { db_path, clip_key } = clip_rows(&project_path, &clip_path)?;
        sqlite.with_conn_at(&db_path, |conn| list_effects(conn, &clip_key))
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
        let ClipRows { db_path, clip_key } = clip_rows(&project_path, &clip_path)?;
        sqlite.with_conn_at(&db_path, |conn| save_effect(conn, &clip_key, &effect))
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
        let ClipRows { db_path, clip_key } = clip_rows(&project_path, &clip_path)?;
        sqlite.with_conn_at(&db_path, |conn| delete_effect(conn, &clip_key, &effect_id))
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
        let ClipRows { db_path, clip_key } = clip_rows(&project_path, &clip_path)?;
        sqlite.with_conn_at(&db_path, |conn| load_holds(conn, &clip_key))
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
        let ClipRows { db_path, clip_key } = clip_rows(&project_path, &clip_path)?;
        sqlite.with_conn_at(&db_path, |conn| {
            save_holds(conn, &clip_key, payload_json.as_deref())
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

    /// A project folder with its database and one clip in `clips/`, closed
    /// again so the folder can be renamed on every platform.
    fn project_on_disk(parent: &Path, name: &str) -> PathBuf {
        let root = parent.join(name);
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips").join("a.mp4"), b"").unwrap();
        let db = SqliteDb::new();
        db.connect(root.join("project.sqlite")).unwrap();
        db.init_schema().unwrap();
        root
    }

    /// Connected by its canonical path, as `open_project` does.
    fn open(root: &Path) -> SqliteDb {
        let db = SqliteDb::new();
        db.connect(root.canonicalize().unwrap().join("project.sqlite"))
            .unwrap();
        db.init_schema().unwrap();
        db
    }

    fn rows_of(root: &Path, clip: &Path) -> ClipRows {
        clip_rows(&root.to_string_lossy(), &clip.to_string_lossy()).unwrap()
    }

    fn arrow(id: &str, payload: &str) -> StoredVfxEffect {
        StoredVfxEffect {
            id: id.into(),
            kind: "arrow".into(),
            payload_json: payload.into(),
        }
    }

    #[test]
    fn effects_and_holds_follow_a_project_folder_that_is_moved() {
        let parent = tempdir().unwrap();
        let before = project_on_disk(parent.path(), "match");
        let stored = rows_of(&before, &before.join("clips").join("a.mp4"));
        assert_eq!(stored.clip_key, "clips/a.mp4");
        {
            let db = open(&before);
            db.with_conn_at(&stored.db_path, |conn| {
                save_effect(conn, &stored.clip_key, &arrow("e1", "{\"v\":1}"))?;
                save_holds(conn, &stored.clip_key, Some("[1]"))
            })
            .unwrap();
        }

        // Sent to another computer, renamed, moved to another disk.
        let after = parent.path().join("match-on-another-computer");
        std::fs::rename(&before, &after).unwrap();

        let found = rows_of(&after, &after.join("clips").join("a.mp4"));
        assert_eq!(found.clip_key, stored.clip_key);
        let db = open(&after);
        db.with_conn_at(&found.db_path, |conn| {
            let effects = list_effects(conn, &found.clip_key)?;
            assert_eq!(effects.len(), 1);
            assert_eq!(effects[0].payload_json, "{\"v\":1}");
            assert_eq!(load_holds(conn, &found.clip_key)?.as_deref(), Some("[1]"));

            // An edit made there lands on the same rows.
            save_effect(conn, &found.clip_key, &arrow("e1", "{\"v\":2}"))?;
            save_holds(conn, &found.clip_key, None)?;
            assert_eq!(
                list_effects(conn, &found.clip_key)?[0].payload_json,
                "{\"v\":2}"
            );
            assert_eq!(load_holds(conn, &found.clip_key)?, None);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn rows_an_earlier_build_keyed_by_absolute_path_are_neither_read_nor_touched() {
        let parent = tempdir().unwrap();
        let root = project_on_disk(parent.path(), "match");
        let clip = root.join("clips").join("a.mp4");
        let absolute = clip.to_string_lossy().into_owned();
        let rows = rows_of(&root, &clip);
        let db = open(&root);
        db.with_conn_at(&rows.db_path, |conn| {
            save_effect(conn, &absolute, &arrow("old", "{\"old\":true}"))?;
            save_holds(conn, &absolute, Some("[\"old\"]"))?;

            assert!(list_effects(conn, &rows.clip_key)?.is_empty());
            assert_eq!(load_holds(conn, &rows.clip_key)?, None);

            // Drawing on the clip again writes beside them, under its new key.
            save_effect(conn, &rows.clip_key, &arrow("new", "{}"))?;
            save_holds(conn, &rows.clip_key, Some("[\"new\"]"))?;
            delete_effect(conn, &rows.clip_key, "old")?;

            let earlier = list_effects(conn, &absolute)?;
            assert_eq!(earlier.len(), 1);
            assert_eq!(earlier[0].payload_json, "{\"old\":true}");
            assert_eq!(load_holds(conn, &absolute)?.as_deref(), Some("[\"old\"]"));
            assert_eq!(list_effects(conn, &rows.clip_key)?.len(), 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn opening_the_project_rekeys_rows_stored_by_an_in_project_absolute_path() {
        // The shape of 20260502_Ajax_PSV: five effects and a hold for clips in
        // `clips/`, all under absolute keys, invisible since 1ee6e7b.
        let parent = tempdir().unwrap();
        let root = project_on_disk(parent.path(), "match");
        let clip = root.join("clips").join("a.mp4");
        let absolute = clip.to_string_lossy().into_owned();
        let elsewhere = tempdir().unwrap();
        let external = elsewhere
            .path()
            .join("b.mp4")
            .to_string_lossy()
            .into_owned();
        let rows = rows_of(&root, &clip);
        let db = open(&root);
        db.with_conn_at(&rows.db_path, |conn| {
            save_effect(conn, &absolute, &arrow("e1", "{\"n\":1}"))?;
            save_effect(conn, &absolute, &arrow("e2", "{\"n\":2}"))?;
            save_holds(conn, &absolute, Some("[\"h\"]"))?;
            save_effect(conn, &external, &arrow("x", "{}"))?;

            assert_eq!(relativize_clip_keys(conn, &root)?, 3);

            let effects = list_effects(conn, &rows.clip_key)?;
            assert_eq!(effects.len(), 2);
            assert_eq!(
                load_holds(conn, &rows.clip_key)?.as_deref(),
                Some("[\"h\"]")
            );
            assert!(list_effects(conn, &absolute)?.is_empty());
            // A clip outside the project keeps its key.
            assert_eq!(list_effects(conn, &external)?.len(), 1);
            // Every open runs it; once done there is nothing left to move.
            assert_eq!(relativize_clip_keys(conn, &root)?, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn rekeying_never_overwrites_a_row_already_under_the_relative_key() {
        // Drawn again after 1ee6e7b: the row under the relative key is the
        // newer one. The older row stays where it was, nothing is lost.
        let parent = tempdir().unwrap();
        let root = project_on_disk(parent.path(), "match");
        let clip = root.join("clips").join("a.mp4");
        let absolute = clip.to_string_lossy().into_owned();
        let rows = rows_of(&root, &clip);
        let db = open(&root);
        db.with_conn_at(&rows.db_path, |conn| {
            save_effect(conn, &absolute, &arrow("same", "{\"old\":true}"))?;
            save_effect(conn, &absolute, &arrow("only-old", "{}"))?;
            save_holds(conn, &absolute, Some("[\"old\"]"))?;
            save_effect(conn, &rows.clip_key, &arrow("same", "{\"new\":true}"))?;
            save_holds(conn, &rows.clip_key, Some("[\"new\"]"))?;

            assert_eq!(relativize_clip_keys(conn, &root)?, 1);

            let mut current = list_effects(conn, &rows.clip_key)?;
            current.sort_by(|a, b| a.id.cmp(&b.id));
            assert_eq!(current.len(), 2);
            assert_eq!(current[0].id, "only-old");
            assert_eq!(current[1].payload_json, "{\"new\":true}");
            assert_eq!(
                load_holds(conn, &rows.clip_key)?.as_deref(),
                Some("[\"new\"]")
            );
            assert_eq!(
                list_effects(conn, &absolute)?[0].payload_json,
                "{\"old\":true}"
            );
            assert_eq!(load_holds(conn, &absolute)?.as_deref(), Some("[\"old\"]"));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_clip_outside_the_project_keeps_its_absolute_key() {
        let parent = tempdir().unwrap();
        let root = project_on_disk(parent.path(), "match");
        let elsewhere = tempdir().unwrap();
        let external = elsewhere.path().canonicalize().unwrap().join("a.mp4");
        std::fs::write(&external, b"").unwrap();

        let rows = rows_of(&root, &external);
        assert_eq!(rows.clip_key, external.to_string_lossy());
        // The same file name inside the project is a different clip.
        let inside = rows_of(&root, &root.join("clips").join("a.mp4"));
        assert_ne!(rows.clip_key, inside.clip_key);

        let db = open(&root);
        db.with_conn_at(&rows.db_path, |conn| {
            // The same generated id in both, as two clips may well have.
            save_effect(conn, &rows.clip_key, &arrow("x", "{\"clip\":\"outside\"}"))?;
            save_effect(conn, &inside.clip_key, &arrow("x", "{\"clip\":\"inside\"}"))?;
            delete_effect(conn, &inside.clip_key, "x")?;
            let kept = list_effects(conn, &rows.clip_key)?;
            assert_eq!(kept.len(), 1);
            assert_eq!(kept[0].payload_json, "{\"clip\":\"outside\"}");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn an_edit_for_a_clip_whose_file_is_gone_still_finds_its_rows() {
        let parent = tempdir().unwrap();
        let root = project_on_disk(parent.path(), "match");
        let clip = root.join("clips").join("a.mp4");
        let while_present = rows_of(&root, &clip).clip_key;
        std::fs::remove_file(&clip).unwrap();
        assert_eq!(rows_of(&root, &clip).clip_key, while_present);
    }
}
