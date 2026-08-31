//! Jersey-colour appearance descriptor — the cue that resolves an association
//! the geometry cannot decide.
//!
//! # Why a histogram and not a mean colour
//!
//! The obvious cheap descriptor is the mean BGR of the box, and it does not
//! work: it averages shirt, shorts, skin, and grass into a mud colour whose
//! distance between two *different* players is smaller than its own
//! frame-to-frame variation under shadow. A histogram over a masked torso patch
//! keeps the shirt's colour *distribution* instead of collapsing it, and
//! degrades gracefully when part of the patch is occluded — the surviving bins
//! still describe the shirt.
//!
//! # Why there are achromatic bins
//!
//! [`HUE_BINS`] alone would put white, black, and grey kits — all common — into
//! whichever hue bin sensor noise happened to pick, making three very different
//! shirts indistinguishable and, worse, *randomly* distinguishable frame to
//! frame. Pixels without meaningful chroma are therefore binned by brightness
//! into [`ACHROMATIC_BINS`] instead of by hue.
//!
//! # Reliability is part of the descriptor
//!
//! A half-occluded, tiny, or shadowed box still produces a histogram. Without a
//! reliability figure the tracker would trust that histogram exactly as much as
//! a clean one, which is how an appearance cue turns into a confident ID swap.
//! So every descriptor carries the fraction of its patch that survived masking
//! and the number of pixels behind it, and [`Appearance::is_usable`] is checked
//! before any decision is taken on it.

use super::frame::BgrFrame;

/// Hue bins, spanning 0–360° at 30° each. Twelve is the coarsest quantization
/// that still separates the kit colours that actually collide in football —
/// red/orange, blue/purple, yellow/green — while staying wide enough that
/// white-balance drift and shadow do not walk a shirt into the neighbouring bin.
pub const HUE_BINS: usize = 12;
/// Brightness bins for pixels with no meaningful chroma: dark, mid, light.
/// Three, because the kits they exist for are black, grey, and white.
pub const ACHROMATIC_BINS: usize = 3;
/// Descriptor length.
pub const APPEARANCE_BINS: usize = HUE_BINS + ACHROMATIC_BINS;

/// Torso window as a fraction of the box, measured from the top-left.
///
/// The horizontal inset drops the outer fifth on each side, which on a tight
/// detection is mostly grass and on a loose one is the *neighbouring* player —
/// precisely the player this descriptor exists to tell us apart from. The
/// vertical band starts below the head (skin and hair dominate the small boxes
/// this must work on) and stops at the waist, because shorts are frequently a
/// different colour from the shirt and, in an away kit, a different colour
/// scheme entirely. Sleeves fall inside the window and that is intended — they
/// are shirt-coloured.
const TORSO_X_INSET: f64 = 0.20;
const TORSO_Y_TOP: f64 = 0.15;
const TORSO_Y_BOTTOM: f64 = 0.50;

/// Cap on sampled positions per axis. The torso window is a fixed *fraction* of
/// the box, so a 4K close-up would otherwise sample tens of thousands of pixels
/// for a descriptor that a couple of hundred already saturate. Striding bounds
/// the per-detection cost regardless of box size: measured at **0.05 ms per
/// frame** for 25 boxes spanning 20 px to 200 px wide (release build, see the
/// ignored `appearance_sampling_cost_per_frame` probe), against an RF-DETR pass
/// of tens of milliseconds — three orders of magnitude of headroom.
const MAX_SAMPLES_PER_AXIS: usize = 16;
/// Fewest surviving pixels a descriptor can be built from. Below this the
/// histogram is dominated by whichever handful of pixels the stride landed on.
const MIN_ROI_PIXELS: u32 = 24;
/// Fraction of the sampled window that must survive masking for the descriptor
/// to be usable. A box that is mostly grass or mostly shadow is a box we cannot
/// see the shirt in, whatever colours came back.
const MIN_VALID_FRACTION: f32 = 0.35;

