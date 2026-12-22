//! Experimental ACC/DEC and COD v1.1. Detection always precedes annotation and time selection.
use super::{Action, Sample};
use std::collections::BTreeMap;

const EPS: f64 = 1e-9;
const GRID: f64 = 100.0;
type Point = (f64, f64);

#[derive(Default)]
pub(super) struct Detection {
    pub actions: Vec<Action>,
    pub acceleration: Vec<f64>,
    pub turns: Vec<f64>,
    pub rejected_periods: Vec<i32>,
}

pub(super) fn detect(samples: &[Sample], hz: f64) -> Detection {
    let mut rejected = Vec::new();
    let mut periods = BTreeMap::<i32, Vec<f64>>::new();
    for s in samples {
        let intervals = periods.entry(s.period).or_default();
        if s.dt > 0.0 {
            intervals.push(s.dt);
        }
    }
    let nominal = 1000.0 / hz;
    for (period, mut intervals) in periods {
        intervals.sort_unstable_by(f64::total_cmp);
        let n = intervals.len();
        if !hz.is_finite()
            || hz < 10.0
            || n == 0
            || (((intervals[(n - 1) / 2] + intervals[n / 2]) / 2.0) - nominal).abs() > nominal * 0.1
        {
            rejected.push(period);
        }
    }

    let mut result = Detection::default();
    for run in
        samples.split(|s| rejected.contains(&s.period) || s.speed.is_none() || s.dt > nominal * 1.5)
    {
        let Some(first) = run.first() else { continue };
        let prev = first.t - first.dt;
        let start = first.origin + ((prev - first.origin) / GRID).ceil() * GRID;
        scan(run, start, &mut result);
    }
    result.rejected_periods = rejected;
    result
        .actions
        .sort_by(|a, b| a.peak_ms.total_cmp(&b.peak_ms));
    result
}

const SIGMA_MS: f64 = 60.0;
const RADIUS_MS: f64 = 4.0 * SIGMA_MS;

// Each run reaching this stage spans at least one second. A single reflection
// at each end therefore covers the entire 240 ms kernel even on irregular CSV.
fn smooth_positions(raw: &[(f64, Point)]) -> Vec<Point> {
    let n = raw.len();
    let left = 3.0 * raw[0].0 - raw[1].0;
    let right = 3.0 * raw[n - 1].0 - raw[n - 2].0;
    let mut padded = Vec::with_capacity(n);
    padded.extend(
        raw.iter()
            .map(|&(t, p)| (left - t, p))
            .take_while(|&(t, _)| t >= raw[0].0 - RADIUS_MS),
    );
    padded.reverse();
    padded.extend_from_slice(raw);
    padded.extend(
        raw.iter()
            .rev()
            .map(|&(t, p)| (right - t, p))
            .take_while(|&(t, _)| t <= raw[n - 1].0 + RADIUS_MS),
    );
    let (mut lo, mut hi) = (0, 0);
    raw.iter()
        .map(|&(time, _)| {
            while padded[lo].0 < time - RADIUS_MS {
                lo += 1;
            }
            while hi < padded.len() && padded[hi].0 <= time + RADIUS_MS {
                hi += 1;
            }
            let (mut x, mut y, mut sum) = (0., 0., 0.);
            for &(t, (px, py)) in &padded[lo..hi] {
                let w = (-0.5 * ((t - time) / SIGMA_MS).powi(2)).exp();
                x += w * px;
                y += w * py;
                sum += w;
            }
            (x / sum, y / sum)
        })
        .collect()
}

