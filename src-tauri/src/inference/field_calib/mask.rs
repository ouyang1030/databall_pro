//! Pure-Rust image primitives for the classical calibration path — the
//! OpenCV subset `auto_calibrate_lines.py` / `auto_calibrate_cv.py` used:
//! HSV conversion, disk morphology, connected components, Otsu, and an exact
//! Euclidean distance transform.
//!
//! Known deviations from OpenCV, all benign for this use:
//! * Disk structuring elements are rasterized as true circles; cv2's
//!   `MORPH_ELLIPSE` rasterization differs by an edge pixel here and there.
//! * The distance transform is the exact Felzenszwalb-Huttenlocher EDT,
//!   slightly *more* accurate than cv2's 3×3 chamfer approximation
//!   (`DIST_L2, maskSize=3`); the chamfer cost truncates at 8 px anyway.

/// Single-channel 8-bit image, row-major.
#[derive(Clone)]
pub struct GrayImage {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

impl GrayImage {
    pub fn zeros(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            data: vec![0; width * height],
        }
    }

    #[inline]
    pub fn at(&self, x: usize, y: usize) -> u8 {
        self.data[y * self.width + x]
    }

    pub fn count_nonzero(&self) -> usize {
        self.data.iter().filter(|&&v| v != 0).count()
    }
}

/// HSV planes in OpenCV's 8-bit convention (H ∈ [0, 180), S/V ∈ [0, 255]).
pub struct HsvPlanes {
    pub h: GrayImage,
    pub s: GrayImage,
    pub v: GrayImage,
}

/// BGR bytes → OpenCV-convention HSV planes.
pub fn bgr_to_hsv(bgr: &[u8], width: usize, height: usize) -> HsvPlanes {
    let mut h = GrayImage::zeros(width, height);
    let mut s = GrayImage::zeros(width, height);
    let mut v = GrayImage::zeros(width, height);
    for (i, px) in bgr.chunks_exact(3).enumerate() {
        let (b, g, r) = (px[0] as f32, px[1] as f32, px[2] as f32);
        let max = b.max(g).max(r);
        let min = b.min(g).min(r);
        let delta = max - min;
        v.data[i] = max as u8;
        s.data[i] = if max > 0.0 {
            (255.0 * delta / max).round() as u8
        } else {
            0
        };
        let hue = if delta <= 0.0 {
            0.0
        } else if max == r {
            30.0 * (g - b) / delta
        } else if max == g {
            60.0 + 30.0 * (b - r) / delta
        } else {
            120.0 + 30.0 * (r - g) / delta
        };
        let hue = if hue < 0.0 { hue + 180.0 } else { hue };
        h.data[i] = (hue.round() as i32).clamp(0, 179) as u8;
    }
    HsvPlanes { h, s, v }
}

/// Per-channel inclusive range test over HSV planes → 0/255 mask
/// (`cv2.inRange` equivalent).
pub fn hsv_in_range(hsv: &HsvPlanes, lower: [u8; 3], upper: [u8; 3]) -> GrayImage {
    let mut out = GrayImage::zeros(hsv.h.width, hsv.h.height);
    for i in 0..out.data.len() {
        let inside = hsv.h.data[i] >= lower[0]
            && hsv.h.data[i] <= upper[0]
            && hsv.s.data[i] >= lower[1]
            && hsv.s.data[i] <= upper[1]
            && hsv.v.data[i] >= lower[2]
            && hsv.v.data[i] <= upper[2];
        out.data[i] = if inside { 255 } else { 0 };
    }
    out
}

/// BGR → 8-bit grayscale with OpenCV's Rec.601 weights.
pub fn bgr_to_gray(bgr: &[u8], width: usize, height: usize) -> GrayImage {
    let mut out = GrayImage::zeros(width, height);
    for (i, px) in bgr.chunks_exact(3).enumerate() {
        let y = 0.114 * px[0] as f32 + 0.587 * px[1] as f32 + 0.299 * px[2] as f32;
        out.data[i] = y.round().clamp(0.0, 255.0) as u8;
    }
    out
}