/// Saturation and value above which a pixel is treated as chromatic and binned
/// by hue. Below either, hue is numerically unstable (it is a ratio of small
/// differences) and the pixel goes to an achromatic bin instead.
const MIN_CHROMA_S: f32 = 0.25;
const MIN_CHROMA_V: f32 = 0.15;
/// Value below which a pixel carries no colour information at all and is
/// dropped rather than binned. This is in tension with black kits, deliberately
/// resolved in favour of dropping: 0.12 is ≈31/255, darker than a black shirt in
/// daylight (~0.15–0.30) but typical of deep shadow, so a black shirt still
/// bins as `dark` while a shadowed patch of anything is discarded.
const SHADOW_FLOOR_V: f32 = 0.12;
/// Hue band and minimum saturation identifying pitch grass, which is masked out.
///
/// A green *kit* is masked out along with the grass, which sounds like a bug and
/// is the safe failure: such a descriptor comes back with low reliability, is
/// rejected as unusable, and the tracker abstains exactly as it would with no
/// appearance cue. The alternative — letting grass into the histogram — makes
/// every player on the pitch look alike, which is a failure with no safe side.
const GRASS_HUE_MIN: f32 = 65.0;
const GRASS_HUE_MAX: f32 = 170.0;
const GRASS_MIN_S: f32 = 0.30;

/// Normalized colour histogram of one detection's torso, plus how much of the
/// sampled window it was actually built from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Appearance {
    /// Sums to 1 over the surviving pixels (all-zero when none survived).
    pub hist: [f32; APPEARANCE_BINS],
    /// Surviving fraction of the sampled window, in `[0, 1]`.
    pub reliability: f32,
    /// Surviving pixel count behind the histogram.
    pub pixels: u32,
}

impl Appearance {
    /// Whether this descriptor may be used to decide anything. Both floors
    /// matter: `pixels` rejects a patch too small to have a distribution,
    /// `reliability` rejects a patch we mostly could not see the shirt in.
    pub fn is_usable(&self) -> bool {
        self.pixels >= MIN_ROI_PIXELS && self.reliability >= MIN_VALID_FRACTION
    }

    /// Bhattacharyya coefficient, `[0, 1]`, 1 = identical.
    ///
    /// Chosen over χ² or KL for being bounded, symmetric, and free of
    /// divide-by-zero on empty bins — a masked histogram has many. Both sides
    /// are normalized, so descriptors built from different pixel counts stay
    /// comparable, which matters because the arbitration compares two
    /// similarities against each other rather than against an absolute scale.
    pub fn similarity(&self, other: &Appearance) -> f64 {
        self.hist
            .iter()
            .zip(other.hist.iter())
            .map(|(&p, &q)| ((p as f64) * (q as f64)).sqrt())
            .sum::<f64>()
            .clamp(0.0, 1.0)
    }

    /// Exponential moving average toward an observation, renormalized.
    /// `reliability` is blended the same way; `pixels` takes the observation's,
    /// since only usable observations are ever blended in.
    pub fn blend(&self, obs: &Appearance, alpha: f32) -> Appearance {
        let a = alpha.clamp(0.0, 1.0);
        let mut hist = [0.0f32; APPEARANCE_BINS];
        for (i, slot) in hist.iter_mut().enumerate() {
            *slot = self.hist[i] * (1.0 - a) + obs.hist[i] * a;
        }
        normalize(&mut hist);
        Appearance {
            hist,
            reliability: self.reliability * (1.0 - a) + obs.reliability * a,
            pixels: obs.pixels,
        }
    }
}

