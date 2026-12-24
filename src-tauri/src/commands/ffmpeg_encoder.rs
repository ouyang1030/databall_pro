//! Capability-driven H.264 encoder planning.
//!
//! Encoder names in `ffmpeg -encoders` prove only that a wrapper was compiled;
//! driver/device initialization is verified by the real job attempt. Every plan
//! therefore ends in libx264 and callers own cleanup before advancing.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use crate::error::AppResult;

use super::ffmpeg_runtime::{get_ffmpeg_runtime, FfmpegRuntime};

/// The filter that marks a picture as BT.709. Players take HD for it even without the mark, but
/// FFmpeg converts RGB with BT.601 then, and green and red come out visibly different.
pub const MARK_AS_BT709: &str = "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderKind {
    VideoToolbox,
    Nvenc,
    Amf,
    Qsv,
    MediaFoundation,
    X264,
}

impl EncoderKind {
    pub fn codec_name(self) -> &'static str {
        match self {
            Self::VideoToolbox => "h264_videotoolbox",
            Self::Nvenc => "h264_nvenc",
            Self::Amf => "h264_amf",
            Self::Qsv => "h264_qsv",
            Self::MediaFoundation => "h264_mf",
            Self::X264 => "libx264",
        }
    }

    pub fn is_hardware(self) -> bool {
        self != Self::X264
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfflineEncodeJob {
    Proxy,
    Trim,
    BurnInFast,
    BurnInBalanced,
    BurnInHighQuality,
    PitchAnimation,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncoderCandidate {
    pub kind: EncoderKind,
    pub args: Vec<String>,
}

impl EncoderCandidate {
    pub fn name(&self) -> &'static str {
        self.kind.codec_name()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // non-host variants are exercised by cross-platform plan tests
enum PlatformFamily {
    MacOs,
    Windows,
    Linux,
}

impl PlatformFamily {
    fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(target_os = "windows")]
        {
            Self::Windows
        }
        #[cfg(target_os = "linux")]
        {
            Self::Linux
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
compile_error!("FFmpeg encoder planning supports macOS, Windows, and Linux only");

pub fn offline_encoder_candidates(job: OfflineEncodeJob) -> AppResult<Vec<EncoderCandidate>> {
    let runtime = get_ffmpeg_runtime()?;
    Ok(offline_candidates_for(
        runtime,
        PlatformFamily::current(),
        job,
    ))
}

pub fn live_encoder_candidates() -> AppResult<Vec<EncoderCandidate>> {
    let runtime = get_ffmpeg_runtime()?;
    Ok(live_candidates_for(runtime, PlatformFamily::current()))
}

pub fn attempt_output_path(final_path: &Path, candidate: &EncoderCandidate) -> PathBuf {
    let stem = final_path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".to_string());
    let suffix = uuid::Uuid::new_v4();
    final_path.with_file_name(format!(".{stem}.{}.{}.mp4", candidate.name(), suffix))
}

fn ordered_kinds(platform: PlatformFamily) -> &'static [EncoderKind] {
    match platform {
        PlatformFamily::MacOs => &[EncoderKind::VideoToolbox, EncoderKind::X264],
        PlatformFamily::Windows => &[
            EncoderKind::Nvenc,
            EncoderKind::Amf,
            EncoderKind::Qsv,
            EncoderKind::MediaFoundation,
            EncoderKind::X264,
        ],
        // NVENC accepts software frames. QSV commonly accepts NV12 system
        // frames, but our own FFmpeg leaves it out here: it would need libva.
        // VAAPI is intentionally excluded until device selection and hwupload
        // are implemented and benchmarked.
        PlatformFamily::Linux => &[EncoderKind::Nvenc, EncoderKind::Qsv, EncoderKind::X264],
    }
}

fn eligible_kinds(encoders: &BTreeSet<String>, platform: PlatformFamily) -> Vec<EncoderKind> {
    ordered_kinds(platform)
        .iter()
        .copied()
        .filter(|kind| !kind.is_hardware() || encoders.contains(kind.codec_name()))
        .collect()
}

fn offline_candidates_for(
    runtime: &FfmpegRuntime,
    platform: PlatformFamily,
    job: OfflineEncodeJob,
) -> Vec<EncoderCandidate> {
    eligible_kinds(&runtime.capabilities.encoders, platform)
        .into_iter()
        .filter(|kind| offline_job_supports_kind(job, *kind))
        .map(|kind| EncoderCandidate {
            kind,
            args: offline_args(kind, job),
        })
        .collect()
}

fn offline_job_supports_kind(job: OfflineEncodeJob, kind: EncoderKind) -> bool {
    match job {
        OfflineEncodeJob::Proxy | OfflineEncodeJob::Trim => true,
        OfflineEncodeJob::BurnInFast
        | OfflineEncodeJob::BurnInBalanced
        | OfflineEncodeJob::BurnInHighQuality
        | OfflineEncodeJob::PitchAnimation => matches!(
            kind,
            EncoderKind::VideoToolbox | EncoderKind::Nvenc | EncoderKind::Qsv | EncoderKind::X264
        ),
    }
}

/// A capture cannot be repeated, so it only uses the encoders that were tried with a camera. The
/// other jobs check their result and start again with the next encoder.
fn live_candidates_for(runtime: &FfmpegRuntime, platform: PlatformFamily) -> Vec<EncoderCandidate> {
    eligible_kinds(&runtime.capabilities.encoders, platform)
        .into_iter()
        .filter(|kind| matches!(kind, EncoderKind::VideoToolbox | EncoderKind::X264))
        .map(|kind| EncoderCandidate {
            kind,
            args: live_args(kind),
        })
        .collect()
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

fn offline_args(kind: EncoderKind, job: OfflineEncodeJob) -> Vec<String> {
    let quality = match job {
        OfflineEncodeJob::Proxy => 25,
        OfflineEncodeJob::Trim => 20,
        OfflineEncodeJob::BurnInFast => 23,
        OfflineEncodeJob::BurnInBalanced => 20,
        OfflineEncodeJob::BurnInHighQuality | OfflineEncodeJob::PitchAnimation => 18,
    };
    match kind {
        EncoderKind::VideoToolbox => strings(&[
            "-c:v",
            "h264_videotoolbox",
            "-allow_sw",
            "0",
            "-realtime",
            "0",
            "-q:v",
            match job {
                OfflineEncodeJob::Proxy => "58",
                OfflineEncodeJob::BurnInFast => "62",
                OfflineEncodeJob::Trim | OfflineEncodeJob::BurnInBalanced => "72",
                OfflineEncodeJob::BurnInHighQuality | OfflineEncodeJob::PitchAnimation => "80",
            },
        ]),
        EncoderKind::Nvenc => strings(&[
            "-c:v",
            "h264_nvenc",
            "-preset",
            "p4",
            "-tune",
            "hq",
            "-rc",
            "vbr",
            "-cq",
            &quality.to_string(),
            "-b:v",
            "0",
        ]),
        EncoderKind::Amf => {
            let (qp_i, qp_p, qp_b) = match job {
                OfflineEncodeJob::Proxy => (24, 27, 29),
                OfflineEncodeJob::Trim
                | OfflineEncodeJob::BurnInFast
                | OfflineEncodeJob::BurnInBalanced
                | OfflineEncodeJob::BurnInHighQuality
                | OfflineEncodeJob::PitchAnimation => (18, 21, 23),
            };
            strings(&[
                "-c:v",
                "h264_amf",
                "-usage",
                "transcoding",
                "-quality",
                "balanced",
                "-rc",
                "cqp",
                "-qp_i",
                &qp_i.to_string(),
                "-qp_p",
                &qp_p.to_string(),
                "-qp_b",
                &qp_b.to_string(),
            ])
        }
        EncoderKind::Qsv => strings(&[
            "-c:v",
            "h264_qsv",
            "-preset",
            "veryfast",
            "-global_quality",
            &quality.to_string(),
            "-look_ahead",
            "0",
        ]),
        EncoderKind::MediaFoundation => strings(&[
            "-c:v",
            "h264_mf",
            "-hw_encoding",
            "1",
            "-scenario",
            "archive",
            "-rate_control",
            "quality",
            "-quality",
            if job == OfflineEncodeJob::Proxy {
                "65"
            } else {
                "82"
            },
        ]),
        EncoderKind::X264 => {
            let preset = match job {
                OfflineEncodeJob::Proxy | OfflineEncodeJob::Trim | OfflineEncodeJob::BurnInFast => {
                    "veryfast"
                }
                OfflineEncodeJob::BurnInBalanced | OfflineEncodeJob::PitchAnimation => "medium",
                OfflineEncodeJob::BurnInHighQuality => "slow",
            };
            strings(&[
                "-c:v",
                "libx264",
                "-preset",
                preset,
                "-crf",
                &quality.to_string(),
            ])
        }
    }
}

fn live_args(kind: EncoderKind) -> Vec<String> {
    let mut args = match kind {
        EncoderKind::VideoToolbox => strings(&[
            "-c:v",
            "h264_videotoolbox",
            "-realtime",
            "1",
            "-allow_sw",
            "0",
        ]),
        EncoderKind::Nvenc => strings(&[
            "-c:v",
            "h264_nvenc",
            "-preset",
            "p4",
            "-tune",
            "ull",
            "-rc",
            "cbr",
            "-zerolatency",
            "1",
        ]),
        EncoderKind::Amf => strings(&[
            "-c:v",
            "h264_amf",
            "-usage",
            "lowlatency",
            "-quality",
            "speed",
            "-rc",
            "cbr",
        ]),
        EncoderKind::Qsv => strings(&[
            "-c:v",
            "h264_qsv",
            "-preset",
            "veryfast",
            "-look_ahead",
            "0",
        ]),
        EncoderKind::MediaFoundation => strings(&[
            "-c:v",
            "h264_mf",
            "-hw_encoding",
            "1",
            "-scenario",
            "live_streaming",
            "-rate_control",
            "cbr",
        ]),
        EncoderKind::X264 => strings(&[
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
        ]),
    };
    args.extend(strings(&[
        "-b:v",
        "5000k",
        "-maxrate",
        "6000k",
        "-bufsize",
        "10000k",
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-profile:v",
        "main",
        "-g",
        "30",
        "-force_key_frames",
        "expr:gte(t,n_forced)",
    ]));
    args
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::commands::ffmpeg_runtime::{FfmpegCapabilities, FfmpegRuntimeSource};

    fn runtime(encoders: &[&str]) -> FfmpegRuntime {
        FfmpegRuntime {
            path: PathBuf::from("ffmpeg"),
            source: FfmpegRuntimeSource::System,
            version: "9.0".into(),
            configuration: None,
            capabilities: FfmpegCapabilities {
                encoders: encoders.iter().map(|name| (*name).to_string()).collect(),
            },
        }
    }

    #[test]
    fn platform_ladders_end_in_software() {
        let all = runtime(&[
            "h264_videotoolbox",
            "h264_nvenc",
            "h264_amf",
            "h264_qsv",
            "h264_mf",
            "libx264",
        ]);
        assert_eq!(
            eligible_kinds(&all.capabilities.encoders, PlatformFamily::MacOs),
            vec![EncoderKind::VideoToolbox, EncoderKind::X264]
        );
        assert_eq!(
            eligible_kinds(&all.capabilities.encoders, PlatformFamily::Windows),
            vec![
                EncoderKind::Nvenc,
                EncoderKind::Amf,
                EncoderKind::Qsv,
                EncoderKind::MediaFoundation,
                EncoderKind::X264
            ]
        );
        assert_eq!(
            eligible_kinds(&all.capabilities.encoders, PlatformFamily::Linux),
            vec![EncoderKind::Nvenc, EncoderKind::Qsv, EncoderKind::X264]
        );
    }

    #[test]
    fn unavailable_encoders_are_not_planned() {
        let software = runtime(&[]);
        let plan =
            offline_candidates_for(&software, PlatformFamily::Windows, OfflineEncodeJob::Proxy);
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].kind, EncoderKind::X264);
    }

    #[test]
    fn offline_profiles_use_job_specific_quality() {
        let proxy = offline_args(EncoderKind::X264, OfflineEncodeJob::Proxy);
        let trim = offline_args(EncoderKind::X264, OfflineEncodeJob::Trim);
        let burn_in = offline_args(EncoderKind::X264, OfflineEncodeJob::BurnInHighQuality);
        let pitch = offline_args(EncoderKind::X264, OfflineEncodeJob::PitchAnimation);
        assert!(proxy.windows(2).any(|pair| pair == ["-crf", "25"]));
        assert!(trim.windows(2).any(|pair| pair == ["-crf", "20"]));
        assert!(burn_in.windows(2).any(|pair| pair == ["-preset", "slow"]));
        assert!(burn_in.windows(2).any(|pair| pair == ["-crf", "18"]));
        assert!(pitch.windows(2).any(|pair| pair == ["-preset", "medium"]));
        assert!(pitch.windows(2).any(|pair| pair == ["-crf", "18"]));
    }

    #[test]
    fn telestration_profiles_exclude_unrequested_windows_wrappers() {
        let all = runtime(&["h264_nvenc", "h264_amf", "h264_qsv", "h264_mf", "libx264"]);
        let plan = offline_candidates_for(
            &all,
            PlatformFamily::Windows,
            OfflineEncodeJob::PitchAnimation,
        );
        assert_eq!(
            plan.iter()
                .map(|candidate| candidate.kind)
                .collect::<Vec<_>>(),
            vec![EncoderKind::Nvenc, EncoderKind::Qsv, EncoderKind::X264]
        );
    }

    #[test]
    fn telestration_candidate_order_matches_each_supported_platform() {
        let all = runtime(&["h264_videotoolbox", "h264_nvenc", "h264_qsv", "libx264"]);
        for (platform, expected) in [
            (
                PlatformFamily::MacOs,
                vec![EncoderKind::VideoToolbox, EncoderKind::X264],
            ),
            (
                PlatformFamily::Windows,
                vec![EncoderKind::Nvenc, EncoderKind::Qsv, EncoderKind::X264],
            ),
            (
                PlatformFamily::Linux,
                vec![EncoderKind::Nvenc, EncoderKind::Qsv, EncoderKind::X264],
            ),
        ] {
            let plan = offline_candidates_for(&all, platform, OfflineEncodeJob::BurnInBalanced);
            assert_eq!(
                plan.iter()
                    .map(|candidate| candidate.kind)
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn a_capture_uses_only_encoders_that_were_tried_with_a_camera() {
        let all = runtime(&[
            "h264_videotoolbox",
            "h264_nvenc",
            "h264_amf",
            "h264_qsv",
            "h264_mf",
            "libx264",
        ]);
        for (platform, expected) in [
            (
                PlatformFamily::MacOs,
                vec![EncoderKind::VideoToolbox, EncoderKind::X264],
            ),
            (PlatformFamily::Windows, vec![EncoderKind::X264]),
            (PlatformFamily::Linux, vec![EncoderKind::X264]),
        ] {
            let kinds: Vec<_> = live_candidates_for(&all, platform)
                .iter()
                .map(|candidate| candidate.kind)
                .collect();
            assert_eq!(kinds, expected);
        }
    }

    #[test]
    fn every_live_profile_preserves_segment_contract() {
        for kind in [
            EncoderKind::VideoToolbox,
            EncoderKind::Nvenc,
            EncoderKind::Amf,
            EncoderKind::Qsv,
            EncoderKind::MediaFoundation,
            EncoderKind::X264,
        ] {
            let args = live_args(kind);
            assert!(args.windows(2).any(|pair| pair == ["-g", "30"]));
            assert!(args
                .windows(2)
                .any(|pair| pair == ["-force_key_frames", "expr:gte(t,n_forced)"]));
            assert!(args.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p"]));
            assert!(args.windows(2).any(|pair| pair == ["-maxrate", "6000k"]));
        }
    }
}
