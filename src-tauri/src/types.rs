//! Shared types and validation functions for the Tauri application.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Application preferences that persist to disk.
/// Only contains settings that should be saved between sessions.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AppPreferences {
    pub theme: String,
    /// Pitch Canvas appearance, independent from the application theme.
    #[serde(default = "default_pitch_appearance")]
    pub pitch_appearance: String,
    /// User's preferred language (e.g., "en", "es", "de")
    /// If None, uses system locale detection
    pub language: Option<String>,
    /// Path to the last opened project (for auto-restore)
    pub last_project_path: Option<String>,
}

fn default_pitch_appearance() -> String {
    "schematic".to_string()
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            pitch_appearance: default_pitch_appearance(),
            language: None, // None means use system locale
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
        // `check_for_updates` and `quick_pane_shortcut` are REMOVED fields.
        // The first was written, stored and
        // exported to TS but never read by anything, while its doc comment
        // claimed it gated a launch-time update check that does not exist.
        // Update checking is the About dialog's manual button, nothing else.
        // The second belonged to the quick pane, which was removed whole
        // (`openspec/changes/remove-quick-pane/`). Keeping both in this
        // fixture pins the other half of each removal: an existing
        // `preferences.json` that still carries them must still load.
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