/// Sample the torso of one detection.
///
/// `tlbr_source` is in **source** pixels (what [`super::detector::Detection`]
/// carries), while `frame` is at the decoder's processed resolution;
/// `scale = source_dim / processed_dim` maps between them — the same factor
/// `FootballDetector::detect` is given.
///
/// `None` when the torso window is too small to sample at all; otherwise a
/// descriptor that reports its own reliability, which may still be unusable.
pub fn sample(frame: &BgrFrame, tlbr_source: [f64; 4], scale: f64) -> Option<Appearance> {
    if frame.width == 0 || frame.height == 0 || scale <= 0.0 {
        return None;
    }
    let [sx1, sy1, sx2, sy2] = tlbr_source;
    let (bw, bh) = (sx2 - sx1, sy2 - sy1);
    if !(bw > 0.0 && bh > 0.0) {
        return None;
    }

    // Box → frame coordinates, then the torso window inside it.
    let to_frame_x = |v: f64| (v / scale).clamp(0.0, (frame.width - 1) as f64);
    let to_frame_y = |v: f64| (v / scale).clamp(0.0, (frame.height - 1) as f64);
    let x0 = to_frame_x(sx1 + bw * TORSO_X_INSET).floor() as usize;
    let x1 = to_frame_x(sx2 - bw * TORSO_X_INSET).ceil() as usize;
    let y0 = to_frame_y(sy1 + bh * TORSO_Y_TOP).floor() as usize;
    let y1 = to_frame_y(sy1 + bh * TORSO_Y_BOTTOM).ceil() as usize;
    let (cols, rows) = (x1.saturating_sub(x0), y1.saturating_sub(y0));
    if cols == 0 || rows == 0 {
        return None;
    }
    let stride_x = cols.div_ceil(MAX_SAMPLES_PER_AXIS).max(1);
    let stride_y = rows.div_ceil(MAX_SAMPLES_PER_AXIS).max(1);
    if cols.div_ceil(stride_x) * rows.div_ceil(stride_y) < MIN_ROI_PIXELS as usize {
        return None;
    }

    let mut hist = [0.0f32; APPEARANCE_BINS];
    let (mut sampled, mut valid) = (0u32, 0u32);
    for y in (y0..y1).step_by(stride_y) {
        for x in (x0..x1).step_by(stride_x) {
            sampled += 1;
            let i = (y * frame.width + x) * 3;
            let (h, s, v) = bgr_to_hsv(frame.data[i], frame.data[i + 1], frame.data[i + 2]);
            let Some(bin) = bin_of(h, s, v) else { continue };
            hist[bin] += 1.0;
            valid += 1;
        }
    }
    normalize(&mut hist);
    Some(Appearance {
        hist,
        reliability: if sampled == 0 {
            0.0
        } else {
            valid as f32 / sampled as f32
        },
        pixels: valid,
    })
}

/// Which bin one pixel belongs in, or `None` if it is masked out (grass or
/// deep shadow).
fn bin_of(h: f32, s: f32, v: f32) -> Option<usize> {
    if v < SHADOW_FLOOR_V {
        return None;
    }
    if s >= GRASS_MIN_S && (GRASS_HUE_MIN..=GRASS_HUE_MAX).contains(&h) {
        return None;
    }
    if s >= MIN_CHROMA_S && v >= MIN_CHROMA_V {
        let bin = (h / 360.0 * HUE_BINS as f32) as usize;
        return Some(bin.min(HUE_BINS - 1));
    }
    // Achromatic: bin by brightness so black / grey / white stay distinct.
    let level = (v * ACHROMATIC_BINS as f32) as usize;
    Some(HUE_BINS + level.min(ACHROMATIC_BINS - 1))
}

/// BGR bytes → `(hue 0–360, saturation 0–1, value 0–1)`.
fn bgr_to_hsv(b: u8, g: u8, r: u8) -> (f32, f32, f32) {
    let (bf, gf, rf) = (b as f32 / 255.0, g as f32 / 255.0, r as f32 / 255.0);
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let delta = max - min;
    if delta <= f32::EPSILON {
        return (0.0, 0.0, max);
    }
    let h = if max == rf {
        60.0 * (((gf - bf) / delta).rem_euclid(6.0))
    } else if max == gf {
        60.0 * ((bf - rf) / delta + 2.0)
    } else {
        60.0 * ((rf - gf) / delta + 4.0)
    };
    (h.rem_euclid(360.0), delta / max, max)
}

