use crate::error::{AppError, AppResult};
use crate::models::code_window::CodeWindowLayout;
use crate::utils::path::validate_path;
use specta::specta;
use std::fs;

const LAYOUT_FILE: &str = "code-window.json";

#[tauri::command]
#[specta]
pub async fn save_code_window_layout(
    project_path: String,
    layout: CodeWindowLayout,
) -> AppResult<()> {
    let project_dir = validate_path(&project_path)?;
    if !project_dir.exists() {
        return Err(AppError::NotFound(format!(
            "Project directory not found: {project_path}"
        )));
    }

    let json = serde_json::to_string_pretty(&layout)
        .map_err(|e| AppError::Internal(format!("Failed to serialize layout: {e}")))?;

    let dest = project_dir.join(LAYOUT_FILE);
    fs::write(&dest, json)
        .map_err(|e| AppError::Io(format!("Failed to save code window layout: {e}")))?;

    log::info!("Code window layout saved to {}", dest.display());
    Ok(())
}

#[tauri::command]
#[specta]
pub async fn load_code_window_layout(project_path: String) -> AppResult<Option<CodeWindowLayout>> {
    let project_dir = validate_path(&project_path)?;
    let layout_path = project_dir.join(LAYOUT_FILE);

    if !layout_path.exists() {
        return Ok(None);
    }

    let json = fs::read_to_string(&layout_path)
        .map_err(|e| AppError::Io(format!("Failed to read code window layout: {e}")))?;

    let layout: CodeWindowLayout = serde_json::from_str(&json)
        .map_err(|e| AppError::InvalidFormat(format!("Invalid code window layout: {e}")))?;

    Ok(Some(layout))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::code_window::CodeButton;

    #[test]
    fn test_layout_serialization_roundtrip() {
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![CodeButton {
                id: "test-id".to_string(),
                label: "Test".to_string(),
                color: "#4CAF50".to_string(),
                x: 10.0,
                y: 20.0,
                width: 15.0,
                height: 8.0,
                category: "Phase".to_string(),
                subcategory: None,
                parent_id: None,
                shortcut: None,
                z_index: 0,
                button_type: None,
            }],
        };

        let json = serde_json::to_string(&layout).unwrap();
        let parsed: CodeWindowLayout = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.buttons.len(), 1);
        assert_eq!(parsed.buttons[0].label, "Test");
        assert_eq!(parsed.buttons[0].x, 10.0);
    }
}
