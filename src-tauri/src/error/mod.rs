//! Application error types
//!
//! Provides typed error handling for all Tauri commands using thiserror.
//! Errors are automatically serialized to frontend via tauri-specta.

use serde::Serialize;
use specta::Type;
use thiserror::Error;

/// Application-wide error type for Tauri commands
#[derive(Debug, Error, Serialize, Type)]
#[serde(tag = "type", content = "message")]
pub enum AppError {
    #[error("Database error: {0}")]
    Database(String),

    #[error("File not found: {0}")]
    FileNotFound(String),

    #[error("Invalid file format: {0}")]
    InvalidFormat(String),

    #[error("Parse error: {0}")]
    ParseError(String),

    #[error("IO error: {0}")]
    Io(String),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Operation cancelled: {0}")]
    Cancelled(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Internal error: {0}")]
    Internal(String),

    #[error("Sidecar error: {0}")]
    Sidecar(String),

    #[error("Sidecar protocol error: {0}")]
    SidecarProtocol(String),

    #[error("Sidecar backpressure: {0}")]
    SidecarBackpressure(String),
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        AppError::Database(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::ParseError(err.to_string())
    }
}

impl From<csv::Error> for AppError {
    fn from(err: csv::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

/// Result type alias for Tauri commands
pub type AppResult<T> = Result<T, AppError>;
