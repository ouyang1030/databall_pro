//! Non-degeneracy checks for a calibration.
//!
//! Pure math — no DB, no Tauri, no async.
//!
//! Only one property of the outline is worth gating a save on: whether the four
//! reprojected pitch corners form a simple (non-self-intersecting) quad. That
//! test is invariant to *where* the corners land, which matters because a
//! moving broadcast camera routinely puts them thousands of pixels outside the
//! frame.
//!
//! The outline alone is not enough, though. A mislabelled correspondence set
//! can leave `solve_homography_n` with no solution of the form it looks for
//! (its inhomogeneous DLT pins `h22 = 1`, which a folded correspondence order
//! can make impossible) and it then returns a collapsed matrix whose outline is
//! still finite and still convex. What gives that away is that the matrix does
//! not reproduce the points it was solved from — measured, a good pose
//! reprojects its own references to 0.0000 m while a folded one lands 34 m out.
//! A field or pixel set that is entirely collinear is degenerate the other way:
//! the residual stays at zero because the collapsed matrix satisfies every
//! point, so that one has to be caught on the input.
//!
//! This module used to also bound the outline's bounding-box aspect ratio
//! (1.2–2.5) and its smallest interior angle (≥ 30°). Both were tuned for a
//! four-corner picker in which the analyst clicked all four corners *on screen*,
//! and both reject ordinary moving-camera poses — measured over broadcast quads
//! with corners outside the frame, the aspect ratio runs 5.4–20.0 and the
//! smallest interior angle 4–23°. They went out with the picker; see
//! `openspec/changes/gate-persisted-calibration-geometry`.

use serde::{Deserialize, Serialize};

use crate::inference::geometry::is_convex_quad;
use specta::Type;

/// Outcome of [`geometry_check`].
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum GeometryReport {
    Convex,
    Concave,
}

/// How far a persisted calibration may put its own reference points from where
/// the user placed them, in metres, before the solve is treated as degenerate.
///
/// Deliberately loose. Hand placement and the inline editor's weighted fit both
/// leave real residuals, and this is a gate against a collapsed matrix, not a
/// quality score: good poses measure 0 m and a folded one 34 m.
pub(super) const MAX_REFERENCE_RESIDUAL_M: f64 = 10.0;

/// Whether every point lies on one line — a set that cannot determine a
/// homography. Checked on the pixel and field sides independently.
pub(super) fn points_are_collinear(pts: &[[f64; 2]]) -> bool {
    if pts.len() < 3 {
        return true;
    }
    // Take the two most distant points as the reference line, then ask whether
    // anything leaves it. Using the extremes keeps the line well conditioned.
    let mut a = pts[0];
    let mut b = pts[0];
    let mut best = -1.0;
    for p in pts {
        for q in pts {
            let d = (p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2);
            if d > best {
                best = d;
                a = *p;
                b = *q;
            }
        }
    }
    let span = best.sqrt();
    if span < 1e-9 {
        return true; // every point in the same place
    }
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    // Anything under a thousandth of the set's own extent is "on the line",
    // which keeps the test scale-free across pixels and metres.
    let tolerance = (span * 1e-3).max(1e-9);
    !pts.iter().any(|p| {
        let cross = (p[0] - a[0]) * dy - (p[1] - a[1]) * dx;
        (cross / span).abs() > tolerance
    })
}

/// Decide whether a reprojected pitch outline is usable.
///
/// A bow-tie means the homography folds the pitch over itself: the ROI polygon
/// the tracker builds from it is nonsense and every projection through it is
/// wrong. Everything else — however extreme the perspective — is a pose some
/// camera can genuinely produce.
pub(super) fn geometry_check(pts: [[f64; 2]; 4]) -> GeometryReport {
    if pts.iter().any(|p| !p[0].is_finite() || !p[1].is_finite()) || !is_convex_quad(&pts) {
        return GeometryReport::Concave;
    }
    GeometryReport::Convex
}

#[cfg(test)]
mod tests {
    use super::*;

    const TACTICAL: [[f64; 2]; 4] = [
        [100.0, 80.0],
        [1820.0, 80.0],
        [1820.0, 1000.0],
        [100.0, 1000.0],
    ];

    #[test]
    fn accepts_a_pitch_that_fits_on_screen() {
        assert_eq!(geometry_check(TACTICAL), GeometryReport::Convex);
    }

    /// The reason the aspect and angle bounds are gone: these are ordinary
    /// broadcast poses, and the old gate rejected every one of them.
    #[test]
    fn accepts_broadcast_outlines_that_run_off_the_frame() {
        for quad in [
            [
                [-800.0, 150.0],
                [2700.0, 150.0],
                [3400.0, 1050.0],
                [-1500.0, 1050.0],
            ],
            [
                [-5000.0, 220.0],
                [8000.0, 260.0],
                [9800.0, 1040.0],
                [-6600.0, 1010.0],
            ],
            [
                [-40000.0, 500.0],
                [52000.0, 505.0],
                [60000.0, 1070.0],
                [-46000.0, 1065.0],
            ],
        ] {
            assert_eq!(
                geometry_check(quad),
                GeometryReport::Convex,
                "rejected a legitimate off-frame pose: {quad:?}"
            );
        }
    }

    #[test]
    fn rejects_a_folded_outline() {
        // Corners in bow-tie order: the homography folds the pitch over itself.
        let bowtie = [
            [100.0, 80.0],
            [1820.0, 1000.0],
            [1820.0, 80.0],
            [100.0, 1000.0],
        ];
        assert_eq!(geometry_check(bowtie), GeometryReport::Concave);
    }

    #[test]
    fn rejects_non_finite_corners() {
        let mut bad = TACTICAL;
        bad[2][0] = f64::NAN;
        assert_eq!(geometry_check(bad), GeometryReport::Concave);
        bad[2][0] = f64::INFINITY;
        assert_eq!(geometry_check(bad), GeometryReport::Concave);
    }
}
