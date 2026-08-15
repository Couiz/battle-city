#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zgodnosc_bitowa_z_mulberry32_js() {
        let mut r = Mulberry32::new(1);
        for expected in [
            0x3fe410fd5e600000u64,
            0x3f66693920000000,
            0x3fe0e0d89d600000,
            0x3fef64c4ffa00000,
        ] {
            assert_eq!(r.next().to_bits(), expected);
        }
        let mut r = Mulberry32::new(123456789);
        for expected in [
            0x3fd07fa4bf800000u64,
            0x3fef1090ace00000,
            0x3fe9216837400000,
            0x3fca6399d8000000,
        ] {
            assert_eq!(r.next().to_bits(), expected);
        }
    }

    #[test]
    fn zakres_zero_jeden() {
        let mut r = Mulberry32::new(7);
        for _ in 0..1000 {
            let v = r.next();
            assert!((0.0..1.0).contains(&v));
        }
    }
}
/// Mulberry32 — lustrzane odwzorowanie tools/mulberry32.mjs.
/// `Math.imul` z JS to mnożenie u32 z zawijaniem, `>>> 0` to po prostu typ u32.
pub struct Mulberry32 {
    state: u32,
}

impl Mulberry32 {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    pub fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}