fn scan(run: &[Sample], start: f64, out: &mut Detection) {
    if run[run.len() - 1].t < start + 10.0 * GRID {
        return;
    }
    let mut raw = Vec::with_capacity(run.len() + 1);
    raw.push((run[0].t - run[0].dt, run[0].start));
    raw.extend(run.iter().map(|s| (s.t, s.end)));
    let filtered = smooth_positions(&raw);
    let mut points = Vec::new();
    let mut smoothed = Vec::new();
    for (s, pair) in run.iter().zip(filtered.windows(2)) {
        loop {
            let time = start + points.len() as f64 * GRID;
            if time > s.t {
                break;
            }
            // COD stays on the original positions and the same grid.
            points.push(s.at(time));
            let w = (time - (s.t - s.dt)) / s.dt;
            smoothed.push((
                pair[0].0 + (pair[1].0 - pair[0].0) * w,
                pair[0].1 + (pair[1].1 - pair[0].1) * w,
            ));
        }
    }
    let speeds: Vec<_> = smoothed
        .windows(2)
        .map(|p| (p[1].0 - p[0].0).hypot(p[1].1 - p[0].1) * 10.0)
        .collect();
    // Difference the two three-speed means. The middle term cancels.
    let values: Vec<_> = speeds
        .windows(5)
        .map(|s| (s[4] + s[3] - s[1] - s[0]) / 0.6)
        .collect();
    let first = start + 250.0;
    out.acceleration
        .extend((0..values.len()).map(|i| first + GRID * i as f64));
    efforts(&values, first, 1.0, out);
    efforts(&values, first, -1.0, out);

    let mut angles = Vec::new();
    for (index, w) in points.windows(25).enumerate() {
        out.turns.push(start + (index + 12) as f64 * GRID);
        let mean = |i| {
            let (x, y) = w[i..i + 5]
                .iter()
                .fold((0., 0.), |(x, y), p| (x + p.0, y + p.1));
            (x / 5., y / 5.)
        };
        let (a, b, c) = (mean(0), mean(10), mean(20));
        let (u, v) = ((b.0 - a.0, b.1 - a.1), (c.0 - b.0, c.1 - b.1));
        angles.push(turn(u, v));
    }
    let candidates = maxima(&angles);
    let mut refined = Vec::new();
    for i in candidates {
        if let Some((j, fitted)) = refine(&points, i) {
            angles[j] = fitted;
            refined.push(j);
        }
    }
    for i in suppress(&angles, refined) {
        let (value, entry, exit) = angles[i];
        let time = start + (i + 12) as f64 * GRID;
        out.actions.push(Action {
            kind: "COD".into(),
            peak_ms: time,
            start_ms: time,
            end_ms: time,
            value,
            speeds: Some((entry, exit)),
        });
    }
}

type Turn = (f64, f64, f64); // unsigned angle, entry speed, exit speed

fn turn(u: Point, v: Point) -> Turn {
    let (entry, exit) = (u.0.hypot(u.1), v.0.hypot(v.1));
    let angle = (u.0 * v.1 - u.1 * v.0)
        .abs()
        .atan2(u.0 * v.0 + u.1 * v.1)
        .to_degrees();
    if entry >= 3. - EPS && exit >= 2. - EPS && angle > 45. + EPS {
        (angle, entry, exit)
    } else {
        (0., 0., 0.)
    }
}

// Least-squares slope with intercept at 10 Hz. For 11 points, the
// centred time weights divided by the sum of squares are (i - 5) / 11.
fn slope(points: &[Point]) -> Point {
    let (x, y) = points.iter().enumerate().fold((0., 0.), |(x, y), (i, p)| {
        let w = i as f64 - 5.;
        (x + w * p.0, y + w * p.1)
    });
    (x / 11., y / 11.)
}

fn refine(points: &[Point], i: usize) -> Option<(usize, Turn)> {
    // Indices refer to 25-point window starts. Require full coverage
    // even when a fit would be possible closer to the end of the run.
    let mut best = None;
    let mut largest = 0.;
    for j in i.saturating_sub(2)..=(i + 2).min(points.len() - 25) {
        let centre = j + 12;
        let fitted = turn(
            slope(&points[centre - 10..=centre]),
            slope(&points[centre..=centre + 10]),
        );
        if fitted.0 > largest + EPS {
            largest = fitted.0;
            best = Some((j, fitted));
        }
    }
    best
}

fn maxima(angles: &[Turn]) -> Vec<usize> {
    let mut peaks = Vec::new();
    let mut i = 0;
    while i < angles.len() {
        let value = angles[i].0;
        let mut j = i + 1;
        while j < angles.len() && (angles[j].0 - value).abs() <= EPS {
            j += 1;
        }
        if value > 0.
            && (i == 0 || angles[i - 1].0 < value)
            && (j == angles.len() || angles[j].0 < value)
        {
            peaks.push(i);
        }
        i = j;
    }
    suppress(angles, peaks)
}

fn suppress(angles: &[Turn], mut peaks: Vec<usize>) -> Vec<usize> {
    if peaks.len() < 2 {
        return peaks;
    }
    peaks.sort_by_key(|&i| (std::cmp::Reverse((angles[i].0 / EPS).round() as i64), i));
    let mut blocked = vec![false; angles.len()];
    peaks.retain(|&i| {
        if blocked[i] {
            return false;
        }
        blocked[i.saturating_sub(9)..(i + 10).min(angles.len())].fill(true);
        true
    });
    peaks
}

