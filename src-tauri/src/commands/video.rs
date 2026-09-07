use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use specta::specta;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::ffmpeg_encoder::{
    attempt_output_path, offline_encoder_candidates, publish_output, EncoderCandidate,
    OfflineEncodeJob,
};
#[cfg(test)]
use super::ffmpeg_runtime::get_ffmpeg_candidates;
pub use super::ffmpeg_runtime::{get_ffmpeg_path, init_ffmpeg_runtime as init_bundled_ffmpeg};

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
    let output_path = validate_parent_path(&output_path)?;

    // Resolve ffmpeg path (handles macOS GUI app PATH issue)
    let ffmpeg = get_ffmpeg_path()?;

    // Validate time range
    if start_time < 0.0 || end_time <= start_time {
        return Err(AppError::Validation(
            "Invalid time range: end must be greater than start".to_string(),
        ));
    }

    // Build FFmpeg command candidates.
    // `-ss` before `-i` for the fast keyframe seek, then re-encode so the cut is
    // exact and the first output frame is a real keyframe. A stream copy (`-c
    // copy`) would keep whole GOPs and open on a mid-GOP P/B frame whose
    // reference I-frame wasn't copied → a black/garbled leader (and black
    // thumbnail) until the next keyframe. Re-encoding costs a short encode but
    // guarantees real pixels from frame one; yuv420p + faststart keep it broadly
    // decodable and quick to open.
    let candidates = offline_encoder_candidates(OfflineEncodeJob::Trim)?;
    let duration = end_time - start_time;
    let mut failures = Vec::new();
    let selected_encoder = 'attempts: {
        for candidate in &candidates {
            let temp_output = attempt_output_path(&output_path, candidate);
            match run_trim_attempt(
                &ffmpeg,
                &input_canonical,
                &temp_output,
                start_time,
                duration,
                candidate,
            ) {
                Ok(()) => {
                    publish_output(&temp_output, &output_path)?;
                    break 'attempts candidate.name();
                }
                Err(error) => {
                    let _ = std::fs::remove_file(&temp_output);
                    log::warn!(
                        "Trim encoder {} failed; trying next candidate: {}",
                        candidate.name(),
                        error
                    );
                    failures.push(format!("{}: {error}", candidate.name()));
                }
            }
        }
        return Err(AppError::Internal(format!(
            "all FFmpeg trim encoders failed: {}",
            failures.join("; ")
        )));
    };

    log::info!(
        "Video trimmed successfully: {} -> {} ({}s to {}s)",
        input_path,
        output_path.display(),
        start_time,
        end_time
    );
    log::info!("Exact trim encoder: {selected_encoder}");

    Ok(output_path.to_string_lossy().to_string())
}

/// How long a clip may actually be, given where its source ends.
///
/// `run_trim_attempt` validates the encoded duration against what was asked
/// for and fails the candidate when they disagree, so a request running past
/// the end of the video would fail every encoder in the ladder and leave the
/// user with no clip and an "all encoders failed" message. Clamping keeps the
/// old hand-rolled behaviour — a shorter clip — while still going through the
/// ladder.
///
/// It happens for real: the frame range is converted with the UI's fps, which
/// can disagree with the container's, and a source can be re-trimmed after its
/// annotations were coded.
fn clip_duration_within_source(
    start_time: f64,
    duration: f64,
    source_duration_s: Option<f64>,
) -> AppResult<f64> {
    if duration <= 0.0 {
        return Err(AppError::Validation(
            "Annotation end frame must come after its start frame".into(),
        ));
    }
    // Unknown duration: ask for what the annotation says and let the ladder
    // answer. A probe that could not read the source must not block the clip.
    let Some(source_duration_s) = source_duration_s else {
        return Ok(duration);
    };
    let remaining = source_duration_s - start_time;
    if remaining <= 0.0 {
        return Err(AppError::Validation(format!(
            "Annotation starts at {start_time:.1}s, past the end of a {source_duration_s:.1}s video"
        )));
    }
    Ok(duration.min(remaining))
}

