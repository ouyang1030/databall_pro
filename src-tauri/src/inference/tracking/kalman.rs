//! Metric constant-velocity Kalman filter for **field-space** tracking.
//!
//! State: `[fx, fy, vfx, vfy]` — field position (meters) and velocity (m/s).
//! The measurement is the field position `(fx, fy)` obtained by projecting a
//! detection's bbox bottom-center through the per-frame calibration homography.
//! Because field coordinates are camera-invariant, a stationary player has a
//! stationary state no matter how the camera pans/zooms — the whole point of
//! tracking here instead of in image space.
//!
//! Unlike the old image-space filter (which stepped one *frame* per predict),
//! `predict` takes the **real elapsed time** `dt` in seconds, so a non-unit
//! `frame_skip` and uneven frame timing are handled correctly. Process noise
//! follows the standard discrete white-noise-acceleration model.

use nalgebra::{SMatrix, SVector};

pub type State = SVector<f64, 4>;
pub type StateCov = SMatrix<f64, 4, 4>;
pub type Measurement = SVector<f64, 2>;
type MeasCov = SMatrix<f64, 2, 2>;
type Update = SMatrix<f64, 2, 4>;

/// Measurement noise std (meters). Absorbs per-frame homography projection
/// error on the bbox bottom-center. Tuned on real footage (task 6.1).
const MEAS_STD_M: f64 = 0.5;
/// Initial position std (meters) for a fresh track.
const INIT_POS_STD_M: f64 = 1.0;
/// Initial velocity std (m/s) — a player may already be moving when first seen.
const INIT_VEL_STD_MS: f64 = 5.0;
/// Process acceleration std (m/s²) driving the constant-velocity model's noise.
const ACCEL_STD_MS2: f64 = 4.0;

fn measurement_matrix() -> Update {
    let mut h = Update::zeros();
    h[(0, 0)] = 1.0;
    h[(1, 1)] = 1.0;
    h
}

/// Create a track state from an unassociated field measurement `(fx, fy)`.
/// Velocity starts at 0 with a wide prior so the first correction can pick up
/// real motion.
pub fn initiate(measurement: &Measurement) -> (State, StateCov) {
    let mean = State::new(measurement[0], measurement[1], 0.0, 0.0);
    let std = [
        INIT_POS_STD_M,
        INIT_POS_STD_M,
        INIT_VEL_STD_MS,
        INIT_VEL_STD_MS,
    ];
    let mut cov = StateCov::zeros();
    for i in 0..4 {
        cov[(i, i)] = std[i] * std[i];
    }
    (mean, cov)
}

/// Prediction step over `dt` seconds (constant velocity + white-noise accel).
pub fn predict(mean: &State, cov: &StateCov, dt: f64) -> (State, StateCov) {
    let dt = dt.max(0.0);
    let mut f = StateCov::identity();
    f[(0, 2)] = dt;
    f[(1, 3)] = dt;

    // Discrete white-noise acceleration process noise, x and y independent.
    let q = ACCEL_STD_MS2 * ACCEL_STD_MS2;
    let (dt2, dt3, dt4) = (dt * dt, dt * dt * dt, dt * dt * dt * dt);
    let mut motion_cov = StateCov::zeros();
    for a in 0..2 {
        let (p, v) = (a, a + 2); // position / velocity index for this axis
        motion_cov[(p, p)] = dt4 / 4.0 * q;
        motion_cov[(p, v)] = dt3 / 2.0 * q;
        motion_cov[(v, p)] = dt3 / 2.0 * q;
        motion_cov[(v, v)] = dt2 * q;
    }
    (f * mean, f * cov * f.transpose() + motion_cov)
}

/// Project the state distribution into measurement space.
fn project(mean: &State, cov: &StateCov) -> (Measurement, MeasCov) {
    let hm = measurement_matrix();
    let mut innovation_cov = MeasCov::zeros();
    innovation_cov[(0, 0)] = MEAS_STD_M * MEAS_STD_M;
    innovation_cov[(1, 1)] = MEAS_STD_M * MEAS_STD_M;
    (hm * mean, hm * cov * hm.transpose() + innovation_cov)
}

