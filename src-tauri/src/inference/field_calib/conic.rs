//! Centre-circle initialiser — the seed of last resort on midfield broadcast
//! views, where the confident keypoints all sit on one or two lines and leave
//! the homography degenerate.
//!
//! The imaged centre circle is a conic (5 DOF) and the imaged halfway line is a
//! line (2 more), which together pin 7 of the homography's 8 degrees of
//! freedom. The remaining one is *where on the chord the circle's centre lands*
//! — pure perspective foreshortening — so this module hands the caller one
//! candidate per sampled position and lets the line fit decide.
//!
//! The construction, per candidate vanishing point:
//!
//! 1. The halfway line meets the conic at `P1`, `P2` — the image of
//!    (52.5, 24.85) and (52.5, 43.15), the circle's vertical diameter.
//! 2. Place `V`, the image of the point at infinity along that diameter, at
//!    `P1 + v(P2 − P1)`. This is the free parameter: how much the camera
//!    foreshortens the pitch along the halfway line, i.e. how far away the
//!    horizon is. The circle's centre follows — on the field it is the harmonic
//!    conjugate of `V` with respect to the two circle points, and cross-ratio
//!    survives projection.
//! 3. In a circle the diameter conjugate to a given one is perpendicular to it,
//!    and the polar of the point at infinity along a diameter *is* the
//!    conjugate diameter. So the polar of `V` meets the conic at the image of
//!    (43.35, 34) and (61.65, 34).
//!
//! Four correspondences, always a proper quadrilateral — which is exactly what
//! the degenerate keypoint sets cannot give.
//!
//! The parameter is the vanishing point rather than the centre because the
//! centre is hopelessly sensitive: on the benchmark's centre view, 0.006 of
//! chord length moves the pose 5 px. The vanishing point moves the pose
//! smoothly, and it is the quantity a camera actually has.

use nalgebra::{DMatrix, Matrix3, Vector3};

use super::super::pitch_keypoints::DetectedKeypoint;
use super::chamfer::{FieldMasks, CENTER_CIRCLE as CIRCLE_R, FIELD_L, FIELD_W};
/// Pixels considered "on" the current ellipse when refitting, per pass.
const FIT_BANDS: [f64; 3] = [14.0, 8.0, 5.0];
/// White pixels are only taken this far from the estimated circle centre, in
/// multiples of the estimated radius.
const FIT_RADIUS_FACTOR: f64 = 1.8;
/// A refit needs at least this many pixels to be worth trusting.
const MIN_FIT_PIXELS: usize = 60;
/// Pixels within this distance of the seed line take part in its refit — and
/// are kept out of the ellipse fit, since the halfway line crosses the circle.
const LINE_BAND_PX: f64 = 6.0;
/// The halfway line is fitted over a wider neighbourhood than the circle.
const LINE_RADIUS_FACTOR: f64 = 2.4;
/// Blind ellipse search, when the keypoints cannot construct one.
const RANSAC_ELLIPSE_ITERS: usize = 400;
const RANSAC_ELLIPSE_TAU: f64 = 2.5;
/// Share of the candidate arc pixels an accepted ellipse must explain (%).
const RANSAC_ELLIPSE_MIN_SHARE: usize = 35;
/// Blind sampling of the vanishing point along the chord (in chord lengths
/// from `P1`), for frames where no keypoint pins it: geometric steps outwards
/// in both directions plus the affine limit. It always lies outside the circle
/// — the horizon does not cross the centre circle — and the further out it is,
/// the flatter the view. Ranking a candidate is cheap (one template
/// projection), and the winner only has to land inside the line fit's basin,
/// which is tens of pixels wide.
const VANISHING_MIN: f64 = 1.2;
const VANISHING_MAX: f64 = 60.0;
const VANISHING_STEP: f64 = 1.2;

fn blind_samples() -> Vec<f64> {
    let mut out = vec![f64::INFINITY];
    let mut magnitude = VANISHING_MIN;
    while magnitude <= VANISHING_MAX {
        out.push(magnitude);
        out.push(-magnitude);
        magnitude *= VANISHING_STEP;
    }
    out
}

/// A conic `ax² + bxy + cy² + dx + ey + f = 0`, as its symmetric matrix.
#[derive(Clone, Copy, Debug)]
pub struct Conic(pub Matrix3<f64>);