// ─── Disk morphology ─────────────────────────────────────────────────────────
//
// A disk kernel decomposes into one horizontal span per row offset; erosion is
// then `min over dy of (row y+dy eroded horizontally by span(dy))`.
// `kernel_size` matches `cv2.getStructuringElement(MORPH_ELLIPSE, (k, k))`
// sizing (radius k/2).
//
// The horizontal pass is a per-row power-of-two pyramid shared by every span
// width: level `p` holds the extremum of each run of `p` pixels, and a window
// of width `w` is the extremum of two overlapping level-`p` runs (`p` = the
// largest power of two ≤ `w`). min/max is idempotent, so the overlap is exact.
// Rows are padded with the operation's neutral value, which is what "a window
// clamped to the row" means. Rows flow through a ring of `2r + 1` horizontal
// results, so the vertical combine never touches a full-image buffer.
//
// Every output byte must equal the original deque implementation, kept as
// `reference` in the tests: calibration quality rests on these masks, and a
// speed-up is only acceptable if it changes nothing.

fn disk_spans(kernel_size: usize) -> Vec<(i64, usize)> {
    let r = (kernel_size / 2) as i64;
    let mut spans = Vec::new();
    for dy in -r..=r {
        let half = ((r * r - dy * dy) as f64).sqrt().floor() as usize;
        spans.push((dy, 2 * half + 1));
    }
    spans
}

/// Branch-free extremum, resolved at compile time so the slice loops
/// vectorize.
#[inline(always)]
fn extremum<const MAX: bool>(a: u8, b: u8) -> u8 {
    if MAX {
        a.max(b)
    } else {
        a.min(b)
    }
}

/// `dst[i] = extremum(a[i], b[i])` over equal-length slices.
#[inline(always)]
fn extremum_into<const MAX: bool>(dst: &mut [u8], a: &[u8], b: &[u8]) {
    for (d, (x, y)) in dst.iter_mut().zip(a.iter().zip(b)) {
        *d = extremum::<MAX>(*x, *y);
    }
}

fn morph_disk<const MAX: bool>(src: &GrayImage, kernel_size: usize) -> GrayImage {
    let (w, h) = (src.width, src.height);
    let spans = disk_spans(kernel_size);
    let pad = kernel_size / 2;
    let padded_w = w + 2 * pad;
    let neutral = if MAX { u8::MIN } else { u8::MAX };

    let mut widths: Vec<usize> = spans.iter().map(|&(_, span_w)| span_w).collect();
    widths.sort_unstable();
    widths.dedup();
    let slot_of: Vec<usize> = spans
        .iter()
        .map(|&(_, span_w)| widths.binary_search(&span_w).unwrap_or(0))
        .collect();
    let widest = widths.last().copied().unwrap_or(1);

    // levels[l][x] = extremum of padded[x .. x + 2^l]; the padding of level 0
    // is written once and stays neutral.
    let mut levels: Vec<Vec<u8>> = Vec::new();
    while levels.is_empty() || (1usize << levels.len()) <= widest {
        levels.push(vec![neutral; padded_w]);
    }

    // Horizontal results for the last `2 * pad + 1` rows, one slot per width.
    let ring_rows = 2 * pad + 1;
    let row_stride = widths.len() * w;
    let mut ring = vec![neutral; ring_rows * row_stride];

    let mut out = GrayImage::zeros(w, h);
    for y in 0..h + pad {
        if y < h {
            levels[0][pad..pad + w].copy_from_slice(&src.data[y * w..(y + 1) * w]);
            for l in 1..levels.len() {
                let (built, rest) = levels.split_at_mut(l);
                let prev = &built[l - 1];
                let run = 1usize << l;
                let valid = padded_w + 1 - run;
                let half = run / 2;
                extremum_into::<MAX>(&mut rest[0][..valid], &prev[..valid], &prev[half..]);
            }
            let slots = &mut ring[(y % ring_rows) * row_stride..][..row_stride];
            // (`max(1)`: a zero-width image has no slots, and no chunks.)
            for (slot, &span_w) in slots.chunks_exact_mut(w.max(1)).zip(&widths) {
                let level = (usize::BITS - 1 - span_w.leading_zeros()) as usize;
                let run = 1usize << level;
                let start = pad - span_w / 2;
                let lv = &levels[level];
                extremum_into::<MAX>(
                    slot,
                    &lv[start..start + w],
                    &lv[start + span_w - run..][..w],
                );
            }
        }
        // Row `y - pad` now has every contributing row (y - 2·pad ..= y) in
        // the ring; rows outside the image contribute nothing.
        let Some(oy) = y.checked_sub(pad) else {
            continue;
        };
        let dst = &mut out.data[oy * w..(oy + 1) * w];
        dst.fill(neutral);
        for (&(dy, _), &slot) in spans.iter().zip(&slot_of) {
            let yy = oy as i64 + dy;
            if yy < 0 || yy >= h as i64 {
                continue;
            }
            let yy = yy as usize;
            let row = &ring[(yy % ring_rows) * row_stride + slot * w..][..w];
            for (d, s) in dst.iter_mut().zip(row) {
                *d = extremum::<MAX>(*d, *s);
            }
        }
    }
    out
}

