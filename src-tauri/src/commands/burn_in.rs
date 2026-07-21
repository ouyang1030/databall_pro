//! Burn-in VFX export (E5).
//!
//! Composites a transparent PNG sequence (rendered in the frontend at the
//! video's native resolution) onto the source video and writes a new file.
//! Front-end is responsible for generating the PNG sequence into
//! `overlay_dir` with filenames `frame_00000.png`, `frame_00001.png`, …
//!
//! Two pipelines share the overlay pass:
//!
//! - **No holds (legacy)**: one FFmpeg run overlays the PNGs onto the source
//!   and stream-copies audio. Byte-identical behaviour to before holds
//!   existed.
//! - **Freeze-frame holds** (telestration-scenario-ux P0): the video track
//!   is rebuilt on the presentation timeline first — source slices play
//!   normally, each hold contributes a frozen-frame segment of its duration
//!   with silent audio — via per-segment encodes + the concat demuxer, then
//!   the overlay pass runs on the concatenated base. Audio is re-encoded
//!   (stream copy is impossible across the silence inserts).

use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use serde::Serialize;
use specta::specta;
use specta::Type;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{Emitter, Manager};

#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BurnInQualityPreset {
    Fast,
    Balanced,
    HighQuality,
}

impl BurnInQualityPreset {
    fn ffmpeg_args(self) -> (&'static str, &'static str) {
        match self {
            Self::Fast => ("veryfast", "23"),
            Self::Balanced => ("medium", "20"),
            Self::HighQuality => ("slow", "18"),
        }
    }
}

/// One freeze-frame hold on the presentation timeline. Times are source ms
/// (frontend snaps `source_ms` to a frame PTS via the frame index).
#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInHold {
    pub source_ms: f64,
    pub hold_duration_ms: f64,
}

#[derive(Debug, Clone, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInExportRequest {
    input_path: String,
    output_path: String,
    overlay_dir: String,
    fps: f64,
    /// SOURCE duration. With holds, the presentation duration is derived
    /// (`duration_sec` + Σ hold durations) — the frontend sizes the overlay
    /// PNG sequence with the same math so `overlay=shortest=1` stays aligned.
    duration_sec: f64,
    quality: BurnInQualityPreset,
    export_id: String,
    /// Freeze-frame holds; empty/omitted = legacy pipeline.
    #[serde(default)]
    holds: Vec<BurnInHold>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BurnInProgressPayload {
    export_id: String,
    phase: &'static str,
    progress: f64,
}

fn emit_burn_in_progress(
    app: &tauri::AppHandle,
    export_id: &str,
    phase: &'static str,
    progress: f64,
) {
    let payload = BurnInProgressPayload {
        export_id: export_id.to_string(),
        phase,
        progress: progress.clamp(0.0, 100.0),
    };
    if let Err(e) = app.emit("burn-in-export-progress", payload) {
        log::warn!("Failed to emit burn-in progress event: {e}");
    }
}

fn app_burn_in_root(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(format!("Failed to resolve app data directory: {e}")))?;
    Ok(app_data.join("burn-in"))
}

// ─── Presentation-timeline segment plan (pure, unit-tested) ────────────────

/// One entry of the rebuilt video track.
#[derive(Debug, Clone, PartialEq)]
pub enum PlanSegment {
    /// Source slice `[start_sec, end_sec)` played as-is.
    Source { start_sec: f64, end_sec: f64 },
    /// The frame at `at_sec` frozen for `duration_sec`.
    Freeze { at_sec: f64, duration_sec: f64 },
}

