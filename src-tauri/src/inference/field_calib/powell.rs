//! Powell's conjugate-direction minimizer — the `scipy.optimize.minimize(...,
//! method="Powell")` replacement the chamfer refinement needs. Derivative-free:
//! the chamfer cost samples a quantized distance-transform image, so gradients
//! don't exist and Powell (sequential 1-D line minimizations with direction
//! updates) is the right tool.
//!
//! Options mirror the Python call site: `xtol` (per-parameter movement
//! convergence), `ftol` (relative function-decrease convergence), `max_iter`
//! (outer iterations). The 1-D subproblem uses bracketing + Brent's method,
//! like scipy's `_linesearch_powell`.

/// Result of a [`minimize`] run.
pub struct PowellResult {
    pub x: Vec<f64>,
    pub fval: f64,
    pub iterations: u32,
}

pub struct PowellOptions {
    pub xtol: f64,
    pub ftol: f64,
    pub max_iter: u32,
}

impl Default for PowellOptions {
    fn default() -> Self {
        Self {
            xtol: 1e-4,
            ftol: 1e-4,
            max_iter: 1000,
        }
    }
}

/// Minimize `f` from `x0` with Powell's method.
pub fn minimize(
    f: &mut dyn FnMut(&[f64]) -> f64,
    x0: &[f64],
    options: &PowellOptions,
) -> PowellResult {
    let n = x0.len();
    let mut x = x0.to_vec();
    let mut fx = f(&x);
    // Direction set starts as the coordinate axes.
    let mut directions: Vec<Vec<f64>> = (0..n)
        .map(|i| (0..n).map(|j| if i == j { 1.0 } else { 0.0 }).collect())
        .collect();

    let mut iterations = 0;
    while iterations < options.max_iter {
        iterations += 1;
        let x_start = x.clone();
        let f_start = fx;
        let mut biggest_decrease = 0.0f64;
        let mut biggest_index = 0usize;

        for (i, dir) in directions.iter().enumerate() {
            let f_before = fx;
            let (alpha, f_new) = line_minimize(f, &x, dir, fx);
            for (xi, di) in x.iter_mut().zip(dir.iter()) {
                *xi += alpha * di;
            }
            fx = f_new;
            if f_before - f_new > biggest_decrease {
                biggest_decrease = f_before - f_new;
                biggest_index = i;
            }
        }

        // Convergence: relative function decrease (scipy's ftol semantics)…
        if 2.0 * (f_start - fx) <= options.ftol * (f_start.abs() + fx.abs()) + 1e-20 {
            break;
        }
        // …or every parameter moved less than xtol.
        if x.iter()
            .zip(x_start.iter())
            .all(|(a, b)| (a - b).abs() < options.xtol)
        {
            break;
        }

        // Powell's direction update: try the extrapolated point along the
        // net direction of travel; if it helps, replace the direction that
        // produced the biggest decrease with the net direction.
        let net: Vec<f64> = x.iter().zip(x_start.iter()).map(|(a, b)| a - b).collect();
        let x_extrapolated: Vec<f64> = x
            .iter()
            .zip(x_start.iter())
            .map(|(a, b)| 2.0 * a - b)
            .collect();
        let f_extrapolated = f(&x_extrapolated);
        if f_extrapolated < f_start {
            let t = 2.0
                * (f_start - 2.0 * fx + f_extrapolated)
                * (f_start - fx - biggest_decrease).powi(2)
                - biggest_decrease * (f_start - f_extrapolated).powi(2);
            if t < 0.0 {
                let (alpha, f_new) = line_minimize(f, &x, &net, fx);
                if f_new < fx {
                    for (xi, di) in x.iter_mut().zip(net.iter()) {
                        *xi += alpha * di;
                    }
                    fx = f_new;
                }
                directions[biggest_index] = net;
            }
        }
    }

    PowellResult {
        x,
        fval: fx,
        iterations,
    }
}

/// Minimize `g(α) = f(x + α·dir)`: bracket a minimum, then Brent. Returns
/// `(α*, f(x + α*·dir))`.
fn line_minimize(f: &mut dyn FnMut(&[f64]) -> f64, x: &[f64], dir: &[f64], f0: f64) -> (f64, f64) {
    let mut eval = |alpha: f64| -> f64 {
        let point: Vec<f64> = x
            .iter()
            .zip(dir.iter())
            .map(|(xi, di)| xi + alpha * di)
            .collect();
        f(&point)
    };
    let Some((a, b, c)) = bracket(&mut eval, f0) else {
        return (0.0, f0); // flat / pathological direction — stay put
    };
    brent(&mut eval, a, b, c)
}

/// Golden-ratio downhill bracketing from α=0: find (a, b, c) with
/// g(b) < g(a) and g(b) < g(c). `None` when the function never decreases in
/// either direction (α=0 already a local min along this line).
fn bracket(g: &mut dyn FnMut(f64) -> f64, g0: f64) -> Option<(f64, f64, f64)> {
    const GROW: f64 = 1.618_033_988_749_895;
    const MAX_STEPS: u32 = 40;

    let mut a = 0.0f64;
    let mut fa = g0;
    let mut b = 1.0f64;
    let mut fb = g(b);
    if fb > fa {
        // Try the other direction.
        std::mem::swap(&mut a, &mut b);
        std::mem::swap(&mut fa, &mut fb);
    }
    if fb > fa {
        return None; // both directions uphill from 0 with unit step — probe smaller
    }
    let mut c = b + GROW * (b - a);
    let mut fc = g(c);
    let mut steps = 0;
    while fc < fb {
        steps += 1;
        if steps > MAX_STEPS {
            break;
        }
        a = b;
        fa = fb;
        b = c;
        fb = fc;
        c = b + GROW * (b - a);
        fc = g(c);
    }
    let _ = fa;
    Some((a, b, c))
}

