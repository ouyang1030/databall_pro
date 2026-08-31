//! Multi-object tracking: ByteTrack core + the football-specific wrapper.
//!
//! Association happens in **metric field space** (see [`byte_track`]): the
//! wrapper projects each detection's bbox bottom-center to field meters through
//! the per-frame calibration homography, then hands the projected points to
//! ByteTrack. Because field coordinates are camera-invariant, a panning/zooming
//! camera no longer breaks association, and the physical speed cap is enforced
//! by the association gate itself — the old standalone post-association
//! speed-sanity filter (which over-dropped players when the interpolated
//! homography jittered) is gone.

pub mod assignment;
pub mod byte_track;
pub mod kalman;
pub mod tracklet;

use super::detector::{Calibration, Detection, DetectionClass};
use super::geometry::apply_homography;
use byte_track::{ByteTracker, InputBox};

/// Physiologically reasonable sprint cap (~10.6 m/s Usain Bolt; headroom for
/// projection error is added by the tracker's gate MARGIN).
const MAX_PLAYER_SPEED_MS: f64 = 11.0;
/// Balls fly much faster (free kicks exceed 30 m/s).
const MAX_BALL_SPEED_MS: f64 = 40.0;

/// The speed cap that sizes every physical gate for one class, online and
/// offline alike. Single-sourced here because the two passes must agree: an
/// offline merge accepted under a cap the online association would have refused
/// is a merge no evidence supports.
pub(crate) fn max_speed_for(cls: DetectionClass) -> f64 {
    match cls {
        DetectionClass::Ball => MAX_BALL_SPEED_MS,
        _ => MAX_PLAYER_SPEED_MS,
    }
}
/// Mean pitch-corner pixel motion between processed frames at/above which the
/// camera is treated as fully moving (shape term off). Below it, the shape
/// discriminator ramps in linearly toward a fully static camera (0 px).
const CAMERA_STILL_DISP_PX: f64 = 8.0;

/// Detection plus a stable track id (when the tracker assigned one).
#[derive(Debug, Clone, PartialEq)]
pub struct TrackedDetection {
    pub cls: DetectionClass,
    pub bbox_xywh: [f64; 4],
    pub conf: f32,
    pub track_id: Option<u32>,
    pub team: Option<u8>,
}

pub struct FootballTracker {
    byte: ByteTracker,
    calibration: Calibration,
    /// Fallback frame period (seconds) when timestamps are missing/degenerate.
    default_dt: f64,
    /// Timestamp of the previous processed frame, for the real `dt`.
    last_ts_ms: Option<i64>,
}

impl FootballTracker {
    pub fn new(calibration: Calibration, processed_fps: f64) -> Self {
        Self::continuing_from(calibration, processed_fps, 0)
    }

    /// A tracker whose identities start above `track_id_base` — the highest id
    /// this clip has ever been given. See [`ByteTracker::with_track_id_base`]:
    /// re-tracking must not hand an old id to a new player, because a bound
    /// telestration effect holds nothing but that number.
    ///
    /// `processed_fps` is the rate frames reach the tracker — the video's fps
    /// divided by the pipeline's frame stride. Both things derived from it are
    /// per-*processed*-frame quantities: the fallback `dt` when timestamps are
    /// unusable, and the lost-track buffer. Handing it the source rate instead
    /// made both wrong by exactly the stride, silently.
    pub fn continuing_from(
        calibration: Calibration,
        processed_fps: f64,
        track_id_base: u32,
    ) -> Self {
        Self {
            byte: ByteTracker::for_football(processed_fps).with_track_id_base(track_id_base),
            calibration,
            default_dt: 1.0 / processed_fps.max(1.0),
            last_ts_ms: None,
        }
    }

    /// Elapsed seconds since the last processed frame, clamped to the frame
    /// period when timestamps are missing or non-increasing.
    fn dt_for(&self, ts_ms: i64) -> f64 {
        match self.last_ts_ms {
            Some(prev) if ts_ms > prev => (ts_ms - prev) as f64 / 1000.0,
            _ => self.default_dt,
        }
    }

    /// How still the camera is this frame, in `[0,1]` (1 = static, 0 = moving),
    /// from the mean pitch-corner pixel displacement since the last processed
    /// frame. Drives the tracker's shape (IoU) term: full on a static camera,
    /// off once the camera pans (where the previous-frame box is stale). The
    /// first frame is treated as static.
    fn static_factor_for(&self, ts_ms: i64) -> f64 {
        let Some(prev) = self.last_ts_ms else {
            return 1.0;
        };
        let (a, b) = (
            self.calibration.corners_at(prev),
            self.calibration.corners_at(ts_ms),
        );
        let disp = (0..4)
            .map(|i| ((a[i][0] - b[i][0]).powi(2) + (a[i][1] - b[i][1]).powi(2)).sqrt())
            .sum::<f64>()
            / 4.0;
        (1.0 - disp / CAMERA_STILL_DISP_PX).clamp(0.0, 1.0)
    }

