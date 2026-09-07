//! Shared types and validation functions for the Tauri application.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Default shortcut for the quick pane
pub const DEFAULT_QUICK_PANE_SHORTCUT: &str = "CommandOrControl+Shift+.";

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
// Validation Functions
// ============================================================================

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