pub fn dilate_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
    morph_disk::<true>(src, kernel_size)
}

pub fn erode_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
    morph_disk::<false>(src, kernel_size)
}

/// Morphological close (dilate → erode).
pub fn close_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
    erode_disk(&dilate_disk(src, kernel_size), kernel_size)
}

/// Morphological open (erode → dilate).
pub fn open_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
    dilate_disk(&erode_disk(src, kernel_size), kernel_size)
}

/// Grayscale top-hat: `src − open(src)` — isolates thin bright structures
/// (painted lines) narrower than the kernel.
pub fn tophat_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
    let opened = open_disk(src, kernel_size);
    let mut out = GrayImage::zeros(src.width, src.height);
    for i in 0..out.data.len() {
        out.data[i] = src.data[i].saturating_sub(opened.data[i]);
    }
    out
}

/// Otsu's threshold over the full image; returns the binarized 0/255 mask.
pub fn otsu_binarize(src: &GrayImage) -> GrayImage {
    let mut hist = [0u64; 256];
    for &v in &src.data {
        hist[v as usize] += 1;
    }
    let total = src.data.len() as f64;
    let sum_all: f64 = hist
        .iter()
        .enumerate()
        .map(|(v, &c)| v as f64 * c as f64)
        .sum();
    let mut sum_b = 0.0;
    let mut weight_b = 0.0;
    let mut best_between = -1.0;
    let mut threshold = 0u8;
    for (t, &count) in hist.iter().enumerate() {
        weight_b += count as f64;
        if weight_b == 0.0 {
            continue;
        }
        let weight_f = total - weight_b;
        if weight_f == 0.0 {
            break;
        }
        sum_b += t as f64 * count as f64;
        let mean_b = sum_b / weight_b;
        let mean_f = (sum_all - sum_b) / weight_f;
        let between = weight_b * weight_f * (mean_b - mean_f) * (mean_b - mean_f);
        if between > best_between {
            best_between = between;
            threshold = t as u8;
        }
    }
    let mut out = GrayImage::zeros(src.width, src.height);
    for i in 0..out.data.len() {
        out.data[i] = if src.data[i] > threshold { 255 } else { 0 };
    }
    out
}

