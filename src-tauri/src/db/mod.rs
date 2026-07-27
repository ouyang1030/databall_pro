//! Database module
//!
//! Handles SQLite (annotations) and DuckDB (tracking data) connections.

pub mod duckdb;
mod frames; // Extension impls on DuckDb for single-frame + bulk frame reads.
mod gaps; // Extension impls on DuckDb for data-gap persistence.
mod metrics; // Extension impls on DuckDb for physical-metric queries.
mod provider;
mod provider_qc;
mod provider_sync;
mod qc; // Extension impls on DuckDb for the post-import data-quality report.
pub mod sqlite;
mod tracking; // Extension impls on DuckDb for AI tracking persistence.

pub use duckdb::{AiTrackedFrame, AiTrackingCheckpoint, DuckDb};
pub(crate) use frames::ABSOLUTE_TIMESTAMP_ATTRIBUTE;
pub use provider::NewProviderDataset;
pub use sqlite::SqliteDb;