impl Conic {
    fn from_coeffs(c: [f64; 6]) -> Conic {
        let [a, b, cc, d, e, f] = c;
        Conic(Matrix3::new(
            a,
            b / 2.0,
            d / 2.0,
            b / 2.0,
            cc,
            e / 2.0,
            d / 2.0,
            e / 2.0,
            f,
        ))
    }

    fn coeffs(&self) -> [f64; 6] {
        let m = &self.0;
        [
            m[(0, 0)],
            2.0 * m[(0, 1)],
            m[(1, 1)],
            2.0 * m[(0, 2)],
            2.0 * m[(1, 2)],
            m[(2, 2)],
        ]
    }

    /// A real, non-degenerate ellipse (not a hyperbola, parabola or line pair).
    pub fn is_ellipse(&self) -> bool {
        let [a, b, c, ..] = self.coeffs();
        let disc = b * b - 4.0 * a * c;
        let scale = a.abs().max(c.abs()).max(b.abs());
        disc < 0.0 && self.0.determinant().abs() > 1e-12 * scale.powi(3).max(1e-12)
    }

    /// The ellipse with centre `o` and the two conjugate semi-diameters `u`,
    /// `v` — which is exactly what a circle's two perpendicular radii become
    /// under projection, so four cardinal keypoints pin the imaged circle
    /// without touching a pixel.
    fn from_conjugates(o: [f64; 2], u: [f64; 2], v: [f64; 2]) -> Option<Conic> {
        // X = o + u cosθ + v sinθ ⇒ (X − o)ᵀ M⁻ᵀM⁻¹ (X − o) = 1, M = [u v].
        let m = nalgebra::Matrix2::new(u[0], v[0], u[1], v[1]);
        let inv = m.try_inverse()?;
        let a = inv.transpose() * inv;
        let o = nalgebra::Vector2::new(o[0], o[1]);
        let b = a * o;
        let f = (o.transpose() * b)[(0, 0)] - 1.0;
        Some(Conic(Matrix3::new(
            a[(0, 0)],
            a[(0, 1)],
            -b[0],
            a[(1, 0)],
            a[(1, 1)],
            -b[1],
            -b[0],
            -b[1],
            f,
        )))
    }

    /// The ellipse's own centre in the image.
    fn centre(&self) -> Option<[f64; 2]> {
        let m = &self.0;
        let a = nalgebra::Matrix2::new(m[(0, 0)], m[(0, 1)], m[(1, 0)], m[(1, 1)]);
        let b = nalgebra::Vector2::new(-m[(0, 2)], -m[(1, 2)]);
        let c = a.try_inverse()? * b;
        (c[0].is_finite() && c[1].is_finite()).then_some([c[0], c[1]])
    }

    /// Algebraic (normalized DLT) conic fit; `None` when the points do not
    /// support a real ellipse.
    pub fn fit(points: &[[f64; 2]]) -> Option<Conic> {
        if points.len() < 5 {
            return None;
        }
        // Hartley normalization — a conic fit is badly conditioned in raw
        // pixels, where x² reaches 10⁶.
        let n = points.len() as f64;
        let cx = points.iter().map(|p| p[0]).sum::<f64>() / n;
        let cy = points.iter().map(|p| p[1]).sum::<f64>() / n;
        let mean_d = points
            .iter()
            .map(|p| (p[0] - cx).hypot(p[1] - cy))
            .sum::<f64>()
            / n;
        if !(mean_d.is_finite() && mean_d > 1e-9) {
            return None;
        }
        let s = 2.0_f64.sqrt() / mean_d;

        let mut design = DMatrix::<f64>::zeros(points.len(), 6);
        for (row, p) in points.iter().enumerate() {
            let x = (p[0] - cx) * s;
            let y = (p[1] - cy) * s;
            design[(row, 0)] = x * x;
            design[(row, 1)] = x * y;
            design[(row, 2)] = y * y;
            design[(row, 3)] = x;
            design[(row, 4)] = y;
            design[(row, 5)] = 1.0;
        }
        let svd = design.svd(false, true);
        let v = svd.v_t?;
        let last = v.nrows() - 1;
        let normalized = Conic::from_coeffs([
            v[(last, 0)],
            v[(last, 1)],
            v[(last, 2)],
            v[(last, 3)],
            v[(last, 4)],
            v[(last, 5)],
        ]);
        // Undo the normalization: x' = T x ⇒ C = Tᵀ C' T.
        let t = Matrix3::new(s, 0.0, -s * cx, 0.0, s, -s * cy, 0.0, 0.0, 1.0);
        let conic = Conic(t.transpose() * normalized.0 * t);
        conic.is_ellipse().then_some(conic)
    }

