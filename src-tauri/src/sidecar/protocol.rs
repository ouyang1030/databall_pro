//! Typed messages the native inference engine publishes on the in-process job
//! bus (`super::SidecarManager`'s broadcast), consumed by the AI-tracking and
//! field-calibration command layers.
//!
//! This was originally the wire protocol for a Python sidecar child process;
//! since the Rust-`ort` migration there is no child, so the transport-only
//! variants (handshake, cancel, request/response ops) are gone and what's left
//! is the event vocabulary the in-process runners emit. The `serde`/`msgpack`
//! derives are retained only because a couple of tests still round-trip these
//! structs; nothing crosses a process boundary anymore.

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationPayload {
    pub calibration_id: String,
    /// 4 × [x, y] in source-resolution pixels.
    pub points_pixel: [[f64; 2]; 4],
    /// Row-major 3×3 homography (pixel → field meters).
    pub homography: [f64; 9],
    /// Row-major 3×3 inverse homography (field meters → pixel).
    pub inverse_homography: [f64; 9],
    /// 4 × [u, v] in meters — usually FIFA 105×68.
    pub field_corners: [[f64; 2]; 4],
    /// Time-keyed calibration keyframes for a moving camera (sorted by time).
    /// Empty or single ⇒ static `homography`; ≥2 ⇒ the detector interpolates
    /// the pitch-corner pixels per frame time.
    #[serde(default)]
    pub keyframes: Vec<CalibrationKeyframePayload>,
}

/// One calibration keyframe: the four pitch-corner pixels at a given clip time.
/// The detector lerps these between keyframes per frame.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationKeyframePayload {
    pub time_ms: i64,
    pub points_pixel: [[f64; 2]; 4],
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackedDetection {
    pub track_id: Option<u32>,
    pub cls: String,
    pub bbox: [f64; 4],
    pub conf: f32,
    pub team: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackedFrame {
    pub frame_idx: u64,
    pub ts_ms: u64,
    pub detections: Vec<TrackedDetection>,
}

/// Events the in-process native runners publish on the job bus. (Formerly a
/// wire protocol tagged by `op`; the tag + msgpack derives are kept so the
/// round-trip tests below still compile, but nothing is serialized in
/// production anymore.)
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SidecarMessage {
    BackendBenchmark {
        provider: String,
        fps: f32,
    },
    Progress {
        job_id: String,
        current_frame: u64,
        total_frames: u64,
    },
    FrameBatch {
        job_id: String,
        frames: Vec<TrackedFrame>,
    },
    Checkpoint {
        job_id: String,
        last_frame: u64,
    },
    Error {
        job_id: Option<String>,
        message: String,
        recoverable: bool,
    },
    /// Post-job Savitzky-Golay output. Emitted after `JobComplete` of the
    /// raw pass — Rust UPDATEs the matching `tracking_frames` rows from
    /// `source='ai-raw'` to `source='ai'` with the smoothed bbox values
    /// (F36 two-state design).
    SmoothedTrackBatch {
        job_id: String,
        /// Identities the offline tracklet association merged, as
        /// `(old_track_id, surviving_track_id)`, sorted for determinism.
        ///
        /// Rows are written to the database *while the job runs*, under the ids
        /// the online tracker assigned, so a merge decided after the clip
        /// finishes has to be expressed as a mutation of rows that already
        /// exist.
        ///
        /// It rides on this message rather than its own because `tracks` has
        /// **already been folded onto the surviving ids** — the two are one
        /// decision and describe the same state. Split across two messages on a
        /// lossy `broadcast` bus (the consumer handles `RecvError::Lagged` by
        /// dropping), losing the merge while keeping the batch would re-key
        /// nothing and then insert the merged span again under the surviving
        /// id: the same player twice, in two identities, on the same frames.
        /// Together they are one all-or-nothing transaction.
        merges: Vec<(u32, u32)>,
        tracks: Vec<SmoothedTrack>,
    },
    /// Final pipeline event — emitted after the last FrameBatch + Checkpoint
    /// flush. The consumer calls `queue.complete_active(job_id)` and emits
    /// `ai-tracking-complete` to the frontend.
    JobComplete {
        job_id: String,
        total_frames: u64,
    },
    /// Terminal acknowledgement after a cancelled runner flushes its final
    /// buffered batch. The consumer releases the queue slot only after this.
    JobCancelled {
        job_id: String,
    },
    /// A batch of per-frame field calibrations (Rust solves H + bulk-inserts
    /// them as `source='auto_track'` rows).
    FieldTrackBatch {
        job_id: String,
        frames: Vec<FieldTrackFrame>,
    },
    /// Progress for a field-tracking pass. `total_frames` is 0 until known.
    FieldTrackProgress {
        job_id: String,
        current_frame: u64,
        total_frames: u64,
    },
    /// Terminal event for a field-tracking pass (success or clean cancel).
    FieldTrackComplete {
        job_id: String,
        total_frames: u64,
    },
}

/// One frame of a per-frame field-calibration pass. Carries the raw fit (4
/// corner pixels + optional N-point correspondences + confidence); Rust solves
/// and persists the homography exactly like the manual save paths, keeping the
/// solver as the single source of truth.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FieldTrackFrame {
    pub time_ms: i64,
    /// 4 × [x, y] source-pixel corners (reprojected FIFA corners of the fit).
    pub points_pixel: [[f64; 2]; 4],
    /// Optional N × [px, py, fx, fy] on-screen correspondences — preferred for
    /// the DLT N-point solve when present (partial / off-screen-corner views).
    #[serde(default)]
    pub correspondences: Option<Vec<[f64; 4]>>,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmoothedTrack {
    pub track_id: u32,
    pub points: Vec<SmoothedTrackPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmoothedTrackPoint {
    pub frame_idx: u64,
    pub ts_ms: u64,
    pub cls: String,
    pub bbox: [f64; 4],
    pub conf: f32,
    pub team: Option<u8>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidecar_message_round_trips_via_msgpack() {
        for msg in [
            SidecarMessage::JobComplete {
                job_id: "j".into(),
                total_frames: 42,
            },
            SidecarMessage::JobCancelled { job_id: "j".into() },
        ] {
            let bytes = rmp_serde::to_vec(&msg).unwrap();
            let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
            assert_eq!(decoded, msg);
        }
    }

    #[test]
    fn field_track_batch_round_trips_via_named_msgpack() {
        let msg = SidecarMessage::FieldTrackBatch {
            job_id: "job-1".into(),
            frames: vec![
                FieldTrackFrame {
                    time_ms: 40,
                    points_pixel: [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]],
                    correspondences: Some(vec![[100.0, 200.0, 0.0, 0.0]]),
                    confidence: 0.91,
                },
                FieldTrackFrame {
                    time_ms: 80,
                    points_pixel: [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]],
                    correspondences: None,
                    confidence: 0.7,
                },
            ],
        };
        let bytes = rmp_serde::to_vec_named(&msg).unwrap();
        let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn field_track_progress_and_complete_round_trip() {
        for msg in [
            SidecarMessage::FieldTrackProgress {
                job_id: "j".into(),
                current_frame: 12,
                total_frames: 0,
            },
            SidecarMessage::FieldTrackComplete {
                job_id: "j".into(),
                total_frames: 146,
            },
        ] {
            let bytes = rmp_serde::to_vec_named(&msg).unwrap();
            let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
            assert_eq!(decoded, msg);
        }
    }
}
