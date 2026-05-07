use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use specta::specta;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Returns a list of platform-specific potential installation paths for ffmpeg.
fn get_ffmpeg_candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut paths = vec![
            PathBuf::from(r"C:\ffmpeg\bin\ffmpeg.exe"),
            PathBuf::from(r"C:\Program Files\ffmpeg\bin\ffmpeg.exe"),
            PathBuf::from(r"C:\ProgramData\chocolatey\bin\ffmpeg.exe"),
        ];

        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            paths.push(PathBuf::from(format!(
                "{local_app_data}\\ffmpeg\\bin\\ffmpeg.exe"
            )));
            // Winget creates shims here
            paths.push(PathBuf::from(format!(
                "{local_app_data}\\Microsoft\\WinGet\\Links\\ffmpeg.exe"
            )));
        }

        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            // Scoop creates shims here
            paths.push(PathBuf::from(format!(
                "{user_profile}\\scoop\\shims\\ffmpeg.exe"
            )));
        }

        paths
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![
            // macOS Homebrew (Apple Silicon)
            PathBuf::from("/opt/homebrew/bin/ffmpeg"),
            // macOS Homebrew (Intel) / Linux common
            PathBuf::from("/usr/local/bin/ffmpeg"),
            // Linux system
            PathBuf::from("/usr/bin/ffmpeg"),
            // MacPorts
            PathBuf::from("/opt/local/bin/ffmpeg"),
            // Nix
            PathBuf::from("/run/current-system/sw/bin/ffmpeg"),
        ]
    }
}

/// GUI apps often have a minimal PATH that does NOT include common installation
/// directories. This function searches platform-specific locations to find ffmpeg
/// regardless of how the app was launched.
pub fn get_ffmpeg_path() -> AppResult<PathBuf> {
    // First, check well-known paths
    let candidates = get_ffmpeg_candidates();
    for candidate in &candidates {
        if candidate.exists() {
            log::info!("Found ffmpeg at: {}", candidate.display());
            return Ok(candidate.clone());
        }
    }

    // Fallback: try plain "ffmpeg" in case it's in PATH (works in dev mode / terminal launch)
    if let Ok(output) = Command::new("ffmpeg").arg("-version").output() {
        if output.status.success() {
            log::info!("Found ffmpeg in PATH");
            return Ok(PathBuf::from("ffmpeg"));
        }
    }

    // Fallback 2: On Windows, explicitly try "ffmpeg.exe" in case of Command::new behavior differences
    #[cfg(target_os = "windows")]
    if let Ok(output) = Command::new("ffmpeg.exe").arg("-version").output() {
        if output.status.success() {
            log::info!("Found ffmpeg.exe in PATH");
            return Ok(PathBuf::from("ffmpeg.exe"));
        }
    }

    log::error!("ffmpeg not found in any known location");
    Err(AppError::Validation(
         "FFmpeg is not installed or not found. Please install FFmpeg to use video clip features.\n\n\
        Installation instructions:\n\
        • macOS: brew install ffmpeg\n\
        • Windows: Download ffmpeg and extract it to C:\\ffmpeg\\bin\\ffmpeg.exe, or install via winget: winget install ffmpeg. (If recently added to PATH, please restart your computer)\n\
        • Linux: sudo apt install ffmpeg".to_string()
    ))
}

