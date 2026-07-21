//! Scene-cut detection — port of the sidecar's `scene_cut.py`.
//!
//! Heuristic: sample one frame every `stride` frames, build an HSV histogram,
//! compare consecutive samples with the alternative chi-square distance
//! (`cv2.HISTCMP_CHISQR_ALT`: `2·Σ (a−b)²/(a+b)`), and report timestamps
//! where the distance exceeds the threshold. Warn-only precision: false
//! positives on busy crowd scenes are acceptable, the user reviews the list.

use std::path::Path;

use self::mask_histogram::hsv_histogram_l1;
use super::frame::BgrFrame;
use super::video::{FrameStream, DEFAULT_TARGET_MAX_DIM};
use super::InferenceResult;

const DEFAULT_STRIDE: u32 = 10;
/// Two cuts closer than this are one transition.
const MIN_CUT_GAP_SECONDS: f64 = 0.5;

/// Return timestamps (seconds) of detected cuts.
pub fn detect_scene_cuts(
    ffmpeg: &Path,
    video_path: &Path,
    threshold: f32,
) -> InferenceResult<Vec<f64>> {
    // Scene cuts only compare HSV histograms — no calibration coordinates —
    // so decode the given file as-is (no proxy resolution, no scale override).
    let stream = FrameStream::open(
        ffmpeg,
        video_path,
        DEFAULT_STRIDE,
        DEFAULT_TARGET_MAX_DIM,
        None,
    )?;
    let mut prev_hist: Option<Vec<f32>> = None;
    let mut prev_cut_ts = 0.0f64;
    let mut cuts: Vec<f64> = Vec::new();

    for frame in stream {
        let frame = frame?;
        let hist = hsv_histogram_l1(&frame.image);
        let ts_seconds = frame.ts_ms as f64 / 1000.0;
        if let Some(prev) = &prev_hist {
            let dist = chi_square_alt(prev, &hist);
            if dist > threshold as f64 && (ts_seconds - prev_cut_ts) > MIN_CUT_GAP_SECONDS {
                cuts.push((ts_seconds * 1000.0).round() / 1000.0);
                prev_cut_ts = ts_seconds;
            }
        }
        prev_hist = Some(hist);
    }
    Ok(cuts)
}

/// `cv2.HISTCMP_CHISQR_ALT`: `2·Σ (a−b)² / (a+b)` over all bins.
pub fn chi_square_alt(a: &[f32], b: &[f32]) -> f64 {
    let mut acc = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let sum = (x + y) as f64;
        if sum > 0.0 {
            let d = (x - y) as f64;
            acc += d * d / sum;
        }
    }
    2.0 * acc
}

/// Small helper module so the histogram code is testable without a video.
pub mod mask_histogram {
    use super::super::field_calib::mask::bgr_to_hsv;
    use super::BgrFrame;

    pub const HIST_BINS: usize = 32;

    /// 3-D HSV histogram (32³ bins), L1-normalized — matches the Python
    /// `cv2.calcHist([hsv], [0,1,2], None, [32]*3, [0,180, 0,256, 0,256])`
    /// + `NORM_L1`.
    pub fn hsv_histogram_l1(frame: &BgrFrame) -> Vec<f32> {
        let hsv = bgr_to_hsv(&frame.data, frame.width, frame.height);
        let mut hist = vec![0.0f32; HIST_BINS * HIST_BINS * HIST_BINS];
        let n = frame.width * frame.height;
        for i in 0..n {
            // H ∈ [0,180) → bin via 32/180; S, V ∈ [0,256) → 32/256.
            let hb = ((hsv.h.data[i] as usize * HIST_BINS) / 180).min(HIST_BINS - 1);
            let sb = (hsv.s.data[i] as usize * HIST_BINS) / 256;
            let vb = (hsv.v.data[i] as usize * HIST_BINS) / 256;
            hist[(hb * HIST_BINS + sb) * HIST_BINS + vb] += 1.0;
        }
        let total: f32 = n as f32;
        for v in &mut hist {
            *v /= total;
        }
        hist
    }
}

#[cfg(test)]
mod tests {
    use super::mask_histogram::hsv_histogram_l1;
    use super::*;

    fn solid_frame(bgr: [u8; 3]) -> BgrFrame {
        let mut data = Vec::with_capacity(64 * 48 * 3);
        for _ in 0..64 * 48 {
            data.extend_from_slice(&bgr);
        }
        BgrFrame::new(64, 48, data).unwrap()
    }

    #[test]
    fn identical_frames_have_zero_distance() {
        let a = hsv_histogram_l1(&solid_frame([40, 140, 60]));
        let b = hsv_histogram_l1(&solid_frame([40, 140, 60]));
        assert_eq!(chi_square_alt(&a, &b), 0.0);
    }

    #[test]
    fn hard_cut_scores_far_above_threshold() {
        // Green pitch → blue-ish studio: completely disjoint histograms score
        // the theoretical max for L1-normalized inputs (2·Σ = 4).
        let a = hsv_histogram_l1(&solid_frame([40, 140, 60]));
        let b = hsv_histogram_l1(&solid_frame([180, 60, 30]));
        let d = chi_square_alt(&a, &b);
        assert!(d > 1.0, "distance {d}");
    }

    #[test]
    fn histogram_is_l1_normalized() {
        let h = hsv_histogram_l1(&solid_frame([10, 200, 90]));
        let sum: f32 = h.iter().sum();
        assert!((sum - 1.0).abs() < 1e-4, "sum {sum}");
    }
}
