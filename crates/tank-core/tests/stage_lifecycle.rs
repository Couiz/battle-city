use tank_core::constants::{
    KILL_POINTS_BASIC, MAX_TIER, PLAYER_SPAWN, POWERUP_POINTS, SHIELD_MS, SPAWN_SHIELD_MS,
    STAGE_COUNT,
};
use tank_core::game::{
    create_game_state, hit_tank, is_game_over, is_stage_cleared, respawn_player, stage_number,
    stage_tally, start_stage, tick, Kills, Phase,
};
use tank_core::geom::Dir;
use tank_core::levels_data::STAGE_MAPS;
use tank_core::powerup::{apply_powerup, PowerupKind};
use tank_core::tank::{Kind, Side, Slide};

fn clear_all_enemies(state: &mut tank_core::game::GameState) {
    state.spawner.spawned_count = state.spawner.queue.len();
    for tank in &mut state.tanks {
        if tank.side == Side::Enemy {
            tank.dead = true;
        }
    }
}

#[test]
fn stage_is_not_cleared_while_enemies_remain() {
    assert!(!is_stage_cleared(&create_game_state(0, 1)));
}

#[test]
fn stage_is_cleared_after_all_twenty_enemies_are_destroyed() {
    let mut state = create_game_state(0, 1);
    clear_all_enemies(&mut state);
    assert!(is_stage_cleared(&state));
}

#[test]
fn tick_enters_cleared_phase_when_stage_is_cleared() {
    let mut state = create_game_state(0, 1);
    clear_all_enemies(&mut state);
    tick(&mut state, 16.0);
    assert_eq!(state.phase, Phase::Cleared);
}

#[test]
fn no_lives_ends_game() {
    let mut state = create_game_state(0, 1);
    state.players[0].lives = 1;
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    assert!(is_game_over(&state));
    tick(&mut state, 16.0);
    assert_eq!(state.phase, Phase::Gameover);
}

#[test]
fn destroyed_eagle_ends_game_regardless_of_lives() {
    let mut state = create_game_state(0, 1);
    assert!(state.players[0].lives > 1);
    state.eagle_alive = false;
    assert!(is_game_over(&state));
    tick(&mut state, 16.0);
    assert_eq!(state.phase, Phase::Gameover);
}

#[test]
fn cleared_stage_stays_cleared_when_eagle_is_alive() {
    let mut state = create_game_state(0, 1);
    clear_all_enemies(&mut state);
    tick(&mut state, 16.0);
    tick(&mut state, 16.0);
    assert_eq!(state.phase, Phase::Cleared);
}

#[test]
fn start_stage_preserves_score_lives_and_tier_while_resetting_stage_state() {
    let mut state = create_game_state(0, 1);
    state.players[0].score = 4_200;
    state.players[0].lives = 2;
    state.tanks[0].tier = 2;
    start_stage(&mut state, 1);
    assert_eq!(state.stage_index, 1);
    assert_eq!(state.players[0].score, 4_200);
    assert_eq!(state.players[0].lives, 2);
    assert_eq!(state.phase, Phase::Playing);
    assert_eq!(state.players[0].kills, Kills::default());
    assert!(state.bullets.is_empty());
    assert!(state.powerups.is_empty());
    assert_eq!(state.tanks[0].tier, 2);
    assert!(state.eagle_alive);
}

#[test]
fn stars_survive_stage_change_but_not_life_loss() {
    let mut state = create_game_state(0, 1);
    state.tanks[0].tier = MAX_TIER;
    start_stage(&mut state, 1);
    assert_eq!(state.tanks[0].tier, MAX_TIER);
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    respawn_player(&mut state, 0);
    assert_eq!(state.tanks[0].tier, 0);
}

#[test]
fn start_stage_places_player_at_spawn_with_fresh_spawn_shield() {
    let mut state = create_game_state(0, 1);
    state.tanks[0].rect.x = 0.0;
    state.tanks[0].rect.y = 0.0;
    state.tanks[0].dir = Dir::Left;
    state.tanks[0].move_dir = Some(Dir::Left);
    state.tanks[0].slide = Some(Slide {
        dir: Dir::Left,
        ms_left: 200.0,
    });
    state.tanks[0].dead = true;
    start_stage(&mut state, 1);
    assert_eq!((state.tanks[0].rect.x, state.tanks[0].rect.y), PLAYER_SPAWN);
    assert_eq!(state.tanks[0].dir, Dir::Up);
    assert_eq!(state.tanks[0].move_dir, None);
    assert_eq!(state.tanks[0].slide, None);
    assert!(!state.tanks[0].dead);
    assert_eq!(state.tanks[0].shield_ms, SPAWN_SHIELD_MS);
}

#[test]
fn previous_stage_helmet_does_not_extend_new_spawn_shield() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::Helmet, 0.0, 0.0);
    assert_eq!(state.tanks[0].shield_ms, SHIELD_MS);
    start_stage(&mut state, 1);
    assert_eq!(state.tanks[0].shield_ms, SPAWN_SHIELD_MS);
}

#[test]
fn stage_number_wraps_after_35() {
    let mut state = create_game_state(STAGE_COUNT - 1, 1);
    assert_eq!(stage_number(&state), STAGE_COUNT);
    start_stage(&mut state, STAGE_COUNT);
    assert_eq!(stage_number(&state), 1);
    assert_eq!(state.stage_index, STAGE_COUNT);
}

#[test]
fn game_created_past_last_stage_uses_wrapped_label() {
    let state = create_game_state(STAGE_COUNT, 1);
    assert_eq!(stage_number(&state), 1);
    assert_eq!(state.level.stage, 1);
}

#[test]
fn total_points_counts_kills_but_excludes_powerup_points() {
    let mut state = create_game_state(0, 1);
    state.players[0].kills.basic = 1;
    state.players[0].score = KILL_POINTS_BASIC;
    apply_powerup(&mut state, 0, PowerupKind::Helmet, 0.0, 0.0);
    assert_eq!(state.players[0].score, KILL_POINTS_BASIC + POWERUP_POINTS);
    assert_eq!(tank_core::game::total_points(&state, 0), KILL_POINTS_BASIC);
}

#[test]
fn stage_tally_has_counts_and_points_in_enemy_kind_order() {
    let mut state = create_game_state(0, 1);
    state.players[0].kills = Kills {
        basic: 3,
        fast: 1,
        power: 0,
        armor: 2,
    };
    assert_eq!(
        stage_tally(&state, 0),
        [
            (Kind::Basic, 3, 300),
            (Kind::Fast, 1, 200),
            (Kind::Power, 0, 0),
            (Kind::Armor, 2, 800),
        ]
    );
    assert_eq!(tank_core::game::total_points(&state, 0), 1_300);
}

#[test]
fn every_stage_map_can_be_started() {
    let mut state = create_game_state(0, 1);
    for index in 0..STAGE_MAPS.len() {
        start_stage(&mut state, index as u32);
        assert_eq!(state.level.stage, index as u32 + 1);
    }
}

#[test]
fn phase_timer_keeps_growing_after_phase_change() {
    let mut state = create_game_state(0, 1);
    clear_all_enemies(&mut state);
    tick(&mut state, 16.0);
    let first = state.phase_ms;
    tick(&mut state, 16.0);
    assert!(state.phase_ms > first);
}

#[test]
fn gameover_wins_over_simultaneous_stage_clear() {
    let mut state = create_game_state(0, 1);
    clear_all_enemies(&mut state);
    state.eagle_alive = false;
    tick(&mut state, 16.0);
    assert_eq!(state.phase, Phase::Gameover);
}