/// Build the alternating source/freeze plan for a clip. Invalid holds
/// (non-finite, negative time, non-positive duration, beyond the clip) are
/// dropped; holds are processed in source order regardless of input order.
pub fn build_segment_plan(duration_sec: f64, holds: &[BurnInHold]) -> Vec<PlanSegment> {
    let mut valid: Vec<(f64, f64)> = holds
        .iter()
        .filter(|h| {
            h.source_ms.is_finite()
                && h.source_ms >= 0.0
                && h.source_ms / 1000.0 <= duration_sec
                && h.hold_duration_ms.is_finite()
                && h.hold_duration_ms > 0.0
        })
        .map(|h| (h.source_ms / 1000.0, h.hold_duration_ms / 1000.0))
        .collect();
    valid.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut plan = Vec::new();
    let mut cursor = 0.0_f64;
    for (at_sec, hold_sec) in valid {
        if at_sec > cursor {
            plan.push(PlanSegment::Source {
                start_sec: cursor,
                end_sec: at_sec,
            });
            cursor = at_sec;
        }
        plan.push(PlanSegment::Freeze {
            at_sec,
            duration_sec: hold_sec,
        });
    }
    if cursor < duration_sec {
        plan.push(PlanSegment::Source {
            start_sec: cursor,
            end_sec: duration_sec,
        });
    }
    plan
}

/// Presentation duration implied by a plan (source + frozen time).
pub fn plan_duration_sec(plan: &[PlanSegment]) -> f64 {
    plan.iter()
        .map(|s| match s {
            PlanSegment::Source { start_sec, end_sec } => end_sec - start_sec,
            PlanSegment::Freeze { duration_sec, .. } => *duration_sec,
        })
        .sum()
}

// ─── FFmpeg process helpers ────────────────────────────────────────────────

/// Run FFmpeg to completion, buffering stderr; on failure surface its last
/// line (the human-readable cause) in the error.
fn run_ffmpeg_quiet(ffmpeg: &Path, args: &[String]) -> AppResult<()> {
    let output = Command::new(ffmpeg)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| AppError::Internal(format!("Failed to execute ffmpeg: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let last = stderr.lines().last().unwrap_or("Unknown error");
        log::error!("ffmpeg step failed: {stderr}");
        return Err(AppError::Internal(format!("ffmpeg failed: {last}")));
    }
    Ok(())
}

/// Run FFmpeg with `-progress pipe:1` args already included, forwarding
/// `out_time` progress (as a fraction of `total_duration_sec`) through
/// `on_progress`. Buffers stderr for error reporting.
fn run_ffmpeg_with_progress(
    ffmpeg: &Path,
    args: &[String],
    total_duration_sec: f64,
    mut on_progress: impl FnMut(f64),
) -> AppResult<()> {
    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            log::error!("Failed to spawn ffmpeg for burn-in: {e}");
            AppError::Internal(format!("Failed to execute ffmpeg: {e}"))
        })?;

    let stderr_buf = Arc::new(Mutex::new(Vec::new()));
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        let stderr_buf = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf);
            if let Ok(mut locked) = stderr_buf.lock() {
                *locked = buf;
            }
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let raw_time = line
                .strip_prefix("out_time_ms=")
                .or_else(|| line.strip_prefix("out_time_us="));
            if let Some(raw) = raw_time {
                if let Ok(out_time_us) = raw.parse::<f64>() {
                    if total_duration_sec > 0.0 {
                        on_progress(out_time_us / (total_duration_sec * 1_000_000.0));
                    }
                }
            }
        }
    }

    let status = child.wait().map_err(|e| {
        log::error!("Failed to wait for ffmpeg burn-in: {e}");
        AppError::Internal(format!("Failed to wait for ffmpeg: {e}"))
    })?;
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }

    if !status.success() {
        let stderr = stderr_buf
            .lock()
            .ok()
            .map(|buf| String::from_utf8_lossy(&buf).to_string())
            .unwrap_or_default();
        let last = stderr.lines().last().unwrap_or("Unknown error");
        log::error!("ffmpeg burn-in failed: {stderr}");
        return Err(AppError::Internal(format!("ffmpeg failed: {last}")));
    }
    Ok(())
}

