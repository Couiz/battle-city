//! Deterministyczna symulacja Tank 1990. Zero I/O — czysta funkcja tick.

pub mod constants;
pub mod geom;
pub mod level;
pub mod math;
pub mod rng;

#[cfg(test)]
mod smoke {
    #[test]
    fn crate_kompiluje_sie() {
        assert_eq!(2 + 2, 4);
    }
}
