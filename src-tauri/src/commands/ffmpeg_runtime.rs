//! FFmpeg executable discovery and encoder inspection.
//!
//! Databallpro intentionally talks to FFmpeg through its CLI rather than
//! linking libav*. That keeps FFmpeg ABI churn outside Rust, but makes the
//! selected executable identity and encoder inventory a runtime contract.

use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::{specta, Type};

use crate::error::{AppError, AppResult};

const BUNDLED_FFMPEG_RESOURCE: &str = if cfg!(target_os = "windows") {
    "resources/bin/ffmpeg.exe"
} else {
    "resources/bin/ffmpeg"
};
const QUERY_TIMEOUT: Duration = Duration::from_secs(5);
const QUERY_CAPTURE_LIMIT: usize = 2 * 1024 * 1024;

static FFMPEG_RUNTIME: OnceLock<Result<FfmpegRuntime, String>> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FfmpegRuntimeSource {
    Override,
    Bundled,
    System,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegRuntimeInfo {
    pub path: String,
    pub source: FfmpegRuntimeSource,
    pub version: String,
    pub configuration: Option<String>,
    pub host_architecture: String,
    pub available_h264_encoders: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FfmpegCapabilities {
    pub encoders: BTreeSet<String>,
}

#[derive(Debug, Clone)]
pub struct FfmpegRuntime {
    pub path: PathBuf,
    pub source: FfmpegRuntimeSource,
    pub version: String,
    pub configuration: Option<String>,
    pub capabilities: FfmpegCapabilities,
}

impl FfmpegRuntime {
    pub fn info(&self) -> FfmpegRuntimeInfo {
        const RELEVANT_H264_ENCODERS: [&str; 7] = [
            "h264_videotoolbox",
            "h264_nvenc",
            "h264_amf",
            "h264_qsv",
            "h264_mf",
            "h264_vaapi",
            "libx264",
        ];
        FfmpegRuntimeInfo {
            path: self.path.to_string_lossy().to_string(),
            source: self.source,
            version: self.version.clone(),
            configuration: self.configuration.clone(),
            host_architecture: std::env::consts::ARCH.to_string(),
            available_h264_encoders: RELEVANT_H264_ENCODERS
                .into_iter()
                .filter(|name| self.capabilities.encoders.contains(*name))
                .map(str::to_string)
                .collect(),
        }
    }
}

pub fn init_ffmpeg_runtime(app: &tauri::AppHandle) {
    use tauri::Manager;

    let bundled = app
        .path()
        .resolve(
            BUNDLED_FFMPEG_RESOURCE,
            tauri::path::BaseDirectory::Resource,
        )
        .ok()
        .filter(|path| path.exists())
        .or_else(bundled_ffmpeg_dev_fallback);
    match &bundled {
        Some(path) => log::info!("Using bundled FFmpeg candidate at: {}", path.display()),
        None => log::info!("No usable bundled FFmpeg; searching system installations"),
    }
    let inspected = FFMPEG_RUNTIME.get_or_init(|| {
        resolve_and_inspect_ffmpeg(bundled.as_deref()).map_err(|error| error.to_string())
    });
    match inspected {
        Ok(runtime) => {
            let info = runtime.info();
            log::info!(
                "FFmpeg runtime: version={} source={:?} path={} arch={} h264_encoders={:?}",
                info.version,
                info.source,
                info.path,
                info.host_architecture,
                info.available_h264_encoders,
            );
        }
        Err(error) => log::warn!("FFmpeg runtime inspection failed: {error}"),
    }
}

pub fn get_ffmpeg_path() -> AppResult<PathBuf> {
    get_ffmpeg_runtime().map(|runtime| runtime.path.clone())
}

pub fn get_ffmpeg_runtime() -> AppResult<&'static FfmpegRuntime> {
    let result = FFMPEG_RUNTIME
        .get_or_init(|| resolve_and_inspect_ffmpeg(None).map_err(|error| error.to_string()));
    result
        .as_ref()
        .map_err(|error| AppError::Validation(error.clone()))
}

#[tauri::command]
#[specta]
pub async fn get_ffmpeg_runtime_info() -> AppResult<FfmpegRuntimeInfo> {
    Ok(get_ffmpeg_runtime()?.info())
}

fn resolve_and_inspect_ffmpeg(bundled: Option<&Path>) -> AppResult<FfmpegRuntime> {
    if let Ok(value) = std::env::var("DATABALLPRO_FFMPEG") {
        let path = PathBuf::from(value);
        return inspect_runtime(path.clone(), FfmpegRuntimeSource::Override).map_err(|error| {
            AppError::Validation(format!(
                "DATABALLPRO_FFMPEG is not a usable FFmpeg ({}): {error}",
                path.display()
            ))
        });
    }

    if let Some(path) = bundled {
        match inspect_runtime(path.to_path_buf(), FfmpegRuntimeSource::Bundled) {
            Ok(runtime) => return Ok(runtime),
            Err(error) => log::warn!(
                "Bundled FFmpeg is unusable ({}): {error}; searching system installations",
                path.display()
            ),
        }
    }

    for path in get_ffmpeg_candidates() {
        if let Ok(runtime) = inspect_runtime(path, FfmpegRuntimeSource::System) {
            return Ok(runtime);
        }
    }

    for executable in ["ffmpeg", "ffmpeg.exe"] {
        let path = PathBuf::from(executable);
        if let Ok(runtime) = inspect_runtime(path, FfmpegRuntimeSource::System) {
            return Ok(runtime);
        }
    }

    Err(AppError::Validation(
        "FFmpeg is not installed or runnable. Install FFmpeg or ship a verified bundled binary."
            .to_string(),
    ))
}

pub(crate) fn get_ffmpeg_candidates() -> Vec<PathBuf> {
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
            paths.push(PathBuf::from(format!(
                "{local_app_data}\\Microsoft\\WinGet\\Links\\ffmpeg.exe"
            )));
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            paths.push(PathBuf::from(format!(
                "{user_profile}\\scoop\\shims\\ffmpeg.exe"
            )));
        }
        paths
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![
            PathBuf::from("/opt/homebrew/bin/ffmpeg"),
            PathBuf::from("/usr/local/bin/ffmpeg"),
            PathBuf::from("/usr/bin/ffmpeg"),
            PathBuf::from("/opt/local/bin/ffmpeg"),
            PathBuf::from("/run/current-system/sw/bin/ffmpeg"),
        ]
    }
}

