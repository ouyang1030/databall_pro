//! Geometry checks for the calibration 4-point picker.
//!
//! Drives the live red/green feedback as the analyst drags markers:
//! convex hull check, aspect ratio bounds, inner-angle minimum.  Pure
//! math — no DB, no Tauri, no async — so it stays cheap to test and
//! cheap to call on every pointermove from the dialog.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Outcome of `geometry_check`.  Variants drive the dialog's inline
/// status messages; localized on the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum GeometryReport {
    Convex,
    Concave,
    TooNarrow,
    TooWide,
    AngleViolation { vertex: u32, degrees: f64 },
}

// ─── thresholds ─────────────────────────────────────────────────────────
// Tuned against a corpus of broadcast camera angles — see Sprint 2 spec.
// Wider would let users pick a goal-line camera view that's mostly off
// the field; narrower would reject the legitimate end-line angles.

const MIN_ASPECT_RATIO: f64 = 1.2;
const MAX_ASPECT_RATIO: f64 = 2.5;
const MIN_INNER_ANGLE_DEG: f64 = 30.0;

/// Decide whether a 4-point pick is a usable field outline.  Order
/// matters — convexity gate first (gives the clearest user error),
/// then aspect, then per-vertex angles.
pub(super) fn geometry_check(pts: [[f64; 2]; 4]) -> GeometryReport {
    if !is_convex(&pts) {
        return GeometryReport::Concave;
    }

    let aspect = aspect_ratio(&pts);
    if aspect < MIN_ASPECT_RATIO {
        return GeometryReport::TooNarrow;
    }
    if aspect > MAX_ASPECT_RATIO {
        return GeometryReport::TooWide;
    }

    for i in 0..4 {
        let angle = inner_angle_deg(&pts, i);
        if angle < MIN_INNER_ANGLE_DEG {
            return GeometryReport::AngleViolation {
                vertex: i as u32,
                degrees: angle,
            };
        }
    }

    GeometryReport::Convex
}

/// Cross-product sign check across all 4 vertices.  Returns false if
/// any cross flips sign — that's a concave/self-intersecting quad.
fn is_convex(pts: &[[f64; 2]; 4]) -> bool {
    let mut last_sign = 0.0;
    for i in 0..4 {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % 4];
        let p2 = pts[(i + 2) % 4];
        let cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
        if cross.abs() < 1e-9 {
            continue; // collinear point — skip, don't fail
        }
        if last_sign != 0.0 && cross.signum() != last_sign {
            return false;
        }
        last_sign = cross.signum();
    }
    true
}

/// Width / height of the axis-aligned bounding box.  Cheap proxy for
/// "is the picked quad shaped roughly like a soccer pitch?".
fn aspect_ratio(pts: &[[f64; 2]; 4]) -> f64 {
    let xs = pts.iter().map(|p| p[0]);
    let ys = pts.iter().map(|p| p[1]);
    let w = xs.clone().fold(f64::NEG_INFINITY, f64::max) - xs.fold(f64::INFINITY, f64::min);
    let h = ys.clone().fold(f64::NEG_INFINITY, f64::max) - ys.fold(f64::INFINITY, f64::min);
    if h < 1e-9 {
        return f64::INFINITY;
    }
    w / h
}

fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

/// Interior angle at vertex `vertex` (0..4) in degrees.  Acute corners
/// indicate the user picked a degenerate viewpoint — broadcast cams
/// rarely produce field outlines with sub-30° corners.
fn inner_angle_deg(pts: &[[f64; 2]; 4], vertex: usize) -> f64 {
    let prev = pts[(vertex + 3) % 4];
    let curr = pts[vertex];
    let next = pts[(vertex + 1) % 4];
    let a = [prev[0] - curr[0], prev[1] - curr[1]];
    let b = [next[0] - curr[0], next[1] - curr[1]];
    let dot = a[0] * b[0] + a[1] * b[1];
    let mag = dist([0.0, 0.0], a) * dist([0.0, 0.0], b);
    if mag < 1e-9 {
        return 0.0;
    }
    let cos = (dot / mag).clamp(-1.0, 1.0);
    cos.acos().to_degrees()
}