/// Trim a video using ffmpeg
///
/// Creates a new trimmed video file without modifying the original.
/// Uses stream copy for fast, lossless trimming.
#[tauri::command]
#[specta]
pub async fn trim_video(
    input_path: String,
    start_time: f64,
    end_time: f64,
    output_path: String,
) -> AppResult<String> {
    // Validate and canonicalize paths to prevent path traversal.
    let input_canonical = validate_path(&input_path)?;
    let input_path = input_canonical.to_string_lossy().to_string();

    // Output may not yet exist; verify the parent and reject `..`.
    let output_path = validate_parent_path(&output_path)?
        .to_string_lossy()
        .to_string();

    // Resolve ffmpeg path (handles macOS GUI app PATH issue)
    let ffmpeg = get_ffmpeg_path()?;

    // Validate input file exists
    if !input_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Input video not found: {input_path}"
        )));
    }

    // Validate time range
    if start_time < 0.0 || end_time <= start_time {
        return Err(AppError::Validation(
            "Invalid time range: end must be greater than start".to_string(),
        ));
    }

    // Build ffmpeg command
    // Using -ss before input for fast seeking, -to for end time
    // -c copy for stream copy (fast, no re-encoding)
    let output = Command::new(&ffmpeg)
        .args([
            "-y", // Overwrite output file
            "-ss",
            &format!("{:.3}", start_time), // Start time
            "-i",
            &input_path, // Input file
            "-to",
            &format!("{:.3}", end_time - start_time), // Duration from start
            "-c",
            "copy", // Stream copy (no re-encoding)
            "-avoid_negative_ts",
            "make_zero", // Handle timestamp issues
            &output_path,
        ])
        .output()
        .map_err(|e| {
            log::error!("Failed to execute ffmpeg: {}", e);
            AppError::Internal(format!("Failed to execute ffmpeg: {}", e))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        log::error!("ffmpeg failed: {}", stderr);
        return Err(AppError::Internal(format!(
            "ffmpeg failed: {}",
            stderr.lines().last().unwrap_or("Unknown error")
        )));
    }

    log::info!(
        "Video trimmed successfully: {} -> {} ({}s to {}s)",
        input_path,
        output_path,
        start_time,
        end_time
    );

    Ok(output_path)
}

/// Replace a file with another file
///
/// Removes the original destination file and moves the source file to replace it.
/// Used for overwriting original video with trimmed version.
#[tauri::command]
#[specta]
pub async fn replace_file(source_path: String, dest_path: String) -> AppResult<()> {
    // Validate and canonicalize source path
    let source_canonical = validate_path(&source_path)?;
    if !source_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Source file not found: {source_path}"
        )));
    }
    let source_path = source_canonical.to_string_lossy().to_string();

    // Validate the destination — its parent must exist; the leaf may not
    // (we're about to delete and rename onto it). Critically, this command
    // deletes `dest_path` before the rename, so an unvalidated path is the
    // worst attack surface in the file: it lets the caller wipe arbitrary
    // files (~/.ssh/authorized_keys, login items, etc.).
    let dest_path = validate_parent_path(&dest_path)?
        .to_string_lossy()
        .to_string();

    // Remove the destination file first (if it exists)
    if Path::new(&dest_path).exists() {
        std::fs::remove_file(&dest_path).map_err(|e| {
            log::error!("Failed to remove destination file: {}", e);
            AppError::Internal(format!("Failed to remove destination file: {}", e))
        })?;
    }

    // Move source to destination
    std::fs::rename(&source_path, &dest_path).map_err(|e| {
        log::error!("Failed to move file: {}", e);
        AppError::Internal(format!("Failed to move file: {}", e))
    })?;

    log::info!("File replaced: {} -> {}", source_path, dest_path);
    Ok(())
}