/// Parse `HH:MM:SS.xx` out of an FFmpeg `Duration: …` stderr line.
fn parse_ffmpeg_duration(line: &str) -> Option<f64> {
    let idx = line.find("Duration: ")?;
    let ts = line[idx + 10..].split(',').next()?.trim();
    let parts: Vec<&str> = ts.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let s: f64 = parts[2].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Container duration of a media file, via `ffmpeg -i` stderr. Used as a
/// post-export sanity check for the presentation timeline; `None` on any
/// parse trouble (the check is best-effort, never fails an export).
fn probe_duration_sec(ffmpeg: &Path, path: &str) -> Option<f64> {
    let out = Command::new(ffmpeg)
        .args(["-hide_banner", "-i", path])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    stderr.lines().find_map(parse_ffmpeg_duration)
}

/// Does the input have at least one audio stream? Parses `ffmpeg -i` stream
/// info from stderr — cheap and avoids an ffprobe dependency.
fn input_has_audio(ffmpeg: &Path, input: &str) -> bool {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-i", input])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output();
    match output {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            stderr
                .lines()
                .any(|l| l.contains("Stream #") && l.contains("Audio:"))
        }
        Err(_) => false,
    }
}

/// The overlay filter pass shared by both pipelines. `audio_codec` is
/// `copy` (legacy: source audio untouched) or `aac` (holds: the concat base
/// already carries re-encoded audio; copy is still fine there, so both
/// callers pass "copy").
#[allow(clippy::too_many_arguments)]
fn run_overlay_pass(
    app: &tauri::AppHandle,
    export_id: &str,
    ffmpeg: &Path,
    video_input: &str,
    overlay_pattern: &str,
    output: &str,
    fps: f64,
    duration_sec: f64,
    quality: BurnInQualityPreset,
    progress_base: f64,
    progress_span: f64,
) -> AppResult<()> {
    let (preset, crf) = quality.ffmpeg_args();
    // -framerate before -i is the input framerate of the PNG sequence.
    // overlay=shortest=1 stops the encode when either input ends.
    // -pix_fmt yuv420p ensures broad downstream player compatibility.
    let args: Vec<String> = [
        "-y",
        "-nostats",
        "-i",
        video_input,
        "-framerate",
        &format!("{fps:.3}"),
        "-start_number",
        "0",
        "-i",
        overlay_pattern,
        "-filter_complex",
        "[0:v][1:v]overlay=shortest=1:format=auto",
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        crf,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-map_metadata",
        "0",
        "-progress",
        "pipe:1",
        output,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    run_ffmpeg_with_progress(ffmpeg, &args, duration_sec, |fraction| {
        emit_burn_in_progress(
            app,
            export_id,
            "ffmpeg",
            progress_base + fraction * progress_span,
        );
    })
}

/// Encode uniform, concat-safe segments for the presentation timeline and
/// return the concatenated base video's path inside `work_dir`.
#[allow(clippy::too_many_arguments)]
fn build_presentation_base(
    app: &tauri::AppHandle,
    export_id: &str,
    ffmpeg: &Path,
    input: &str,
    work_dir: &Path,
    plan: &[PlanSegment],
    fps: f64,
    quality: BurnInQualityPreset,
    progress_span: f64,
) -> AppResult<PathBuf> {
    // Intermediates use the requested preset but a slightly lower CRF so the
    // final overlay re-encode doesn't compound visible loss.
    let (preset, _) = quality.ffmpeg_args();
    let has_audio = input_has_audio(ffmpeg, input);

    let mut list_lines = Vec::new();
    for (i, segment) in plan.iter().enumerate() {
        let seg_path = work_dir.join(format!("seg_{i:04}.mp4"));
        let seg_str = seg_path.to_string_lossy().to_string();
        let mut args: Vec<String> = vec!["-y".into(), "-nostats".into()];
        match segment {
            PlanSegment::Source { start_sec, end_sec } => {
                args.extend([
                    "-ss".into(),
                    format!("{start_sec:.3}"),
                    "-to".into(),
                    format!("{end_sec:.3}"),
                    "-i".into(),
                    input.into(),
                ]);
                if has_audio {
                    // Uniform layout so the concat demuxer can stream-copy:
                    // aac / 48 kHz / stereo on every segment.
                    args.extend([
                        "-c:a".into(),
                        "aac".into(),
                        "-ar".into(),
                        "48000".into(),
                        "-ac".into(),
                        "2".into(),
                    ]);
                } else {
                    args.push("-an".into());
                }
            }
            PlanSegment::Freeze {
                at_sec,
                duration_sec,
            } => {
                // Extract the exact frame (input seeking decodes to the
                // requested timestamp — frame-accurate), then loop it.
                let png_path = work_dir.join(format!("freeze_{i:04}.png"));
                let png_str = png_path.to_string_lossy().to_string();
                run_ffmpeg_quiet(
                    ffmpeg,
                    &[
                        "-y".into(),
                        "-nostats".into(),
                        "-ss".into(),
                        format!("{at_sec:.3}"),
                        "-i".into(),
                        input.into(),
                        "-frames:v".into(),
                        "1".into(),
                        png_str.clone(),
                    ],
                )?;
                args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    format!("{fps:.3}"),
                    "-t".into(),
                    format!("{duration_sec:.3}"),
                    "-i".into(),
                    png_str,
                ]);
                if has_audio {
                    // Silent bed matching the source segments' layout.
                    args.extend([
                        "-f".into(),
                        "lavfi".into(),
                        "-t".into(),
                        format!("{duration_sec:.3}"),
                        "-i".into(),
                        "anullsrc=r=48000:cl=stereo".into(),
                        "-c:a".into(),
                        "aac".into(),
                        "-shortest".into(),
                    ]);
                } else {
                    args.push("-an".into());
                }
            }
        }
        // Uniform video encode on every segment — same codec parameters and
        // constant frame rate are what make `concat -c copy` legal.
        args.extend([
            "-r".into(),
            format!("{fps:.3}"),
            "-fps_mode".into(),
            "cfr".into(),
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            preset.into(),
            "-crf".into(),
            "17".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            seg_str.clone(),
        ]);
        run_ffmpeg_quiet(ffmpeg, &args)?;
        // concat list entries need quote-escaped paths.
        list_lines.push(format!("file '{}'", seg_str.replace('\'', "'\\''")));
        emit_burn_in_progress(
            app,
            export_id,
            "ffmpeg",
            ((i + 1) as f64 / plan.len() as f64) * progress_span,
        );
    }

    let list_path = work_dir.join("concat.txt");
    std::fs::write(&list_path, list_lines.join("\n")).map_err(AppError::from)?;

    let base_path = work_dir.join("base.mp4");
    run_ffmpeg_quiet(
        ffmpeg,
        &[
            "-y".into(),
            "-nostats".into(),
            "-f".into(),
            "concat".into(),
            "-safe".into(),
            "0".into(),
            "-i".into(),
            list_path.to_string_lossy().to_string(),
            "-c".into(),
            "copy".into(),
            base_path.to_string_lossy().to_string(),
        ],
    )?;
    Ok(base_path)
}

