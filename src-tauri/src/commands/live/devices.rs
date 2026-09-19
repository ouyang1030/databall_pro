//! Local camera / capture-device discovery for the live pipeline.
//!
//! Three platform backends share the `CameraDevice` shape:
//!   - macOS: FFmpeg `avfoundation` + a regex-parsed device listing,
//!     filtered to drop Apple's virtual Desk View Camera (which the
//!     legacy enumeration API spuriously surfaces).
//!   - Windows: FFmpeg `dshow`.
//!   - Linux: `/dev/video*` device nodes.
//!
//! Pulled out of `live.rs` because the device enumeration is logically
//! disjoint from capture / preview lifecycle — no shared state, just
//! "what cameras are plugged in?".

#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::commands::video::get_ffmpeg_path;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::error::AppError;
use crate::error::AppResult;
#[cfg(target_os = "macos")]
use regex::Regex;
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::process::Command;

/// A discovered local camera / capture device.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct CameraDevice {
    /// Device index or identifier (OS-specific)
    pub id: String,
    /// Human-readable device name
    pub name: String,
    /// Whether this is a video device (vs audio-only)
    pub is_video: bool,
}

/// macOS-only: Apple's Desk View Camera is a virtual `.deskViewCamera`
/// `AVCaptureDevice` introduced in macOS 13. FFmpeg's avfoundation indev
/// enumerates devices through the legacy `devicesWithMediaType:` API,
/// which returns *every* `AVCaptureDevice` — including this virtual one
/// alongside the real built-in camera. Native apps built on
/// `AVCaptureDeviceDiscoverySession` exclude `.deskViewCamera` from
/// `deviceTypes:` and never see it, which is why competing UIs only list
/// "MacBookPro-Kamera".
///
/// FFmpeg only gives us the localized display name, so we deny-list it
/// by name across the locales we ship UI in plus a few widely-used
/// global locales. Unmatched locales will still leak the device through;
/// extend the list as users report missing translations.
///
/// Gated to macOS so non-Apple CI (Linux clippy) doesn't flag it as
/// dead code — the only caller is inside `#[cfg(target_os = "macos")]`.
#[cfg(target_os = "macos")]
fn is_desk_view_camera(name: &str) -> bool {
    const PATTERNS: &[&str] = &[
        "Desk View",            // English ("Desk View Camera")
        "Schreibtischansicht",  // German ("Schreibtischansicht-Kamera")
        "Vue Bureau",           // French
        "Vista del escritorio", // Spanish (es-ES)
        "Vista de escritorio",  // Spanish (variant)
        "Vista scrivania",      // Italian
        "桌面视图",             // Chinese Simplified
        "桌面視圖",             // Chinese Traditional
        "デスクビュー",         // Japanese
        "데스크 뷰",            // Korean
    ];
    PATTERNS.iter().any(|p| name.contains(p))
}

/// Enumerate macOS AVFoundation video devices, returning `(index, name)` pairs
/// in the order FFmpeg reports them.
///
/// Used by both `discover_local_cameras` (initial dialog population) and
/// `start_live_capture` (re-resolution at capture time). Splitting it out is
/// what fixes the "preview shows USB, recording shows built-in" bug: the
/// AVFoundation index for a given device is not stable across FFmpeg
/// invocations — `AVCaptureDeviceDiscoverySession` may reorder external vs
/// built-in cameras depending on which device was most recently active,
/// which is exactly what happens when WebRTC briefly opens the camera for
/// the dialog preview and then releases it before FFmpeg starts. Re-running
/// enumeration just before spawning FFmpeg gets a fresh, consistent index
/// matched to the name we stored at discovery time.
#[cfg(target_os = "macos")]
fn enumerate_macos_video_devices() -> AppResult<Vec<(String, String)>> {
    let ffmpeg = get_ffmpeg_path()?;
    // `ffmpeg -f avfoundation -list_devices true -i ""` prints the device
    // list to stderr and exits with a non-zero status (expected — there
    // is no input to actually open).
    let output = Command::new(&ffmpeg)
        .args(["-f", "avfoundation", "-list_devices", "true", "-i", ""])
        .output()
        .map_err(|e| AppError::Internal(format!("Failed to list devices: {e}")))?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    log::debug!("Device discovery output:\n{stderr}");

    // Parse lines like:
    //   [AVFoundation indev @ 0x7f...] [0] FaceTime HD Camera
    //   [AVFoundation indev @ 0x7f...] [1] USB Capture HDMI
    // Capture group 1 = AVFoundation index, group 2 = device name.
    let device_re = Regex::new(r"\]\s*\[(\d+)\]\s*(.+)$").expect("valid regex");

    let mut devices = Vec::new();
    let mut in_video_section = false;
    for line in stderr.lines() {
        if line.contains("AVFoundation video devices:") {
            in_video_section = true;
            continue;
        }
        if line.contains("AVFoundation audio devices:") {
            in_video_section = false;
            continue;
        }
        if in_video_section {
            if let Some(caps) = device_re.captures(line) {
                let idx = caps[1].to_string();
                let name = caps[2].trim().to_string();
                if !name.is_empty()
                    && !name.contains("Capture screen")
                    && !is_desk_view_camera(&name)
                {
                    devices.push((idx, name));
                }
            }
        }
    }
    Ok(devices)
}

