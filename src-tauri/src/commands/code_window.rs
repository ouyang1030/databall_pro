use crate::error::{AppError, AppResult};
use crate::models::code_window::CodeWindowLayout;
use crate::utils::path::validate_path;
use specta::specta;
use std::fs;
use std::io::Write;

const LAYOUT_FILE: &str = "code-window.json";
/// The user's layout, kept while a FIFA template replaces it.
const BACKUP_FILE: &str = "code-window.backup.json";

/// Tag buttons create annotations from their label, category and subcategory,
/// so those must not contain the export separator. A qualifier button's label
/// and group become a qualifier, which must not contain either export
/// separator. Text headers and team buttons create nothing and are free-form.
fn validate_layout_tags(layout: &CodeWindowLayout) -> AppResult<()> {
    use crate::commands::annotation::{validate_qualifier_text, validate_tag_text};
    // A linked code is matched against code text, so it follows its rules.
    for code in layout
        .buttons
        .iter()
        .flat_map(|button| button.linked_codes.iter().flatten())
    {
        validate_tag_text("Linked code", code)?;
    }
    for button in layout
        .buttons
        .iter()
        .filter(|button| !matches!(button.button_type.as_deref(), Some("text" | "team")))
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
    for group in layout.qualifier_groups.iter().flatten() {
        validate_qualifier_text("group", &group.name)?;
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
        save_layout_file(&project_path, layout, LAYOUT_FILE)
    })
    .await
}

fn save_layout_file(project_path: &str, layout: CodeWindowLayout, file: &str) -> AppResult<()> {
    let project_dir = validate_path(project_path)?;
    validate_layout_tags(&layout)?;

    let json = serde_json::to_string_pretty(&layout)
        .map_err(|e| AppError::Internal(format!("Failed to serialize layout: {e}")))?;

    // Two windows may save at once; each writes its own temporary and the
    // rename is atomic, so the file is always one complete layout.
    let dest = project_dir.join(file);
    crate::utils::fs::write_atomically(&dest, |writer| Ok(writer.write_all(json.as_bytes())?))?;

    log::info!("Code window layout saved to {}", dest.display());
    Ok(())
}

fn load_layout_file(project_path: &str, file: &str) -> AppResult<Option<CodeWindowLayout>> {
    let project_dir = validate_path(project_path)?;
    let layout_path = project_dir.join(file);

    if !layout_path.exists() {
        return Ok(None);
    }

    let json = fs::read_to_string(&layout_path)
        .map_err(|e| AppError::Io(format!("Failed to read code window layout: {e}")))?;

    let layout: CodeWindowLayout = serde_json::from_str(&json)
        .map_err(|e| AppError::InvalidFormat(format!("Invalid code window layout: {e}")))?;

    Ok(Some(layout))
}

#[tauri::command]
#[specta]
pub async fn load_code_window_layout(project_path: String) -> AppResult<Option<CodeWindowLayout>> {
    load_layout_file(&project_path, LAYOUT_FILE)
}

/// Keeps the user's layout before a FIFA template replaces it.
#[tauri::command]
#[specta]
pub async fn save_code_window_backup(
    app: tauri::AppHandle,
    project_path: String,
    layout: CodeWindowLayout,
) -> AppResult<()> {
    crate::commands::blocking::run(app, move |_| {
        save_layout_file(&project_path, layout, BACKUP_FILE)
    })
    .await
}