/// Run the FFmpeg overlay pipeline. Returns the canonicalized output path
/// on success. Blocking — call from an `async` Tauri command which runs on
/// the Tauri runtime thread, so the UI thread isn't pinned during encode.
#[tauri::command]
#[specta]
pub async fn export_burn_in_video(
    app: tauri::AppHandle,
    request: BurnInExportRequest,
) -> AppResult<String> {
    let BurnInExportRequest {
        input_path,
        output_path,
        overlay_dir,
        fps,
        duration_sec,
        quality,
        export_id,
        holds,
    } = request;

    if !fps.is_finite() || fps <= 0.0 {
        return Err(AppError::Validation(format!(
            "Invalid fps for burn-in export: {fps}"
        )));
    }
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return Err(AppError::Validation(format!(
            "Invalid duration for burn-in export: {duration_sec}"
        )));
    }
    if export_id.trim().is_empty() {
        return Err(AppError::Validation(
            "Burn-in export id cannot be empty".into(),
        ));
    }

    let input_canonical = validate_path(&input_path)?;
    let input_path_str = input_canonical.to_string_lossy().to_string();
    if !input_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Input video not found: {input_path_str}"
        )));
    }

    let overlay_canonical = validate_path(&overlay_dir)?;
    if !overlay_canonical.is_dir() {
        return Err(AppError::NotFound(format!(
            "Overlay directory not found: {}",
            overlay_canonical.display()
        )));
    }
    // FFmpeg image2 demuxer needs a printf-style path; PNG filenames are
    // always five-digit zero-padded.
    let overlay_pattern = overlay_canonical.join("frame_%05d.png");
    let overlay_pattern_str = overlay_pattern.to_string_lossy().to_string();

    let output_canonical = validate_parent_path(&output_path)?;
    let output_path_str = output_canonical.to_string_lossy().to_string();

    let ffmpeg = get_ffmpeg_path()?;
    emit_burn_in_progress(&app, &export_id, "ffmpeg", 0.0);

    let plan = build_segment_plan(duration_sec, &holds);
    let has_freezes = plan.iter().any(|s| matches!(s, PlanSegment::Freeze { .. }));

    if !has_freezes {
        // Legacy pipeline: overlay straight onto the source, audio copied.
        run_overlay_pass(
            &app,
            &export_id,
            &ffmpeg,
            &input_path_str,
            &overlay_pattern_str,
            &output_path_str,
            fps,
            duration_sec,
            quality,
            0.0,
            100.0,
        )?;
    } else {
        // Presentation timeline: rebuild the video track (segments ≈ 60% of
        // this command's progress), then overlay onto the base (40%).
        let work_dir = app_burn_in_root(&app)?.join(format!("segments-{export_id}"));
        std::fs::create_dir_all(&work_dir).map_err(AppError::from)?;
        let presentation_sec = plan_duration_sec(&plan);

        let result = (|| -> AppResult<()> {
            let base = build_presentation_base(
                &app,
                &export_id,
                &ffmpeg,
                &input_path_str,
                &work_dir,
                &plan,
                fps,
                quality,
                60.0,
            )?;
            run_overlay_pass(
                &app,
                &export_id,
                &ffmpeg,
                &base.to_string_lossy(),
                &overlay_pattern_str,
                &output_path_str,
                fps,
                presentation_sec,
                quality,
                60.0,
                40.0,
            )
        })();

        // Segments are large intermediates — always clean, success or not.
        if let Err(e) = std::fs::remove_dir_all(&work_dir) {
            log::warn!("Failed to clean burn-in segment dir: {e}");
        }
        if let Err(e) = result {
            // Don't leave a partial output behind on failure.
            let _ = std::fs::remove_file(&output_path_str);
            return Err(e);
        }

        // Sanity check: the exported length must match the presentation
        // duration within ~1 frame. Best-effort — log, don't fail.
        if let Some(actual) = probe_duration_sec(&ffmpeg, &output_path_str) {
            let tolerance = 1.5 / fps;
            if (actual - presentation_sec).abs() > tolerance {
                log::warn!(
                    "Burn-in presentation duration mismatch: expected {presentation_sec:.3}s, got {actual:.3}s"
                );
            }
        }
    }

    emit_burn_in_progress(&app, &export_id, "ffmpeg", 100.0);
    log::info!("Burn-in export complete: {input_path_str} + {overlay_dir} -> {output_path_str}");
    Ok(output_path_str)
}

