//! Shared types and validation functions for the Tauri application.

use regex::Regex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::LazyLock;

/// Default shortcut for the quick pane
pub const DEFAULT_QUICK_PANE_SHORTCUT: &str = "CommandOrControl+Shift+.";

/// Maximum size for recovery data files (10MB)
pub const MAX_RECOVERY_DATA_BYTES: u32 = 10_485_760;

/// Pre-compiled regex pattern for filename validation.
/// Only allows alphanumeric characters, dashes, underscores, and a single extension.
pub static FILENAME_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9]+)?$")
        .expect("Failed to compile filename regex pattern")
});

// ============================================================================
// Preferences
// ============================================================================

/// Application preferences that persist to disk.
/// Only contains settings that should be saved between sessions.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AppPreferences {
    pub theme: String,
    /// Pitch Canvas appearance, independent from the application theme.
    #[serde(default = "default_pitch_appearance")]
    pub pitch_appearance: String,
    /// Global shortcut for quick pane (e.g., "CommandOrControl+Shift+.")
    /// If None, uses the default shortcut
    pub quick_pane_shortcut: Option<String>,
    /// User's preferred language (e.g., "en", "es", "de")
    /// If None, uses system locale detection
    pub language: Option<String>,
    /// Whether to check for updates on app launch
    /// Defaults to true
    /// Whether to check for updates on app launch
    /// Defaults to true
    #[serde(default = "default_check_for_updates")]
    pub check_for_updates: bool,
    /// Path to the last opened project (for auto-restore)
    pub last_project_path: Option<String>,
}

fn default_check_for_updates() -> bool {
    true
}

fn default_pitch_appearance() -> String {
    "schematic".to_string()
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            pitch_appearance: default_pitch_appearance(),
            quick_pane_shortcut: None, // None means use default
            language: None,            // None means use system locale
            check_for_updates: true,   // Check for updates by default
            last_project_path: None,
        }
    }
}

// ============================================================================
// Recovery Errors
// ============================================================================

/// Error types for recovery operations (typed for frontend matching)
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum RecoveryError {
    /// File does not exist (expected case, not a failure)
    FileNotFound,
    /// Filename validation failed
    ValidationError { message: String },
    /// Data exceeds size limit
    DataTooLarge { max_bytes: u32 },
    /// File system read/write error
    IoError { message: String },
    /// JSON serialization/deserialization error
    ParseError { message: String },
}

impl std::fmt::Display for RecoveryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecoveryError::FileNotFound => write!(f, "File not found"),
            RecoveryError::ValidationError { message } => write!(f, "Validation error: {message}"),
            RecoveryError::DataTooLarge { max_bytes } => {
                write!(f, "Data too large (max {max_bytes} bytes)")
            }
            RecoveryError::IoError { message } => write!(f, "IO error: {message}"),
            RecoveryError::ParseError { message } => write!(f, "Parse error: {message}"),
        }
    }
}

// ============================================================================
// Validation Functions
// ============================================================================

/// Validates a filename for safe file system operations.
/// Only allows alphanumeric characters, dashes, underscores, and a single extension.
pub fn validate_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty() {
        return Err("Filename cannot be empty".to_string());
    }

    if filename.chars().count() > 100 {
        return Err("Filename too long (max 100 characters)".to_string());
    }

    if !FILENAME_PATTERN.is_match(filename) {
        return Err(
            "Invalid filename: only alphanumeric characters, dashes, underscores, and dots allowed"
                .to_string(),
        );
    }

    Ok(())
}

/// Validates string input length (by character count, not bytes).
pub fn validate_string_input(input: &str, max_len: usize, field_name: &str) -> Result<(), String> {
    let char_count = input.chars().count();
    if char_count > max_len {
        return Err(format!("{field_name} too long (max {max_len} characters)"));
    }
    Ok(())
}

/// Validates theme value.
pub fn validate_theme(theme: &str) -> Result<(), String> {
    match theme {
        "light" | "dark" | "system" => Ok(()),
        _ => Err("Invalid theme: must be 'light', 'dark', or 'system'".to_string()),
    }
}

/// Validates the independent Pitch Canvas appearance.
pub fn validate_pitch_appearance(appearance: &str) -> Result<(), String> {
    match appearance {
        "grass" | "schematic" => Ok(()),
        _ => Err("Invalid pitch appearance: must be 'grass' or 'schematic'".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::{validate_pitch_appearance, AppPreferences};

    #[test]
    fn legacy_preferences_default_to_schematic_pitch() {
        let json = r#"{
            "theme": "dark",
            "quick_pane_shortcut": null,
            "language": null,
            "check_for_updates": true,
            "last_project_path": null
        }"#;

        let preferences: AppPreferences =
            serde_json::from_str(json).expect("legacy preferences should load");

        assert_eq!(preferences.pitch_appearance, "schematic");
    }

    #[test]
    fn pitch_appearance_validation_accepts_only_known_values() {
        assert!(validate_pitch_appearance("grass").is_ok());
        assert!(validate_pitch_appearance("schematic").is_ok());
        assert!(validate_pitch_appearance("dark").is_err());
    }
}