    /// Every finished identity, for the offline tracklet-association pass.
    /// Meaningful once the clip has been fully tracked.
    pub fn finished_tracklets(&self) -> Vec<tracklet::Tracklet> {
        self.byte.finished_tracklets()
    }

    /// Seconds per processed frame, as the offline pass needs it.
    pub fn frame_period(&self) -> f64 {
        self.byte.frame_period()
    }

    /// Run one frame through field-space ByteTrack. Returns one
    /// `TrackedDetection` per input detection, order preserved, carrying the
    /// original source-pixel bbox.
    pub fn update(&mut self, detections: &[Detection], ts_ms: i64) -> Vec<TrackedDetection> {
        let dt = self.dt_for(ts_ms);
        let static_factor = self.static_factor_for(ts_ms);
        self.last_ts_ms = Some(ts_ms);

        if detections.is_empty() {
            // Still advance the tracker so lost-track buffering expires.
            self.byte.update(&[], dt, static_factor);
            return Vec::new();
        }

        let homography = self.calibration.homography_at(ts_ms).ok();
        let boxes: Vec<InputBox> = detections
            .iter()
            .map(|d| {
                let bottom_center = [
                    d.bbox_xywh[0] + d.bbox_xywh[2] / 2.0,
                    d.bbox_xywh[1] + d.bbox_xywh[3],
                ];
                let field = homography.and_then(|h| apply_homography(&h, bottom_center));
                InputBox {
                    field,
                    tlbr: [
                        d.bbox_xywh[0],
                        d.bbox_xywh[1],
                        d.bbox_xywh[0] + d.bbox_xywh[2],
                        d.bbox_xywh[1] + d.bbox_xywh[3],
                    ],
                    score: d.conf,
                    cls: d.cls,
                    appearance: d.appearance,
                    edge_dist_boxes: d.edge_dist_boxes,
                }
            })
            .collect();

        let ids = self.byte.update(&boxes, dt, static_factor);

        detections
            .iter()
            .zip(ids)
            .map(|(det, track_id)| TrackedDetection {
                cls: det.cls,
                bbox_xywh: det.bbox_xywh,
                conf: det.conf,
                track_id,
                team: None,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::calibration::{solve_homography, FIFA_FIELD_CORNERS};

    fn test_calibration() -> Calibration {
        let quad = [[0.0, 0.0], [1050.0, 0.0], [1050.0, 680.0], [0.0, 680.0]];
        // 10 px per meter, axis-aligned — easy mental math in tests.
        Calibration {
            points_pixel: quad,
            homography: solve_homography(quad, FIFA_FIELD_CORNERS).unwrap(),
            field_corners: FIFA_FIELD_CORNERS,
            keyframes: vec![],
        }
    }

    fn player(x: f64, y: f64) -> Detection {
        Detection {
            cls: DetectionClass::Player,
            bbox_xywh: [x, y, 20.0, 40.0],
            conf: 0.9,
            appearance: None,
            edge_dist_boxes: f32::INFINITY,
        }
    }

    #[test]
    fn ordinary_motion_keeps_identity() {
        let mut tracker = FootballTracker::new(test_calibration(), 30.0);
        let mut last_id = None;
        // 2 px/frame at 30 fps = 0.2 m per 33 ms ≈ 6 m/s — a legal sprint.
        for k in 0..10 {
            let out = tracker.update(&[player(100.0 + 2.0 * k as f64, 300.0)], k * 33);
            last_id = out[0].track_id;
        }
        assert!(last_id.is_some());
    }

    #[test]
    fn teleporting_player_founds_new_identity() {
        let mut tracker = FootballTracker::new(test_calibration(), 30.0);
        for k in 0..5 {
            tracker.update(&[player(100.0, 300.0)], k * 33);
        }
        // 500 px (50 m) away within 33 ms ⇒ ~1500 m/s, far beyond the envelope,
        // so the association gate refuses the match and the old ID is not
        // teleported onto the far detection.
        let out = tracker.update(&[player(600.0, 300.0)], 5 * 33);
        assert_eq!(out.len(), 1);
        // First frame of a new track is not yet activated → no ID on the far box.
        assert_eq!(out[0].track_id, None);
    }

    #[test]
    fn output_preserves_input_order_and_bbox() {
        let mut tracker = FootballTracker::new(test_calibration(), 30.0);
        let dets = [player(100.0, 300.0), player(400.0, 300.0)];
        let out = tracker.update(&dets, 0);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].bbox_xywh, dets[0].bbox_xywh);
        assert_eq!(out[1].bbox_xywh, dets[1].bbox_xywh);
    }
}