fn bundled_ffmpeg_dev_fallback() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    [
        cwd.join("src-tauri").join(BUNDLED_FFMPEG_RESOURCE),
        cwd.join(BUNDLED_FFMPEG_RESOURCE),
    ]
    .into_iter()
    .find(|path| path.exists())
}

fn inspect_runtime(path: PathBuf, source: FfmpegRuntimeSource) -> Result<FfmpegRuntime, String> {
    let version_output = successful_query(&path, &["-version"])?;
    let version = parse_version(&version_output)
        .ok_or_else(|| "could not parse FFmpeg version output".to_string())?;
    let configuration = version_output
        .lines()
        .find_map(|line| line.trim().strip_prefix("configuration:"))
        .map(str::trim)
        .map(str::to_string);

    let encoders = parse_flag_table(&successful_query(&path, &["-hide_banner", "-encoders"])?);

    Ok(FfmpegRuntime {
        path,
        source,
        version,
        configuration,
        capabilities: FfmpegCapabilities { encoders },
    })
}

fn successful_query(path: &Path, args: &[&str]) -> Result<String, String> {
    let result = run_query(path, args)?;
    if result.success {
        Ok(result.output)
    } else {
        let diagnostic = result
            .output
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .map(str::trim)
            .unwrap_or("no diagnostics reported");
        Err(format!(
            "FFmpeg {args:?} exited unsuccessfully: {diagnostic}"
        ))
    }
}

struct QueryResult {
    success: bool,
    output: String,
}

fn run_query(path: &Path, args: &[&str]) -> Result<QueryResult, String> {
    let mut child = Command::new(path)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("failed to start {}: {error}", path.display()))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "FFmpeg stdout pipe unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "FFmpeg stderr pipe unavailable".to_string())?;
    let stdout_reader = thread::spawn(move || read_capped(stdout));
    let stderr_reader = thread::spawn(move || read_capped(stderr));

    let deadline = Instant::now() + QUERY_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!("FFmpeg {args:?} timed out"));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!("failed to wait for FFmpeg: {error}"));
            }
        }
    };

    let mut bytes = stdout_reader
        .join()
        .map_err(|_| "FFmpeg stdout reader panicked".to_string())?
        .map_err(|error| format!("failed to read FFmpeg stdout: {error}"))?;
    bytes.extend(
        stderr_reader
            .join()
            .map_err(|_| "FFmpeg stderr reader panicked".to_string())?
            .map_err(|error| format!("failed to read FFmpeg stderr: {error}"))?,
    );
    Ok(QueryResult {
        success: status.success(),
        output: String::from_utf8_lossy(&bytes).to_string(),
    })
}