    /// First-order (Sampson) distance from `p` to the conic, in pixels.
    pub fn distance(&self, p: [f64; 2]) -> f64 {
        let v = Vector3::new(p[0], p[1], 1.0);
        let value = (v.transpose() * self.0 * v)[(0, 0)];
        let grad = self.0 * v;
        let norm = 2.0 * (grad[0].hypot(grad[1]));
        if norm < 1e-12 {
            f64::INFINITY
        } else {
            (value / norm).abs()
        }
    }

    /// Polar line of a point (homogeneous).
    fn polar(&self, p: Vector3<f64>) -> Vector3<f64> {
        self.0 * p
    }

    /// The two intersections of a line with the conic, `None` if it misses.
    fn meet_line(&self, line: Vector3<f64>) -> Option<([f64; 2], [f64; 2])> {
        // Two points spanning the line, chosen off its least-significant axis.
        let (a, b) = span_of(line)?;
        let q = |p: &Vector3<f64>, r: &Vector3<f64>| (p.transpose() * self.0 * r)[(0, 0)];
        let (aa, ab, bb) = (q(&a, &a), q(&a, &b), q(&b, &b));
        let disc = ab * ab - aa * bb;
        if disc < 0.0 {
            return None;
        }
        let root = disc.sqrt();
        let solve = |num: f64| -> Option<[f64; 2]> {
            let p = if bb.abs() > 1e-12 {
                a + b * (num / bb)
            } else {
                // Degenerate parametrisation: fall back to the other root form.
                b * (-aa / (2.0 * ab)) + a
            };
            dehomogenize(p)
        };
        Some((solve(-ab + root)?, solve(-ab - root)?))
    }
}

/// Two independent points on a homogeneous line.
fn span_of(line: Vector3<f64>) -> Option<(Vector3<f64>, Vector3<f64>)> {
    let axis = if line[0].abs() >= line[1].abs() && line[0].abs() >= line[2].abs() {
        Vector3::new(1.0, 0.0, 0.0)
    } else if line[1].abs() >= line[2].abs() {
        Vector3::new(0.0, 1.0, 0.0)
    } else {
        Vector3::new(0.0, 0.0, 1.0)
    };
    let p = line.cross(&axis);
    let q = line.cross(&p);
    (p.norm() > 1e-12 && q.norm() > 1e-12).then_some((p, q))
}

fn dehomogenize(p: Vector3<f64>) -> Option<[f64; 2]> {
    (p[2].abs() > 1e-12 && p[0].is_finite() && p[1].is_finite()).then(|| [p[0] / p[2], p[1] / p[2]])
}

/// The imaged centre circle and halfway line of one frame.
pub struct CircleFit {
    pub conic: Conic,
    /// Homogeneous image line of the halfway line.
    pub halfway: Vector3<f64>,
    /// Vanishing-point positions the keypoints actually imply — any point the
    /// model found on the halfway line but off the circle fixes the free
    /// parameter outright, by cross-ratio. Empty ⇒ sample blindly.
    pub hints: Vec<f64>,
    /// The imaged circle's rough radius in pixels — the scale every tolerance
    /// in this rung is expressed in.
    pub radius: f64,
}

