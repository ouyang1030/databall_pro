//! Post-job track densification + smoothing — port of the sidecar's
//! `interpolator.py` and `smoother.py`.
//!
//! Runs after a full job's detections are gathered: the Savitzky-Golay filter
//! is bidirectional (it looks at future samples), so streaming smoothing is
//! physically impossible. Order: gather per-track → linear interpolation of
//! ≤6-frame gaps (frame_skip leaves ~2-frame holes by construction) →
//! SavGol window 11 / poly 3 with `mode="nearest"` edge padding, degrading to
//! a centered running mean for tracks shorter than the window.

use std::collections::HashMap;

use nalgebra::{DMatrix, DVector};

use super::detector::DetectionClass;
use super::tracking::TrackedDetection;

pub const SAVGOL_WINDOW: usize = 11;
pub const SAVGOL_POLYORDER: usize = 3;
/// How long a track may go unseen and still be bridged by straight-line
/// interpolation, **as a duration**.
///
/// The justification is physical — beyond a few tenths of a second a straight
/// line diverges from how a player actually moves — and a physical claim about
/// divergence is a claim about elapsed time, not about how often we happened to
/// sample. Held as a frame count it silently tightened whenever the pipeline's
/// frame stride shrank: six frames is 400 ms at `frame_skip = 2` on 30 fps
/// footage but only 200 ms at `frame_skip = 1`, so sampling *more* densely
/// would have repaired *less* occlusion.
///
/// This codebase found the same confusion once before, in the tracker's lost
/// buffer, and pinned the fix with a test whose name is the lesson:
/// `the_lost_buffer_is_a_duration_not_a_frame_count`. The smoother was left
/// behind; this is it catching up.
///
/// 0.4 s is exactly the previous behaviour at the shipping stride, so nothing
/// moves for the default configuration and only the stride-dependence goes away.
pub const MAX_INTERPOLATION_GAP_S: f64 = 0.4;

/// The bridging window in frames at the rate frames actually reach the
/// smoother — source fps divided by the pipeline's stride, the same
/// `processed_fps` the tracker is built with. Never zero: a degenerate rate
/// degrades to "bridge nothing" rather than to a divide-by-zero.
pub fn max_interpolation_gap_frames(processed_fps: f64) -> u64 {
    let rate = if processed_fps.is_finite() && processed_fps > 0.0 {
        processed_fps
    } else {
        1.0
    };
    ((MAX_INTERPOLATION_GAP_S * rate).round() as u64).max(1)
}

/// One frame in a single track's history.
#[derive(Debug, Clone, PartialEq)]
pub struct TrackPoint {
    pub frame_idx: u64,
    pub ts_ms: i64,
    pub cls: DetectionClass,
    pub bbox: [f64; 4], // x, y, w, h in source pixels
    pub conf: f32,
    pub team: Option<u8>,
}

/// Group per-frame tracked detections into per-track series. Detections
/// without a track id are dropped — no temporal continuity to smooth over.
pub fn gather_tracks(
    frames: &[(u64, i64, Vec<TrackedDetection>)],
) -> HashMap<u32, Vec<TrackPoint>> {
    let mut tracks: HashMap<u32, Vec<TrackPoint>> = HashMap::new();
    for (frame_idx, ts_ms, detections) in frames {
        for det in detections {
            let Some(track_id) = det.track_id else {
                continue;
            };
            tracks.entry(track_id).or_default().push(TrackPoint {
                frame_idx: *frame_idx,
                ts_ms: *ts_ms,
                cls: det.cls,
                bbox: det.bbox_xywh,
                conf: det.conf,
                team: det.team,
            });
        }
    }
    tracks
}