fn run_trim_attempt(
    ffmpeg: &Path,
    input_path: &Path,
    temp_output: &Path,
    start_time: f64,
    duration: f64,
    candidate: &EncoderCandidate,
) -> Result<(), String> {
    let mut command = Command::new(ffmpeg);
    command
        .args(["-hide_banner", "-nostats", "-y", "-ss"])
        .arg(format!("{start_time:.3}"))
        .arg("-i")
        .arg(input_path)
        .args(["-t", &format!("{duration:.3}")]);
    command
        .args(&candidate.args)
        .args([
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
        ])
        .arg(temp_output);
    let output = command
        .output()
        .map_err(|error| format!("failed to execute FFmpeg: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "FFmpeg exited with {}: {}",
            output.status,
            stderr.lines().last().unwrap_or("unknown error")
        ));
    }

    let probe = crate::inference::video::probe(ffmpeg, temp_output)
        .map_err(|error| format!("trim output validation failed: {error}"))?;
    if probe.duration_s > 0.0 {
        let tolerance = (duration * 0.02).max(0.5);
        if (probe.duration_s - duration).abs() > tolerance {
            return Err(format!(
                "trim duration mismatch: expected {duration:.3}s, got {:.3}s",
                probe.duration_s
            ));
        }
    }

    let decode = Command::new(ffmpeg)
        .args(["-hide_banner", "-v", "error", "-i"])
        .arg(temp_output)
        .args(["-map", "0:v:0", "-frames:v", "1", "-f", "null", "-"])
        .output()
        .map_err(|error| format!("failed to validate first frame: {error}"))?;
    if !decode.status.success() {
        let stderr = String::from_utf8_lossy(&decode.stderr);
        return Err(format!(
            "first output frame is not decodable: {}",
            stderr.lines().last().unwrap_or("unknown error")
        ));
    }
    Ok(())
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
    let duration = clip_duration_within_source(
        start_time,
        end_time - start_time,
        crate::inference::video::probe(&ffmpeg, &video_canonical)
            .ok()
            .map(|source| source.duration_s)
            .filter(|seconds| *seconds > 0.0),
    )?;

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

    // Re-encode rather than `-c copy`: a stream-copied cut keeps whole GOPs,
    // so it starts on whatever keyframe-relative packet the seek lands on.
    // When the cut point isn't a keyframe the clip opens with P/B frames whose
    // reference I-frame wasn't copied → the player shows a black/garbled
    // leader (which is the clip's thumbnail) until the next keyframe, and
    // auto-calibration (which samples the first frame) sees black. Re-encoding
    // makes the first output frame a real keyframe at the exact cut.
    //
    // Through the same encoder ladder as `trim_video`, and via the same
    // `run_trim_attempt`. This path used to hardcode `libx264 -preset veryfast
    // -crf 20` — which is exactly the ladder's x264 fallback profile — so it
    // was the one encode in the app that never reached VideoToolbox or NVENC,
    // and the only one that could drift from the Trim quality profile.
    let candidates = offline_encoder_candidates(OfflineEncodeJob::Trim)?;
    let mut failures = Vec::new();
    let selected_encoder = 'attempts: {
        for candidate in &candidates {
            let temp_output = attempt_output_path(&output_path, candidate);
            match run_trim_attempt(
                &ffmpeg,
                &video_canonical,
                &temp_output,
                start_time,
                duration,
                candidate,
            ) {
                Ok(()) => {
                    publish_output(&temp_output, &output_path)?;
                    break 'attempts candidate.name();
                }
                Err(error) => {
                    let _ = std::fs::remove_file(&temp_output);
                    log::warn!(
                        "Auto-clip encoder {} failed; trying next candidate: {}",
                        candidate.name(),
                        error
                    );
                    failures.push(format!("{}: {error}", candidate.name()));
                }
            }
        }
        return Err(AppError::Internal(format!(
            "all FFmpeg clip encoders failed: {}",
            failures.join("; ")
        )));
    };
    log::info!("Auto-clip encoder: {selected_encoder}");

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
    app: tauri::AppHandle,
    project_path: String,
    annotation_id: String,
    clip_path: String,
) -> AppResult<()> {
    use rusqlite::params;

    crate::commands::blocking::with(app, move |sqlite: &crate::db::SqliteDb| {
        let project_canonical = validate_path(&project_path)?;
        let db_path = project_canonical.join("project.sqlite");

        sqlite.with_conn_at(&db_path, |conn| {
            conn.execute(
                "UPDATE annotations SET clip_path = ?1, updated_at = datetime('now') WHERE id = ?2",
                params![clip_path, annotation_id],
            )
            .map_err(|e| AppError::Database(format!("Failed to update clip path: {e}")))?;
            Ok(())
        })?;

        log::info!("Updated clip_path for annotation {annotation_id}: {clip_path}");
        Ok(())
    })
    .await
}