/// Largest 4-connected nonzero component, hole-filled (equivalent to
/// `drawContours(..., FILLED)` on the largest external contour). Returns the
/// filled 0/255 mask and the component's raw pixel count (pre-fill area).
pub fn largest_component_filled(mask: &GrayImage) -> Option<(GrayImage, usize)> {
    let (w, h) = (mask.width, mask.height);
    let mut labels = vec![0u32; w * h];
    let mut next_label = 0u32;
    let mut best_label = 0u32;
    let mut best_count = 0usize;
    let mut stack: Vec<usize> = Vec::new();

    for start in 0..w * h {
        if mask.data[start] == 0 || labels[start] != 0 {
            continue;
        }
        next_label += 1;
        let mut count = 0usize;
        stack.push(start);
        labels[start] = next_label;
        while let Some(i) = stack.pop() {
            count += 1;
            for_each_neighbour4(i, w, h, |j| {
                if mask.data[j] != 0 && labels[j] == 0 {
                    labels[j] = next_label;
                    stack.push(j);
                }
            });
        }
        if count > best_count {
            best_count = count;
            best_label = next_label;
        }
    }
    if best_count == 0 {
        return None;
    }

    // Keep only the winning component…
    let mut filled = GrayImage::zeros(w, h);
    for (dst, &label) in filled.data.iter_mut().zip(labels.iter()) {
        if label == best_label {
            *dst = 255;
        }
    }
    // …then fill its holes: flood the background from the border; anything
    // unreached is enclosed and becomes foreground.
    let mut outside = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    let seed = |i: usize, outside: &mut Vec<bool>, stack: &mut Vec<usize>| {
        if filled.data[i] == 0 && !outside[i] {
            outside[i] = true;
            stack.push(i);
        }
    };
    for x in 0..w {
        seed(x, &mut outside, &mut stack);
        seed((h - 1) * w + x, &mut outside, &mut stack);
    }
    for y in 0..h {
        seed(y * w, &mut outside, &mut stack);
        seed(y * w + w - 1, &mut outside, &mut stack);
    }
    while let Some(i) = stack.pop() {
        for_each_neighbour4(i, w, h, |j| {
            if filled.data[j] == 0 && !outside[j] {
                outside[j] = true;
                stack.push(j);
            }
        });
    }
    for (dst, &is_outside) in filled.data.iter_mut().zip(outside.iter()) {
        if *dst == 0 && !is_outside {
            *dst = 255;
        }
    }
    Some((filled, best_count))
}

/// Call `visit` with each in-bounds 4-neighbour of pixel `i` in a `w`×`h`
/// row-major image: left, right, up, down.
#[inline]
fn for_each_neighbour4(i: usize, w: usize, h: usize, mut visit: impl FnMut(usize)) {
    let (x, y) = (i % w, i / w);
    if x > 0 {
        visit(i - 1);
    }
    if x + 1 < w {
        visit(i + 1);
    }
    if y > 0 {
        visit(i - w);
    }
    if y + 1 < h {
        visit(i + w);
    }
}

/// Exact Euclidean distance transform (Felzenszwalb-Huttenlocher): per pixel,
/// the distance to the nearest nonzero pixel of `features`, clipped to `clip`.
pub fn distance_transform(features: &GrayImage, clip: f32) -> Vec<f32> {
    let (w, h) = (features.width, features.height);
    const INF: f64 = 1e18;
    let mut grid: Vec<f64> = features
        .data
        .iter()
        .map(|&v| if v != 0 { 0.0 } else { INF })
        .collect();

    // 1-D squared-distance transform (lower envelope of parabolas).
    // `z[0] = -∞` guarantees the intersection test never pops the last
    // parabola, so `k` cannot underflow.
    fn dt_1d(f: &[f64], out: &mut [f64]) {
        let n = f.len();
        if n == 0 {
            return;
        }
        let mut v = vec![0usize; n]; // parabola sites
        let mut z = vec![0.0f64; n + 1]; // envelope boundaries
        let mut k = 0usize;
        z[0] = -1e20;
        z[1] = 1e20;
        for q in 1..n {
            let s = loop {
                let p = v[k];
                let s = ((f[q] + (q * q) as f64) - (f[p] + (p * p) as f64))
                    / (2.0 * q as f64 - 2.0 * p as f64);
                if s <= z[k] {
                    k -= 1;
                } else {
                    break s;
                }
            };
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = 1e20;
        }
        let mut k = 0usize;
        for (q, o) in out.iter_mut().enumerate() {
            while z[k + 1] < q as f64 {
                k += 1;
            }
            let p = v[k];
            let d = q as f64 - p as f64;
            *o = d * d + f[p];
        }
    }

    // Columns, then rows.
    let mut column = vec![0.0f64; h];
    let mut column_out = vec![0.0f64; h];
    for x in 0..w {
        for y in 0..h {
            column[y] = grid[y * w + x];
        }
        dt_1d(&column, &mut column_out);
        for y in 0..h {
            grid[y * w + x] = column_out[y];
        }
    }
    let mut row_out = vec![0.0f64; w];
    for y in 0..h {
        dt_1d(&grid[y * w..(y + 1) * w], &mut row_out);
        grid[y * w..(y + 1) * w].copy_from_slice(&row_out);
    }

    grid.iter()
        .map(|&sq| (sq.sqrt() as f32).min(clip))
        .collect()
}

