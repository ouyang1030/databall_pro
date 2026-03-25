//! Database module
//!
//! Handles SQLite (annotations) and DuckDB (tracking data) connections.

pub mod duckdb;
pub mod sqlite;

pub use duckdb::DuckDb;
pub use sqlite::SqliteDb;
