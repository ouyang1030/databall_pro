use crate::error::{AppError, AppResult};
use crate::models::code_window::CodeWindowLayout;
use crate::utils::path::validate_path;
use specta::specta;
use std::fs;
use std::io::Write;

const LAYOUT_FILE: &str = "code-window.json";

/// Tag buttons create annotations from their label, category and subcategory,
/// so those must not contain the export separator. A qualifier button's label
/// and group become a qualifier, which must not contain either export
/// separator. Text headers create nothing and are free-form.
fn validate_layout_tags(layout: &CodeWindowLayout) -> AppResult<()> {
    use crate::commands::annotation::{validate_qualifier_text, validate_tag_text};
    for button in layout
        .buttons
        .iter()
        .filter(|button| button.button_type.as_deref() != Some("text"))
    {
        if button.button_type.as_deref() == Some("qualifier") {
            validate_qualifier_text("text", &button.label)?;
            if let Some(group) = button.qualifier_group.as_deref() {
                validate_qualifier_text("group", group)?;
            }
            continue;
        }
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

    // Two windows may save at once; each writes its own temporary and the
    // rename is atomic, so the file is always one complete layout.
    let dest = project_dir.join(LAYOUT_FILE);
    crate::utils::fs::write_atomically(&dest, |writer| Ok(writer.write_all(json.as_bytes())?))?;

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
            qualifier_group: None,
            replaces_group: None,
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
    fn a_qualifier_button_follows_the_qualifier_rules() {
        let mut qualifier = button("Won", Some("qualifier"));
        qualifier.qualifier_group = Some("Outcome".to_string());
        // Its category is not a tag and is not checked.
        qualifier.category = "unused; field".to_string();
        let layout = |button: CodeButton| CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![button],
        };
        assert!(validate_layout_tags(&layout(qualifier.clone())).is_ok());
        let mut piped = qualifier.clone();
        piped.label = "10 | 7".to_string();
        assert!(validate_layout_tags(&layout(piped)).is_err());
        let mut grouped = qualifier;
        grouped.qualifier_group = Some("Out;come".to_string());
        assert!(validate_layout_tags(&layout(grouped)).is_err());
    }

    #[test]
    fn qualifier_fields_round_trip_and_older_layouts_still_load() {
        let mut qualifier = button("Won", Some("qualifier"));
        qualifier.qualifier_group = Some("Outcome".to_string());
        qualifier.replaces_group = Some(true);
        let json = serde_json::to_string(&qualifier).unwrap();
        let parsed: CodeButton = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.qualifier_group.as_deref(), Some("Outcome"));
        assert_eq!(parsed.replaces_group, Some(true));
        let older = r##"{"id":"a","label":"Press","color":"#fff","x":0,"y":0,"width":1,"height":1,
            "category":"Phase","subcategory":null,"parentId":null,"shortcut":null,"zIndex":0}"##;
        let parsed: CodeButton = serde_json::from_str(older).unwrap();
        assert_eq!(
            (parsed.qualifier_group, parsed.replaces_group),
            (None, None)
        );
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
                qualifier_group: None,
                replaces_group: None,
            }],
        };

        let json = serde_json::to_string(&layout).unwrap();
        // A tag button's file carries no qualifier fields.
        assert!(!json.contains("qualifierGroup") && !json.contains("replacesGroup"));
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
            .filter(|entry| entry.file_name().to_string_lossy().starts_with('.'))
            .count();
        assert_eq!(staging_files, 0);
    }
}
