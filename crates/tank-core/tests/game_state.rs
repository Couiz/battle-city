use tank_core::constants::{PLAYER_LIVES, PLAYER_SPAWN, SPAWN_SHIELD_MS};
use tank_core::game::{create_game_state, hit_tank, tick, Kills, Phase};
use tank_core::geom::{tile, Dir};
use tank_core::level::tile_at;
use tank_core::tank::is_shielded;

#[test]
fn new_state_starts_on_requested_stage_with_complete_defaults() {
    let state = create_game_state(0, 1);
    assert_eq!(state.stage_index, 0);
    assert_eq!(state.level.stage, 1);
    assert_eq!(state.players[0].score, 0);
    assert_eq!(state.players[0].lives, PLAYER_LIVES);
    assert!(state.eagle_alive);
    assert_eq!(state.phase, Phase::Playing);
    assert_eq!(state.players[0].kills, Kills::default());
    assert!(state.bullets.is_empty());
    assert!(state.powerups.is_empty());
}

#[test]
fn first_life_starts_shielded_at_player_spawn() {
    let mut state = create_game_state(0, 1);
    assert_eq!(state.tanks[0].shield_ms, SPAWN_SHIELD_MS);
    assert!(is_shielded(&state.tanks[0]));
    assert_eq!((state.tanks[0].rect.x, state.tanks[0].rect.y), PLAYER_SPAWN);
    assert_eq!(state.tanks[0].dir, Dir::Up);
    assert!(!hit_tank(&mut state, 0, Some(0)));
    assert!(!state.tanks[0].dead);
    assert_eq!(state.players[0].lives, PLAYER_LIVES);
}

#[test]
fn level_is_copied_for_each_game() {
    let mut first = create_game_state(0, 1);
    first.level.cells[0] = tile::STEEL;
    let second = create_game_state(0, 1);
    assert_eq!(tile_at(&second.level, 0, 0), tile::EMPTY);
}

#[test]
fn tick_accumulates_elapsed_time() {
    let mut state = create_game_state(0, 1);
    tick(&mut state, 16.0);
    tick(&mut state, 16.0);
    assert_eq!(state.elapsed_ms, 32.0);
}