/// Auto-clip a video segment for an annotation
///
/// Creates a video clip from start_frame to end_frame and saves to project clips folder.
/// Returns the path to the created clip.
#[tauri::command]
#[specta]
pub async fn auto_clip_annotation(
    project_path: String,
    video_path: String,
    annotation_id: String,
    category: String,
    start_frame: i32,
    end_frame: i32,
    fps: f64,
) -> AppResult<String> {
    // Validate fps
    if fps <= 0.0 {
        return Err(AppError::Validation("FPS must be greater than zero".into()));
    }

    // Validate and canonicalize paths
    let video_canonical = validate_path(&video_path)?;
    if !video_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Video file not found: {video_path}"
        )));
    }
    let video_path = video_canonical.to_string_lossy().to_string();
    let project_canonical = validate_path(&project_path)?;

    // Resolve ffmpeg path (handles macOS GUI app PATH issue)
    let ffmpeg = get_ffmpeg_path()?;

    // Create clips folder if it doesn't exist
    let clips_dir = project_canonical.join("clips");
    if !clips_dir.exists() {
        std::fs::create_dir_all(&clips_dir)
            .map_err(|e| AppError::Internal(format!("Failed to create clips directory: {}", e)))?;
    }

    // Convert frames to seconds
    let start_time = start_frame as f64 / fps;
    let end_time = end_frame as f64 / fps;
    let duration = end_time - start_time;

    // Generate filename: sanitize category and use frame range
    let safe_category = category
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let filename = format!(
        "{}_{}_{}_{}.mp4",
        safe_category,
        start_frame,
        end_frame,
        annotation_id.chars().take(8).collect::<String>()
    );
    let output_path = clips_dir.join(&filename);
    let output_path_str = output_path.to_string_lossy().to_string();

    // Run ffmpeg to create clip
    let output = Command::new(&ffmpeg)
        .args([
            "-y",
            "-ss",
            &format!("{:.3}", start_time),
            "-i",
            &video_path,
            "-t",
            &format!("{:.3}", duration),
            "-c",
            "copy",
            "-avoid_negative_ts",
            "make_zero",
            &output_path_str,
        ])
        .output()
        .map_err(|e| {
            log::error!("Failed to execute ffmpeg for clip: {}", e);
            AppError::Internal(format!("Failed to execute ffmpeg: {}", e))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        log::error!("ffmpeg clip creation failed: {}", stderr);
        return Err(AppError::Internal(format!(
            "ffmpeg failed: {}",
            stderr.lines().last().unwrap_or("Unknown error")
        )));
    }

    log::info!(
        "Auto-clip created: {} (frames {} to {})",
        output_path_str,
        start_frame,
        end_frame
    );

    Ok(output_path_str)
}

/// Update the clip_path field of an annotation
#[tauri::command]
#[specta]
pub async fn update_annotation_clip_path(
    sqlite: tauri::State<'_, crate::db::SqliteDb>,
    project_path: String,
    annotation_id: String,
    clip_path: String,
) -> AppResult<()> {
    use rusqlite::params;

    let project_canonical = validate_path(&project_path)?;
    let db_path = project_canonical.join("project.sqlite");
    if !db_path.exists() {
        return Err(AppError::NotFound("Project database not found".into()));
    }

    sqlite.with_conn(|conn| {
        conn.execute(
            "UPDATE annotations SET clip_path = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![clip_path, annotation_id],
        )
        .map_err(|e| AppError::Database(format!("Failed to update clip path: {}", e)))?;
        Ok(())
    })?;

    log::info!(
        "Updated clip_path for annotation {}: {}",
        annotation_id,
        clip_path
    );
    Ok(())
}

/// Copy a clip to a user-selected destination
#[tauri::command]
#[specta]
pub async fn copy_clip(source_path: String, dest_path: String) -> AppResult<()> {
    let source_canonical = validate_path(&source_path)?;
    if !source_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Clip file not found: {source_path}"
        )));
    }
    let source_path = source_canonical.to_string_lossy().to_string();

    // Verify the destination's parent exists and reject `..` segments —
    // otherwise an unvalidated `dest_path` lets an attacker overwrite
    // arbitrary files anywhere the OS user can write.
    let dest_path = validate_parent_path(&dest_path)?
        .to_string_lossy()
        .to_string();

    std::fs::copy(&source_path, &dest_path).map_err(|e| {
        log::error!("Failed to copy clip: {}", e);
        AppError::Internal(format!("Failed to copy clip: {}", e))
    })?;

    log::info!("Clip copied: {} -> {}", source_path, dest_path);
    Ok(())
}

