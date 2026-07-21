//! Resolution of the bundled ONNX model files for the native inference engine.
//!
//! Ladder (first hit wins):
//!   1. explicit env override (QA swaps models this way)
//!   2. the app's bundled resources (`resources/models/*.onnx`, production)
//!   3. dev-tree fallback (`src-tauri/resources/models/*` relative to the cwd)
//!      so `npm run tauri dev` works without any env setup
//!
//! `None` = the weights aren't available. The detector path treats that as a
//! fatal error (nothing to run); the calibration ladder still runs its
//! classical strategies.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub const DETECTOR_MODEL_ENV: &str = "DATABALLPRO_AI_DETECTOR_MODEL";
pub const DETECTOR_MODEL_FILE: &str = "best_stg2.onnx";
pub const PITCH_MODEL_ENV: &str = "DATABALLPRO_AI_PITCH_MODEL";
pub const PITCH_MODEL_FILE: &str = "pitch_keypoints.onnx";

/// Relative path the models are bundled under (see `tauri.conf.json`
/// `bundle.resources`).
const RESOURCE_SUBDIR: &str = "resources/models";

pub fn resolve_bundled_model(app: &AppHandle, env_var: &str, file_name: &str) -> Option<PathBuf> {
    if let Ok(path) = std::env::var(env_var) {
        let path = PathBuf::from(path);
        return path.exists().then_some(path);
    }
    if let Ok(path) = app.path().resolve(
        format!("{RESOURCE_SUBDIR}/{file_name}"),
        tauri::path::BaseDirectory::Resource,
    ) {
        if path.exists() {
            return Some(path);
        }
    }
    // Dev fallback: the built dev binary's cwd is the project root or
    // `src-tauri`, so probe both.
    if let Ok(cwd) = std::env::current_dir() {
        for base in [
            cwd.join("src-tauri").join(RESOURCE_SUBDIR),
            cwd.join(RESOURCE_SUBDIR),
        ] {
            let path = base.join(file_name);
            if path.exists() {
                return Some(path);
            }
        }
    }
    None
}