/// Fold every merged tracklet's points into the identity it joins.
///
/// Must run **before** [`interpolate_tracks`]. Interpolation bridges gaps
/// inside one track, so if it ran first each fragment would be filled
/// separately and the join between them would stay a hole; merging first
/// presents the join as an ordinary gap that interpolation then bridges under
/// the usual limit. A join longer than that limit stays empty on purpose —
/// knowing who a player is does not license inventing where they were for a
/// second and a half.
pub fn apply_track_merges(
    tracks: HashMap<u32, Vec<TrackPoint>>,
    mapping: &HashMap<u32, u32>,
) -> HashMap<u32, Vec<TrackPoint>> {
    if mapping.is_empty() {
        return tracks;
    }
    let mut out: HashMap<u32, Vec<TrackPoint>> = HashMap::with_capacity(tracks.len());
    for (id, points) in tracks {
        let target = *mapping.get(&id).unwrap_or(&id);
        out.entry(target).or_default().extend(points);
    }
    for points in out.values_mut() {
        points.sort_by_key(|p| p.frame_idx);
        // `tracklet::can_merge` admits a short overlap when the two fragments
        // are coincident, because that is how a duplicate detection looks. The
        // overlapping frames therefore arrive twice — two boxes for one player,
        // a pixel or so apart. Keep one: everything downstream reads a track as
        // one position per frame, and the database key
        // `(project, frame, player)` cannot hold both.
        points.dedup_by_key(|p| p.frame_idx);
    }
    out
}

/// Insert linearly-interpolated points at every integer frame between two
/// consecutive detections of the same track, for gaps within
/// [`MAX_INTERPOLATION_GAP_S`] at `processed_fps`.
pub fn interpolate_tracks(
    tracks: HashMap<u32, Vec<TrackPoint>>,
    processed_fps: f64,
) -> HashMap<u32, Vec<TrackPoint>> {
    let max_gap = max_interpolation_gap_frames(processed_fps);
    let mut out = HashMap::with_capacity(tracks.len());
    for (track_id, mut points) in tracks {
        if points.len() < 2 {
            out.insert(track_id, points);
            continue;
        }
        points.sort_by_key(|p| p.frame_idx);
        let mut densified: Vec<TrackPoint> = Vec::with_capacity(points.len());
        densified.push(points[0].clone());
        for pair in points.windows(2) {
            let (prev, curr) = (&pair[0], &pair[1]);
            let gap = curr.frame_idx - prev.frame_idx;
            if gap > 1 && gap <= max_gap {
                let ts_step = (curr.ts_ms - prev.ts_ms) as f64 / gap as f64;
                for k in 1..gap {
                    let t = k as f64 / gap as f64;
                    let bbox =
                        std::array::from_fn(|i| prev.bbox[i] + (curr.bbox[i] - prev.bbox[i]) * t);
                    densified.push(TrackPoint {
                        frame_idx: prev.frame_idx + k,
                        ts_ms: (prev.ts_ms as f64 + ts_step * k as f64).round() as i64,
                        cls: prev.cls,
                        bbox,
                        // Interpolated frames inherit the average confidence so
                        // downstream filters can still threshold.
                        conf: (prev.conf + curr.conf) / 2.0,
                        team: prev.team,
                    });
                }
            }
            densified.push(curr.clone());
        }
        out.insert(track_id, densified);
    }
    out
}

/// Smooth every track's bbox coordinates independently (x, y, w, h each get
/// their own 1-D filter — cross-coordinate covariance is dominated by
/// detector noise, not real motion correlation).
pub fn smooth_tracks(tracks: HashMap<u32, Vec<TrackPoint>>) -> HashMap<u32, Vec<TrackPoint>> {
    let mut out = HashMap::with_capacity(tracks.len());
    for (track_id, mut points) in tracks {
        if points.is_empty() {
            continue;
        }
        points.sort_by_key(|p| p.frame_idx);
        let mut start = 0usize;
        for i in 1..=points.len() {
            // `interpolate_tracks` fills every permitted gap. A remaining
            // frame jump is therefore an intentional discontinuity and must
            // not become adjacent samples in the smoothing kernel.
            if i == points.len() || points[i].frame_idx > points[i - 1].frame_idx.saturating_add(1)
            {
                smooth_track_run(&mut points[start..i]);
                start = i;
            }
        }
        out.insert(track_id, points);
    }
    out
}

