use super::Region;

impl Region {
    pub(super) fn contains(&self, x: f64, y: f64) -> bool {
        match *self {
            Self::Channel(channel) => {
                let band = if y.abs() <= 9.16 {
                    0
                } else if y.abs() <= 20.16 {
                    1
                } else {
                    2
                };
                channel == if y < 0. { -band } else { band }
            }
            Self::Rectangle([a, b, c, d]) => {
                a != c
                    && b != d
                    && (a.min(c)..=a.max(c)).contains(&x)
                    && (b.min(d)..=b.max(d)).contains(&y)
            }
        }
    }
}

pub(super) fn deposit(grid: &mut [f64], x: f64, y: f64, seconds: f64) {
    let axis = |v: f64, n: usize| {
        let p = (v * 2. + (n - 1) as f64 / 2.).clamp(0., (n - 1) as f64);
        [
            (p.floor() as usize, 1. - p.fract()),
            (p.ceil() as usize, p.fract()),
        ]
    };
    for (i, u) in axis(x, 210) {
        for (j, v) in axis(-y, 136) {
            grid[j * 210 + i] += u * v * seconds;
        }
    }
}
