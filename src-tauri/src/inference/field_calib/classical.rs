//! Classical green-mask calibration — port of `auto_calibrate_cv.py`.
//!
//! Fits a 4-vertex polygon to the largest green region; the vertices are the
//! pitch corners *if* the whole field is in frame with grass ending at the
//! touchlines. Kept purely as a line-fit seed / last-resort fallback, exactly
//! like the Python ladder.
//!
//! Deviation from cv2: Douglas-Peucker runs on the region's convex hull
//! rather than the raw external contour (grass blobs are near-convex, so the
//! simplified quad is the same in practice), and "contour area" is the
//! component's pixel count.

use super::super::geometry::{order_quad, Quad};
use super::chamfer::{convex_hull, FieldMasks};
use super::AutoCalibResult;

const MIN_AREA_RATIO: f64 = 0.18;
const MIN_CONFIDENCE: f64 = 0.55;
pub(super) const ASPECT_RATIO_MIN: f64 = 1.2;
pub(super) const ASPECT_RATIO_MAX: f64 = 2.5;
/// approxPolyDP epsilon ladder as fractions of the hull perimeter.
const EPSILON_LADDER: [f64; 4] = [0.015, 0.025, 0.04, 0.06];

/// Convex + aspect-ratio gate for a green blob that is the *whole* pitch seen
/// roughly side-on. The 1.2–2.5 band means nothing for a partial or broadcast
/// view (those run 5.4–20), which is why the save path no longer applies it
/// (`openspec/changes/gate-persisted-calibration-geometry`).
pub fn passes_geometry(quad: &Quad) -> bool {
    if !is_convex(quad) {
        return false;
    }
    let dist = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
    let avg_w = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2.0;
    let avg_h = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2.0;
    if avg_h < 1e-6 {
        return false;
    }
    let aspect = avg_w / avg_h;
    (ASPECT_RATIO_MIN..=ASPECT_RATIO_MAX).contains(&aspect)
}

fn is_convex(quad: &Quad) -> bool {
    let mut sign: Option<bool> = None;
    for i in 0..4 {
        let (a, b, c) = (quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]);
        let cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if cross.abs() < 1e-6 {
            continue;
        }
        let positive = cross > 0.0;
        match sign {
            None => sign = Some(positive),
            Some(s) if s != positive => return false,
            _ => {}
        }
    }
    sign.is_some()
}

/// Return a 4-corner pitch calibration from the green blob, or `None`.
pub fn auto_calibrate_cv(masks: &FieldMasks) -> Option<AutoCalibResult> {
    let frame_area = (masks.width * masks.height) as f64;
    if (masks.green_area as f64) / frame_area < MIN_AREA_RATIO {
        return None;
    }

    // Hull of the green region (per-row extremal pixels give full support).
    let mut pts: Vec<[f64; 2]> = Vec::new();
    for y in 0..masks.height {
        let row = &masks.green.data[y * masks.width..(y + 1) * masks.width];
        if let (Some(a), Some(b)) = (
            row.iter().position(|&v| v != 0),
            row.iter().rposition(|&v| v != 0),
        ) {
            pts.push([a as f64, y as f64]);
            if b != a {
                pts.push([b as f64, y as f64]);
            }
        }
    }
    if pts.len() < 3 {
        return None;
    }
    let hull = convex_hull(&mut pts);
    if hull.len() < 4 {
        return None;
    }
    let perimeter = polygon_perimeter(&hull);

    // Progressively coarser simplification until the hull collapses to 4
    // vertices (perspective bows the touchline into 5-6 vertex polygons).
    let mut quad: Option<Quad> = None;
    for eps_ratio in EPSILON_LADDER {
        let simplified = approx_poly_closed(&hull, eps_ratio * perimeter);
        if simplified.len() == 4 {
            quad = Some([simplified[0], simplified[1], simplified[2], simplified[3]]);
            break;
        }
    }
    let ordered = order_quad(&quad?);
    if !passes_geometry(&ordered) {
        return None;
    }

    // Confidence = rectangularity: component area / hull area.
    let hull_area = polygon_area(&hull);
    if hull_area <= 0.0 {
        return None;
    }
    let confidence = (masks.green_area as f64 / hull_area).clamp(0.0, 1.0);
    if confidence < MIN_CONFIDENCE {
        return None;
    }

    Some(AutoCalibResult {
        points_pixel: ordered,
        confidence: confidence as f32,
        method: "opencv-greenmask".into(),
        correspondences: None,
    })
}

fn polygon_perimeter(poly: &[[f64; 2]]) -> f64 {
    poly.iter()
        .zip(poly.iter().cycle().skip(1))
        .take(poly.len())
        .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
        .sum()
}

fn polygon_area(poly: &[[f64; 2]]) -> f64 {
    let mut acc = 0.0;
    for i in 0..poly.len() {
        let a = poly[i];
        let b = poly[(i + 1) % poly.len()];
        acc += a[0] * b[1] - b[0] * a[1];
    }
    acc.abs() / 2.0
}

