use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use specta::specta;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// A bundled, **statically-linked** ffmpeg resolved once at startup (which has
/// an `AppHandle`) so the AppHandle-free [`get_ffmpeg_path`] can prefer it over
/// any system ffmpeg. `None` = no usable bundled binary (dev without one, or a
/// drop-in that failed to launch) → fall back to the system search. Bundling
/// removes the app's last hard external dependency; it must be a *static* build
/// so it can't break the way a Homebrew ffmpeg does when a linked dylib
/// (libvpx, …) is upgraded out from under it.
static BUNDLED_FFMPEG: OnceLock<Option<PathBuf>> = OnceLock::new();

const BUNDLED_FFMPEG_RESOURCE: &str = if cfg!(target_os = "windows") {
    "resources/bin/ffmpeg.exe"
} else {
    "resources/bin/ffmpeg"
};

/// Locate + verify the bundled ffmpeg once, at app startup. Runs `-version`
/// before trusting it, so a missing or broken drop-in transparently falls back
/// to the system search rather than failing every video feature.
pub fn init_bundled_ffmpeg(app: &tauri::AppHandle) {
    use tauri::Manager;
    let resolved = app
        .path()
        .resolve(
            BUNDLED_FFMPEG_RESOURCE,
            tauri::path::BaseDirectory::Resource,
        )
        .ok()
        .filter(|p| p.exists())
        .or_else(bundled_ffmpeg_dev_fallback)
        .filter(|p| ffmpeg_runs(p));
    match &resolved {
        Some(p) => log::info!("Using bundled ffmpeg at: {}", p.display()),
        None => log::info!("No bundled ffmpeg; will use the system ffmpeg"),
    }
    let _ = BUNDLED_FFMPEG.set(resolved);
}

/// Dev fallback — the built dev binary's cwd is the project root or `src-tauri`.
fn bundled_ffmpeg_dev_fallback() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    [
        cwd.join("src-tauri").join(BUNDLED_FFMPEG_RESOURCE),
        cwd.join(BUNDLED_FFMPEG_RESOURCE),
    ]
    .into_iter()
    .find(|p| p.exists())
}

fn ffmpeg_runs(path: &Path) -> bool {
    let ok = Command::new(path)
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !ok {
        log::warn!(
            "bundled ffmpeg at {} did not run; falling back to system ffmpeg",
            path.display()
        );
    }
    ok
}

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

/// Returns a list of platform-specific potential installation paths for yt-dlp.
fn get_ytdlp_candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut paths = vec![
            PathBuf::from(r"C:\yt-dlp\yt-dlp.exe"),
            PathBuf::from(r"C:\Program Files\yt-dlp\yt-dlp.exe"),
        ];
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            paths.push(PathBuf::from(format!(
                "{local_app_data}\\Microsoft\\WinGet\\Links\\yt-dlp.exe"
            )));
            paths.push(PathBuf::from(format!(
                "{local_app_data}\\Programs\\Python\\Scripts\\yt-dlp.exe"
            )));
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            paths.push(PathBuf::from(format!(
                "{user_profile}\\scoop\\shims\\yt-dlp.exe"
            )));
        }
        paths
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![
            PathBuf::from("/opt/homebrew/bin/yt-dlp"),
            PathBuf::from("/usr/local/bin/yt-dlp"),
            PathBuf::from("/usr/bin/yt-dlp"),
            PathBuf::from("/opt/local/bin/yt-dlp"),
            PathBuf::from("/run/current-system/sw/bin/yt-dlp"),
        ]
    }
}

