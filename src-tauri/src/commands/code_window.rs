use crate::error::{AppError, AppResult};
use crate::models::code_window::CodeWindowLayout;
use crate::utils::path::validate_path;
use specta::specta;
use std::fs;
use std::sync::Mutex;

const LAYOUT_FILE: &str = "code-window.json";
static LAYOUT_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Tag buttons create annotations from their label, category and subcategory,
/// so those must not contain the export separator. Text headers create
/// nothing and are free-form.
fn validate_layout_tags(layout: &CodeWindowLayout) -> AppResult<()> {
    use crate::commands::annotation::validate_tag_text;
    for button in layout
        .buttons
        .iter()
        .filter(|button| button.button_type.as_deref() != Some("text"))
    {
        validate_tag_text("Label", &button.label)?;
        validate_tag_text("Category", &button.category)?;
        if let Some(subcategory) = button.subcategory.as_deref() {
            validate_tag_text("Subcategory", subcategory)?;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta]
pub async fn save_code_window_layout(
    app: tauri::AppHandle,
    project_path: String,
    layout: CodeWindowLayout,
) -> AppResult<()> {
    crate::commands::blocking::run(app, move |_| {
        save_code_window_layout_blocking(project_path, layout)
    })
    .await
}

fn save_code_window_layout_blocking(
    project_path: String,
    layout: CodeWindowLayout,
) -> AppResult<()> {
    let project_dir = validate_path(&project_path)?;
    validate_layout_tags(&layout)?;

    let json = serde_json::to_string_pretty(&layout)
        .map_err(|e| AppError::Internal(format!("Failed to serialize layout: {e}")))?;

    // Webviews have separate JS stores, so the frontend's per-project queue
    // cannot serialize writes issued by two windows. Keep publication ordered
    // inside the process as well; the critical section only performs local I/O
    // and this function already runs on the blocking pool.
    let _write_guard = LAYOUT_WRITE_LOCK
        .lock()
        .map_err(|_| AppError::Internal("Code window layout writer lock is poisoned".into()))?;

    let dest = project_dir.join(LAYOUT_FILE);
    let temp = project_dir.join(format!(".{LAYOUT_FILE}.{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) = fs::write(&temp, json) {
        let _ = fs::remove_file(&temp);
        return Err(AppError::Io(format!(
            "Failed to stage code window layout: {error}"
        )));
    }
    if let Err(error) = crate::commands::ffmpeg_encoder::publish_output(&temp, &dest) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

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

    fn button(label: &str, button_type: Option<&str>) -> CodeButton {
        CodeButton {
            id: label.to_string(),
            label: label.to_string(),
            color: "#4CAF50".to_string(),
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 5.0,
            category: "Phase".to_string(),
            subcategory: None,
            parent_id: None,
            shortcut: None,
            z_index: 0,
            button_type: button_type.map(str::to_string),
        }
    }

    #[test]
    fn a_tag_button_with_the_export_separator_is_not_saved() {
        let dir = tempfile::tempdir().unwrap();
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![button("Press; high", None)],
        };
        let error =
            save_code_window_layout_blocking(dir.path().to_string_lossy().into_owned(), layout)
                .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
        assert!(!dir.path().join(LAYOUT_FILE).exists());
    }

    #[test]
    fn text_headers_may_contain_the_separator() {
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![
                button("Phase; notes", Some("text")),
                button("Press", Some("tag")),
            ],
        };
        assert!(validate_layout_tags(&layout).is_ok());
        let mut subcategory = button("Press", None);
        subcategory.subcategory = Some("High; low".to_string());
        assert!(validate_layout_tags(&CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![subcategory],
        })
        .is_err());
    }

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

    #[test]
    fn saving_replaces_the_layout_without_leaving_staging_files() {
        let directory = tempfile::tempdir().unwrap();
        let first = CodeWindowLayout {
            version: "1.0".into(),
            buttons: Vec::new(),
        };
        let second = CodeWindowLayout {
            version: "2.0".into(),
            buttons: Vec::new(),
        };

        save_code_window_layout_blocking(directory.path().to_string_lossy().into_owned(), first)
            .unwrap();
        save_code_window_layout_blocking(
            directory.path().to_string_lossy().into_owned(),
            second.clone(),
        )
        .unwrap();

        let saved: CodeWindowLayout =
            serde_json::from_str(&fs::read_to_string(directory.path().join(LAYOUT_FILE)).unwrap())
                .unwrap();
        assert_eq!(saved.version, second.version);
        let staging_files = fs::read_dir(directory.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(staging_files, 0);
    }
}