/// Douglas-Peucker for a CLOSED polygon: split at the two mutually farthest
/// vertices, simplify each open chain, and rejoin (cv2's approxPolyDP
/// closed-curve strategy).
fn approx_poly_closed(poly: &[[f64; 2]], epsilon: f64) -> Vec<[f64; 2]> {
    let n = poly.len();
    if n <= 4 {
        return poly.to_vec();
    }
    // Farthest vertex pair (hulls are small — O(n²) is fine).
    let (mut best_i, mut best_j, mut best_d) = (0usize, 0usize, -1.0f64);
    for i in 0..n {
        for j in i + 1..n {
            let d = (poly[i][0] - poly[j][0]).hypot(poly[i][1] - poly[j][1]);
            if d > best_d {
                best_d = d;
                best_i = i;
                best_j = j;
            }
        }
    }
    let chain_a: Vec<[f64; 2]> = (best_i..=best_j).map(|k| poly[k]).collect();
    let chain_b: Vec<[f64; 2]> = (best_j..n).chain(0..=best_i).map(|k| poly[k]).collect();
    let mut out = douglas_peucker(&chain_a, epsilon);
    let simplified_b = douglas_peucker(&chain_b, epsilon);
    // Chain endpoints are shared; skip them when joining.
    out.extend(
        simplified_b
            .iter()
            .skip(1)
            .take(simplified_b.len().saturating_sub(2)),
    );
    out
}

fn douglas_peucker(chain: &[[f64; 2]], epsilon: f64) -> Vec<[f64; 2]> {
    if chain.len() < 3 {
        return chain.to_vec();
    }
    let (first, last) = (chain[0], chain[chain.len() - 1]);
    let mut max_dist = 0.0f64;
    let mut index = 0usize;
    for (i, p) in chain.iter().enumerate().skip(1).take(chain.len() - 2) {
        let d = point_segment_distance(*p, first, last);
        if d > max_dist {
            max_dist = d;
            index = i;
        }
    }
    if max_dist > epsilon {
        let mut left = douglas_peucker(&chain[..=index], epsilon);
        let right = douglas_peucker(&chain[index..], epsilon);
        left.pop();
        left.extend(right);
        left
    } else {
        vec![first, last]
    }
}

fn point_segment_distance(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-12 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len_sq).clamp(0.0, 1.0);
    (p[0] - (a[0] + t * dx)).hypot(p[1] - (a[1] + t * dy))
}

#[cfg(test)]
mod tests {
    use super::super::mask::GrayImage;
    use super::*;

    fn masks_with_green_quad(quad: &Quad, w: usize, h: usize) -> FieldMasks {
        // Rasterize the quad by scanline point-in-polygon.
        let mut green = GrayImage::zeros(w, h);
        let mut area = 0usize;
        for y in 0..h {
            for x in 0..w {
                if super::super::super::geometry::point_in_polygon([x as f64, y as f64], quad) {
                    green.data[y * w + x] = 255;
                    area += 1;
                }
            }
        }
        FieldMasks {
            width: w,
            height: h,
            green,
            green_area: area,
            white: GrayImage::zeros(w, h),
            dt: vec![40.0; w * h],
        }
    }

    #[test]
    fn recovers_trapezoid_corners_from_green_blob() {
        // Side-on pitch trapezoid covering most of a 320×180 frame.
        let truth: Quad = [[40.0, 30.0], [280.0, 30.0], [310.0, 160.0], [10.0, 160.0]];
        let masks = masks_with_green_quad(&truth, 320, 180);
        let result = auto_calibrate_cv(&masks).expect("should fit");
        assert_eq!(result.method, "opencv-greenmask");
        assert!(result.confidence > 0.9, "confidence {}", result.confidence);
        for (got, want) in result.points_pixel.iter().zip(truth.iter()) {
            let d = (got[0] - want[0]).hypot(got[1] - want[1]);
            assert!(d < 6.0, "corner {got:?} vs {want:?}");
        }
    }

    #[test]
    fn rejects_small_green_regions() {
        let tiny: Quad = [[10.0, 10.0], [50.0, 10.0], [50.0, 30.0], [10.0, 30.0]];
        let masks = masks_with_green_quad(&tiny, 320, 180);
        assert!(auto_calibrate_cv(&masks).is_none());
    }

    #[test]
    fn geometry_gate_rejects_wrong_aspect() {
        // A tall quad (aspect < 1.2) must fail.
        let tall: Quad = [[0.0, 0.0], [10.0, 0.0], [10.0, 30.0], [0.0, 30.0]];
        assert!(!passes_geometry(&tall));
        // A plain broadcast trapezoid passes.
        let ok: Quad = [[40.0, 30.0], [280.0, 30.0], [310.0, 160.0], [10.0, 160.0]];
        assert!(passes_geometry(&ok));
    }

    #[test]
    fn non_convex_quad_fails_geometry() {
        let bowtie: Quad = [[0.0, 0.0], [100.0, 0.0], [0.0, 60.0], [100.0, 60.0]];
        assert!(!passes_geometry(&bowtie));
    }
}
