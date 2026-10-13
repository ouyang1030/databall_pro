//! Robust per-period offset between the event clock and the tracking clock.

use super::types::{ClockModel, Profile};

fn median(values: &mut [i64]) -> i64 {
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2
    }
}

/// Fit `tracking ≈ event + offset` from anchor residuals (candidate time minus
/// event time). Only an offset is fitted: one period of manually keyed events
/// cannot separate drift from keying noise.
pub fn estimate_offset(residuals_ms: &[i64], profile: &Profile) -> ClockModel {
    let unresolved = ClockModel {
        offset_ms: 0,
        anchors: residuals_ms.len(),
        inliers: 0,
        mad_ms: 0,
        resolved: false,
    };
    if residuals_ms.is_empty() {
        return unresolved;
    }
    let mut offset = median(&mut residuals_ms.to_vec());
    let mut inliers: Vec<i64> = Vec::new();
    // Re-centre on the anchors inside the working band; the coarse search
    // also catches the actor's neighbouring touches, which sit outside it.
    for _ in 0..3 {
        inliers = residuals_ms
            .iter()
            .copied()
            .filter(|residual| (residual - offset).abs() <= profile.band_ms)
            .collect();
        if inliers.is_empty() {
            return unresolved;
        }
        let next = median(&mut inliers.clone());
        if next == offset {
            break;
        }
        offset = next;
    }
    let mut deviations: Vec<i64> = inliers.iter().map(|r| (r - offset).abs()).collect();
    ClockModel {
        offset_ms: offset,
        anchors: residuals_ms.len(),
        inliers: inliers.len(),
        mad_ms: median(&mut deviations),
        resolved: inliers.len() >= profile.min_clock_anchors
            && inliers.len() * 2 >= residuals_ms.len(),
    }
}

/// Bounded penalty in `[0, 1)` for a candidate's distance from the clock.
pub fn clock_loss(residual_ms: i64, profile: &Profile) -> f64 {
    let z = residual_ms as f64 / profile.clock_sigma_ms;
    z * z / (1.0 + z * z)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offset_ignores_neighbouring_touches_outside_the_band() {
        let profile = Profile::f24_tracab_25();
        let mut residuals: Vec<i64> = (0..40).map(|i| 700 + (i % 5) * 100 - 200).collect();
        residuals.extend([-5_500, 5_800, -4_900, 5_200]);
        let clock = estimate_offset(&residuals, &profile);
        assert!(clock.resolved);
        assert_eq!(clock.offset_ms, 700);
        assert_eq!(clock.inliers, 40);
    }

    #[test]
    fn too_few_anchors_leave_the_clock_unresolved() {
        let profile = Profile::f24_tracab_25();
        assert!(!estimate_offset(&[100, 200, 300], &profile).resolved);
        assert!(!estimate_offset(&[], &profile).resolved);
    }

    #[test]
    fn clock_loss_is_bounded_and_grows_with_the_residual() {
        let profile = Profile::f24_tracab_25();
        assert_eq!(clock_loss(0, &profile), 0.0);
        assert!(clock_loss(500, &profile) < clock_loss(2_000, &profile));
        assert!(clock_loss(60_000, &profile) < 1.0);
    }
}