/// Field positions of the four points this construction identifies, in the two
/// chord orders × the two conjugate orders. A mirrored assignment describes a
/// pitch seen from behind; it is kept because the line fit and the coverage
/// gate are better judges of that than a sign convention.
pub const ASSIGNMENTS: [[[f64; 2]; 4]; 4] = [
    [
        [FIELD_L / 2.0, FIELD_W / 2.0 - CIRCLE_R],
        [FIELD_L / 2.0, FIELD_W / 2.0 + CIRCLE_R],
        [FIELD_L / 2.0 - CIRCLE_R, FIELD_W / 2.0],
        [FIELD_L / 2.0 + CIRCLE_R, FIELD_W / 2.0],
    ],
    [
        [FIELD_L / 2.0, FIELD_W / 2.0 - CIRCLE_R],
        [FIELD_L / 2.0, FIELD_W / 2.0 + CIRCLE_R],
        [FIELD_L / 2.0 + CIRCLE_R, FIELD_W / 2.0],
        [FIELD_L / 2.0 - CIRCLE_R, FIELD_W / 2.0],
    ],
    [
        [FIELD_L / 2.0, FIELD_W / 2.0 + CIRCLE_R],
        [FIELD_L / 2.0, FIELD_W / 2.0 - CIRCLE_R],
        [FIELD_L / 2.0 - CIRCLE_R, FIELD_W / 2.0],
        [FIELD_L / 2.0 + CIRCLE_R, FIELD_W / 2.0],
    ],
    [
        [FIELD_L / 2.0, FIELD_W / 2.0 + CIRCLE_R],
        [FIELD_L / 2.0, FIELD_W / 2.0 - CIRCLE_R],
        [FIELD_L / 2.0 + CIRCLE_R, FIELD_W / 2.0],
        [FIELD_L / 2.0 - CIRCLE_R, FIELD_W / 2.0],
    ],
];

impl CircleFit {
    /// The four image points for one assumed vanishing point `v` (in chord
    /// lengths from `P1`; `INFINITY` = no foreshortening): the two chord ends,
    /// then the two ends of the conjugate diameter.
    pub fn quadruple(&self, v: f64) -> Option<[[f64; 2]; 4]> {
        let (p1, p2) = self.conic.meet_line(self.halfway)?;
        let vanishing = if v.is_finite() {
            Vector3::new(
                p1[0] + v * (p2[0] - p1[0]),
                p1[1] + v * (p2[1] - p1[1]),
                1.0,
            )
        } else {
            // The chord's direction as a point at infinity.
            Vector3::new(p2[0] - p1[0], p2[1] - p1[1], 0.0)
        };
        let (l, r) = self.conic.meet_line(self.conic.polar(vanishing))?;
        Some([p1, p2, l, r])
    }

    /// Vanishing points worth trying: what the keypoints imply (with slack for
    /// their own error — it is a ratio, so the slack is multiplicative), then
    /// the blind grid as a fallback.
    fn vanishing_positions(&self) -> Vec<f64> {
        let mut out: Vec<f64> = Vec::new();
        for hint in &self.hints {
            for slack in [1.0, 0.85, 1.2, 0.7, 1.45] {
                out.push(hint * slack);
            }
        }
        out.extend(blind_samples());
        out
    }

    /// Every candidate quadruple: centre positions × assignments, as
    /// (field, pixel) pairs ready for a homography solve.
    pub fn candidates(&self) -> Vec<[([f64; 2], [f64; 2]); 4]> {
        let mut out = Vec::new();
        for v in self.vanishing_positions() {
            let Some(pixels) = self.quadruple(v) else {
                continue;
            };
            for fields in ASSIGNMENTS {
                out.push(std::array::from_fn(|i| (fields[i], pixels[i])));
            }
        }
        out
    }
}

