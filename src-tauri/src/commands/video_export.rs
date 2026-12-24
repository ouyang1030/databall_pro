//! One video of chosen ranges of the project's video: each range is cut from
//! the source and the cuts are joined in the order given.
//!
//! Which annotations the ranges come from is the dialog's business. Nothing in
//! the project changes: the cuts live in a folder of their own that is gone
//! when the export ends, not in the project's `clips/`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use tauri::{Emitter, Manager};

use super::ffmpeg_encoder::{offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob};
use super::ffmpeg_runtime::get_ffmpeg_path;
use super::video::{clip_duration_within_source, run_trim_attempt};
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};

/// Seconds of the source video.
#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoRange {
    pub start_s: f64,
    pub end_s: f64,
}

/// The payload of `video-export-progress`: `done` of `total` ranges are cut,
/// and with all of them the cuts are being joined.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoExportProgress<'a> {
    job_id: &'a str,
    done: usize,
    total: usize,
}

/// The export that was asked to stop.
#[derive(Default)]
pub struct VideoExportStop(Mutex<Option<String>>);

impl VideoExportStop {
    fn stops(&self, job_id: &str) -> bool {
        self.0
            .lock()
            .is_ok_and(|stopped| stopped.as_deref() == Some(job_id))
    }
}

/// Stop the export once the range it is cutting is done.
#[tauri::command]
#[specta]
pub fn stop_video_export(stop: tauri::State<'_, VideoExportStop>, job_id: String) -> AppResult<()> {
    *stop
        .0
        .lock()
        .map_err(|_| AppError::Internal("Video export state lock poisoned".into()))? = Some(job_id);
    Ok(())
}

/// Write `ranges` of the video, in their order, as one MP4.
///
/// Returns the positions of the ranges that could not be cut. With any, no
/// file is written: a video that silently lacks a moment is worse than none.
#[tauri::command]
#[specta]
pub async fn export_video_ranges(
    app: tauri::AppHandle,
    job_id: String,
    video_path: String,
    output_path: String,
    ranges: Vec<VideoRange>,
) -> AppResult<Vec<u32>> {
    super::blocking::run(app, move |app| {
        let stop = app.state::<VideoExportStop>();
        export_ranges(
            &get_ffmpeg_path()?,
            &validate_path(&video_path)?,
            &validate_parent_path(&output_path)?,
            &ranges,
            &offline_encoder_candidates(OfflineEncodeJob::Trim)?,
            || stop.stops(&job_id),
            |done| {
                let progress = VideoExportProgress {
                    job_id: &job_id,
                    done,
                    total: ranges.len(),
                };
                if let Err(error) = app.emit("video-export-progress", progress) {
                    log::warn!("Failed to report the video export's progress: {error}");
                }
            },
        )
    })
    .await
}

/// The name every folder of cuts starts with, so leftovers can be found.
pub const WORK_DIR_PREFIX: &str = "databallpro-video-export-";

/// A folder of this export's own, removed however the export ends.
struct WorkDir(PathBuf);

impl WorkDir {
    fn new() -> AppResult<Self> {
        crate::utils::scratch::create(WORK_DIR_PREFIX).map(Self)
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0) {
            log::warn!("Failed to remove {}: {error}", self.0.display());
        }
    }
}