/// Resolve a device name to its current AVFoundation index by re-running
/// enumeration. Returns the index as a string suitable for FFmpeg's `-i`
/// argument. Errors if the named device is no longer present (e.g. the
/// user unplugged it between picking it in the dialog and clicking Create).
#[cfg(target_os = "macos")]
pub(super) fn resolve_macos_device_index(name: &str) -> AppResult<String> {
    let pairs = enumerate_macos_video_devices()?;
    pairs
        .into_iter()
        .find(|(_, n)| n == name)
        .map(|(idx, _)| idx)
        .ok_or_else(|| {
            AppError::Validation(format!(
                "Camera '{name}' is no longer available. Reconnect the device and try again."
            ))
        })
}

/// Discover available local camera / capture card devices.
///
/// Uses `ffmpeg -list_devices` to enumerate devices on the current platform.
/// Returns a list of discovered video devices.
///
/// Runs on the blocking pool: it shells out to FFmpeg and waits for it.
#[tauri::command]
#[specta]
pub async fn discover_local_cameras(app: tauri::AppHandle) -> AppResult<Vec<CameraDevice>> {
    crate::commands::blocking::run(app, |_| enumerate_cameras()).await
}

fn enumerate_cameras() -> AppResult<Vec<CameraDevice>> {
    let mut devices = Vec::new();

    #[cfg(target_os = "macos")]
    {
        // Use the device NAME as `id` so the frontend has a stable
        // identifier that survives AVFoundation index reordering. The
        // actual index is resolved fresh inside `start_live_capture` —
        // see `resolve_macos_device_index` for the why.
        for (_idx, name) in enumerate_macos_video_devices()? {
            devices.push(CameraDevice {
                id: name.clone(),
                name,
                is_video: true,
            });
        }
    }

    #[cfg(target_os = "windows")]
    {
        let ffmpeg = get_ffmpeg_path()?;
        let mut command = Command::new(&ffmpeg);
        command.args([
            "-hide_banner",
            "-f",
            "dshow",
            "-list_devices",
            "true",
            "-i",
            "dummy",
        ]);
        crate::utils::process::hide_console(&mut command);
        let output = command
            .output()
            .map_err(|e| AppError::Internal(format!("Failed to list devices: {e}")))?;

        let stderr = String::from_utf8_lossy(&output.stderr);
        log::debug!("Device discovery output:\n{stderr}");

        for (name, kind) in super::ffmpeg::parse_dshow_devices(&stderr) {
            if kind.has_video() {
                devices.push(CameraDevice {
                    id: name.clone(),
                    name,
                    is_video: true,
                });
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        devices.extend(enumerate_v4l2_devices());
    }

    log::info!("Discovered {} camera device(s)", devices.len());
    Ok(devices)
}

/// `/dev/video*` capture nodes, in numeric order, named from sysfs.
///
/// A UVC camera exposes two nodes — the stream and a metadata-only node that
/// FFmpeg cannot capture from — and `read_dir` order is arbitrary, so the
/// list used to show both, unnamed and shuffled. sysfs `index` is 0 for a
/// device's primary node; others are skipped when sysfs says so.
#[cfg(target_os = "linux")]
fn enumerate_v4l2_devices() -> Vec<CameraDevice> {
    let Ok(entries) = std::fs::read_dir("/dev") else {
        return Vec::new();
    };
    let mut nodes: Vec<(u32, String)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let number = name.strip_prefix("video")?.parse().ok()?;
            Some((number, name))
        })
        .collect();
    nodes.sort();

    nodes
        .into_iter()
        .filter_map(|(_, node)| {
            let sysfs = std::path::Path::new("/sys/class/video4linux").join(&node);
            let index = std::fs::read_to_string(sysfs.join("index")).ok();
            if index.as_deref().is_some_and(|index| index.trim() != "0") {
                return None;
            }
            let device_path = format!("/dev/{node}");
            let label = std::fs::read_to_string(sysfs.join("name"))
                .ok()
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty());
            Some(CameraDevice {
                id: device_path.clone(),
                name: match label {
                    Some(label) => format!("{label} ({device_path})"),
                    None => format!("Video Device ({device_path})"),
                },
                is_video: true,
            })
        })
        .collect()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "macos")]
    fn test_is_desk_view_camera_matches_localized_names() {
        // Cover the locales we explicitly ship + the global majors. If
        // this fails after macOS adds a new locale, extend PATTERNS.
        assert!(is_desk_view_camera("Desk View Camera"));
        assert!(is_desk_view_camera("MacBookPro-Schreibtischansicht-Kamera"));
        assert!(is_desk_view_camera("Caméra Vue Bureau"));
        assert!(is_desk_view_camera("Cámara Vista del escritorio"));
        assert!(is_desk_view_camera("Fotocamera Vista scrivania"));
        assert!(is_desk_view_camera("桌面视图摄像头"));
        assert!(is_desk_view_camera("桌面視圖相機"));
        assert!(is_desk_view_camera("デスクビューカメラ"));
        assert!(is_desk_view_camera("데스크 뷰 카메라"));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn test_is_desk_view_camera_passes_through_normal_cameras() {
        assert!(!is_desk_view_camera("FaceTime HD Camera"));
        assert!(!is_desk_view_camera("MacBookPro-Kamera"));
        assert!(!is_desk_view_camera("USB Capture HDMI"));
        assert!(!is_desk_view_camera("Logitech BRIO"));
        // Continuity Camera (iPhone) — must still appear; users want it
        assert!(!is_desk_view_camera("Walter's iPhone"));
    }
}
