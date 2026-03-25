use crate::error::{AppError, AppResult};
use crate::models::scheme::CodingScheme;
use specta::specta;
use std::fs;
use std::path::Path;

// Define the command logic
#[tauri::command]
#[specta]
pub async fn import_coding_scheme(
    project_path: String,
    json_path: String,
) -> AppResult<CodingScheme> {
    // 1. Read JSON file
    let json_content = fs::read_to_string(&json_path)
        .map_err(|e| AppError::Io(format!("Failed to read coding scheme file: {}", e)))?;

    // 2. Deserialize and Validate structure
    let scheme: CodingScheme = serde_json::from_str(&json_content)
        .map_err(|e| AppError::InvalidFormat(format!("Invalid coding scheme format: {}", e)))?;

    // 3. Copy file to project directory
    let project_dir = Path::new(&project_path);
    if !project_dir.exists() {
        return Err(AppError::NotFound(format!(
            "Project directory not found: {}",
            project_path
        )));
    }

    let dest_path = project_dir.join("coding-scheme.json");
    fs::write(&dest_path, &json_content)
        .map_err(|e| AppError::Io(format!("Failed to save coding scheme to project: {}", e)))?;

    // 4. (Future) Insert into coding_schemes table
    // For now, we return the parsed scheme for the frontend to use immediately.
    // In future story, we might use the DB for version history.

    Ok(scheme)
}

#[tauri::command]
#[specta]
pub async fn get_active_scheme(project_path: String) -> AppResult<Option<CodingScheme>> {
    let project_dir = Path::new(&project_path);
    let scheme_path = project_dir.join("coding-scheme.json");

    if !scheme_path.exists() {
        return Ok(None);
    }

    let json_content = fs::read_to_string(&scheme_path)
        .map_err(|e| AppError::Io(format!("Failed to read project coding scheme: {}", e)))?;

    let scheme: CodingScheme = serde_json::from_str(&json_content).map_err(|e| {
        AppError::InvalidFormat(format!("Invalid project coding scheme format: {}", e))
    })?;

    Ok(Some(scheme))
}