fn efforts(values: &[f64], first: f64, sign: f64, out: &mut Detection) {
    let excess = |i: usize| {
        let x = sign * values[i] - 3.;
        if x.abs() <= EPS {
            0.
        } else {
            x
        }
    };
    let time = |i: usize| first + i as f64 * GRID;
    let crossing = |i| time(i) + GRID * excess(i) / (excess(i) - excess(i + 1));
    let mut i = 0;
    while i < values.len() {
        if excess(i) <= 0. {
            i += 1;
            continue;
        }
        let start = if i == 0 { first } else { crossing(i - 1) };
        let mut peak = i;
        while i < values.len() && excess(i) > 0. {
            if excess(i) > excess(peak) + EPS {
                peak = i;
            }
            i += 1;
        }
        let end = if i == values.len() {
            time(i - 1)
        } else {
            crossing(i - 1)
        };
        if end - start >= 500. - 1e-6 {
            out.actions.push(Action {
                kind: if sign > 0. { "ACC" } else { "DEC" }.into(),
                start_ms: start,
                end_ms: end,
                peak_ms: time(peak),
                value: values[peak],
                speeds: None,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gaussian_matches_scipy_reflect_at_25_hz() {
        let raw: Vec<_> = (0..30)
            .map(|i| (i as f64 * 40., (f64::from(i == 0), f64::from(i == 29))))
            .collect();
        let p = smooth_positions(&raw);
        for (i, w) in [0.4789317857089249, 0.3223087035023845, 0.14533552302823932]
            .into_iter()
            .enumerate()
        {
            assert!((p[i].0 - w).abs() < 1e-12);
            assert!((p[29 - i].1 - w).abs() < 1e-12);
        }
        assert_eq!(p[7].0, 0.);
    }

    #[test]
    fn weights_follow_elapsed_time_on_irregular_samples() {
        let raw: Vec<_> = [
            0., 100., 200., 300., 400., 460., 500., 600., 700., 800., 900., 1000.,
        ]
        .into_iter()
        .map(|t| (t, (f64::from(t == 460.), f64::from(t == 600.))))
        .collect();
        let (x, y) = smooth_positions(&raw)[6];
        assert!((x / y - ((100_f64.powi(2) - 40_f64.powi(2)) / 7200.).exp()).abs() < 1e-12);
    }

    #[test]
    fn interpolated_duration_and_earliest_plateau() {
        for (edge, count) in [(2., 1), (3. - 101. / 99., 0)] {
            let mut out = Detection::default();
            efforts(&[edge, 4., 4., 4., 4., 4., edge], 0., 1., &mut out);
            assert_eq!(out.actions.len(), count);
            if let Some(a) = out.actions.first() {
                assert_eq!(a.peak_ms, 100.);
                assert_eq!(a.end_ms - a.start_ms, 500.);
            }
        }
    }
    #[test]
    fn both_turn_stages_require_asymmetric_speeds_and_strict_angle() {
        assert_eq!(turn((3., 0.), (0., 2.)), (90., 3., 2.));
        assert_eq!(turn((2.99, 0.), (0., 4.)).0, 0.);
        assert_eq!(turn((4., 0.), (0., 1.99)).0, 0.);
        assert_eq!(turn((4., 0.), (2., 2.)).0, 0.);
    }

    #[test]
    fn refinement_needs_a_complete_window_and_qualifying_fit() {
        let path = |exit: f64| {
            (0..25)
                .map(|i| {
                    let t = (i as f64 - 12.) / 10.;
                    (4. * t.min(0.), exit * t.max(0.))
                })
                .collect::<Vec<_>>()
        };
        let (j, fit) = refine(&path(2.), 0).unwrap();
        assert_eq!(j, 0);
        assert!((fit.0 - 90.).abs() < EPS);
        assert!(refine(&path(1.9), 0).is_none());
    }

    #[test]
    fn refined_peaks_are_suppressed_again_after_moving() {
        let mut angles = vec![(0., 0., 0.); 25];
        for i in [2, 10, 20] {
            angles[i].0 = 85.;
        }
        assert_eq!(suppress(&angles, vec![10, 2, 20]), [2, 20]);
        angles[10].0 = 90.;
        assert_eq!(suppress(&angles, vec![2, 10, 20]), [10, 20]);
    }

    #[test]
    fn suppression_uses_grid_distance() {
        let mut angles = vec![(0., 0., 0.); 18];
        for (i, v) in [(0, 60.), (7, 90.), (8, 90.), (17, 70.)] {
            angles[i].0 = v;
        }
        assert_eq!(maxima(&angles), [7, 17]);
    }
}