/// Fit the centre circle and halfway line in the detected paint, seeded by the
/// keypoints the model found around the centre.
///
/// The keypoints on their own are too weak to calibrate from — that is why this
/// rung exists — but they localise the circle well enough (~10 px on the
/// benchmark broadcast) to start a fit against the paint, which is what
/// actually pins the ellipse.
pub fn fit_circle_and_halfway(
    masks: &FieldMasks,
    keypoints: &[DetectedKeypoint],
) -> Option<CircleFit> {
    let near_centre = |k: &&DetectedKeypoint| {
        (k.field[0] - FIELD_L / 2.0).abs() <= CIRCLE_R + 0.1
            && (k.field[1] - FIELD_W / 2.0).abs() <= CIRCLE_R + 0.1
    };
    let anchors: Vec<&DetectedKeypoint> = keypoints.iter().filter(near_centre).collect();
    if anchors.len() < 3 {
        return None;
    }
    let anchor_pixel = |fx: f64, fy: f64| -> Option<[f64; 2]> {
        anchors
            .iter()
            .find(|k| (k.field[0] - fx).abs() < 0.1 && (k.field[1] - fy).abs() < 0.1)
            .map(|k| k.pixel)
    };
    let (cx, cy) = (FIELD_L / 2.0, FIELD_W / 2.0);
    let centre = [
        anchors.iter().map(|k| k.pixel[0]).sum::<f64>() / anchors.len() as f64,
        anchors.iter().map(|k| k.pixel[1]).sum::<f64>() / anchors.len() as f64,
    ];
    // Scale: how far the keypoints on the circle sit from that centre. The
    // imaged circle can be far from round, so this is a neighbourhood radius,
    // not a shape.
    let mut radii: Vec<f64> = anchors
        .iter()
        .filter(|k| {
            let d = ((k.field[0] - cx).powi(2) + (k.field[1] - cy).powi(2)).sqrt();
            (d - CIRCLE_R).abs() < 0.2
        })
        .map(|k| (k.pixel[0] - centre[0]).hypot(k.pixel[1] - centre[1]))
        .collect();
    if radii.is_empty() {
        return None;
    }
    radii.sort_by(f64::total_cmp);
    let r0 = radii[radii.len() - 1];
    if !(r0.is_finite() && r0 > 4.0) {
        return None;
    }

    // The halfway line first: it runs through the circle, so its pixels have to
    // be kept out of the ellipse fit.
    let on_halfway: Vec<[f64; 2]> = keypoints
        .iter()
        .filter(|k| (k.field[0] - cx).abs() < 0.1)
        .map(|k| k.pixel)
        .collect();
    let mut line = fit_line(&on_halfway)?;
    for _ in 0..2 {
        let pixels = white_near(masks, centre, r0 * LINE_RADIUS_FACTOR, |p| {
            point_line_distance(line, p) <= LINE_BAND_PX
        });
        if pixels.len() < MIN_FIT_PIXELS {
            break;
        }
        line = fit_line(&pixels)?;
    }

    // A first ellipse. Four cardinal keypoints give it exactly — the images of
    // the circle's two perpendicular radii are conjugate semi-diameters — and
    // otherwise it is searched for in the paint.
    let arc_pixels = white_near(masks, centre, r0 * FIT_RADIUS_FACTOR, |p| {
        point_line_distance(line, p) > LINE_BAND_PX
    });
    if arc_pixels.len() < MIN_FIT_PIXELS {
        return None;
    }
    let from_cardinals = || -> Option<Conic> {
        let l = anchor_pixel(cx - CIRCLE_R, cy)?;
        let r = anchor_pixel(cx + CIRCLE_R, cy)?;
        let t = anchor_pixel(cx, cy - CIRCLE_R)?;
        let b = anchor_pixel(cx, cy + CIRCLE_R)?;
        let o = [(l[0] + r[0]) / 2.0, (l[1] + r[1]) / 2.0];
        Conic::from_conjugates(
            o,
            [(r[0] - l[0]) / 2.0, (r[1] - l[1]) / 2.0],
            [(b[0] - t[0]) / 2.0, (b[1] - t[1]) / 2.0],
        )
    };
    let mut conic = match from_cardinals() {
        Some(c) if c.is_ellipse() => c,
        _ => ransac_ellipse(&arc_pixels, centre, r0)?,
    };
    // Grow it into the paint: keep what is near the current estimate, refit,
    // tighten.
    for band in FIT_BANDS {
        let pixels: Vec<[f64; 2]> = arc_pixels
            .iter()
            .copied()
            .filter(|p| conic.distance(*p) <= band)
            .collect();
        if pixels.len() < MIN_FIT_PIXELS {
            return None;
        }
        conic = Conic::fit(&pixels)?;
        if !plausible_circle(&conic, centre, r0) {
            return None;
        }
    }

    // A halfway line that misses the circle it is supposed to bisect means one
    // of the two fits is wrong.
    let (p1, p2) = conic.meet_line(line)?;
    // Which chord end is which field point is not known here — that is what the
    // assignments downstream decide — so every anchor contributes a hint under
    // both readings and the wrong one is simply one more candidate.
    let hints = keypoints
        .iter()
        .filter(|k| (k.field[0] - FIELD_L / 2.0).abs() < 0.1)
        .flat_map(|k| {
            [
                vanishing_position(k.field[1], k.pixel, p1, p2),
                vanishing_position(FIELD_W - k.field[1], k.pixel, p1, p2),
            ]
        })
        .flatten()
        .collect();
    Some(CircleFit {
        conic,
        halfway: line,
        hints,
        radius: r0,
    })
}