/// Remove a burn-in PNG sequence directory created under app data.
#[tauri::command]
#[specta]
pub async fn cleanup_burn_in_overlay_dir(
    app: tauri::AppHandle,
    overlay_dir: String,
) -> AppResult<()> {
    let overlay_canonical = validate_path(&overlay_dir)?;
    let root = app_burn_in_root(&app)?;
    std::fs::create_dir_all(&root).map_err(AppError::from)?;
    let root_canonical = root.canonicalize().map_err(|e| {
        AppError::Validation(format!(
            "Burn-in root does not exist or cannot be resolved: {e}"
        ))
    })?;

    if !overlay_canonical.starts_with(&root_canonical) {
        return Err(AppError::Validation(format!(
            "Refusing to remove non burn-in directory: {}",
            overlay_canonical.display()
        )));
    }

    if overlay_canonical.is_dir() {
        std::fs::remove_dir_all(&overlay_canonical).map_err(AppError::from)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hold(source_ms: f64, hold_duration_ms: f64) -> BurnInHold {
        BurnInHold {
            source_ms,
            hold_duration_ms,
        }
    }

    #[test]
    fn plan_without_holds_is_one_source_segment() {
        let plan = build_segment_plan(60.0, &[]);
        assert_eq!(
            plan,
            vec![PlanSegment::Source {
                start_sec: 0.0,
                end_sec: 60.0
            }]
        );
    }

    #[test]
    fn plan_alternates_source_and_freeze() {
        let plan = build_segment_plan(60.0, &[hold(10_000.0, 4_000.0), hold(30_000.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 10.0
                },
                PlanSegment::Freeze {
                    at_sec: 10.0,
                    duration_sec: 4.0
                },
                PlanSegment::Source {
                    start_sec: 10.0,
                    end_sec: 30.0
                },
                PlanSegment::Freeze {
                    at_sec: 30.0,
                    duration_sec: 2.0
                },
                PlanSegment::Source {
                    start_sec: 30.0,
                    end_sec: 60.0
                },
            ]
        );
    }

    #[test]
    fn plan_handles_hold_at_zero_and_unsorted_input() {
        let plan = build_segment_plan(20.0, &[hold(5_000.0, 1_000.0), hold(0.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Freeze {
                    at_sec: 0.0,
                    duration_sec: 2.0
                },
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 5.0
                },
                PlanSegment::Freeze {
                    at_sec: 5.0,
                    duration_sec: 1.0
                },
                PlanSegment::Source {
                    start_sec: 5.0,
                    end_sec: 20.0
                },
            ]
        );
    }

    #[test]
    fn plan_drops_invalid_holds() {
        let plan = build_segment_plan(
            10.0,
            &[
                hold(f64::NAN, 1_000.0),
                hold(-5.0, 1_000.0),
                hold(3_000.0, 0.0),
                hold(3_000.0, -1.0),
                hold(50_000.0, 1_000.0), // beyond the clip
            ],
        );
        assert_eq!(
            plan,
            vec![PlanSegment::Source {
                start_sec: 0.0,
                end_sec: 10.0
            }]
        );
    }

    #[test]
    fn plan_allows_hold_at_clip_end() {
        let plan = build_segment_plan(10.0, &[hold(10_000.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 10.0
                },
                PlanSegment::Freeze {
                    at_sec: 10.0,
                    duration_sec: 2.0
                },
            ]
        );
    }

    #[test]
    fn plan_duration_matches_presentation_duration() {
        let plan = build_segment_plan(60.0, &[hold(10_000.0, 4_000.0), hold(30_000.0, 2_000.0)]);
        assert!((plan_duration_sec(&plan) - 66.0).abs() < 1e-9);
    }

    #[test]
    fn parses_ffmpeg_duration_lines() {
        let line = "  Duration: 00:01:06.04, start: 0.000000, bitrate: 4523 kb/s";
        let parsed = parse_ffmpeg_duration(line).unwrap();
        assert!((parsed - 66.04).abs() < 1e-9);
        assert_eq!(parse_ffmpeg_duration("no duration here"), None);
        assert_eq!(parse_ffmpeg_duration("Duration: N/A, start"), None);
    }
}