/// Correction step with a new field measurement `(fx, fy)`.
pub fn update(mean: &State, cov: &StateCov, measurement: &Measurement) -> (State, StateCov) {
    let (projected_mean, projected_cov) = project(mean, cov);

    // Kalman gain K = P Hᵀ S⁻¹ via Cholesky of the (SPD) innovation cov.
    // Fall back to the prediction unchanged if S is numerically degenerate —
    // dropping one correction beats poisoning the whole track with NaNs.
    let Some(chol) = projected_cov.cholesky() else {
        log::warn!("kalman update: innovation covariance not SPD; skipping correction");
        return (*mean, *cov);
    };
    let pht = cov * measurement_matrix().transpose(); // 4×2
    let gain = chol.solve(&pht.transpose()).transpose(); // 4×2

    let innovation = measurement - projected_mean;
    let new_mean = mean + gain * innovation;
    let new_cov = cov - gain * projected_cov * gain.transpose();
    (new_mean, new_cov)
}

/// Field position `(fx, fy)` of a state.
pub fn state_position(mean: &State) -> [f64; 2] {
    [mean[0], mean[1]]
}

/// Shrink a *lost* track's velocity toward zero as a first-order Gauss-Markov
/// process with per-step retention `factor = exp(−dt/τ) ∈ [0,1]`.
///
/// A track that stops matching is usually **occluded, not stopped** — and when
/// two players cross, their opposite headings are the only thing distinguishing
/// two otherwise identical same-team detections. Hard-zeroing the velocity (what
/// this replaces) discarded that heading on the very first unmatched frame.
/// Decaying keeps it through the handful of frames a crossing lasts, while
/// still bounding the total extrapolated drift to `v·τ` (≈1.5 m at a jog, ≤3.3 m
/// at a full sprint) — so a long occlusion converges to a hold instead of
/// sailing the prediction off the pitch, which is what the zeroing was for.
///
/// The velocity covariance reverts toward the fresh-track prior by the same
/// factor. That matters independently of the decay: the previous in-place
/// zeroing edited `mean` behind the filter's back, leaving it *confidently*
/// wrong — certain of a velocity it had just invented — until process noise
/// widened it again.
pub fn decay_velocity(mean: &State, cov: &StateCov, factor: f64) -> (State, StateCov) {
    let f = factor.clamp(0.0, 1.0);

    let mut mean = *mean;
    mean[2] *= f;
    mean[3] *= f;

    // `v ← f·v` is a linear map on the state, so each covariance entry picks up
    // one factor of `f` per velocity index it touches: `f²` for velocity-
    // velocity, `f` for position-velocity, unchanged for position-position.
    let mut cov = *cov;
    for i in 0..4 {
        for j in 0..4 {
            let velocity_indices = i32::from(i >= 2) + i32::from(j >= 2);
            cov[(i, j)] *= f.powi(velocity_indices);
        }
    }
    // Mean-reversion noise, so the velocity block heads back toward the
    // fresh-track prior rather than collapsing to a false certainty of zero.
    for v in 2..4 {
        cov[(v, v)] += (1.0 - f * f) * INIT_VEL_STD_MS * INIT_VEL_STD_MS;
    }
    (mean, cov)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initiate_centers_state_on_measurement() {
        let (mean, cov) = initiate(&Measurement::new(30.0, 20.0));
        assert_eq!(mean[0], 30.0);
        assert_eq!(mean[1], 20.0);
        assert_eq!(mean[2], 0.0);
        assert_eq!(mean[3], 0.0);
        assert!((cov[(0, 0)] - INIT_POS_STD_M * INIT_POS_STD_M).abs() < 1e-9);
    }

    #[test]
    fn stationary_point_stays_put() {
        let (mut mean, mut cov) = initiate(&Measurement::new(50.0, 34.0));
        for _ in 0..20 {
            (mean, cov) = predict(&mean, &cov, 0.033);
            (mean, cov) = update(&mean, &cov, &Measurement::new(50.0, 34.0));
        }
        assert!((mean[0] - 50.0).abs() < 1e-3, "fx {}", mean[0]);
        assert!((mean[1] - 34.0).abs() < 1e-3, "fy {}", mean[1]);
        assert!(mean[2].abs() < 0.1 && mean[3].abs() < 0.1, "velocity drift");
    }

    #[test]
    fn constant_velocity_extrapolates_over_variable_dt() {
        // 2 m/s along x, sampled at uneven dt; the filter must converge on the
        // velocity and predict the next position from the real elapsed time.
        let (mut mean, mut cov) = initiate(&Measurement::new(0.0, 0.0));
        let dts = [0.033, 0.066, 0.04, 0.05, 0.033, 0.066, 0.033, 0.04];
        let mut t = 0.0;
        for &dt in dts.iter().cycle().take(40) {
            t += dt;
            (mean, cov) = predict(&mean, &cov, dt);
            (mean, cov) = update(&mean, &cov, &Measurement::new(2.0 * t, 0.0));
        }
        assert!((mean[2] - 2.0).abs() < 0.2, "vx {}", mean[2]);
        assert!(
            (mean[0] - 2.0 * t).abs() < 0.5,
            "fx {} vs {}",
            mean[0],
            2.0 * t
        );
    }

    #[test]
    fn decay_velocity_shrinks_speed_and_widens_its_variance() {
        let (mut mean, mut cov) = initiate(&Measurement::new(10.0, 10.0));
        mean[2] = 6.0;
        mean[3] = -2.0;
        // A converged velocity estimate is *tight*; the decay must not leave it
        // tight while quietly moving the mean.
        cov[(2, 2)] = 0.25;
        cov[(3, 3)] = 0.25;

        let (decayed, wider) = decay_velocity(&mean, &cov, 0.5);
        assert!((decayed[2] - 3.0).abs() < 1e-12);
        assert!((decayed[3] + 1.0).abs() < 1e-12);
        // Position untouched by the decay itself.
        assert_eq!(decayed[0], mean[0]);
        assert_eq!(decayed[1], mean[1]);
        assert!(wider[(2, 2)] > cov[(2, 2)], "velocity variance must grow");
        assert!(
            wider[(0, 0)] - cov[(0, 0)] < 1e-12,
            "position variance held"
        );
    }

    #[test]
    fn repeated_decay_bounds_total_drift() {
        // A sprinter lost for a long time: the prediction must converge, and the
        // total distance it extrapolates must stay bounded by ≈ v·τ — the
        // property that lets us keep the heading without the runaway drift the
        // old hard-zeroing existed to prevent.
        const TAU: f64 = 0.3;
        const DT: f64 = 0.066;
        let (mut mean, mut cov) = initiate(&Measurement::new(0.0, 34.0));
        mean[2] = 10.0;
        let start_x = mean[0];

        let mut last_step = f64::INFINITY;
        for _ in 0..60 {
            let previous_x = mean[0];
            (mean, cov) = decay_velocity(&mean, &cov, (-DT / TAU).exp());
            (mean, cov) = predict(&mean, &cov, DT);
            last_step = mean[0] - previous_x;
        }
        assert!(last_step < 0.001, "prediction still creeping: {last_step}");
        let drift = mean[0] - start_x;
        assert!(drift < 10.0 * TAU + 0.1, "unbounded drift: {drift}");
        assert!(
            drift > 1.0,
            "decayed instantly instead of coasting: {drift}"
        );
    }

    #[test]
    fn update_shrinks_position_variance() {
        let (mean, cov) = initiate(&Measurement::new(10.0, 10.0));
        let (mean, cov) = predict(&mean, &cov, 0.033);
        let var_before = cov[(0, 0)];
        let (_mean, cov) = update(&mean, &cov, &Measurement::new(10.5, 10.0));
        assert!(cov[(0, 0)] < var_before);
    }
}
