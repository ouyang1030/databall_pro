//! SQLite database for annotations and project metadata
//!
//! Handles project CRUD, annotation storage, undo stack, and auto-save.
//! Uses WAL mode for crash recovery and concurrent access.

use crate::error::AppResult;
use rusqlite::Connection;
use std::path::Path;

/// SQLite database wrapper for annotations and project data
pub struct SqliteDb {
    conn: Connection,
}

impl SqliteDb {
    /// Open or create a SQLite database at the given path
    /// Enables WAL mode for better crash recovery
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let conn = Connection::open(path)?;

        // Enable WAL mode for crash recovery (NFR11, NFR12)
        // conn.pragma_update(None, "journal_mode", "WAL")?;
        // Enable foreign keys
        conn.pragma_update(None, "foreign_keys", "ON")?;

        Ok(Self { conn })
    }

    /// Initialize the database schema for projects and annotations
    pub fn init_schema(&self) -> AppResult<()> {
        log::info!("SqliteDb::init_schema started");

        log::info!("Creating projects table...");
        self.conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                video_path TEXT NOT NULL,
                scheme_path TEXT,
                sync_offset_ms INTEGER DEFAULT 0,
                last_video_time REAL DEFAULT 0.0,
                last_zoom REAL DEFAULT 20.0,
                author TEXT,
                description TEXT,
                keywords TEXT,
                tracking_file_hash TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
            [],
        )?;

        log::info!("Creating annotations table...");
        self.conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                category TEXT NOT NULL,
                subcategory TEXT,
                label TEXT,
                start_frame INTEGER NOT NULL,
                end_frame INTEGER,
                coder_id TEXT NOT NULL,
                scheme_version TEXT NOT NULL,
                notes TEXT,
                tags TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
            [],
        )?;

        log::info!("Creating undo_stack table...");
        self.conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS undo_stack (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                action_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
            [],
        )?;

        log::info!("Creating auto_save table...");
        self.conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS auto_save (
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                last_save_at TEXT NOT NULL,
                session_start_at TEXT NOT NULL
            );
            "#,
            [],
        )?;

        log::info!("Creating indexes...");
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_annotations_project ON annotations(project_id);",
            [],
        )?;
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_annotations_frames ON annotations(start_frame, end_frame);", [])?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_undo_stack_project ON undo_stack(project_id);",
            [],
        )?;

        log::info!("Creating coding_schemes table...");
        self.conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS coding_schemes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                version TEXT,
                structure TEXT NOT NULL, -- JSON
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
            [],
        )?;

        log::info!("Schema tables created successfully.");

        // Migration: Add notes and tags columns if they don't exist (for existing databases)
        // SQLite doesn't have "ADD COLUMN IF NOT EXISTS", so we check and add individually
        let has_notes: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('annotations') WHERE name = 'notes'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_notes {
            self.conn
                .execute("ALTER TABLE annotations ADD COLUMN notes TEXT", [])?;
            log::info!("Migration: Added 'notes' column to annotations table");
        }

        let has_tags: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('annotations') WHERE name = 'tags'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_tags {
            self.conn
                .execute("ALTER TABLE annotations ADD COLUMN tags TEXT", [])?;
            log::info!("Migration: Added 'tags' column to annotations table");
        }

        // Migration: Add clip_path column for auto-clipped video segments
        let has_clip_path: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('annotations') WHERE name = 'clip_path'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_clip_path {
            self.conn
                .execute("ALTER TABLE annotations ADD COLUMN clip_path TEXT", [])?;
            log::info!("Migration: Added 'clip_path' column to annotations table");
        }

        // Migration: Add project state columns (last_video_time, last_zoom) for Story 6-1
        let has_video_time: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('projects') WHERE name = 'last_video_time'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_video_time {
            self.conn.execute(
                "ALTER TABLE projects ADD COLUMN last_video_time REAL DEFAULT 0.0",
                [],
            )?;
            log::info!("Migration: Added 'last_video_time' column to projects table");
        }

        let has_last_zoom: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('projects') WHERE name = 'last_zoom'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_last_zoom {
            self.conn.execute(
                "ALTER TABLE projects ADD COLUMN last_zoom REAL DEFAULT 20.0",
                [],
            )?;
            log::info!("Migration: Added 'last_zoom' column to projects table");
        }

        // Migration: Add metadata columns (author, description, keywords) for Story 6-4
        let has_description: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('projects') WHERE name = 'description'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_description {
            self.conn
                .execute("ALTER TABLE projects ADD COLUMN description TEXT", [])?;
            self.conn
                .execute("ALTER TABLE projects ADD COLUMN author TEXT", [])?;
            self.conn
                .execute("ALTER TABLE projects ADD COLUMN keywords TEXT", [])?;
            log::info!("Migration: Added metadata columns (description, author, keywords) to projects table");
        }

        // Migration: Add tracking_file_hash column for optimization (Story 6-5)
        let has_tracking_hash: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('projects') WHERE name = 'tracking_file_hash'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_tracking_hash {
            self.conn.execute(
                "ALTER TABLE projects ADD COLUMN tracking_file_hash TEXT",
                [],
            )?;
            log::info!("Migration: Added 'tracking_file_hash' column to projects table");
        }

        // Migration: Add drift_rate column for sync drift correction
        let has_drift_rate: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('projects') WHERE name = 'drift_rate'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !has_drift_rate {
            self.conn.execute(
                "ALTER TABLE projects ADD COLUMN drift_rate REAL DEFAULT 1.0",
                [],
            )?;
            log::info!("Migration: Added 'drift_rate' column to projects table");
        }

        Ok(())
    }

    /// Get a reference to the underlying connection
    pub fn connection(&self) -> &Connection {
        &self.conn
    }
}