fn smooth_track_run(run: &mut [TrackPoint]) {
    let n = run.len();
    if n < 2 {
        return;
    }
    let mut coords: [Vec<f64>; 4] =
        std::array::from_fn(|i| run.iter().map(|p| p.bbox[i]).collect::<Vec<f64>>());
    if n >= SAVGOL_WINDOW {
        for series in &mut coords {
            *series = savgol_filter_nearest(series, SAVGOL_WINDOW, SAVGOL_POLYORDER);
        }
    } else {
        let k = 3.min(n);
        for series in &mut coords {
            *series = running_mean(series, k);
        }
    }
    for (i, point) in run.iter_mut().enumerate() {
        point.bbox = [coords[0][i], coords[1][i], coords[2][i], coords[3][i]];
    }
}

/// Smooth a dense per-frame field-*corner* camera track — the durable fix for
/// the pitch overlay "shaking" during playback. Each auto-track frame is a
/// homography solved independently, so its four corner pixels wobble a few px
/// frame-to-frame; that zero-mean noise is invisible on a paused frame but plays
/// back as violent jitter. Treats the eight corner coordinates (4 corners × x,y)
/// as eight 1-D series and runs the same Savitzky-Golay filter the player tracks
/// use. The filter is bidirectional, so this must run once on the whole track
/// after the job (never streaming). `times` and `corners` are parallel and
/// time-ordered; a pair of samples separated by more than [`CORNER_GAP_SPLIT_MS`]
/// (scene cut / tracking dropout) starts a new run so the filter never blurs
/// across a discontinuity. Smoothing is in place.
pub fn smooth_corner_track(times: &[i64], corners: &mut [[[f64; 2]; 4]]) {
    debug_assert_eq!(times.len(), corners.len());
    if corners.len() < 2 {
        return;
    }
    let mut start = 0usize;
    for i in 1..=corners.len() {
        // Close the current run at a large time gap or at the end of the track.
        if i == corners.len() || times[i] - times[i - 1] > CORNER_GAP_SPLIT_MS {
            smooth_corner_run(&mut corners[start..i]);
            start = i;
        }
    }
}

/// Consecutive corner samples further apart than this in time are treated as
/// separate runs (a scene cut or a tracking dropout, not smooth camera motion).
pub const CORNER_GAP_SPLIT_MS: i64 = 400;

/// SavGol- (or, for short runs, running-mean-) filter each of the eight corner
/// coordinate channels of one contiguous run, in place.
fn smooth_corner_run(run: &mut [[[f64; 2]; 4]]) {
    let n = run.len();
    if n < 2 {
        return;
    }
    for c in 0..4 {
        for a in 0..2 {
            let series: Vec<f64> = run.iter().map(|q| q[c][a]).collect();
            let smoothed = if n >= SAVGOL_WINDOW {
                savgol_filter_nearest(&series, SAVGOL_WINDOW, SAVGOL_POLYORDER)
            } else {
                running_mean(&series, 3.min(n))
            };
            for (i, q) in run.iter_mut().enumerate() {
                q[c][a] = smoothed[i];
            }
        }
    }
}

/// Savitzky-Golay smoothing kernel: the least-squares fit of a degree-`poly`
/// polynomial over a centered window, evaluated at the center. Computed via
/// the normal equations on the small Vandermonde system — the kernel is the
/// first row of `(AᵀA)⁻¹Aᵀ`.
fn savgol_kernel(window: usize, poly: usize) -> Vec<f64> {
    debug_assert!(window % 2 == 1 && poly < window);
    let half = (window / 2) as i64;
    let mut a = DMatrix::<f64>::zeros(window, poly + 1);
    for (r, x) in (-half..=half).enumerate() {
        let mut pow = 1.0;
        for c in 0..=poly {
            a[(r, c)] = pow;
            pow *= x as f64;
        }
    }
    let ata = a.transpose() * &a;
    let inv = ata
        .try_inverse()
        .expect("SG normal matrix is invertible for poly < window");
    // Center evaluation = coefficient of the constant term = e0ᵀ(AᵀA)⁻¹Aᵀ.
    let e0 = DVector::<f64>::from_fn(poly + 1, |i, _| if i == 0 { 1.0 } else { 0.0 });
    let kernel = a * (inv * e0);
    kernel.iter().copied().collect()
}