/// Where the halfway line's vanishing point sits along the chord (0 at `p1`, 1
/// at `p2`), given one more keypoint on that line at field height `field_y`.
///
/// The chord ends are the circle's own two points, so their field heights are
/// known; a third point with a known height fixes the projectivity between the
/// field's y and the image parameter, and everything else on the line follows —
/// including the point at infinity.
fn vanishing_position(field_y: f64, pixel: [f64; 2], p1: [f64; 2], p2: [f64; 2]) -> Option<f64> {
    let dx = p2[0] - p1[0];
    let dy = p2[1] - p1[1];
    let len2 = dx * dx + dy * dy;
    if len2 < 1e-9 {
        return None;
    }
    let s = ((pixel[0] - p1[0]) * dx + (pixel[1] - p1[1]) * dy) / len2;
    if !s.is_finite() {
        return None;
    }
    let (y1, y2, centre_y) = (
        FIELD_W / 2.0 - CIRCLE_R,
        FIELD_W / 2.0 + CIRCLE_R,
        FIELD_W / 2.0,
    );
    if (field_y - y1).abs() < 0.1 || (field_y - y2).abs() < 0.1 {
        return None; // a chord end: it defines the parameter, it cannot pin it
    }
    // The centre spot lands at `s` directly; anything else on the line gets
    // there through the cross-ratio (P1, P2; centre, anchor), which the field
    // and the image share.
    let centre_u = if (field_y - centre_y).abs() < 0.1 {
        s
    } else {
        let cr = ((centre_y - y1) * (field_y - y2)) / ((centre_y - y2) * (field_y - y1));
        let denom = (1.0 - s) + cr * s;
        if denom.abs() < 1e-9 {
            return None;
        }
        cr * s / denom
    };
    // The vanishing point is the centre's harmonic conjugate about the chord.
    let denom = 2.0 * centre_u - 1.0;
    if denom.abs() < 1e-6 {
        return Some(f64::INFINITY);
    }
    let v = centre_u / denom;
    v.is_finite().then_some(v)
}

/// An ellipse can only be the centre circle if its centre sits within `r0` of
/// where the keypoints put it — the fit is otherwise free to run off along a
/// touchline. Size is not checked here; the line fit that ranks the candidates
/// is what refuses a wrong-sized circle.
fn plausible_circle(conic: &Conic, centre: [f64; 2], r0: f64) -> bool {
    let Some(own) = conic.centre() else {
        return false;
    };
    (own[0] - centre[0]).hypot(own[1] - centre[1]) <= r0
}

/// Search the paint for the imaged circle when the keypoints cannot construct
/// it: five-point conic fits, scored by how much of the arc they explain.
///
/// Deterministic by construction — the same frame must always calibrate the
/// same way — so the sampling walks a fixed stride through the pixel list
/// instead of drawing from a random source.
fn ransac_ellipse(pixels: &[[f64; 2]], centre: [f64; 2], r0: f64) -> Option<Conic> {
    let n = pixels.len();
    if n < 5 {
        return None;
    }
    let mut best: Option<(usize, Conic)> = None;
    let mut state: usize = 0x9E37_79B9;
    for _ in 0..RANSAC_ELLIPSE_ITERS {
        let mut sample = [[0.0f64; 2]; 5];
        for slot in sample.iter_mut() {
            state = state
                .wrapping_mul(6_364_136_223)
                .wrapping_add(1_442_695_040);
            *slot = pixels[(state >> 16) % n];
        }
        let Some(candidate) = Conic::fit(&sample) else {
            continue;
        };
        if !plausible_circle(&candidate, centre, r0) {
            continue;
        }
        let inliers = pixels
            .iter()
            .filter(|p| candidate.distance(**p) <= RANSAC_ELLIPSE_TAU)
            .count();
        if best.as_ref().is_none_or(|(count, _)| inliers > *count) {
            best = Some((inliers, candidate));
        }
    }
    let (inliers, conic) = best?;
    (inliers * 100 >= n * RANSAC_ELLIPSE_MIN_SHARE).then_some(conic)
}