/// The original disk morphology, kept verbatim as the byte-equality oracle for
/// the fast implementation above. Self-contained on purpose (its own
/// `disk_spans`): if the production structuring element ever changed, the
/// equality tests must notice rather than silently follow it.
#[cfg(test)]
pub(super) mod reference {
    use super::GrayImage;

    fn disk_spans(kernel_size: usize) -> Vec<(i64, usize)> {
        let r = (kernel_size / 2) as i64;
        let mut spans = Vec::new();
        for dy in -r..=r {
            let half = ((r * r - dy * dy) as f64).sqrt().floor() as usize;
            spans.push((dy, 2 * half + 1));
        }
        spans
    }

    /// Sliding-window min (or max) of width `w` centered per pixel, edge-clamped
    /// to the row's own extremum behavior (out-of-range treated as neutral).
    fn sliding_extremum_row(row: &[u8], w: usize, maximum: bool, out: &mut [u8]) {
        let n = row.len();
        let half = (w / 2) as i64;
        let mut deque: std::collections::VecDeque<usize> = std::collections::VecDeque::new();
        let better = |a: u8, b: u8| if maximum { a >= b } else { a <= b };
        let mut right = 0usize;
        for (i, o) in out.iter_mut().enumerate() {
            let window_end = ((i as i64 + half).min(n as i64 - 1)) as usize;
            while right <= window_end {
                while let Some(&back) = deque.back() {
                    if better(row[right], row[back]) {
                        deque.pop_back();
                    } else {
                        break;
                    }
                }
                deque.push_back(right);
                right += 1;
            }
            let window_start = (i as i64 - half).max(0) as usize;
            while let Some(&front) = deque.front() {
                if front < window_start {
                    deque.pop_front();
                } else {
                    break;
                }
            }
            *o = row[*deque.front().expect("window is never empty")];
        }
    }

    fn morph_disk(src: &GrayImage, kernel_size: usize, maximum: bool) -> GrayImage {
        let (w, h) = (src.width, src.height);
        let spans = disk_spans(kernel_size);
        // Horizontal pass per distinct span width (cache — several rows share one).
        let mut by_width: std::collections::HashMap<usize, Vec<u8>> =
            std::collections::HashMap::new();
        for &(_, span_w) in &spans {
            by_width.entry(span_w).or_insert_with(|| {
                let mut buf = vec![0u8; w * h];
                for y in 0..h {
                    let row = &src.data[y * w..(y + 1) * w];
                    sliding_extremum_row(row, span_w, maximum, &mut buf[y * w..(y + 1) * w]);
                }
                buf
            });
        }
        // Vertical combine across row offsets.
        let mut out = GrayImage::zeros(w, h);
        for y in 0..h {
            let dst = &mut out.data[y * w..(y + 1) * w];
            let mut first = true;
            for &(dy, span_w) in &spans {
                let yy = y as i64 + dy;
                if yy < 0 || yy >= h as i64 {
                    continue;
                }
                let src_row = &by_width[&span_w][(yy as usize) * w..(yy as usize + 1) * w];
                if first {
                    dst.copy_from_slice(src_row);
                    first = false;
                } else if maximum {
                    for (d, s) in dst.iter_mut().zip(src_row) {
                        if *s > *d {
                            *d = *s;
                        }
                    }
                } else {
                    for (d, s) in dst.iter_mut().zip(src_row) {
                        if *s < *d {
                            *d = *s;
                        }
                    }
                }
            }
        }
        out
    }