fn export_ranges(
    ffmpeg: &Path,
    video: &Path,
    output: &Path,
    ranges: &[VideoRange],
    encoders: &[EncoderCandidate],
    stopped: impl Fn() -> bool,
    progress: impl FnMut(usize),
) -> AppResult<Vec<u32>> {
    let is_valid = |range: &VideoRange| range.start_s >= 0.0 && range.end_s > range.start_s;
    if ranges.is_empty() || !ranges.iter().all(is_valid) {
        return Err(AppError::Validation(
            "A video export needs ranges that end after they start".into(),
        ));
    }
    if output.canonicalize().is_ok_and(|output| output == video) {
        return Err(AppError::Validation(
            "The export cannot replace the project's video".into(),
        ));
    }

    let source = crate::inference::video::probe(ffmpeg, video)
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let source_s = Some(source.duration_s).filter(|seconds| *seconds > 0.0);
    let dir = WorkDir::new()?;
    let part = |index: usize| dir.0.join(format!("{index}.mp4"));
    let cut = |index: usize, encoder: usize| {
        let VideoRange { start_s, end_s } = ranges[index];
        clip_duration_within_source(start_s, end_s - start_s, source_s)
            .map_err(|error| error.to_string())
            .and_then(|duration| {
                run_trim_attempt(
                    ffmpeg,
                    video,
                    &part(index),
                    start_s,
                    duration,
                    source.hdr_to_bt709.as_deref(),
                    &encoders[encoder],
                )
            })
            .inspect_err(|error| {
                log::warn!(
                    "Cutting {start_s:.3}s to {end_s:.3}s with {} failed: {error}",
                    encoders[encoder].name()
                );
            })
            .is_ok()
    };
    let failed = cut_all(ranges.len(), encoders.len(), cut, &stopped, progress)?;
    if failed.is_empty() {
        let parts: Vec<PathBuf> = (0..ranges.len()).map(part).collect();
        join(ffmpeg, &parts, &dir.0.join("parts.txt"), output)?;
        log::info!("Exported {} ranges to {}", parts.len(), output.display());
    }
    Ok(failed)
}

/// Cut every range with one encoder, as joining them without encoding again
/// needs. When a range only cuts with a later one, those before it are cut
/// again. A range no encoder cuts is returned, after trying the rest: the user
/// hears of all of them at once.
fn cut_all(
    count: usize,
    encoders: usize,
    cut: impl Fn(usize, usize) -> bool,
    stopped: impl Fn() -> bool,
    mut progress: impl FnMut(usize),
) -> AppResult<Vec<u32>> {
    let mut failed = Vec::new();
    let mut encoder = 0;
    let mut index = 0;
    while index < count {
        if stopped() {
            return Err(AppError::Cancelled("Video export was stopped".into()));
        }
        progress(index);
        match (encoder..encoders).find(|candidate| cut(index, *candidate)) {
            // With a range missing there will be no file to join them for.
            Some(works) if works != encoder && index > 0 && failed.is_empty() => {
                encoder = works;
                index = 0;
                continue;
            }
            Some(works) => encoder = works,
            None => failed.push(index as u32),
        }
        index += 1;
    }
    if stopped() {
        return Err(AppError::Cancelled("Video export was stopped".into()));
    }
    progress(count);
    Ok(failed)
}