/// Merge multiple video segments into a single file
///
/// Uses ffmpeg concat demuxer to join video files without re-encoding.
/// Creates a temporary list file for ffmpeg input.
#[tauri::command]
#[specta]
pub async fn merge_video_segments(input_paths: Vec<String>, output_path: String) -> AppResult<()> {
    // Resolve ffmpeg path (handles macOS GUI app PATH issue)
    let ffmpeg = get_ffmpeg_path()?;

    if input_paths.is_empty() {
        return Err(AppError::Validation("No input files provided".to_string()));
    }

    // Validate output destination first. Important here because we also
    // write `concat_list_*.txt` next to it — without parent validation,
    // a crafted output_path could plant arbitrary text files anywhere.
    let output_path = validate_parent_path(&output_path)?
        .to_string_lossy()
        .to_string();

    // Validate and verify all input files exist
    let mut validated_paths = Vec::new();
    for path in &input_paths {
        let canonical = validate_path(path)?;
        if !canonical.exists() {
            return Err(AppError::NotFound(format!("Input file not found: {path}")));
        }
        validated_paths.push(canonical.to_string_lossy().to_string());
    }

    // Create a temporary file list for ffmpeg concat demuxer
    // Format: file '/path/to/file.mp4'
    // Note: On Windows, backslashes must be converted to forward slashes because
    // ffmpeg's concat demuxer treats backslashes as escape characters.
    let mut list_content = String::new();
    for path in &validated_paths {
        let normalized = path.replace('\\', "/");
        // Escape single quotes in path
        let escaped_path = normalized.replace("'", "'\\''");
        list_content.push_str(&format!("file '{escaped_path}'\n"));
    }

    // Use a temp file for the list in the same dir as output to avoid path issues
    let output_dir = Path::new(&output_path)
        .parent()
        .unwrap_or_else(|| Path::new("."));

    // Simple random suffix for temp key
    let suffix: u128 = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();

    let list_path = output_dir.join(format!("concat_list_{}.txt", suffix));

    std::fs::write(&list_path, list_content).map_err(|e| {
        log::error!("Failed to create concat list file: {}", e);
        AppError::Internal(format!("Failed to create merge list: {}", e))
    })?;

    // Run ffmpeg concat
    // -f concat -safe 0 -i list.txt -c copy output.mp4
    let output = Command::new(&ffmpeg)
        .args([
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            list_path.to_str().ok_or_else(|| {
                AppError::Internal("Temp file path contains invalid UTF-8".into())
            })?,
            "-c",
            "copy",
            &output_path,
        ])
        .output()
        .map_err(|e| {
            // Clean up list file even if execution failed
            let _ = std::fs::remove_file(&list_path);
            log::error!("Failed to execute ffmpeg for merge: {}", e);
            AppError::Internal(format!("Failed to execute ffmpeg: {}", e))
        })?;

    // Clean up list file
    if let Err(e) = std::fs::remove_file(&list_path) {
        log::warn!("Failed to remove temporary list file: {}", e);
    }

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        log::error!("ffmpeg merge failed: {}", stderr);
        return Err(AppError::Internal(format!(
            "ffmpeg merge failed: {}",
            stderr.lines().last().unwrap_or("Unknown error")
        )));
    }

    log::info!("Merged {} clips into {}", input_paths.len(), output_path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_ffmpeg_candidates() {
        let candidates = get_ffmpeg_candidates();
        assert!(
            !candidates.is_empty(),
            "Should return at least one candidate"
        );

        #[cfg(target_os = "windows")]
        {
            // Should contain hardcoded paths
            assert!(candidates.contains(&PathBuf::from(r"C:\ffmpeg\bin\ffmpeg.exe")));
            assert!(
                candidates.contains(&PathBuf::from(r"C:\ProgramData\chocolatey\bin\ffmpeg.exe"))
            );

            // Should contain ENV based paths if EV is set during test
            if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
                assert!(candidates.contains(&PathBuf::from(format!(
                    "{local_app_data}\\Microsoft\\WinGet\\Links\\ffmpeg.exe"
                ))));
                assert!(candidates.contains(&PathBuf::from(format!(
                    "{local_app_data}\\ffmpeg\\bin\\ffmpeg.exe"
                ))));
            }
            if let Ok(user_profile) = std::env::var("USERPROFILE") {
                assert!(candidates.contains(&PathBuf::from(format!(
                    "{user_profile}\\scoop\\shims\\ffmpeg.exe"
                ))));
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            // Should contain macos paths
            assert!(candidates.contains(&PathBuf::from("/opt/homebrew/bin/ffmpeg")));
            assert!(candidates.contains(&PathBuf::from("/usr/local/bin/ffmpeg")));
            assert!(candidates.contains(&PathBuf::from("/usr/bin/ffmpeg")));
        }
    }
}