/// Locate the `yt-dlp` binary, mirroring [`get_ffmpeg_path`]'s discovery
/// strategy (well-known install dirs first, then PATH). Used by the live
/// capture flow to resolve a fetchable stream URL for YouTube, whose
/// player-bound manifests can't be handed to FFmpeg directly.
pub fn get_ytdlp_path() -> AppResult<PathBuf> {
    for candidate in get_ytdlp_candidates() {
        if candidate.exists() {
            log::info!("Found yt-dlp at: {}", candidate.display());
            return Ok(candidate);
        }
    }

    let probe = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    if let Ok(output) = Command::new(probe).arg("--version").output() {
        if output.status.success() {
            log::info!("Found yt-dlp in PATH");
            return Ok(PathBuf::from(probe));
        }
    }

    log::error!("yt-dlp not found in any known location");
    Err(AppError::Validation(
        "yt-dlp is not installed or not found. It is required to capture YouTube live streams.\n\n\
        Installation instructions:\n\
        • macOS: brew install yt-dlp\n\
        • Windows: winget install yt-dlp\n\
        • Linux: sudo apt install yt-dlp (or pipx install yt-dlp)"
            .to_string(),
    ))
}

/// GUI apps often have a minimal PATH that does NOT include common installation
/// directories. This function searches platform-specific locations to find ffmpeg
/// regardless of how the app was launched.
pub fn get_ffmpeg_path() -> AppResult<PathBuf> {
    // 0. Explicit override (QA / a custom install).
    if let Ok(path) = std::env::var("DATABALLPRO_FFMPEG") {
        let path = PathBuf::from(path);
        if path.exists() {
            return Ok(path);
        }
    }

    // 1. Bundled, self-contained ffmpeg — resolved AND verified at startup.
    //    Preferred so the app doesn't depend on (or break with) a system
    //    ffmpeg. `None` here means none was bundled / it failed to run.
    if let Some(Some(bundled)) = BUNDLED_FFMPEG.get() {
        return Ok(bundled.clone());
    }

    // 2. Well-known system paths.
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
/// Re-encodes (libx264) so the cut is exact and the first frame is a real
/// keyframe — a stream copy would leave a black mid-GOP leader / thumbnail.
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

    // Build ffmpeg command.
    // `-ss` before `-i` for the fast keyframe seek, then re-encode so the cut is
    // exact and the first output frame is a real keyframe. A stream copy (`-c
    // copy`) would keep whole GOPs and open on a mid-GOP P/B frame whose
    // reference I-frame wasn't copied → a black/garbled leader (and black
    // thumbnail) until the next keyframe. Re-encoding costs a short encode but
    // guarantees real pixels from frame one; yuv420p + faststart keep it broadly
    // decodable and quick to open.
    let output = Command::new(&ffmpeg)
        .args([
            "-y", // Overwrite output file
            "-ss",
            &format!("{:.3}", start_time), // Start time
            "-i",
            &input_path, // Input file
            "-to",
            &format!("{:.3}", end_time - start_time), // Duration from start
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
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

    // Run ffmpeg to create clip.
    //
    // Re-encode rather than `-c copy`: a stream-copied cut keeps whole GOPs, so
    // it starts on whatever keyframe-relative packet the seek lands on. When the
    // cut point isn't a keyframe the clip opens with P/B frames whose reference
    // I-frame wasn't copied → the player shows a black/garbled leader (which is
    // the clip's thumbnail) until the next keyframe, and auto-calibration (which
    // samples the first frame) sees black. Re-encoding makes the first output
    // frame a real keyframe at the exact cut, so the cover/first frame has real
    // pixels. Costs a short encode; clips are brief so this is acceptable.
    // `-ss` before `-i` still does the fast keyframe seek; the encoder then
    // trims to the exact start. yuv420p + faststart keep the clip broadly
    // decodable (PyAV/thumbnailers) and quick to open.
    let output = Command::new(&ffmpeg)
        .args([
            "-y",
            "-ss",
            &format!("{:.3}", start_time),
            "-i",
            &video_path,
            "-t",
            &format!("{:.3}", duration),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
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

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};

pub struct MediaServerState {
    pub port: u16,
    pub token: String,
}

/// Start the local media server using a pre-bound TcpListener.
pub fn start_media_server(listener: TcpListener, token: String) {
    std::thread::spawn(move || {
        log::info!("Local media server thread started");
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => {
                    let token_clone = token.clone();
                    std::thread::spawn(move || {
                        handle_media_request(stream, &token_clone);
                    });
                }
                Err(e) => {
                    log::error!("Local media server stream error: {e}");
                }
            }
        }
    });
}

fn encode_hex(s: &str) -> String {
    s.bytes().map(|b| format!("{:02x}", b)).collect()
}

fn decode_hex(s: &str) -> Option<String> {
    if s.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::new();
    for i in (0..s.len()).step_by(2) {
        let res = u8::from_str_radix(&s[i..i + 2], 16).ok()?;
        bytes.push(res);
    }
    String::from_utf8(bytes).ok()
}

fn handle_media_request(mut stream: TcpStream, server_token: &str) {
    let mut buf = [0u8; 8192];
    let n = match stream.read(&mut buf) {
        Ok(0) | Err(_) => return,
        Ok(n) => n,
    };

    let request = String::from_utf8_lossy(&buf[..n]);
    let first_line = request.lines().next().unwrap_or("");

    // OPTIONS preflight
    if first_line.starts_with("OPTIONS") {
        let _ = stream.write_all(
            concat!(
                "HTTP/1.1 204 No Content\r\n",
                "Access-Control-Allow-Origin: *\r\n",
                "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
                "Access-Control-Allow-Headers: Range\r\n",
                "Access-Control-Max-Age: 86400\r\n",
                "\r\n"
            )
            .as_bytes(),
        );
        return;
    }

    // Parse path from "GET /video?path=...&token=... HTTP/1.1"
    let raw_path = match first_line.split_whitespace().nth(1) {
        Some(p) => p,
        None => {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
            return;
        }
    };

    let parsed_url = match url::Url::parse(&format!("http://127.0.0.1{}", raw_path)) {
        Ok(u) => u,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
            return;
        }
    };

    let mut hex_path: Option<String> = None;
    let mut supplied_token: Option<String> = None;

    for (k, v) in parsed_url.query_pairs() {
        if k == "path" {
            hex_path = Some(v.into_owned());
        } else if k == "token" {
            supplied_token = Some(v.into_owned());
        }
    }

    // Token authentication
    if supplied_token.as_deref() != Some(server_token) {
        let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\n\r\n");
        return;
    }

    let hex_path = match hex_path {
        Some(p) => p,
        None => {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
            return;
        }
    };

    let file_path_str = match decode_hex(&hex_path) {
        Some(p) => p,
        None => {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
            return;
        }
    };

    let validated_path = match validate_path(&file_path_str) {
        Ok(p) => p,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n");
            return;
        }
    };

    if !validated_path.exists() {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n");
        return;
    }

    let extension = validated_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.to_lowercase());

    let content_type = match extension.as_deref() {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("ogg") | Some("ogv") => "video/ogg",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        _ => "application/octet-stream",
    };

    let mut file = match File::open(&validated_path) {
        Ok(f) => f,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n");
            return;
        }
    };

    let total = match file.metadata().map(|m| m.len()) {
        Ok(s) => s as usize,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\n\r\n");
            return;
        }
    };

    // Parse Range header
    let range_header = request
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split_once(':').map(|(_, v)| v))
        .map(|v| v.trim().to_string());

    let cors_headers = concat!(
        "Access-Control-Allow-Origin: *\r\n",
        "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
        "Access-Control-Allow-Headers: Range\r\n",
        "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n",
    );
    let cache = "Cache-Control: no-cache, no-store\r\n";

    if let Some(range) = range_header {
        if let Some((start, end)) = parse_range_header(&range, total) {
            let len = (end - start + 1) as u64;
            if file.seek(SeekFrom::Start(start as u64)).is_err() {
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\n\r\n");
                return;
            }
            let header = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nContent-Length: {len}\r\nContent-Range: bytes {start}-{end}/{total}\r\nAccept-Ranges: bytes\r\n{cors_headers}{cache}\r\n"
            );
            if stream.write_all(header.as_bytes()).is_ok() {
                stream_media_range(&mut file, &mut stream, len);
            }
            return;
        }
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\n{cors_headers}{cache}\r\n"
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        stream_media_range(&mut file, &mut stream, total as u64);
    }
}

