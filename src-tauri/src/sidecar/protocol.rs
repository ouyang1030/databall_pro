//! Typed protocol shared by the Rust host and Python AI sidecar.

use serde::{Deserialize, Serialize};
use specta::Type;

pub const SIDECAR_PROTOCOL_VERSION: &str = "0.1.0";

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
    /// Empty or single ⇒ the sidecar uses the static `homography` above; ≥2 ⇒
    /// it interpolates the pitch-corner pixels per frame time.
    #[serde(default)]
    pub keyframes: Vec<CalibrationKeyframePayload>,
}

/// One calibration keyframe on the tracking wire: the four pitch-corner pixels
/// at a given clip time. The sidecar lerps these between keyframes per frame.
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

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SidecarMessage {
    Handshake {
        main_version: String,
        protocol_version: String,
    },
    HandshakeAck {
        sidecar_version: String,
        protocol_version: String,
        capabilities: Vec<String>,
    },
    StartJob {
        job_id: String,
        video_path: String,
        // Boxed to keep SidecarMessage enum variant sizes balanced (clippy
        // large_enum_variant). Box<T> serializes identically to T over
        // MessagePack — no wire change.
        calibration: Box<CalibrationPayload>,
        frame_skip: u32,
    },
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
    Cancel {
        job_id: String,
    },
    DetectSceneCuts {
        request_id: String,
        video_path: String,
        threshold: f32,
    },
    SceneCutResult {
        request_id: String,
        cuts: Vec<f64>,
    },
    AutoCalibrate {
        request_id: String,
        video_path: String,
        time_ms: u64,
        /// Optional 4×[x, y] pixel seed (e.g. the previous/manual calibration's
        /// corners). When present the line-fit refines *this* pose against the
        /// detected white lines instead of cold-starting — the reliable path
        /// for the common "loaded calibration is slightly off" case.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seed_points_pixel: Option<[[f64; 2]; 4]>,
    },
    AutoCalibrateResult {
        request_id: String,
        /// 4 × [x, y] in source-resolution pixels. `None` = no strategy
        /// succeeded; the caller is expected to fall back to manual UI.
        points_pixel: Option<[[f64; 2]; 4]>,
        confidence: f32,
        /// Diagnostic tag: which strategy produced the result
        /// (`"opencv-greenmask"`, `"tvcalib"`, etc.).
        method: String,
        /// Optional N × [px, py, fx, fy] (pixel↔field-metre) pairs. When present
        /// the caller saves via the DLT N-point path (no 4-corner aspect gate),
        /// which is the reliable route for partial broadcast views whose
        /// full-pitch corners extrapolate off-screen.
        #[serde(default)]
        correspondences: Option<Vec<[f64; 4]>>,
    },
    /// Post-job Savitzky-Golay output. Emitted after `JobComplete` of the
    /// raw pass — Rust UPDATEs the matching `tracking_frames` rows from
    /// `source='ai-raw'` to `source='ai'` with the smoothed bbox values
    /// (F36 two-state design).
    SmoothedTrackBatch {
        job_id: String,
        tracks: Vec<SmoothedTrack>,
    },
    /// Final pipeline event — sent by the sidecar after the last
    /// FrameBatch + Checkpoint have flushed and the iterator drained.
    /// The Rust consumer uses this to call `queue.complete_active(job_id)`
    /// and emit `ai-tracking-complete` to the frontend.
    JobComplete {
        job_id: String,
        total_frames: u64,
    },
    /// Start a dense per-frame field-calibration pass over `video_path`. Unlike
    /// the sparse `AutoCalibrate` (one frame) this streams a calibration for
    /// every `frame_step`-th frame so the overlay can track a moving camera
    /// without interpolation lag. Cancellable via `Cancel { job_id }`.
    StartFieldTracking {
        job_id: String,
        video_path: String,
        frame_step: u32,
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
    Bye,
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
        let msg = SidecarMessage::Handshake {
            main_version: "0.1.0".into(),
            protocol_version: SIDECAR_PROTOCOL_VERSION.into(),
        };
        let bytes = rmp_serde::to_vec(&msg).unwrap();
        let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn field_track_batch_round_trips_via_named_msgpack() {
        // Python sends a NAMED msgpack map (op = "field_track_batch").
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
            SidecarMessage::StartFieldTracking {
                job_id: "j".into(),
                video_path: "/v.mp4".into(),
                frame_step: 1,
            },
        ] {
            let bytes = rmp_serde::to_vec_named(&msg).unwrap();
            let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
            assert_eq!(decoded, msg);
        }
    }

    #[test]
    fn auto_calibrate_result_with_correspondences_decodes_from_named_map() {
        // The Python sidecar sends a NAMED msgpack map; replicate via
        // `to_vec_named` and decode with `from_slice` (the real ipc.rs path).
        let msg = SidecarMessage::AutoCalibrateResult {
            request_id: "abc".into(),
            points_pixel: Some([[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]]),
            confidence: 0.47,
            method: "tvcalib-keypoints".into(),
            correspondences: Some(vec![[100.0, 200.0, 0.0, 0.0], [300.0, 400.0, 52.5, 34.0]]),
        };
        let bytes = rmp_serde::to_vec_named(&msg).unwrap();
        let decoded: SidecarMessage = rmp_serde::from_slice(&bytes).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn decodes_exact_python_msgpack_bytes() {
        // Bytes produced by the actual Python sidecar (msgpack.packb of the
        // auto_calibrate_result message with correspondences). Proves the real
        // cross-language wire format decodes — not just a Rust round-trip.
        let bytes: &[u8] = &[
            134, 162, 111, 112, 181, 97, 117, 116, 111, 95, 99, 97, 108, 105, 98, 114, 97, 116,
            101, 95, 114, 101, 115, 117, 108, 116, 170, 114, 101, 113, 117, 101, 115, 116, 95, 105,
            100, 163, 97, 98, 99, 172, 112, 111, 105, 110, 116, 115, 95, 112, 105, 120, 101, 108,
            148, 146, 203, 63, 240, 0, 0, 0, 0, 0, 0, 203, 64, 0, 0, 0, 0, 0, 0, 0, 146, 203, 64,
            8, 0, 0, 0, 0, 0, 0, 203, 64, 16, 0, 0, 0, 0, 0, 0, 146, 203, 64, 20, 0, 0, 0, 0, 0, 0,
            203, 64, 24, 0, 0, 0, 0, 0, 0, 146, 203, 64, 28, 0, 0, 0, 0, 0, 0, 203, 64, 32, 0, 0,
            0, 0, 0, 0, 170, 99, 111, 110, 102, 105, 100, 101, 110, 99, 101, 203, 63, 222, 20, 122,
            225, 71, 174, 20, 166, 109, 101, 116, 104, 111, 100, 177, 116, 118, 99, 97, 108, 105,
            98, 45, 107, 101, 121, 112, 111, 105, 110, 116, 115, 175, 99, 111, 114, 114, 101, 115,
            112, 111, 110, 100, 101, 110, 99, 101, 115, 146, 148, 203, 64, 89, 0, 0, 0, 0, 0, 0,
            203, 64, 105, 0, 0, 0, 0, 0, 0, 203, 0, 0, 0, 0, 0, 0, 0, 0, 203, 0, 0, 0, 0, 0, 0, 0,
            0, 148, 203, 64, 114, 192, 0, 0, 0, 0, 0, 203, 64, 121, 0, 0, 0, 0, 0, 0, 203, 64, 74,
            64, 0, 0, 0, 0, 0, 203, 64, 65, 0, 0, 0, 0, 0, 0,
        ];
        let decoded: SidecarMessage = rmp_serde::from_slice(bytes).unwrap();
        match decoded {
            SidecarMessage::AutoCalibrateResult {
                correspondences,
                confidence,
                ..
            } => {
                assert!((confidence - 0.47).abs() < 1e-4);
                assert_eq!(correspondences.unwrap().len(), 2);
            }
            other => panic!("wrong variant: {other:?}"),
        }
    }
}
