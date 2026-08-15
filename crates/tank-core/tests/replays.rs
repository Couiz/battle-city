use tank_core::constants::TICK_MS;
use tank_core::game::{create_coop_game_state, create_game_state, start_stage, tick, Phase};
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
    // Jedyny scenariusz z podniesionym granatem — pilnuje kolejności par
    // Boom/Score po wysadzeniu czterech wrogów naraz.
    (
        include_str!("../../../tests/fixtures/replays/replay-s18559-st12.json"),
        18559,
        12,
        3600,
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

/// Dwie symulacje co-opu z tym samym seedem i tymi samymi wejściami muszą dać
/// identyczne hashe — to fundament, na którym stoi uzgadnianie predykcji.
#[test]
fn coop_jest_deterministyczny() {
    fn run(seed: u32) -> Vec<u64> {
        let mut state = create_coop_game_state(0, seed, 2);
        let mut ctrl = Mulberry32::new(seed ^ 0x5BF03635);
        let mut hashes = Vec::new();
        for t in 0..1800u32 {
            for slot in 0..2 {
                if t % 20 == slot as u32 {
                    let d = (ctrl.next() * 5.0).floor() as u8;
                    state.players[slot].controls.dir = if d == 4 { None } else { Dir::from_u8(d) };
                }
                state.players[slot].controls.shoot = ctrl.next() < 0.2;
            }
            tick(&mut state, TICK_MS);
            if state.phase == Phase::Cleared {
                let next = state.stage_index + 1;
                start_stage(&mut state, next);
            }
            if (t + 1) % 60 == 0 {
                hashes.push(state_hash(&state));
            }
        }
        hashes
    }

    assert_eq!(run(2024), run(2024));
    assert_ne!(
        run(2024),
        run(2025),
        "różne seedy nie mogą dać tej samej historii"
    );
}