/// Brent's 1-D minimization on a bracketed minimum (a, b, c). Standard
/// golden-section with parabolic interpolation, ~1e-6 relative tolerance —
/// far tighter than the chamfer cost's 0.5 px xtol needs.
fn brent(g: &mut dyn FnMut(f64) -> f64, a: f64, b: f64, c: f64) -> (f64, f64) {
    const GOLD: f64 = 0.381_966_011_250_105;
    const TOL: f64 = 1e-6;
    const MAX_ITER: u32 = 80;

    let (mut lo, mut hi) = if a < c { (a, c) } else { (c, a) };
    let mut x = b;
    let mut w = b;
    let mut v = b;
    let mut fx = g(x);
    let mut fw = fx;
    let mut fv = fx;
    let mut d: f64 = 0.0;
    let mut e: f64 = 0.0;

    for _ in 0..MAX_ITER {
        let mid = 0.5 * (lo + hi);
        let tol1 = TOL * x.abs() + 1e-10;
        let tol2 = 2.0 * tol1;
        if (x - mid).abs() <= tol2 - 0.5 * (hi - lo) {
            break;
        }
        let mut use_golden = true;
        if e.abs() > tol1 {
            // Parabolic fit through (v, w, x).
            let r = (x - w) * (fx - fv);
            let q_ = (x - v) * (fx - fw);
            let mut p = (x - v) * q_ - (x - w) * r;
            let mut q2 = 2.0 * (q_ - r);
            if q2 > 0.0 {
                p = -p;
            }
            q2 = q2.abs();
            let e_prev = e;
            e = d;
            if p.abs() < (0.5 * q2 * e_prev).abs() && p > q2 * (lo - x) && p < q2 * (hi - x) {
                d = p / q2;
                let u = x + d;
                if (u - lo) < tol2 || (hi - u) < tol2 {
                    d = if mid > x { tol1 } else { -tol1 };
                }
                use_golden = false;
            }
        }
        if use_golden {
            e = if x < mid { hi - x } else { lo - x };
            d = GOLD * e;
        }
        let u = if d.abs() >= tol1 {
            x + d
        } else {
            x + if d > 0.0 { tol1 } else { -tol1 }
        };
        let fu = g(u);
        if fu <= fx {
            if u < x {
                hi = x;
            } else {
                lo = x;
            }
            v = w;
            fv = fw;
            w = x;
            fw = fx;
            x = u;
            fx = fu;
        } else {
            if u < x {
                lo = u;
            } else {
                hi = u;
            }
            if fu <= fw || w == x {
                v = w;
                fv = fw;
                w = u;
                fw = fu;
            } else if fu <= fv || v == x || v == w {
                v = u;
                fv = fu;
            }
        }
    }
    (x, fx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimizes_shifted_quadratic() {
        let mut f = |x: &[f64]| (x[0] - 3.0).powi(2) + 2.0 * (x[1] + 1.5).powi(2) + 7.0;
        let r = minimize(&mut f, &[0.0, 0.0], &PowellOptions::default());
        assert!((r.x[0] - 3.0).abs() < 1e-3, "x0 {}", r.x[0]);
        assert!((r.x[1] + 1.5).abs() < 1e-3, "x1 {}", r.x[1]);
        assert!((r.fval - 7.0).abs() < 1e-6);
    }

    #[test]
    fn minimizes_rosenbrock() {
        let mut f = |x: &[f64]| (1.0 - x[0]).powi(2) + 100.0 * (x[1] - x[0] * x[0]).powi(2);
        let r = minimize(
            &mut f,
            &[-1.2, 1.0],
            &PowellOptions {
                xtol: 1e-8,
                ftol: 1e-10,
                max_iter: 2000,
            },
        );
        assert!((r.x[0] - 1.0).abs() < 1e-3, "x0 {}", r.x[0]);
        assert!((r.x[1] - 1.0).abs() < 1e-3, "x1 {}", r.x[1]);
    }

    /// The chamfer cost is piecewise-constant (nearest-pixel lookup); Powell
    /// must terminate rather than loop on such plateaus.
    #[test]
    fn terminates_on_quantized_cost() {
        let mut f = |x: &[f64]| ((x[0] * 0.5).round() - 4.0).abs() + ((x[1] * 0.5).round()).abs();
        let r = minimize(
            &mut f,
            &[0.0, 9.0],
            &PowellOptions {
                xtol: 0.5,
                ftol: 1e-3,
                max_iter: 800,
            },
        );
        assert!(r.fval <= 1.0, "fval {}", r.fval);
        assert!(r.iterations < 800);
    }

    #[test]
    fn stays_put_when_already_at_minimum() {
        let mut f = |x: &[f64]| x[0] * x[0] + x[1] * x[1];
        let r = minimize(&mut f, &[0.0, 0.0], &PowellOptions::default());
        assert!(r.fval < 1e-9);
        assert!(r.x[0].abs() < 1e-4 && r.x[1].abs() < 1e-4);
    }

    #[test]
    fn eight_dimensional_quadratic_converges() {
        // Same dimensionality as the corner-quad refine (4 × [x, y]).
        let target: Vec<f64> = (0..8).map(|i| i as f64 * 10.0 - 35.0).collect();
        let t = target.clone();
        let mut f = move |x: &[f64]| -> f64 {
            x.iter().zip(t.iter()).map(|(a, b)| (a - b) * (a - b)).sum()
        };
        let r = minimize(&mut f, &[0.0; 8], &PowellOptions::default());
        for (got, want) in r.x.iter().zip(target.iter()) {
            assert!((got - want).abs() < 1e-2, "{got} vs {want}");
        }
    }
}