    pub fn dilate_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
        morph_disk(src, kernel_size, true)
    }

    pub fn erode_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
        morph_disk(src, kernel_size, false)
    }

    pub fn close_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
        erode_disk(&dilate_disk(src, kernel_size), kernel_size)
    }

    pub fn open_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
        dilate_disk(&erode_disk(src, kernel_size), kernel_size)
    }

    pub fn tophat_disk(src: &GrayImage, kernel_size: usize) -> GrayImage {
        let opened = open_disk(src, kernel_size);
        let mut out = GrayImage::zeros(src.width, src.height);
        for i in 0..out.data.len() {
            out.data[i] = src.data[i].saturating_sub(opened.data[i]);
        }
        out
    }
}

/// Deterministic test images (xorshift64*; no RNG dependency), shared by the
/// byte-equality tests here and in `chamfer`.
#[cfg(test)]
pub(super) mod test_images {
    use super::GrayImage;

    pub struct XorShift(u64);

    impl XorShift {
        pub fn new(seed: u64) -> Self {
            Self(seed.max(1))
        }

        pub fn next_u64(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
        }

        pub fn below(&mut self, n: usize) -> usize {
            (self.next_u64() % n.max(1) as u64) as usize
        }
    }

    /// Uniform noise over the full byte range.
    pub fn noise(rng: &mut XorShift, width: usize, height: usize) -> GrayImage {
        let data = (0..width * height).map(|_| rng.next_u64() as u8).collect();
        GrayImage {
            width,
            height,
            data,
        }
    }

    /// 0/255 mask with roughly `percent`% foreground.
    pub fn binary(rng: &mut XorShift, width: usize, height: usize, percent: usize) -> GrayImage {
        let data = (0..width * height)
            .map(|_| if rng.below(100) < percent { 255 } else { 0 })
            .collect();
        GrayImage {
            width,
            height,
            data,
        }
    }

    /// Flat regions, thin lines and speckle — the structure the calibration
    /// masks actually see, where plateaus and edges exercise ties in min/max.
    pub fn structured(rng: &mut XorShift, width: usize, height: usize) -> GrayImage {
        let mut img = GrayImage::zeros(width, height);
        let levels = [0u8, 40, 90, 160, 255];
        for _ in 0..6 {
            let (x0, y0) = (rng.below(width), rng.below(height));
            let (bw, bh) = (1 + rng.below(width), 1 + rng.below(height));
            let v = levels[rng.below(levels.len())];
            for y in y0..(y0 + bh).min(height) {
                for x in x0..(x0 + bw).min(width) {
                    img.data[y * width + x] = v;
                }
            }
        }
        for _ in 0..4 {
            let (x, y) = (rng.below(width), rng.below(height));
            for xx in 0..width {
                img.data[y * width + xx] = 230;
            }
            for yy in 0..height {
                img.data[yy * width + x] = 210;
            }
        }
        for _ in 0..(width * height) / 50 {
            let i = rng.below(width * height);
            img.data[i] = rng.next_u64() as u8;
        }
        img
    }
}

#[cfg(test)]
mod tests {
    use super::test_images::{binary, noise, structured, XorShift};
    use super::*;

    fn image_from(rows: &[&[u8]]) -> GrayImage {
        let height = rows.len();
        let width = rows[0].len();
        GrayImage {
            width,
            height,
            data: rows.concat(),
        }
    }

