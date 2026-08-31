//! Native (in-process) ONNX inference — the whole AI stack that used to live
//! in a Python "sidecar" child process.
//!
//! # Why
//!
//! The Python sidecar was a distribution liability: it needed a working
//! interpreter with `av`/`opencv`/`scipy`/`onnxruntime`, froze to a 300 MB+
//! artifact, and its dylibs were painful to sign and notarize. The work is
//! thin — ONNX forward passes plus numeric pre/post-processing — so it ports
//! onto the `ort` crate (+ a small pure-Rust image/optimizer toolkit) and runs
//! in-process. The sidecar has been removed entirely.
//!
//! # Modules
//!
//! | Module              | What it does                                        |
//! |---------------------|-----------------------------------------------------|
//! | [`backend`]         | ONNX Runtime provider ladder + session cache        |
//! | [`frame`]           | decoded-frame container, resize, ImageNet NCHW      |
//! | [`geometry`]        | homography apply/solve, deterministic RANSAC, quads |
//! | [`detector`]        | RF-DETR post-process (detection)                    |
//! | [`appearance`]      | jersey-colour descriptor for association arbitration |
//! | [`pitch_keypoints`] | pitch-keypoint heatmap fit                          |
//! | [`field_calib`]     | calibration ladder: chamfer refine, classical CV, per-frame tracking |
//! | [`scene_cut`]       | HSV-histogram scene-cut detection                   |
//! | [`tracking`]        | ByteTrack (Kalman + two-stage association) + speed filter |
//! | [`smoother`]        | interpolation + Savitzky-Golay bbox smoothing       |
//! | [`pipeline`]        | the tracking-job runner tying it all together       |
//! | [`video`]           | FFmpeg single-frame + streaming decode              |
//!
//! Runners publish [`crate::sidecar::protocol::SidecarMessage`] events onto the
//! in-process job bus; `commands::ai_tracking` / `commands::field_calibration`
//! consume them for persistence + UI, unchanged from the sidecar era.

pub mod appearance;
pub mod backend;
pub mod detector;
pub mod field_calib;
pub mod frame;
pub mod geometry;
pub mod pipeline;
pub mod pitch_keypoints;
pub mod scene_cut;
pub mod smoother;
pub mod tracking;
pub mod video;

use crate::error::AppError;
use std::path::PathBuf;
use thiserror::Error;

/// Errors from the native inference layer. Kept separate from [`AppError`]
/// so the module stays testable without the Tauri host; the `From` impl below
/// is the only coupling.
#[derive(Debug, Error)]
pub enum InferenceError {
    /// The ONNX weights file is absent — an install problem, not a retry-able
    /// job failure (mirrors the sidecar's `FatalAiTrackingError`).
    #[error("model not found at {0}")]
    ModelNotFound(PathBuf),

    /// ONNX Runtime failed to build a session or execute a forward pass.
    /// Stored as a string because `ort::Error<R>` is generic over recoverable
    /// builder state, which would leak into every signature here.
    #[error("onnx runtime: {0}")]
    Session(String),

    /// The model loaded but its input/output schema is not the contract this
    /// code was written against (wrong export, wrong file).
    #[error("model contract violation: {0}")]
    ModelContract(String),

    /// Video probing / frame decoding via FFmpeg failed.
    #[error("video decode: {0}")]
    Video(String),

    /// Numerically degenerate geometry (singular homography, empty polygon).
    #[error("geometry: {0}")]
    Geometry(String),
}

impl<R> From<ort::Error<R>> for InferenceError {
    fn from(err: ort::Error<R>) -> Self {
        InferenceError::Session(err.to_string())
    }
}

impl From<InferenceError> for AppError {
    fn from(err: InferenceError) -> Self {
        match err {
            InferenceError::ModelNotFound(p) => {
                AppError::FileNotFound(p.to_string_lossy().into_owned())
            }
            InferenceError::Video(m) => AppError::InvalidFormat(m),
            other => AppError::Internal(other.to_string()),
        }
    }
}

pub type InferenceResult<T> = Result<T, InferenceError>;
