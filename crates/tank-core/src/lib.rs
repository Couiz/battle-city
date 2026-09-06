//! Deterministyczna symulacja Tank 1990. Zero I/O — czysta funkcja tick.

pub mod bullet;
pub mod client_prediction;
pub mod collision;
pub mod constants;
pub mod enemy_ai;
pub mod game;
pub mod geom;
pub mod hash;
pub mod level;
pub mod levels_data;
pub mod math;
pub mod powerup;
pub mod proto;
pub mod rng;
pub mod tank;

pub use game::create_coop_game_state;

#[cfg(feature = "wasm")]
pub mod wasm_api;

#[cfg(feature = "wasm")]
pub mod wasm_net;

#[cfg(feature = "wasm")]
pub mod wasm_prediction;

#[cfg(test)]
mod smoke {
    #[test]
    fn crate_kompiluje_sie() {
        assert_eq!(2 + 2, 4);
    }
}

#[cfg(test)]
mod levels_data_tests {
    use crate::level::parse_level;
    use crate::levels_data::{STAGE_ENEMY_MIX, STAGE_MAPS};

    #[test]
    fn wszystkie_mapy_parsuja_sie() {
        for (i, map) in STAGE_MAPS.iter().enumerate() {
            parse_level(map, (i + 1) as u32).unwrap_or_else(|e| panic!("plansza {}: {e}", i + 1));
        }
    }

    #[test]
    fn kazda_mieszanka_sumuje_sie_do_20() {
        for (i, mix) in STAGE_ENEMY_MIX.iter().enumerate() {
            let total: u32 = mix.iter().map(|(_, n)| n).sum();
            assert_eq!(total, 20, "plansza {}", i + 1);
        }
    }
}