    #[test]
    fn hsv_matches_opencv_reference_values() {
        // Pure green BGR(0,255,0) → HSV(60, 255, 255); grass-ish BGR(40,140,60)
        // → HSV(54, 182, 140) (verified against cv2.cvtColor).
        let bgr = [0u8, 255, 0, 40, 140, 60];
        let hsv = bgr_to_hsv(&bgr, 2, 1);
        assert_eq!(
            (hsv.h.data[0], hsv.s.data[0], hsv.v.data[0]),
            (60, 255, 255)
        );
        assert_eq!(
            (hsv.h.data[1], hsv.s.data[1], hsv.v.data[1]),
            (54, 182, 140)
        );
    }

    #[test]
    fn otsu_separates_bimodal_image() {
        let mut data = vec![30u8; 100];
        data.extend(vec![200u8; 100]);
        let img = GrayImage {
            width: 20,
            height: 10,
            data,
        };
        let bin = otsu_binarize(&img);
        assert_eq!(bin.data[0], 0);
        assert_eq!(bin.data[199], 255);
        assert_eq!(bin.count_nonzero(), 100);
    }

    #[test]
    fn close_fills_thin_crack_in_a_region() {
        // The green-mask use case: a 1-px crack (painted line) through a big
        // grass block closes with a k=5 disk (verified against cv2: the crack
        // center becomes 255 after MORPH_CLOSE).
        let mut img = GrayImage::zeros(20, 20);
        for y in 2..18 {
            for x in 2..18 {
                if x != 9 {
                    img.data[y * 20 + x] = 255;
                }
            }
        }
        let closed = close_disk(&img, 5);
        assert_eq!(closed.at(9, 10), 255, "crack should be filled");
        // Far-away background stays background.
        assert_eq!(closed.at(0, 0), 0);
    }

    #[test]
    fn tophat_extracts_thin_line_not_broad_region() {
        // 21×21: broad bright block + a 1-px bright line on dark background.
        let mut img = GrayImage::zeros(21, 21);
        for y in 0..21 {
            for x in 0..21 {
                if x <= 9 {
                    img.data[y * 21 + x] = 200; // broad region (wider than kernel)
                } else if x == 15 {
                    img.data[y * 21 + x] = 180; // thin line
                } else {
                    img.data[y * 21 + x] = 20;
                }
            }
        }
        let th = tophat_disk(&img, 7);
        // The thin line survives; the broad block (≫ kernel) is suppressed.
        assert!(th.at(15, 10) > 100, "line response {}", th.at(15, 10));
        assert!(th.at(4, 10) < 50, "broad response {}", th.at(4, 10));
    }

    #[test]
    fn largest_component_wins_and_holes_fill() {
        let img = image_from(&[
            &[255, 255, 255, 255, 0, 0, 0],
            &[255, 0, 0, 255, 0, 255, 0],
            &[255, 0, 0, 255, 0, 0, 0],
            &[255, 255, 255, 255, 0, 0, 0],
        ]);
        let (filled, count) = largest_component_filled(&img).unwrap();
        // The ring (12 px) beats the lone pixel; its 2×2 hole fills.
        assert_eq!(count, 12);
        assert_eq!(filled.at(1, 1), 255);
        assert_eq!(filled.at(2, 2), 255);
        assert_eq!(filled.at(5, 1), 0, "small component dropped");
    }

    /// Neighbours stop at the image edge (no wrap from a row's last pixel to
    /// the next row's first) and are 4-connected, so a hole that touches the
    /// outside only diagonally is still enclosed.
    #[test]
    fn components_do_not_wrap_rows_and_holes_are_4_connected() {
        let img = image_from(&[
            &[0, 0, 0, 255, 255, 255],
            &[255, 255, 0, 255, 0, 255],
            &[0, 0, 0, 255, 255, 0],
        ]);
        let (filled, count) = largest_component_filled(&img).unwrap();
        // The right-hand ring (7 px) beats the 2 px bar at the start of row 1,
        // which the ring's (5, 0) must not reach through the row break.
        assert_eq!(count, 7);
        assert_eq!(filled.at(0, 1), 0);
        // (4, 1) meets the background only through the (5, 2) corner.
        assert_eq!(filled.at(4, 1), 255);
    }