/// White-mask pixels within `radius` of `centre` that pass `keep`.
fn white_near(
    masks: &FieldMasks,
    centre: [f64; 2],
    radius: f64,
    keep: impl Fn([f64; 2]) -> bool,
) -> Vec<[f64; 2]> {
    let (w, h) = (masks.width as i64, masks.height as i64);
    let x0 = ((centre[0] - radius) as i64).max(0);
    let x1 = ((centre[0] + radius) as i64).min(w - 1);
    let y0 = ((centre[1] - radius) as i64).max(0);
    let y1 = ((centre[1] + radius) as i64).min(h - 1);
    let mut out = Vec::new();
    for y in y0..=y1 {
        for x in x0..=x1 {
            if masks.white.data[y as usize * masks.width + x as usize] == 0 {
                continue;
            }
            let p = [x as f64, y as f64];
            if (p[0] - centre[0]).hypot(p[1] - centre[1]) <= radius && keep(p) {
                out.push(p);
            }
        }
    }
    out
}

/// Total-least-squares line through points, as a homogeneous line.
fn fit_line(points: &[[f64; 2]]) -> Option<Vector3<f64>> {
    if points.len() < 2 {
        return None;
    }
    let n = points.len() as f64;
    let cx = points.iter().map(|p| p[0]).sum::<f64>() / n;
    let cy = points.iter().map(|p| p[1]).sum::<f64>() / n;
    let (mut sxx, mut sxy, mut syy) = (0.0, 0.0, 0.0);
    for p in points {
        let (dx, dy) = (p[0] - cx, p[1] - cy);
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
    }
    // Normal = eigenvector of the smaller eigenvalue of [[sxx, sxy], [sxy, syy]].
    let t = sxx + syy;
    let d = sxx * syy - sxy * sxy;
    let disc = (t * t / 4.0 - d).max(0.0).sqrt();
    let small = t / 2.0 - disc;
    let (mut nx, mut ny) = if sxy.abs() > 1e-12 {
        (small - syy, sxy)
    } else if sxx <= syy {
        (1.0, 0.0)
    } else {
        (0.0, 1.0)
    };
    let norm = nx.hypot(ny);
    if !(norm.is_finite() && norm > 1e-12) {
        return None;
    }
    nx /= norm;
    ny /= norm;
    Some(Vector3::new(nx, ny, -(nx * cx + ny * cy)))
}

