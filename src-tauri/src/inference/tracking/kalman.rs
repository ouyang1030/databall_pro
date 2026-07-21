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
    fn update_shrinks_position_variance() {
        let (mean, cov) = initiate(&Measurement::new(10.0, 10.0));
        let (mean, cov) = predict(&mean, &cov, 0.033);
        let var_before = cov[(0, 0)];
        let (_mean, cov) = update(&mean, &cov, &Measurement::new(10.5, 10.0));
        assert!(cov[(0, 0)] < var_before);
    }
}