fn read_capped(mut reader: impl Read) -> std::io::Result<Vec<u8>> {
    let mut captured = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        match reader.read(&mut buffer)? {
            0 => break,
            read => {
                let remaining = QUERY_CAPTURE_LIMIT.saturating_sub(captured.len());
                captured.extend_from_slice(&buffer[..read.min(remaining)]);
            }
        }
    }
    Ok(captured)
}

fn parse_version(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        (words.next()? == "ffmpeg" && words.next()? == "version")
            .then(|| words.next().map(str::to_string))
            .flatten()
    })
}

fn parse_flag_table(output: &str) -> BTreeSet<String> {
    output
        .lines()
        .filter_map(|line| {
            let line = line.trim_start();
            let mut words = line.split_whitespace();
            let flags = words.next()?;
            let name = words.next()?;
            (!flags.is_empty()
                && flags.len() <= 8
                && flags
                    .chars()
                    .all(|ch| ch.is_ascii_alphabetic() || ch == '.'))
            .then(|| name.to_string())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_release_and_git_versions() {
        assert_eq!(
            parse_version("ffmpeg version 8.1.2 Copyright (c)\nconfiguration: --enable-gpl"),
            Some("8.1.2".into())
        );
        assert_eq!(
            parse_version("ffmpeg version N-123456-gabc123 Copyright"),
            Some("N-123456-gabc123".into())
        );
    }

    #[test]
    fn parses_flag_tables() {
        let parsed = parse_flag_table(
            "Encoders:\n V....D libx264 H.264\n V..... h264_videotoolbox VideoToolbox\n ------\n",
        );
        assert!(parsed.contains("libx264"));
        assert!(parsed.contains("h264_videotoolbox"));
        assert!(!parsed.contains("------"));
    }

    #[test]
    fn parses_representative_cross_platform_encoder_tables() {
        let macos = parse_flag_table(
            " V....D h264_videotoolbox VideoToolbox H.264 Encoder\n V....D libx264 H.264 / AVC\n",
        );
        let windows = parse_flag_table(
            " V....D h264_nvenc NVIDIA NVENC H.264 encoder\r\n V..... h264_amf AMD AMF H.264 Encoder\r\n V..... h264_mf H264 via MediaFoundation\r\n V..... libx264 H.264 / AVC\r\n",
        );
        let linux = parse_flag_table(
            " V....D h264_nvenc NVIDIA NVENC H.264 encoder\n V..... h264_qsv H.264 / AVC (Intel Quick Sync Video acceleration)\n V..... libx264 H.264 / AVC\n",
        );

        assert!(macos.contains("h264_videotoolbox"));
        assert!(windows.is_superset(&BTreeSet::from([
            "h264_nvenc".into(),
            "h264_amf".into(),
            "h264_mf".into(),
        ])));
        assert!(linux.contains("h264_qsv"));
        assert!([macos, windows, linux]
            .iter()
            .all(|encoders| encoders.contains("libx264")));
    }

    #[test]
    fn malformed_output_ignores_non_encoder_rows() {
        assert_eq!(
            parse_version("ffmpeg output without a version header"),
            None
        );
        let parsed =
            parse_flag_table("Encoders:\n ------\n garbage\n V....D libx264\n ?!?! h264_nvenc\n");
        assert_eq!(parsed, BTreeSet::from(["libx264".to_string()]));
    }

    #[test]
    fn runtime_summary_is_bounded_to_relevant_encoders() {
        let runtime = FfmpegRuntime {
            path: PathBuf::from("/test/ffmpeg"),
            source: FfmpegRuntimeSource::Bundled,
            version: "9.0".into(),
            configuration: Some("--enable-gpl".into()),
            capabilities: FfmpegCapabilities {
                encoders: BTreeSet::from([
                    "libx264".into(),
                    "h264_videotoolbox".into(),
                    "unrelated".into(),
                ]),
            },
        };
        let info = runtime.info();
        assert_eq!(
            info.available_h264_encoders,
            vec!["h264_videotoolbox", "libx264"]
        );
    }
}