fn point_line_distance(line: Vector3<f64>, p: [f64; 2]) -> f64 {
    let n = line[0].hypot(line[1]);
    if n < 1e-12 {
        return f64::INFINITY;
    }
    ((line[0] * p[0] + line[1] * p[1] + line[2]) / n).abs()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::calibration::{apply_homography, solve_homography};

    /// A zoomed centre-circle broadcast view, as in the `mod.rs` rescue tests.
    const CENTRE_VIEW: [[f64; 2]; 4] = [
        [-1400.0, 60.0],
        [2360.0, 60.0],
        [4200.0, 1500.0],
        [-3240.0, 1500.0],
    ];

    fn field_to_pixel() -> [f64; 9] {
        solve_homography(
            [
                [0.0, 0.0],
                [FIELD_L, 0.0],
                [FIELD_L, FIELD_W],
                [0.0, FIELD_W],
            ],
            CENTRE_VIEW,
        )
        .unwrap()
    }

    /// Points around the imaged circle, as the paint would give them.
    fn circle_pixels(h: &[f64; 9], step: f64) -> Vec<[f64; 2]> {
        let mut out = Vec::new();
        let mut a = 0.0;
        while a < std::f64::consts::TAU {
            let p = [
                FIELD_L / 2.0 + CIRCLE_R * a.cos(),
                FIELD_W / 2.0 + CIRCLE_R * a.sin(),
            ];
            out.push(apply_homography(h, p));
            a += step;
        }
        out
    }

    #[test]
    fn fit_recovers_an_imaged_circle() {
        let h = field_to_pixel();
        let conic = Conic::fit(&circle_pixels(&h, 0.2)).expect("ellipse");
        assert!(conic.is_ellipse());
        for p in circle_pixels(&h, 0.37) {
            assert!(
                conic.distance(p) < 1.0,
                "{p:?} is {} off",
                conic.distance(p)
            );
        }
    }

    #[test]
    fn a_straight_line_is_not_an_ellipse() {
        let pts: Vec<[f64; 2]> = (0..40)
            .map(|i| [i as f64 * 7.0, 100.0 + i as f64])
            .collect();
        assert!(Conic::fit(&pts).is_none());
    }

    /// One point on the halfway line off the circle pins the free parameter
    /// outright — no sampling needed.
    #[test]
    fn a_halfway_keypoint_pins_the_centre() {
        let h = field_to_pixel();
        let conic = Conic::fit(&circle_pixels(&h, 0.2)).unwrap();
        let halfway = fit_line(&[
            apply_homography(&h, [FIELD_L / 2.0, 0.0]),
            apply_homography(&h, [FIELD_L / 2.0, FIELD_W]),
        ])
        .unwrap();
        let (p1, p2) = conic.meet_line(halfway).unwrap();
        // The true parameter: where the centre spot actually lands.
        let centre = apply_homography(&h, [FIELD_L / 2.0, FIELD_W / 2.0]);
        let truth = vanishing_position(FIELD_W / 2.0, centre, p1, p2).expect("spot pins it");
        // Derived instead from the halfway line's touchline end.
        let top = apply_homography(&h, [FIELD_L / 2.0, 0.0]);
        let from_touchline = vanishing_position(0.0, top, p1, p2).expect("cross-ratio");
        assert!(
            (truth - from_touchline).abs() < 0.05 * truth.abs().max(1.0),
            "{truth:.3} vs {from_touchline:.3}"
        );
        // A chord end cannot pin anything.
        assert!(vanishing_position(FIELD_W / 2.0 - CIRCLE_R, p1, p1, p2).is_none());
    }

    /// The whole construction: from the imaged circle + halfway line, one of
    /// the sampled centre positions must reproduce the true pose.
    #[test]
    fn the_construction_recovers_the_pose() {
        let h = field_to_pixel();
        let conic = Conic::fit(&circle_pixels(&h, 0.2)).unwrap();
        let halfway = fit_line(&[
            apply_homography(&h, [FIELD_L / 2.0, 0.0]),
            apply_homography(&h, [FIELD_L / 2.0, FIELD_W]),
        ])
        .unwrap();
        let fit = CircleFit {
            conic,
            halfway,
            hints: Vec::new(),
            radius: 400.0,
        };

        let mut best = f64::INFINITY;
        for pairs in fit.candidates() {
            let fields = pairs.map(|p| p.0);
            let pixels = pairs.map(|p| p.1);
            let Ok(candidate) = solve_homography(fields, pixels) else {
                continue;
            };
            // Compare where the two poses put a few pitch landmarks on screen.
            let mut worst: f64 = 0.0;
            for field in [[52.5, 34.0], [43.35, 34.0], [52.5, 24.85], [61.65, 43.15]] {
                let a = apply_homography(&h, field);
                let b = apply_homography(&candidate, field);
                worst = worst.max((a[0] - b[0]).hypot(a[1] - b[1]));
            }
            best = best.min(worst);
        }
        // Blind sampling only has to land inside the line fit's basin, which
        // `refine_recovers_pose_from_perturbed_seed` puts at ≥ 12 px.
        assert!(best < 10.0, "best blind candidate is {best:.1} px off");

        // With the free parameter pinned by a keypoint, the construction is
        // exact up to the conic fit.
        let (p1, p2) = fit.conic.meet_line(fit.halfway).unwrap();
        let pinned =
            vanishing_position(0.0, apply_homography(&h, [FIELD_L / 2.0, 0.0]), p1, p2).unwrap();
        let quad = fit.quadruple(pinned).unwrap();
        for (got, want) in quad.iter().zip([
            [FIELD_L / 2.0, FIELD_W / 2.0 - CIRCLE_R],
            [FIELD_L / 2.0, FIELD_W / 2.0 + CIRCLE_R],
            [FIELD_L / 2.0 - CIRCLE_R, FIELD_W / 2.0],
            [FIELD_L / 2.0 + CIRCLE_R, FIELD_W / 2.0],
        ]) {
            let t = apply_homography(&h, want);
            let d = (got[0] - t[0]).hypot(got[1] - t[1]);
            assert!(d < 1.0, "pinned construction is {d:.2} px off at {want:?}");
        }
    }
}