/// `scipy.signal.savgol_filter(x, window, poly, mode="nearest")`: pad both
/// ends with the edge value, then convolve with the SG kernel.
fn savgol_filter_nearest(series: &[f64], window: usize, poly: usize) -> Vec<f64> {
    let kernel = savgol_kernel(window, poly);
    let half = window / 2;
    let n = series.len();
    let mut out = vec![0.0; n];
    for (i, o) in out.iter_mut().enumerate() {
        let mut acc = 0.0;
        for (j, k) in kernel.iter().enumerate() {
            // mode="nearest": clamp the sample index to the series bounds.
            let idx = (i as i64 + j as i64 - half as i64).clamp(0, n as i64 - 1) as usize;
            acc += k * series[idx];
        }
        *o = acc;
    }
    out
}

/// Centered running mean of half-width `k/2` with shrinking edges — port of
/// the Python `_running_mean`.
fn running_mean(series: &[f64], k: usize) -> Vec<f64> {
    if k <= 1 || series.len() < 2 {
        return series.to_vec();
    }
    let half = k / 2;
    let n = series.len();
    (0..n)
        .map(|i| {
            let lo = i.saturating_sub(half);
            let hi = (i + half + 1).min(n);
            series[lo..hi].iter().sum::<f64>() / (hi - lo) as f64
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(frame_idx: u64, x: f64) -> TrackPoint {
        TrackPoint {
            frame_idx,
            ts_ms: frame_idx as i64 * 40,
            cls: DetectionClass::Player,
            bbox: [x, 50.0, 20.0, 40.0],
            conf: 0.9,
            team: None,
        }
    }

    /// Cross-check against `scipy.signal.savgol_filter(x, 11, 3,
    /// mode="nearest")` on a fixed LCG series (values generated offline).
    #[test]
    fn savgol_matches_scipy_reference() {
        let mut s: u64 = 42;
        let input: Vec<f64> = (0..15)
            .map(|_| {
                s = s
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((s >> 33) % 1000) as f64 / 10.0
            })
            .collect();
        let expected = [
            33.7934731935f64,
            27.6104895105,
            30.6184149184,
            41.0118881119,
            47.9871794872,
            49.6596736597,
            49.1745920746,
            37.5636363636,
            39.8011655012,
            44.1554778555,
            44.0822843823,
            38.1890442890,
            44.3384615385,
            51.5685314685,
            51.2638694639,
        ];
        let got = savgol_filter_nearest(&input, 11, 3);
        for (g, e) in got.iter().zip(expected.iter()) {
            assert!((g - e).abs() < 1e-8, "{g} vs {e}");
        }
    }

    #[test]
    fn savgol_preserves_cubic_in_the_interior() {
        let series: Vec<f64> = (0..40)
            .map(|i| {
                let x = i as f64;
                0.01 * x * x * x - 0.4 * x * x + 3.0 * x + 7.0
            })
            .collect();
        let smoothed = savgol_filter_nearest(&series, 11, 3);
        // Poly order 3 reproduces cubics exactly away from the padded edges.
        for i in 5..35 {
            assert!((smoothed[i] - series[i]).abs() < 1e-9, "i={i}");
        }
    }

    /// The rate frames reach the smoother at the shipping configuration:
    /// 30 fps footage at `frame_skip = 2`. Six frames of bridging, as before.
    const SHIPPING_FPS: f64 = 15.0;

    #[test]
    fn interpolation_fills_small_gaps_only() {
        let mut tracks = HashMap::new();
        tracks.insert(
            7u32,
            vec![point(0, 100.0), point(3, 130.0), point(20, 400.0)],
        );
        let dense = interpolate_tracks(tracks, SHIPPING_FPS);
        let series = &dense[&7];
        // Gap 0→3 filled (frames 1, 2); gap 3→20 (17 frames) left alone.
        let frames: Vec<u64> = series.iter().map(|p| p.frame_idx).collect();
        assert_eq!(frames, vec![0, 1, 2, 3, 20]);
        assert!((series[1].bbox[0] - 110.0).abs() < 1e-9);
        assert!((series[2].bbox[0] - 120.0).abs() < 1e-9);
        assert_eq!(series[1].ts_ms, 40);
    }

    /// The join two merged fragments leave behind is an ordinary gap, and the
    /// ordinary limit applies to it — which is the entire reason
    /// `apply_track_merges` has to run *before* `interpolate_tracks`. Run the
    /// other way round, each fragment is densified on its own and the join
    /// between them stays a hole no matter how short it is.
    ///
    /// The boundary is the interesting part in both directions: a join inside
    /// the limit must come out with positions across it (that is what keeps a
    /// bound effect on screen through the occlusion), and one beyond it must
    /// stay empty — knowing *who* a player is does not license inventing
    /// *where* they were for the better part of a second.
    #[test]
    fn a_merged_join_is_bridged_only_within_the_interpolation_limit() {
        let fragments = |second_start: u64| {
            let mut tracks = HashMap::new();
            tracks.insert(1u32, vec![point(0, 100.0), point(2, 120.0)]);
            tracks.insert(
                9u32,
                vec![point(second_start, 300.0), point(second_start + 2, 320.0)],
            );
            tracks
        };
        let mapping = HashMap::from([(9u32, 1u32)]);
        let frames = |tracks| -> Vec<u64> {
            let dense = interpolate_tracks(apply_track_merges(tracks, &mapping), SHIPPING_FPS);
            assert_eq!(dense.len(), 1, "the merged id did not absorb the fragment");
            dense[&1].iter().map(|p| p.frame_idx).collect()
        };

        // Join of exactly the bridging window: 2 → 8, bridged.
        let limit = max_interpolation_gap_frames(SHIPPING_FPS);
        let at_limit = frames(fragments(2 + limit));
        assert_eq!(at_limit, vec![0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

        // One frame further and the join is left empty — while the gaps
        // *inside* each fragment are still filled, so this is the join being
        // refused rather than interpolation failing wholesale.
        let past_limit = frames(fragments(2 + limit + 1));
        assert_eq!(past_limit, vec![0, 1, 2, 9, 10, 11]);
    }

    /// The lesson `the_lost_buffer_is_a_duration_not_a_frame_count` taught the
    /// tracker, applied to the smoother: what is fixed is the span of real time
    /// a track may go unseen, not the number of samples taken during it.
    #[test]
    fn the_bridging_window_is_a_duration_not_a_frame_count() {
        for (processed_fps, expected_frames) in [(10.0, 4), (15.0, 6), (30.0, 12)] {
            let frames = max_interpolation_gap_frames(processed_fps);
            assert_eq!(
                frames, expected_frames,
                "{processed_fps} fps should bridge {expected_frames} frames"
            );
            assert!(
                (frames as f64 / processed_fps - MAX_INTERPOLATION_GAP_S).abs() < 0.02,
                "{processed_fps} fps bridges {frames} frames, which is not \
                 {MAX_INTERPOLATION_GAP_S} s"
            );
        }
    }

    /// The shipping configuration must come out frame-for-frame where it was,
    /// so this change is a removal of stride-dependence and not a retune.
    #[test]
    fn the_shipping_configuration_bridges_exactly_what_it_did_before() {
        assert_eq!(max_interpolation_gap_frames(SHIPPING_FPS), 6);
    }

    /// An occlusion of a given length is repaired, or not, the same way at
    /// either stride — the property the frame-count form did not have.
    #[test]
    fn the_same_occlusion_is_bridged_at_either_stride() {
        // 400 ms of absence: 6 frames at 15 fps, 12 at 30 fps.
        let bridged = |processed_fps: f64, gap_frames: u64| {
            let mut tracks = HashMap::new();
            tracks.insert(1u32, vec![point(0, 100.0), point(gap_frames, 200.0)]);
            interpolate_tracks(tracks, processed_fps)[&1].len() > 2
        };
        assert!(bridged(15.0, 6));
        assert!(bridged(30.0, 12));
        // 533 ms of absence: refused at both, rather than at only one of them.
        assert!(!bridged(15.0, 8));
        assert!(!bridged(30.0, 16));
    }

    #[test]
    fn a_degenerate_rate_bridges_nothing_rather_than_dividing_by_zero() {
        for rate in [0.0, -5.0, f64::NAN, f64::INFINITY] {
            assert_eq!(max_interpolation_gap_frames(rate), 1);
        }
    }

    #[test]
    fn a_merge_across_a_duplicate_detection_keeps_one_point_per_frame() {
        // `tracklet::can_merge` admits a short overlap between coincident
        // fragments — the NMS-free detector's spare box. Those frames arrive
        // twice, a pixel apart. Everything downstream reads a track as one
        // position per frame, and the database key cannot hold both.
        let mut tracks = HashMap::new();
        tracks.insert(
            7u32,
            vec![point(0, 100.0), point(1, 110.0), point(2, 120.0)],
        );
        tracks.insert(46u32, vec![point(2, 120.4), point(3, 130.0)]);

        let merged = apply_track_merges(tracks, &HashMap::from([(46u32, 7u32)]));

        let frames: Vec<u64> = merged[&7].iter().map(|p| p.frame_idx).collect();
        assert_eq!(frames, vec![0, 1, 2, 3], "frame 2 survived twice");
        assert_eq!(merged.len(), 1);
    }

    #[test]
    fn merged_points_are_ordered_and_nothing_is_dropped() {
        // Fragments are concatenated in `HashMap` order, so without the sort
        // the series order would depend on which one happened to be visited
        // first. `interpolate_tracks` re-sorts and so does not care, but this
        // is a `pub fn` returning one track's history and every other consumer
        // reads such a series positionally — the guarantee belongs here rather
        // than resting on what the next caller in the chain happens to do.
        let mut tracks = HashMap::new();
        tracks.insert(9u32, vec![point(10, 300.0), point(11, 310.0)]);
        tracks.insert(1u32, vec![point(0, 100.0), point(1, 110.0)]);
        tracks.insert(4u32, vec![point(20, 500.0)]);

        let merged = apply_track_merges(tracks, &HashMap::from([(9u32, 1u32)]));

        let joined: Vec<u64> = merged[&1].iter().map(|p| p.frame_idx).collect();
        assert_eq!(joined, vec![0, 1, 10, 11], "sorted by frame after merging");
        assert_eq!(
            merged[&4].len(),
            1,
            "a track named by no mapping must pass through untouched"
        );
        assert!(!merged.contains_key(&9), "the merged id should be gone");
    }

    #[test]
    fn short_tracks_get_running_mean_not_savgol() {
        let mut tracks = HashMap::new();
        // 5 points with one spike — the mean filter must damp it.
        tracks.insert(
            1u32,
            vec![
                point(0, 100.0),
                point(1, 100.0),
                point(2, 190.0), // spike
                point(3, 100.0),
                point(4, 100.0),
            ],
        );
        let smoothed = smooth_tracks(tracks);
        let spike = smoothed[&1][2].bbox[0];
        assert!(spike < 150.0, "spike {spike} should be damped");
        // Endpoints stay near their neighborhood mean.
        assert!((smoothed[&1][0].bbox[0] - 100.0).abs() < 1.0);
    }

    #[test]
    fn bbox_smoothing_does_not_blur_across_an_unbridged_gap() {
        let mut tracks = HashMap::new();
        tracks.insert(
            1u32,
            vec![
                point(0, 0.0),
                point(1, 0.0),
                point(20, 500.0),
                point(21, 500.0),
            ],
        );

        let smoothed = smooth_tracks(tracks);
        let xs: Vec<f64> = smoothed[&1].iter().map(|p| p.bbox[0]).collect();
        assert_eq!(xs, vec![0.0, 0.0, 500.0, 500.0]);
    }

    #[test]
    fn savgol_smoothing_keeps_long_runs_on_each_side_of_a_gap_independent() {
        let mut points = Vec::new();
        for frame in 0..SAVGOL_WINDOW as u64 {
            points.push(point(frame, frame as f64));
        }
        for offset in 0..SAVGOL_WINDOW as u64 {
            points.push(point(100 + offset, 1_000.0 + offset as f64));
        }
        let mut tracks = HashMap::new();
        tracks.insert(1u32, points);

        let smoothed = smooth_tracks(tracks);
        assert!(smoothed[&1][SAVGOL_WINDOW - 1].bbox[0] < 20.0);
        assert!(smoothed[&1][SAVGOL_WINDOW].bbox[0] > 990.0);
    }

    #[test]
    fn smooth_corner_track_kills_jitter_without_lag() {
        // A steadily-panning camera (corners drift linearly) plus zero-mean
        // per-frame noise. SavGol must remove the jitter while preserving the
        // underlying ramp (poly-3 fits a line exactly in the interior).
        let n = 40usize;
        let mut times = Vec::with_capacity(n);
        let mut corners = Vec::with_capacity(n);
        let mut clean = Vec::with_capacity(n);
        let mut s: u64 = 7;
        for i in 0..n {
            times.push(i as i64 * 33); // ~30fps
            let base = i as f64; // linear pan on every channel
            let mut q = [[0.0_f64; 2]; 4];
            let mut cq = [[0.0_f64; 2]; 4];
            for c in 0..4 {
                for a in 0..2 {
                    s = s
                        .wrapping_mul(6364136223846793005)
                        .wrapping_add(1442695040888963407);
                    let jit = ((s >> 33) % 400) as f64 / 100.0 - 2.0; // [-2, 2]
                    let clean_val = base + (c * 2 + a) as f64 * 10.0;
                    cq[c][a] = clean_val;
                    q[c][a] = clean_val + jit;
                }
            }
            corners.push(q);
            clean.push(cq);
        }
        let raw = corners.clone();
        smooth_corner_track(&times, &mut corners);
        // Interior RMS error vs the clean ramp must drop well below the raw
        // ±2px jitter — the filter removes the shake while preserving the pan.
        let rms = |set: &[[[f64; 2]; 4]]| {
            let mut sum = 0.0;
            let mut cnt = 0.0;
            for i in 8..32 {
                for c in 0..4 {
                    for a in 0..2 {
                        let d = set[i][c][a] - clean[i][c][a];
                        sum += d * d;
                        cnt += 1.0;
                    }
                }
            }
            (sum / cnt).sqrt()
        };
        let raw_rms = rms(&raw);
        let smoothed_rms = rms(&corners);
        assert!(
            smoothed_rms < raw_rms * 0.7,
            "smoothed_rms={smoothed_rms} raw_rms={raw_rms}"
        );
    }

    #[test]
    fn smooth_corner_track_does_not_blur_across_a_gap() {
        // Two runs at very different corner positions, separated by a > 400ms
        // gap. Smoothing must not pull the second run toward the first.
        let times = vec![0, 33, 66, 5000, 5033, 5066];
        let mut corners = vec![
            [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]],
            [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]],
            [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]],
            [
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
            ],
            [
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
            ],
            [
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
                [500.0, 500.0],
            ],
        ];
        smooth_corner_track(&times, &mut corners);
        // First run stays near 0, second stays near 500 — no cross-gap bleed.
        assert!(corners[1][0][0].abs() < 1.0, "{}", corners[1][0][0]);
        assert!(
            (corners[4][0][0] - 500.0).abs() < 1.0,
            "{}",
            corners[4][0][0]
        );
    }

    #[test]
    fn gather_drops_untracked_detections() {
        let frames = vec![(
            0u64,
            0i64,
            vec![
                TrackedDetection {
                    cls: DetectionClass::Player,
                    bbox_xywh: [1.0, 2.0, 3.0, 4.0],
                    conf: 0.9,
                    track_id: Some(5),
                    team: None,
                },
                TrackedDetection {
                    cls: DetectionClass::Ball,
                    bbox_xywh: [9.0, 9.0, 2.0, 2.0],
                    conf: 0.6,
                    track_id: None,
                    team: None,
                },
            ],
        )];
        let tracks = gather_tracks(&frames);
        assert_eq!(tracks.len(), 1);
        assert!(tracks.contains_key(&5));
    }
}