fn normalize(hist: &mut [f32; APPEARANCE_BINS]) {
    let total: f32 = hist.iter().sum();
    if total > 0.0 {
        for slot in hist.iter_mut() {
            *slot /= total;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A frame filled with one BGR colour, big enough that a full-frame box
    /// clears the sampling floors.
    fn solid(b: u8, g: u8, r: u8) -> BgrFrame {
        let (w, h) = (60usize, 120usize);
        let mut data = Vec::with_capacity(w * h * 3);
        for _ in 0..(w * h) {
            data.extend_from_slice(&[b, g, r]);
        }
        BgrFrame::new(w, h, data).unwrap()
    }

    fn full_box(frame: &BgrFrame) -> [f64; 4] {
        [0.0, 0.0, frame.width as f64, frame.height as f64]
    }

    fn describe(frame: &BgrFrame) -> Appearance {
        sample(frame, full_box(frame), 1.0).expect("frame is large enough to sample")
    }

    #[test]
    fn distinct_kit_colours_are_far_apart() {
        let red = describe(&solid(30, 30, 200));
        let blue = describe(&solid(200, 30, 30));
        assert!(red.is_usable() && blue.is_usable());
        assert!(
            red.similarity(&blue) < 0.2,
            "red vs blue similarity {}",
            red.similarity(&blue)
        );
    }

    #[test]
    fn same_kit_under_brightness_shift_stays_similar() {
        // Same hue, ~35% darker — a player running into shade.
        let sunlit = describe(&solid(40, 40, 220));
        let shaded = describe(&solid(26, 26, 143));
        assert!(
            sunlit.similarity(&shaded) > 0.8,
            "shadow broke the descriptor: {}",
            sunlit.similarity(&shaded)
        );
    }

    #[test]
    fn white_and_black_kits_are_distinguishable() {
        // The achromatic-bin regression: a hue-only descriptor puts both of
        // these in whichever hue bin the noise picked.
        let white = describe(&solid(240, 240, 240));
        let black = describe(&solid(45, 45, 45));
        assert!(white.is_usable() && black.is_usable());
        assert!(
            white.similarity(&black) < 0.2,
            "white vs black similarity {}",
            white.similarity(&black)
        );
    }

    #[test]
    fn grey_sits_between_white_and_black() {
        let grey = describe(&solid(130, 130, 130));
        let white = describe(&solid(240, 240, 240));
        let black = describe(&solid(45, 45, 45));
        assert!(grey.similarity(&white) < 0.2);
        assert!(grey.similarity(&black) < 0.2);
    }

    #[test]
    fn all_grass_patch_is_unusable() {
        // Pitch green: everything is masked, so nothing survives.
        let grass = describe(&solid(60, 140, 60));
        assert_eq!(grass.pixels, 0);
        assert!(!grass.is_usable(), "grass passed as a shirt colour");
    }

    #[test]
    fn deep_shadow_is_unusable() {
        let shadow = describe(&solid(10, 10, 10));
        assert!(!shadow.is_usable());
    }

    #[test]
    fn half_masked_patch_reports_reduced_reliability() {
        // Left half shirt-red, right half grass.
        let (w, h) = (60usize, 120usize);
        let mut data = Vec::with_capacity(w * h * 3);
        for _ in 0..h {
            for x in 0..w {
                if x < w / 2 {
                    data.extend_from_slice(&[30, 30, 200]);
                } else {
                    data.extend_from_slice(&[60, 140, 60]);
                }
            }
        }
        let frame = BgrFrame::new(w, h, data).unwrap();
        let half = sample(&frame, full_box(&frame), 1.0).unwrap();
        assert!(
            half.reliability > 0.35 && half.reliability < 0.75,
            "reliability {}",
            half.reliability
        );
        // What did survive is still the shirt.
        assert!(half.similarity(&describe(&solid(30, 30, 200))) > 0.9);
    }

    #[test]
    fn box_too_small_to_sample_yields_none() {
        let frame = solid(30, 30, 200);
        assert!(sample(&frame, [0.0, 0.0, 6.0, 10.0], 1.0).is_none());
    }

    #[test]
    fn degenerate_box_yields_none() {
        let frame = solid(30, 30, 200);
        assert!(sample(&frame, [10.0, 10.0, 10.0, 10.0], 1.0).is_none());
    }

    #[test]
    fn source_box_is_mapped_through_scale() {
        // Frame is the processed resolution; the box arrives in source pixels,
        // so at scale 2 a full-frame box is twice the frame's dimensions.
        let frame = solid(30, 30, 200);
        let scaled = sample(
            &frame,
            [
                0.0,
                0.0,
                frame.width as f64 * 2.0,
                frame.height as f64 * 2.0,
            ],
            2.0,
        )
        .unwrap();
        assert_eq!(scaled.hist, describe(&frame).hist);
    }

    #[test]
    fn blend_moves_toward_the_observation_and_stays_normalized() {
        let red = describe(&solid(30, 30, 200));
        let blue = describe(&solid(200, 30, 30));
        let blended = red.blend(&blue, 0.25);
        assert!((blended.hist.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        assert!(blended.similarity(&red) > blended.similarity(&blue));
        assert!(blended.similarity(&red) < 1.0);
    }

    /// What one frame of descriptors actually costs, against the RF-DETR pass
    /// it rides along with (tens of milliseconds). Ignored by default — run it
    /// with `cargo test -- --ignored --nocapture appearance_sampling_cost`
    /// after touching the ROI or the stride.
    #[test]
    #[ignore = "timing probe, not an assertion"]
    fn appearance_sampling_cost_per_frame() {
        // A 1080p processed frame with a typical crowd of 25 players.
        let (w, h) = (1920usize, 1080usize);
        let mut data = Vec::with_capacity(w * h * 3);
        for i in 0..(w * h) {
            let v = (i % 200) as u8;
            data.extend_from_slice(&[v, 140, 60]);
        }
        let frame = BgrFrame::new(w, h, data).unwrap();
        // Boxes span the plausible range: a distant 20×48 up to a 4K-close-up
        // 200×480, which is where the stride has to earn its keep.
        let boxes: Vec<[f64; 4]> = (0..25)
            .map(|i| {
                let side = 20.0 + (i as f64) * 7.0;
                let (x, y) = (10.0 + i as f64 * 60.0, 10.0 + i as f64 * 30.0);
                [x, y, x + side, y + side * 2.4]
            })
            .collect();

        let start = std::time::Instant::now();
        const FRAMES: u32 = 100;
        let mut taken = 0;
        for _ in 0..FRAMES {
            for b in &boxes {
                if sample(&frame, *b, 1.0).is_some() {
                    taken += 1;
                }
            }
        }
        let per_frame = start.elapsed().as_secs_f64() / FRAMES as f64 * 1000.0;
        println!(
            "appearance sampling: {per_frame:.3} ms/frame for {} boxes ({taken} descriptors over {FRAMES} frames)",
            boxes.len()
        );
    }

    #[test]
    fn hue_wraps_without_landing_out_of_range() {
        // Pure red sits on the 0/360 seam — the classic off-by-one bin panic.
        for (b, g, r) in [(0, 0, 255), (0, 255, 0), (255, 0, 0), (0, 128, 255)] {
            let (h, s, v) = bgr_to_hsv(b, g, r);
            assert!((0.0..360.0).contains(&h), "hue {h} out of range");
            if let Some(bin) = bin_of(h, s, v) {
                assert!(bin < APPEARANCE_BINS);
            }
        }
    }
}