/// The layout `save_code_window_backup` kept, if any.
#[tauri::command]
#[specta]
pub async fn load_code_window_backup(project_path: String) -> AppResult<Option<CodeWindowLayout>> {
    load_layout_file(&project_path, BACKUP_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::code_window::{CodeButton, QualifierGroup};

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
            linked_codes: None,
            team: None,
        }
    }

    #[test]
    fn a_tag_button_with_the_export_separator_is_not_saved() {
        let dir = tempfile::tempdir().unwrap();
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![button("Press; high", None)],
            qualifier_groups: None,
        };
        let error =
            save_layout_file(&dir.path().to_string_lossy(), layout, LAYOUT_FILE).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
        assert!(!dir.path().join(LAYOUT_FILE).exists());
    }

    #[test]
    fn text_headers_may_contain_the_separator() {
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![
                button("Phase; notes", Some("text")),
                button("Home; side", Some("team")),
                button("Press", Some("tag")),
            ],
            qualifier_groups: None,
        };
        assert!(validate_layout_tags(&layout).is_ok());
        let mut subcategory = button("Press", None);
        subcategory.subcategory = Some("High; low".to_string());
        assert!(validate_layout_tags(&CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![subcategory],
            qualifier_groups: None,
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
            qualifier_groups: None,
        };
        assert!(validate_layout_tags(&layout(qualifier.clone())).is_ok());
        let mut piped = qualifier.clone();
        piped.label = "10 | 7".to_string();
        assert!(validate_layout_tags(&layout(piped)).is_err());
        let mut grouped = qualifier.clone();
        grouped.qualifier_group = Some("Out;come".to_string());
        assert!(validate_layout_tags(&layout(grouped)).is_err());
        let mut linked = qualifier;
        linked.linked_codes = Some(vec!["GOAL".to_string()]);
        assert!(validate_layout_tags(&layout(linked.clone())).is_ok());
        linked.linked_codes = Some(vec!["GOAL; KICK".to_string()]);
        assert!(validate_layout_tags(&layout(linked)).is_err());
        // A text header is free-form, but its links name codes.
        let mut header = button("GOALSCORER; who", Some("text"));
        header.linked_codes = Some(vec!["GOAL".to_string()]);
        assert!(validate_layout_tags(&layout(header.clone())).is_ok());
        header.linked_codes = Some(vec!["GOAL; KICK".to_string()]);
        assert!(validate_layout_tags(&layout(header)).is_err());
    }

    #[test]
    fn qualifier_groups_round_trip_and_older_layouts_still_load() {
        let mut qualifier = button("Won", Some("qualifier"));
        qualifier.qualifier_group = Some("Outcome".to_string());
        qualifier.linked_codes = Some(vec!["GOAL".to_string(), "AAA_GOAL".to_string()]);
        let layout = CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: vec![qualifier],
            qualifier_groups: Some(vec![QualifierGroup {
                name: "Outcome".to_string(),
                single: true,
            }]),
        };
        let parsed: CodeWindowLayout =
            serde_json::from_str(&serde_json::to_string(&layout).unwrap()).unwrap();
        assert_eq!(
            parsed.buttons[0].qualifier_group.as_deref(),
            Some("Outcome")
        );
        assert_eq!(
            parsed.buttons[0].linked_codes,
            Some(vec!["GOAL".to_string(), "AAA_GOAL".to_string()])
        );
        assert_eq!(parsed.qualifier_groups, layout.qualifier_groups);
        let older = r##"{"version":"1.0","buttons":[{"id":"a","label":"Press","color":"#fff",
            "x":0,"y":0,"width":1,"height":1,"category":"Phase","subcategory":null,
            "parentId":null,"shortcut":null,"zIndex":0}]}"##;
        let parsed: CodeWindowLayout = serde_json::from_str(older).unwrap();
        assert_eq!(parsed.buttons[0].qualifier_group, None);
        assert_eq!(parsed.buttons[0].linked_codes, None);
        assert_eq!(parsed.buttons[0].team, None);
        assert_eq!(parsed.qualifier_groups, None);
    }

    #[test]
    fn a_button_team_round_trips_and_is_left_out_when_none() {
        let mut away = button("Press", Some("tag"));
        away.team = Some(crate::models::TeamSide::Away);
        let json = serde_json::to_string(&away).unwrap();
        assert!(json.contains(r#""team":"away""#));
        let parsed: CodeButton = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.team, Some(crate::models::TeamSide::Away));
        let none = serde_json::to_string(&button("Press", None)).unwrap();
        assert!(!none.contains("team"));
    }

    #[test]
    fn a_qualifier_group_name_follows_the_qualifier_rules() {
        let layout = |name: &str| CodeWindowLayout {
            version: "1.0".to_string(),
            buttons: Vec::new(),
            qualifier_groups: Some(vec![QualifierGroup {
                name: name.to_string(),
                single: true,
            }]),
        };
        assert!(validate_layout_tags(&layout("Outcome")).is_ok());
        assert!(validate_layout_tags(&layout("Out|come")).is_err());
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
                linked_codes: None,
                team: None,
            }],
            qualifier_groups: None,
        };

        let json = serde_json::to_string(&layout).unwrap();
        // A layout without qualifiers carries no qualifier fields.
        assert!(!json.contains("qualifierGroup"));
        assert!(!json.contains("linkedCodes"));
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
            qualifier_groups: None,
        };
        let second = CodeWindowLayout {
            version: "2.0".into(),
            buttons: Vec::new(),
            qualifier_groups: None,
        };

        save_layout_file(&directory.path().to_string_lossy(), first, LAYOUT_FILE).unwrap();
        save_layout_file(
            &directory.path().to_string_lossy(),
            second.clone(),
            LAYOUT_FILE,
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

    #[test]
    fn a_backup_is_kept_beside_the_layout_and_read_back() {
        let directory = tempfile::tempdir().unwrap();
        let project = directory.path().to_string_lossy().into_owned();
        assert!(load_layout_file(&project, BACKUP_FILE).unwrap().is_none());
        let mine = CodeWindowLayout {
            version: "1.0".into(),
            buttons: vec![button("Press", Some("tag"))],
            qualifier_groups: None,
        };
        save_layout_file(&project, mine, BACKUP_FILE).unwrap();
        let kept = load_layout_file(&project, BACKUP_FILE).unwrap().unwrap();
        assert_eq!(kept.buttons[0].label, "Press");
        // The layout itself is another file.
        assert!(load_layout_file(&project, LAYOUT_FILE).unwrap().is_none());
    }
}