    #[test]
    fn distance_transform_is_exact_euclidean() {
        let mut img = GrayImage::zeros(9, 9);
        img.data[4 * 9 + 4] = 255; // single feature at (4,4)
        let dt = distance_transform(&img, 100.0);
        assert_eq!(dt[4 * 9 + 4], 0.0);
        assert!((dt[4 * 9 + 6] - 2.0).abs() < 1e-5);
        let diag = dt[9 + 1]; // (1,1): √(3²+3²)
        assert!((diag - (18.0f32).sqrt()).abs() < 1e-4, "{diag}");
    }

    // ── Byte equality with the reference morphology ─────────────────────

    type Op = fn(&GrayImage, usize) -> GrayImage;

    /// Every public disk operation, paired with its reference.
    fn op_pairs() -> [(&'static str, Op, Op); 5] {
        [
            ("dilate", dilate_disk, reference::dilate_disk),
            ("erode", erode_disk, reference::erode_disk),
            ("close", close_disk, reference::close_disk),
            ("open", open_disk, reference::open_disk),
            ("tophat", tophat_disk, reference::tophat_disk),
        ]
    }

    fn assert_matches_reference(label: &str, img: &GrayImage, kernel: usize) {
        for (name, fast, slow) in op_pairs() {
            let (a, b) = (fast(img, kernel), slow(img, kernel));
            assert_eq!(
                (a.width, a.height),
                (b.width, b.height),
                "{name} k={kernel} {label}: shape"
            );
            if let Some(i) = a.data.iter().zip(&b.data).position(|(x, y)| x != y) {
                panic!(
                    "{name} k={kernel} {label} ({}×{}): first difference at ({}, {}): fast {} vs reference {}",
                    img.width,
                    img.height,
                    i % img.width,
                    i / img.width,
                    a.data[i],
                    b.data[i],
                );
            }
        }
    }

    #[test]
    fn morphology_matches_reference_across_sizes_kernels_and_content() {
        let mut rng = XorShift::new(0x5eed_f00d);
        // Degenerate, smaller-than-kernel, odd/even, and non-square sizes.
        let sizes = [
            (1, 1),
            (1, 9),
            (9, 1),
            (2, 3),
            (5, 4),
            (8, 8),
            (16, 9),
            (17, 33),
            (40, 23),
            (64, 48),
            (101, 57),
        ];
        for &(w, h) in &sizes {
            for kernel in 0..=21 {
                let label = format!("{w}×{h}");
                assert_matches_reference(&format!("noise {label}"), &noise(&mut rng, w, h), kernel);
                for percent in [3, 50, 97] {
                    assert_matches_reference(
                        &format!("binary {percent}% {label}"),
                        &binary(&mut rng, w, h, percent),
                        kernel,
                    );
                }
                assert_matches_reference(
                    &format!("structured {label}"),
                    &structured(&mut rng, w, h),
                    kernel,
                );
            }
        }
    }

    #[test]
    fn morphology_matches_reference_at_production_scale() {
        // The kernels `FieldMasks` uses, on a frame-sized image.
        let mut rng = XorShift::new(1080);
        let img = structured(&mut rng, 640, 360);
        for kernel in [9, 15, 17] {
            assert_matches_reference("structured 640×360", &img, kernel);
        }
    }

    #[test]
    fn empty_image_is_handled() {
        let img = GrayImage::zeros(0, 0);
        for (name, fast, _) in op_pairs() {
            let out = fast(&img, 15);
            assert!(out.data.is_empty(), "{name}");
        }
        let wide = GrayImage::zeros(0, 7);
        assert!(dilate_disk(&wide, 5).data.is_empty());
    }

    #[test]
    fn distance_transform_clips() {
        let mut img = GrayImage::zeros(64, 4);
        img.data[0] = 255;
        let dt = distance_transform(&img, 40.0);
        assert_eq!(dt[63], 40.0);
    }
}