const STREAM_CHUNK_BYTES: usize = 64 * 1024;

fn stream_media_range(file: &mut File, stream: &mut TcpStream, mut remaining: u64) {
    let mut buf = [0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        let read = match file.read(&mut buf[..want]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        if stream.write_all(&buf[..read]).is_err() {
            break;
        }
        remaining -= read as u64;
    }
}

fn parse_range_header(range: &str, total: usize) -> Option<(usize, usize)> {
    let stripped = range.strip_prefix("bytes=")?;
    let (start_str, end_str) = stripped.split_once('-')?;
    let start: usize = start_str.trim().parse().ok()?;
    let end: usize = if end_str.trim().is_empty() {
        total.saturating_sub(1)
    } else {
        end_str.trim().parse().ok()?
    };
    if start <= end && end < total {
        Some((start, end))
    } else {
        None
    }
}

#[tauri::command]
#[specta]
pub async fn get_media_url(
    state: tauri::State<'_, MediaServerState>,
    path: String,
) -> AppResult<String> {
    let canonical = validate_path(&path)?;
    if !canonical.exists() {
        return Err(AppError::NotFound(format!("File not found: {path}")));
    }
    let path_str = canonical.to_string_lossy().to_string();
    let encoded_path = encode_hex(&path_str);
    Ok(format!(
        "http://127.0.0.1:{}/video?path={}&token={}",
        state.port, encoded_path, state.token
    ))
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

    #[test]
    fn test_hex_encoding_decoding() {
        let original = "Hello World! /path/to/video.mp4";
        let encoded = encode_hex(original);
        let decoded = decode_hex(&encoded).expect("Should decode");
        assert_eq!(original, decoded);

        // invalid hex cases
        assert!(decode_hex("not-hex").is_none());
        assert!(decode_hex("1").is_none()); // odd length
    }

    #[test]
    fn test_parse_range_header_helper() {
        assert_eq!(parse_range_header("bytes=0-100", 1000), Some((0, 100)));
        assert_eq!(parse_range_header("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range_header("bytes=0-", 100), Some((0, 99)));
        // invalid cases
        assert_eq!(parse_range_header("bytes=100-50", 1000), None);
        assert_eq!(parse_range_header("bytes=0-1000", 1000), None); // out of bounds
        assert_eq!(parse_range_header("bytes=abc-100", 1000), None);
        assert_eq!(parse_range_header("notrange", 1000), None);
    }

    #[test]
    fn test_content_type_resolution() {
        let get_content_type = |path_str: &str| -> &'static str {
            let path = Path::new(path_str);
            let extension = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.to_lowercase());
            match extension.as_deref() {
                Some("mp4") | Some("m4v") => "video/mp4",
                Some("mov") => "video/quicktime",
                Some("webm") => "video/webm",
                Some("ogg") | Some("ogv") => "video/ogg",
                Some("mkv") => "video/x-matroska",
                Some("avi") => "video/x-msvideo",
                _ => "application/octet-stream",
            }
        };

        assert_eq!(get_content_type("video.mp4"), "video/mp4");
        assert_eq!(get_content_type("video.MP4"), "video/mp4");
        assert_eq!(get_content_type("video.mov"), "video/quicktime");
        assert_eq!(get_content_type("video.MOV"), "video/quicktime");
        assert_eq!(get_content_type("video.mkv"), "video/x-matroska");
        assert_eq!(get_content_type("video.webm"), "video/webm");
        assert_eq!(get_content_type("video.avi"), "video/x-msvideo");
        assert_eq!(
            get_content_type("video.unknown"),
            "application/octet-stream"
        );
    }
}
