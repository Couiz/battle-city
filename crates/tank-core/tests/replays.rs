use tank_core::constants::TICK_MS;
use tank_core::game::{create_game_state, start_stage, tick, Phase};
use tank_core::geom::Dir;
use tank_core::hash::state_hash;
use tank_core::rng::Mulberry32;

const FIXTURES: &[(&str, u32, u32, u32)] = &[
    (
        include_str!("../../../tests/fixtures/replays/replay-s1-st0.json"),
        1,
        0,
        3600,
    ),
    (
        include_str!("../../../tests/fixtures/replays/replay-s7-st4.json"),
        7,
        4,
        3600,
    ),
    (
        include_str!("../../../tests/fixtures/replays/replay-s42-st11.json"),
        42,
        11,
        3600,
    ),
    (
        include_str!("../../../tests/fixtures/replays/replay-s123456789-st30.json"),
        123456789,
        30,
        7200,
    ),
];

/// Minimalny parser pola `hashes` utrzymuje domyślny crate bez zależności.
fn parse_hashes(json: &str) -> Vec<u64> {
    json.split('"')
        .filter(|part| part.starts_with("0x"))
        .map(|part| u64::from_str_radix(&part[2..], 16).unwrap())
        .collect()
}

#[test]
fn golden_replays_produce_identical_hashes() {
    for &(json, seed, stage_index, ticks) in FIXTURES {
        let expected = parse_hashes(json);
        assert_eq!(expected.len(), ticks as usize / 60);

        let mut state = create_game_state(stage_index, seed);
        let mut ctrl = Mulberry32::new(seed ^ 0x9E3779B9);
        let mut dir: Option<Dir> = None;
        let mut hash_index = 0;

        for t in 0..ticks {
            if t % 30 == 0 {
                let drawn = (ctrl.next() * 5.0).floor() as u8;
                dir = if drawn == 4 {
                    None
                } else {
                    Dir::from_u8(drawn)
                };
            }
            state.players[0].controls.dir = dir;
            state.players[0].controls.shoot = ctrl.next() < 0.25;
            tick(&mut state, TICK_MS);
            if state.phase == Phase::Cleared {
                let next = state.stage_index + 1;
                start_stage(&mut state, next);
            }

            if (t + 1) % 60 == 0 {
                assert_eq!(
                    state_hash(&state),
                    expected[hash_index],
                    "replay diverged: seed={seed}, stage={stage_index}, hash_index={hash_index}, tick={}",
                    t + 1,
                );
                hash_index += 1;
            }
        }
    }
}