/// Join `parts` into `output` without encoding them again. What was at
/// `output` stays until the new file is complete.
fn join(ffmpeg: &Path, parts: &[PathBuf], list: &Path, output: &Path) -> AppResult<()> {
    // The concat demuxer reads a backslash as an escape, so Windows paths
    // need forward slashes.
    let lines: String = parts
        .iter()
        .map(|part| {
            part.to_string_lossy()
                .replace('\\', "/")
                .replace('\'', "'\\''")
        })
        .map(|part| format!("file '{part}'\n"))
        .collect();
    std::fs::write(list, lines)
        .map_err(|error| AppError::Internal(format!("Failed to list the cuts: {error}")))?;

    let staged = crate::utils::fs::temporary_sibling(output);
    let result = crate::utils::process::tied_command(ffmpeg)
        .args(["-hide_banner", "-nostats", "-y"])
        .args(["-f", "concat", "-safe", "0", "-i"])
        .arg(list)
        .args(["-c", "copy", "-movflags", "+faststart"])
        .arg(&staged)
        .output();
    let failure = match result {
        Ok(run) if run.status.success() => {
            return crate::utils::fs::replace(&staged, output);
        }
        Ok(run) => String::from_utf8_lossy(&run.stderr)
            .lines()
            .last()
            .unwrap_or("unknown error")
            .to_string(),
        Err(error) => error.to_string(),
    };
    let _ = std::fs::remove_file(&staged);
    Err(AppError::Internal(format!(
        "Joining the cuts failed: {failure}"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ffmpeg_encoder::EncoderKind;
    use crate::inference::video::hdr_clip;
    use std::cell::{Cell, RefCell};
    use std::process::Command;

    const SIDE: usize = 64;
    const FPS: usize = 25;

    fn encoder(codec: &str) -> EncoderCandidate {
        EncoderCandidate {
            kind: EncoderKind::X264,
            args: ["-c:v", codec, "-preset", "ultrafast"]
                .map(str::to_string)
                .to_vec(),
        }
    }

    fn range(start_s: f64, end_s: f64) -> VideoRange {
        VideoRange { start_s, end_s }
    }

    /// Two seconds: the first black, the second white.
    fn video(ffmpeg: &Path, dir: &Path) -> PathBuf {
        video_at("25", ffmpeg, dir)
    }

    /// The same frames at another rate.
    fn video_at(rate: &str, ffmpeg: &Path, dir: &Path) -> PathBuf {
        let raw = dir.join("source.gray");
        let second = SIDE * SIDE * FPS;
        std::fs::write(&raw, [vec![16; second], vec![235; second]].concat()).unwrap();
        let path = dir.join("source.mp4");
        let run = Command::new(ffmpeg)
            .args(["-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x64"])
            .args(["-r", rate, "-i"])
            .arg(&raw)
            .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(&path)
            .output()
            .unwrap();
        assert!(run.status.success());
        path.canonicalize().unwrap()
    }

    /// Whether each frame is white.
    fn frames(ffmpeg: &Path, path: &Path) -> Vec<bool> {
        let run = Command::new(ffmpeg)
            .arg("-i")
            .arg(path)
            .args(["-f", "rawvideo", "-pix_fmt", "gray", "-"])
            .output()
            .unwrap();
        run.stdout
            .chunks(SIDE * SIDE)
            .map(|frame| frame[SIDE * SIDE / 2] > 128)
            .collect()
    }

    #[test]
    fn the_file_holds_the_ranges_in_their_order() {
        let ffmpeg = get_ffmpeg_path().expect("ffmpeg is required for media integration tests");
        let dir = tempfile::tempdir().unwrap();
        let source = video(&ffmpeg, dir.path());
        let output = dir.path().join("it's out.mp4");
        std::fs::write(&output, b"old").unwrap();
        let steps = RefCell::new(Vec::new());

        let failed = export_ranges(
            &ffmpeg,
            &source,
            &output,
            // White, black, and white past the end of the video.
            &[range(1.2, 1.6), range(0.2, 0.4), range(1.8, 9.0)],
            &[encoder("no-such-encoder"), encoder("libx264")],
            || false,
            |done| steps.borrow_mut().push(done),
        )
        .unwrap();

        assert!(failed.is_empty());
        assert_eq!(*steps.borrow(), [0, 1, 2, 3]);
        let frames = frames(&ffmpeg, &output);
        assert_eq!(frames.len(), 20);
        assert!(frames[..10].iter().all(|white| *white));
        assert!(frames[10..15].iter().all(|white| !white));
        assert!(frames[15..].iter().all(|white| *white));
    }

    #[test]
    fn a_range_holds_its_frames_at_any_rate() {
        let ffmpeg = get_ffmpeg_path().expect("ffmpeg is required for media integration tests");
        let dir = tempfile::tempdir().unwrap();
        let source = video_at("30000/1001", &ffmpeg, dir.path());
        let output = dir.path().join("out.mp4");
        // The last black frame starts at 800.8 ms, and the next is white.
        let start = |frame: usize| (frame * 1001) as f64 / 30000.0;
        export_ranges(
            &ffmpeg,
            &source,
            &output,
            &[range(start(FPS - 1), start(FPS + 1))],
            &[encoder("libx264")],
            || false,
            |_| {},
        )
        .unwrap();
        assert_eq!(frames(&ffmpeg, &output), [false, true]);
    }

    #[test]
    fn what_is_exported_from_an_hdr_video_is_normal_video() {
        let Some(ffmpeg) = hdr_clip::ffmpeg() else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("match.mp4");
        hdr_clip::make(&ffmpeg, &source, "640x360");
        let output = dir.path().join("out.mp4");
        let failed = export_ranges(
            &ffmpeg,
            &source,
            &output,
            &[range(0.0, 0.08), range(0.12, 0.2)],
            &[encoder("libx264")],
            || false,
            |_| {},
        );
        assert!(failed.unwrap().is_empty());
        hdr_clip::assert_converted(&ffmpeg, &output);
    }

    #[test]
    fn a_range_that_fails_leaves_the_old_file() {
        let ffmpeg = get_ffmpeg_path().expect("ffmpeg is required for media integration tests");
        let dir = tempfile::tempdir().unwrap();
        let source = video(&ffmpeg, dir.path());
        let output = dir.path().join("out.mp4");
        std::fs::write(&output, b"old").unwrap();

        let export = |ranges: &[VideoRange], stopped: bool| {
            export_ranges(
                &ffmpeg,
                &source,
                &output,
                ranges,
                &[encoder("libx264")],
                || stopped,
                |_| {},
            )
        };
        assert_eq!(
            export(&[range(5.0, 6.0), range(0.2, 0.4), range(7.0, 8.0)], false).unwrap(),
            [0, 2]
        );
        assert!(matches!(
            export(&[range(0.2, 0.4)], true),
            Err(AppError::Cancelled(_))
        ));
        assert!(matches!(export(&[], false), Err(AppError::Validation(_))));
        assert!(matches!(
            export(&[range(1.0, 1.0)], false),
            Err(AppError::Validation(_))
        ));
        assert_eq!(std::fs::read(&output).unwrap(), b"old");
        let left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left.len(), 3, "{left:?}");
    }

    #[test]
    fn the_projects_video_is_never_replaced() {
        let ffmpeg = get_ffmpeg_path().expect("ffmpeg is required for media integration tests");
        let dir = tempfile::tempdir().unwrap();
        let source = video(&ffmpeg, dir.path());
        let before = std::fs::read(&source).unwrap();
        let result = export_ranges(
            &ffmpeg,
            &source,
            &source,
            &[range(0.0, 1.0)],
            &[encoder("libx264")],
            || false,
            |_| {},
        );
        assert!(matches!(result, Err(AppError::Validation(_))));
        assert_eq!(std::fs::read(&source).unwrap(), before);
    }

    #[test]
    fn the_folder_of_the_cuts_goes_with_the_export() {
        let dir = WorkDir::new().unwrap();
        let path = dir.0.clone();
        std::fs::write(path.join("0.mp4"), b"cut").unwrap();
        drop(dir);
        assert!(!path.exists());
    }

    /// The (range, encoder) pairs tried, for `works` saying which succeed.
    fn tried(
        count: usize,
        encoders: usize,
        works: impl Fn(usize, usize) -> bool,
    ) -> (Vec<(usize, usize)>, Vec<u32>) {
        let cuts = RefCell::new(Vec::new());
        let failed = cut_all(
            count,
            encoders,
            |range, encoder| {
                cuts.borrow_mut().push((range, encoder));
                works(range, encoder)
            },
            || false,
            |_| {},
        )
        .unwrap();
        (cuts.into_inner(), failed)
    }

    #[test]
    fn every_range_is_cut_with_the_same_encoder() {
        // The first encoder gives up at the third range.
        let (cuts, failed) = tried(3, 2, |range, encoder| encoder == 1 || range < 2);
        assert_eq!(
            cuts,
            [(0, 0), (1, 0), (2, 0), (2, 1), (0, 1), (1, 1), (2, 1)]
        );
        assert!(failed.is_empty());
        // One that never works is not tried again.
        let (cuts, _) = tried(3, 2, |_, encoder| encoder == 1);
        assert_eq!(cuts, [(0, 0), (0, 1), (1, 1), (2, 1)]);
    }

    #[test]
    fn all_ranges_that_fail_are_named() {
        let (cuts, failed) = tried(4, 2, |range, _| range % 2 == 1);
        assert_eq!(failed, [0, 2]);
        assert_eq!(cuts, [(0, 0), (0, 1), (1, 0), (2, 0), (2, 1), (3, 0)]);
    }

    #[test]
    fn stopping_ends_it_after_the_current_range() {
        let cuts = Cell::new(0);
        let result = cut_all(
            5,
            1,
            |_, _| {
                cuts.set(cuts.get() + 1);
                true
            },
            || cuts.get() == 2,
            |_| {},
        );
        assert!(matches!(result, Err(AppError::Cancelled(_))));
        assert_eq!(cuts.get(), 2);
    }

    #[test]
    fn only_the_export_asked_to_stop_stops() {
        let stop = VideoExportStop::default();
        assert!(!stop.stops("a"));
        *stop.0.lock().unwrap() = Some("a".into());
        assert!(stop.stops("a"));
        assert!(!stop.stops("b"));
    }
}
