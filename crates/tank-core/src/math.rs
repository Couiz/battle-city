#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_round_jak_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.4), 2.0);
        assert_eq!(js_round(-2.6), -3.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(-0.5), 0.0);
        assert!(js_round(-0.1).is_sign_negative());
    }
}
use crate::constants::SNAP_STEP;

/// Math.round z JS: połówki ku +∞, z zachowaniem ujemnego zera.
pub fn js_round(x: f64) -> f64 {
    let lower = x.floor();
    let rounded = if x - lower < 0.5 { lower } else { lower + 1.0 };

    if rounded == 0.0 && x.is_sign_negative() {
        -0.0
    } else {
        rounded
    }
}

pub fn snap_axis(value: f64) -> f64 {
    js_round(value / SNAP_STEP) * SNAP_STEP
}