/// Copy a clip to a user-selected destination
#[tauri::command]
#[specta]
pub async fn copy_clip(source_path: String, dest_path: String) -> AppResult<()> {
    let source_canonical = validate_path(&source_path)?;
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

use crate::http::{self, Request};
use std::net::{TcpListener, TcpStream};

pub struct MediaServerState {
    pub port: u16,
    pub token: String,
}

/// Media types the webview asks this server for. Anything else is served as
/// bytes rather than guessed at.
const MEDIA_CONTENT_TYPES: &[(&str, &str)] = &[
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
    ("ogg", "video/ogg"),
    ("ogv", "video/ogg"),
    ("mkv", "video/x-matroska"),
    ("avi", "video/x-msvideo"),
];

/// Project videos are edited between sessions and re-fetched by path, so a
/// cached response could outlive the file it describes.
const MEDIA_CACHE: &str = "Cache-Control: no-cache, no-store\r\n";

/// Start the local media server on a pre-bound listener.
///
/// Serves one file per request, addressed by a hex-encoded absolute path and
/// gated on the session token. Request parsing, the token check, Range replies
/// and the accept loop are shared with the HLS server — see `crate::http`.
pub fn start_media_server(listener: TcpListener, token: String) {
    http::serve("Media server", listener, None, move |request, stream| {
        handle_media_request(request, stream, &token)
    });
}

fn encode_hex(s: &str) -> String {
    s.bytes().map(|b| format!("{b:02x}")).collect()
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

fn handle_media_request(request: Request, mut stream: TcpStream, server_token: &str) {
    if request.is_preflight() {
        http::write_preflight(&mut stream);
        return;
    }

    if !request.token_matches(Some(server_token)) {
        http::write_error(&mut stream, "HTTP/1.1 401 Unauthorized", "Unauthorized");
        return;
    }

    // Unlike the HLS server this one serves absolute paths the user chose
    // (their video files, anywhere on disk), so the policy is `validate_path`
    // — reject traversal, canonicalize, require the file to exist — rather
    // than confinement to a serving root.
    let file_path = match request
        .query_param("path")
        .and_then(decode_hex)
        .ok_or(())
        .and_then(|path| validate_path(&path).map_err(|_| ()))
    {
        Ok(path) => path,
        Err(()) => {
            http::write_error(&mut stream, "HTTP/1.1 403 Forbidden", "Forbidden");
            return;
        }
    };

    http::serve_file(
        &mut stream,
        &request,
        &file_path,
        http::content_type_for(&file_path, MEDIA_CONTENT_TYPES, "application/octet-stream"),
        MEDIA_CACHE,
    );
}

#[tauri::command]
#[specta]
pub async fn get_media_url(
    state: tauri::State<'_, MediaServerState>,
    path: String,
) -> AppResult<String> {
    let canonical = validate_path(&path)?;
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
    use crate::commands::ffmpeg_encoder::EncoderKind;

    fn media_fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("frame_index")
            .join(name)
    }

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
    fn a_clip_running_past_the_end_is_shortened_rather_than_failed() {
        // The ladder validates the encoded duration against what it was asked
        // for, so an over-long request fails every candidate and produces no
        // clip at all. An annotation coded near the end of a match — or one
        // whose frames were converted with an fps the container disagrees
        // with — has to still yield the clip it can.
        let duration = clip_duration_within_source(3595.0, 20.0, Some(3600.0))
            .expect("a clip that starts inside the video is allowed");
        assert!(
            (duration - 5.0).abs() < 1e-9,
            "expected the request clamped to the 5s that remain, got {duration}"
        );
    }

    #[test]
    fn a_clip_inside_the_source_is_left_alone() {
        let duration = clip_duration_within_source(10.0, 8.0, Some(3600.0)).expect("in range");
        assert!((duration - 8.0).abs() < 1e-9);
    }

    #[test]
    fn an_unprobeable_source_does_not_block_the_clip() {
        // `probe` returns 0.0 for a duration it could not parse, and that
        // reaches here as `None`. Refusing then would make an unreadable
        // container fatal to clip creation, which it never was.
        let duration = clip_duration_within_source(10.0, 8.0, None).expect("no probe, no veto");
        assert!((duration - 8.0).abs() < 1e-9);
    }

    #[test]
    fn a_clip_starting_past_the_end_is_refused() {
        // Nothing to encode: every candidate would fail on an empty output,
        // and "all FFmpeg clip encoders failed" tells the user nothing.
        assert!(clip_duration_within_source(3700.0, 10.0, Some(3600.0)).is_err());
        assert!(clip_duration_within_source(0.0, 0.0, Some(3600.0)).is_err());
    }

    #[test]
    fn clip_creation_uses_the_same_encoder_ladder_as_trim() {
        // `auto_clip_annotation` used to hardcode `libx264 -preset veryfast
        // -crf 20`, so it was the one encode path that never reached
        // VideoToolbox or NVENC and the only one that could drift from the
        // Trim quality profile. Both now ask for the same job, so both get
        // the same ladder in the same order — including the hardware
        // candidates on machines that have them.
        let candidates =
            offline_encoder_candidates(OfflineEncodeJob::Trim).expect("trim candidates");
        assert!(
            !candidates.is_empty(),
            "the ladder must always offer at least the x264 fallback"
        );
        assert!(
            candidates
                .iter()
                .any(|candidate| candidate.kind == EncoderKind::X264),
            "x264 is the fallback every platform must keep: {:?}",
            candidates
                .iter()
                .map(EncoderCandidate::name)
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn exact_trim_produces_valid_first_frame_and_expected_duration() {
        let ffmpeg = get_ffmpeg_path().expect("ffmpeg is required for media integration tests");
        let base =
            std::env::temp_dir().join(format!("dbp_trim_test_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        let output = base.join("trim.mp4");
        let candidate = EncoderCandidate {
            kind: EncoderKind::X264,
            args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
                .into_iter()
                .map(str::to_string)
                .collect(),
        };

        run_trim_attempt(
            &ffmpeg,
            &media_fixture("cfr-25.mkv"),
            &output,
            0.04,
            0.20,
            &candidate,
        )
        .expect("exact trim should validate its media output");

        let probe = crate::inference::video::probe(&ffmpeg, &output).unwrap();
        assert!(probe.width > 0 && probe.height > 0);
        assert!((probe.duration_s - 0.20).abs() <= 0.05, "{probe:?}");
        assert!(std::fs::metadata(&output).unwrap().len() > 0);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn attempt_publication_replaces_destination_only_after_success() {
        let base = std::env::temp_dir().join(format!(
            "dbp_publish_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let destination = base.join("output.mp4");
        std::fs::write(&destination, b"old").unwrap();
        let candidate = EncoderCandidate {
            kind: EncoderKind::X264,
            args: vec![],
        };
        let attempt = attempt_output_path(&destination, &candidate);
        std::fs::write(&attempt, b"new validated bytes").unwrap();

        assert_eq!(std::fs::read(&destination).unwrap(), b"old");
        publish_output(&attempt, &destination).unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"new validated bytes");
        assert!(!attempt.exists());
        let _ = std::fs::remove_dir_all(base);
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

    // ── The media server, end to end over a real socket ────────────────
    //
    // `start_media_server` takes an already-bound listener, so these drive the
    // real accept loop and handler on a port nobody can race us for.

    use std::io::{Read as _, Write as _};
    use std::net::TcpStream;

    struct TestMediaServer {
        port: u16,
        token: String,
        _dir: tempfile::TempDir,
        video: PathBuf,
    }

    fn spawn_media_server() -> TestMediaServer {
        let dir = tempfile::tempdir().expect("tempdir");
        let video = dir.path().join("clip.mp4");
        std::fs::write(&video, b"0123456789").expect("write clip");

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let token = "media-t0ken".to_string();
        start_media_server(listener, token.clone());

        TestMediaServer {
            port,
            token,
            _dir: dir,
            video: video.canonicalize().expect("canonicalize clip"),
        }
    }

    /// Send a request, optionally split into two writes, and read the answer.
    fn media_request(port: u16, raw_path: &str, extra: &str, split: bool) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let request = format!("GET {raw_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extra}\r\n");
        if split {
            let (first, second) = request.split_at(request.len() / 2);
            stream.write_all(first.as_bytes()).expect("write head");
            std::thread::sleep(std::time::Duration::from_millis(20));
            stream.write_all(second.as_bytes()).expect("write tail");
        } else {
            stream.write_all(request.as_bytes()).expect("write");
        }
        stream.flush().ok();
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
        String::from_utf8_lossy(&response).into_owned()
    }

    fn media_status(response: &str) -> &str {
        response.lines().next().unwrap_or("").trim_end()
    }

    #[test]
    fn media_server_serves_an_authorised_file() {
        let server = spawn_media_server();
        let path = encode_hex(&server.video.to_string_lossy());
        let response = media_request(
            server.port,
            &format!("/video?path={path}&token={}", server.token),
            "",
            false,
        );

        assert_eq!(media_status(&response), "HTTP/1.1 200 OK");
        assert!(response.contains("Content-Type: video/mp4"));
        assert!(response.ends_with("0123456789"), "body: {response:?}");
    }

    #[test]
    fn media_server_answers_a_range_request() {
        let server = spawn_media_server();
        let path = encode_hex(&server.video.to_string_lossy());
        let response = media_request(
            server.port,
            &format!("/video?path={path}&token={}", server.token),
            "Range: bytes=2-4\r\n",
            false,
        );

        assert_eq!(media_status(&response), "HTTP/1.1 206 Partial Content");
        assert!(response.contains("Content-Range: bytes 2-4/10"));
        assert!(response.ends_with("234"), "body: {response:?}");
    }

    #[test]
    fn media_server_reassembles_a_request_split_across_reads() {
        // The regression: both local servers used to read once and parse
        // whatever had arrived, which TCP never promised was the whole head.
        let server = spawn_media_server();
        let path = encode_hex(&server.video.to_string_lossy());
        let response = media_request(
            server.port,
            &format!("/video?path={path}&token={}", server.token),
            "",
            true,
        );

        assert_eq!(media_status(&response), "HTTP/1.1 200 OK");
        assert!(response.ends_with("0123456789"));
    }

    #[test]
    fn media_server_rejects_a_wrong_or_missing_token() {
        let server = spawn_media_server();
        let path = encode_hex(&server.video.to_string_lossy());

        assert_eq!(
            media_status(&media_request(
                server.port,
                &format!("/video?path={path}&token=wrong"),
                "",
                false
            )),
            "HTTP/1.1 401 Unauthorized"
        );
        assert_eq!(
            media_status(&media_request(
                server.port,
                &format!("/video?path={path}"),
                "",
                false
            )),
            "HTTP/1.1 401 Unauthorized"
        );
    }

    #[test]
    fn media_server_rejects_a_traversing_path() {
        let server = spawn_media_server();
        let escape = format!("{}/../../etc/passwd", server.video.display());
        let response = media_request(
            server.port,
            &format!("/video?path={}&token={}", encode_hex(&escape), server.token),
            "",
            false,
        );

        assert_eq!(media_status(&response), "HTTP/1.1 403 Forbidden");
        assert!(!response.contains("root:"));
    }

    #[test]
    fn media_server_answers_a_preflight() {
        let server = spawn_media_server();
        let mut stream = TcpStream::connect(("127.0.0.1", server.port)).expect("connect");
        stream
            .write_all(b"OPTIONS /video HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .expect("write");
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
        let response = String::from_utf8_lossy(&response);

        assert_eq!(media_status(&response), "HTTP/1.1 204 No Content");
        assert!(response.contains("Access-Control-Allow-Methods: GET, OPTIONS"));
    }

    #[test]
    fn media_content_types_cover_every_container_the_app_opens() {
        // Range parsing and the lookup itself are tested in `crate::http`;
        // what is specific here is the table.
        let content_type = |name: &str| {
            http::content_type_for(
                Path::new(name),
                MEDIA_CONTENT_TYPES,
                "application/octet-stream",
            )
        };

        assert_eq!(content_type("video.mp4"), "video/mp4");
        assert_eq!(content_type("video.MP4"), "video/mp4");
        assert_eq!(content_type("video.m4v"), "video/mp4");
        assert_eq!(content_type("video.mov"), "video/quicktime");
        assert_eq!(content_type("video.MOV"), "video/quicktime");
        assert_eq!(content_type("video.mkv"), "video/x-matroska");
        assert_eq!(content_type("video.webm"), "video/webm");
        assert_eq!(content_type("video.ogv"), "video/ogg");
        assert_eq!(content_type("video.avi"), "video/x-msvideo");
        assert_eq!(content_type("video.unknown"), "application/octet-stream");
    }
}
