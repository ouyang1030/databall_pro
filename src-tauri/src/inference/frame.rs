//! Decoded-frame container + model preprocessing.
//!
//! Mirrors the Python sidecar's `detector._preprocess` /
//! `auto_calibrate_tvcalib._preprocess` exactly: straight (non-letterboxed)
//! bilinear resize → BGR→RGB → /255 → ImageNet mean/std → NCHW f32. Both
//! shipped models were trained with this pipeline, so any deviation here is a
//! silent accuracy regression — resist "improving" it without retraining.

/// ImageNet channel statistics (RGB order), matching both models' training.
pub const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
pub const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

/// An 8-bit BGR frame (row-major, tightly packed — `data.len() == w * h * 3`).
/// BGR because that's what FFmpeg's `bgr24` rawvideo output and the Python
/// pipeline (OpenCV-native) both use; conversion to RGB happens once, inside
/// [`BgrFrame::to_imagenet_nchw`].
#[derive(Clone)]
pub struct BgrFrame {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

impl BgrFrame {
    /// Construct after validating the buffer length — a truncated FFmpeg pipe
    /// read otherwise turns into an out-of-bounds panic deep in resize code.
    pub fn new(width: usize, height: usize, data: Vec<u8>) -> Result<Self, String> {
        let expected = width * height * 3;
        if data.len() != expected {
            return Err(format!(
                "BGR frame buffer is {} bytes, expected {expected} ({width}×{height}×3)",
                data.len()
            ));
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    /// Mean intensity over all bytes — the near-black-leader-frame test the
    /// calibration sampler uses (`mean < 12` ⇒ treat as black).
    pub fn mean_intensity(&self) -> f64 {
        if self.data.is_empty() {
            return 0.0;
        }
        self.data.iter().map(|&b| b as u64).sum::<u64>() as f64 / self.data.len() as f64
    }

    /// Bilinear resize with OpenCV's pixel-center convention
    /// (`src = (dst + 0.5) * scale − 0.5`), so outputs stay comparable with
    /// the Python pipeline's `cv2.resize(..., INTER_LINEAR)`.
    pub fn resize_bilinear(&self, dst_w: usize, dst_h: usize) -> BgrFrame {
        if dst_w == self.width && dst_h == self.height {
            return self.clone();
        }
        let (src_w, src_h) = (self.width, self.height);
        let scale_x = src_w as f32 / dst_w as f32;
        let scale_y = src_h as f32 / dst_h as f32;
        let mut out = vec![0u8; dst_w * dst_h * 3];

        for dy in 0..dst_h {
            let sy = ((dy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, (src_h - 1) as f32);
            let y0 = sy.floor() as usize;
            let y1 = (y0 + 1).min(src_h - 1);
            let fy = sy - y0 as f32;
            for dx in 0..dst_w {
                let sx = ((dx as f32 + 0.5) * scale_x - 0.5).clamp(0.0, (src_w - 1) as f32);
                let x0 = sx.floor() as usize;
                let x1 = (x0 + 1).min(src_w - 1);
                let fx = sx - x0 as f32;

                let base_dst = (dy * dst_w + dx) * 3;
                for c in 0..3 {
                    let p00 = self.data[(y0 * src_w + x0) * 3 + c] as f32;
                    let p01 = self.data[(y0 * src_w + x1) * 3 + c] as f32;
                    let p10 = self.data[(y1 * src_w + x0) * 3 + c] as f32;
                    let p11 = self.data[(y1 * src_w + x1) * 3 + c] as f32;
                    let top = p00 + (p01 - p00) * fx;
                    let bottom = p10 + (p11 - p10) * fx;
                    out[base_dst + c] = (top + (bottom - top) * fy).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
        BgrFrame {
            width: dst_w,
            height: dst_h,
            data: out,
        }
    }

    /// Full model preprocess: resize to `target_w × target_h` (straight
    /// stretch, no letterbox — both models were trained that way), BGR→RGB,
    /// /255, ImageNet-normalize, NCHW. Returns the flat `[1, 3, H, W]` tensor
    /// data ready for `ort`.
    pub fn to_imagenet_nchw(&self, target_w: usize, target_h: usize) -> Vec<f32> {
        let resized = self.resize_bilinear(target_w, target_h);
        let plane = target_w * target_h;
        let mut chw = vec![0.0f32; 3 * plane];
        for i in 0..plane {
            // data is BGR; channel order in the tensor is RGB.
            let b = resized.data[i * 3] as f32 / 255.0;
            let g = resized.data[i * 3 + 1] as f32 / 255.0;
            let r = resized.data[i * 3 + 2] as f32 / 255.0;
            chw[i] = (r - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
            chw[plane + i] = (g - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
            chw[2 * plane + i] = (b - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
        }
        chw
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: usize, height: usize, bgr: [u8; 3]) -> BgrFrame {
        let mut data = Vec::with_capacity(width * height * 3);
        for _ in 0..width * height {
            data.extend_from_slice(&bgr);
        }
        BgrFrame::new(width, height, data).unwrap()
    }

    #[test]
    fn new_rejects_wrong_buffer_length() {
        assert!(BgrFrame::new(4, 4, vec![0u8; 47]).is_err());
        assert!(BgrFrame::new(4, 4, vec![0u8; 48]).is_ok());
    }

    #[test]
    fn mean_intensity_of_solid_frame() {
        let f = solid(8, 8, [10, 20, 30]);
        assert!((f.mean_intensity() - 20.0).abs() < 1e-9);
    }

    #[test]
    fn resize_preserves_solid_color() {
        let f = solid(10, 6, [50, 100, 150]);
        let r = f.resize_bilinear(23, 17);
        assert_eq!(r.width, 23);
        assert_eq!(r.height, 17);
        assert!(r.data.chunks(3).all(|px| px == [50, 100, 150]));
    }

    #[test]
    fn resize_interpolates_between_halves() {
        // Left half black, right half white; the horizontal midline of a
        // downscale must land strictly between the two.
        let width = 8;
        let height = 4;
        let mut data = vec![0u8; width * height * 3];
        for y in 0..height {
            for x in width / 2..width {
                for c in 0..3 {
                    data[(y * width + x) * 3 + c] = 255;
                }
            }
        }
        let f = BgrFrame::new(width, height, data).unwrap();
        // 8→3 puts dst col 1 at src x = (1.5 × 8/3) − 0.5 = 3.5 — exactly
        // astride the black/white seam, so the sample must blend both.
        let r = f.resize_bilinear(3, 4);
        let mid = r.data[(3 + 1) * 3]; // row 1, col 1
        assert!(
            mid > 0 && mid < 255,
            "expected interpolated value, got {mid}"
        );
    }

    #[test]
    fn imagenet_nchw_normalizes_channels_independently() {
        // Solid BGR (255, 0, 0) = pure blue ⇒ R=0, G=0, B=1 after /255.
        let f = solid(4, 4, [255, 0, 0]);
        let t = f.to_imagenet_nchw(4, 4);
        let plane = 16;
        let expect_r = (0.0 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
        let expect_g = (0.0 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
        let expect_b = (1.0 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
        assert!((t[0] - expect_r).abs() < 1e-6);
        assert!((t[plane] - expect_g).abs() < 1e-6);
        assert!((t[2 * plane] - expect_b).abs() < 1e-6);
    }

    #[test]
    fn imagenet_nchw_has_model_input_layout() {
        let f = solid(6, 5, [1, 2, 3]);
        let t = f.to_imagenet_nchw(10, 8);
        assert_eq!(t.len(), 3 * 10 * 8);
    }
}
