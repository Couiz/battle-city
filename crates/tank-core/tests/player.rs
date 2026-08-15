use tank_core::bullet::spawn_bullet_for;
use tank_core::collision::rects_overlap;
use tank_core::constants::{
    ARMOR_HITS, CELL, FRIENDLY_FREEZE_MS, KILL_POINTS_BASIC, KILL_POINTS_FAST, KILL_POINTS_POWER,
    MAX_TIER, PLAYER_LIVES, PLAYER_SPAWN, SHIELD_MS, SPAWN_SHIELD_MS, TANK_PX, TICK_MS,
};
use tank_core::game::{
    can_shoot, create_coop_game_state, create_game_state, hit_tank, player_tank, respawn_player,
    shoot, tick, EffectKind, GameState,
};
use tank_core::geom::Dir;
use tank_core::tank::{
    create_tank, give_shield, is_shielded, update_timers, upgrade_tank, Kind, Side,
};

fn player() -> tank_core::tank::Tank {
    create_tank(1, Side::Player, Kind::Player, 0.0, 0.0, Dir::Up)
}

#[test]
fn new_player_is_tier_zero_and_armor_has_full_durability() {
    assert_eq!(player().tier, 0);
    let armor = create_tank(2, Side::Enemy, Kind::Armor, 0.0, 0.0, Dir::Down);
    assert_eq!(armor.armor_hits, ARMOR_HITS);
}

#[test]
fn upgrades_accumulate_and_stop_at_maximum() {
    let mut tank = player();
    for _ in 0..10 {
        upgrade_tank(&mut tank);
    }
    assert_eq!(tank.tier, MAX_TIER);
}

#[test]
fn shield_lasts_for_requested_duration_and_expires() {
    let mut tank = player();
    assert!(!is_shielded(&tank));
    give_shield(&mut tank, SHIELD_MS);
    assert!(is_shielded(&tank));
    update_timers(&mut tank, SHIELD_MS - 1.0);
    assert!(is_shielded(&tank));
    update_timers(&mut tank, 2.0);
    assert!(!is_shielded(&tank));
}

#[test]
fn player_has_one_bullet_until_tier_two_then_two() {
    let mut state = create_game_state(0, 1);
    assert!(shoot(&mut state, 0).is_some());
    assert!(!can_shoot(&state, 0));
    state.tanks[0].tier = 2;
    assert!(can_shoot(&state, 0));
    assert!(shoot(&mut state, 0).is_some());
    assert!(!can_shoot(&state, 0));
}

#[test]
fn shooting_has_no_cooldown_beyond_live_bullet_limit() {
    let mut state = create_game_state(0, 1);
    assert!(shoot(&mut state, 0).is_some());
    assert!(shoot(&mut state, 0).is_none());
    state.bullets[0].dead = true;
    assert!(shoot(&mut state, 0).is_some());
}

#[test]
fn shoot_control_is_consumed_as_one_tick_event() {
    let mut state = create_game_state(0, 1);
    state.spawner.cooldown_ms = f64::MAX;
    state.players[0].controls.shoot = true;
    tick(&mut state, TICK_MS);
    assert_eq!(
        state.bullets.iter().filter(|bullet| !bullet.dead).count(),
        1
    );
    assert!(!state.players[0].controls.shoot);
    tick(&mut state, TICK_MS);
    assert_eq!(
        state.bullets.iter().filter(|bullet| !bullet.dead).count(),
        1
    );
}

#[test]
fn shielded_player_survives_hit() {
    let mut state = create_game_state(0, 1);
    give_shield(&mut state.tanks[0], SHIELD_MS);
    assert!(!hit_tank(&mut state, 0, Some(0)));
    assert!(!state.tanks[0].dead);
    assert_eq!(state.players[0].lives, PLAYER_LIVES);
}

#[test]
fn unshielded_player_hit_costs_life_and_schedules_respawn() {
    let mut state = create_game_state(0, 1);
    state.tanks[0].shield_ms = 0.0;
    assert!(hit_tank(&mut state, 0, Some(0)));
    assert!(state.tanks[0].dead);
    assert_eq!(state.players[0].lives, PLAYER_LIVES - 1);
    assert!(state.players[0].respawn_ms > 0.0);
}

#[test]
fn respawn_resets_tier_places_player_and_grants_spawn_shield() {
    let mut state = create_game_state(0, 1);
    state.tanks[0].tier = 3;
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    respawn_player(&mut state, 0);
    assert!(!state.tanks[0].dead);
    assert_eq!(state.tanks[0].tier, 0);
    assert_eq!((state.tanks[0].rect.x, state.tanks[0].rect.y), PLAYER_SPAWN);
    assert_eq!(state.tanks[0].shield_ms, SPAWN_SHIELD_MS);
    assert_eq!(state.tanks[0].dir, Dir::Up);
}

#[test]
fn armor_enemy_requires_four_hits() {
    let mut state = create_game_state(0, 1);
    state.tanks.push(create_tank(
        2,
        Side::Enemy,
        Kind::Armor,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Down,
    ));
    for hit in 0..ARMOR_HITS - 1 {
        assert!(!hit_tank(&mut state, 1, Some(0)), "hit {}", hit + 1);
        assert!(!state.tanks[1].dead);
    }
    assert!(hit_tank(&mut state, 1, Some(0)));
    assert!(state.tanks[1].dead);
}

#[test]
fn non_armor_enemies_die_from_one_hit() {
    for kind in [Kind::Basic, Kind::Fast, Kind::Power] {
        let mut state = create_game_state(0, 1);
        state.tanks.push(create_tank(
            2,
            Side::Enemy,
            kind,
            4.0 * CELL,
            4.0 * CELL,
            Dir::Down,
        ));
        assert!(hit_tank(&mut state, 1, Some(0)), "{}", kind.as_str());
    }
}

#[test]
fn destroyed_enemy_emits_boom_then_score_popup_for_its_kind() {
    for (kind, points) in [
        (Kind::Basic, KILL_POINTS_BASIC),
        (Kind::Fast, KILL_POINTS_FAST),
        (Kind::Power, KILL_POINTS_POWER),
    ] {
        let mut state = create_game_state(0, 1);
        state.tanks.push(create_tank(
            2,
            Side::Enemy,
            kind,
            4.0 * CELL,
            6.0 * CELL,
            Dir::Down,
        ));
        let position = (state.tanks[1].rect.x, state.tanks[1].rect.y);
        hit_tank(&mut state, 1, Some(0));
        assert_eq!(state.effects[0].kind, EffectKind::Boom);
        let score = state
            .effects
            .iter()
            .find(|effect| effect.kind == EffectKind::Score)
            .expect("missing score popup");
        assert_eq!(score.value, points);
        assert_eq!((score.x, score.y), position);
        assert!(score.ms_left > 0.0);
    }
}

#[test]
fn destroyed_player_does_not_emit_score_popup() {
    let mut state = create_game_state(0, 1);
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    assert!(!state
        .effects
        .iter()
        .any(|effect| effect.kind == EffectKind::Score));
}

#[test]
fn player_with_no_lives_does_not_respawn() {
    let mut state = create_game_state(0, 1);
    state.players[0].lives = 1;
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    assert_eq!(state.players[0].lives, 0);
    respawn_player(&mut state, 0);
    assert!(state.tanks[0].dead);
}

/// Co-op z graczem A wycelowanym w partnera B, bez tarcz startowych i bez
/// spawnów wrogów — pocisk A nakrywa B w pierwszym kroku ticku.
fn coop_state_with_bullet_at_partner() -> GameState {
    let mut state = create_coop_game_state(0, 1, 2);
    state.spawner.cooldown_ms = f64::MAX;
    for tank in &mut state.tanks {
        tank.shield_ms = 0.0;
    }
    state.tanks[0].rect.x = 4.0 * CELL;
    state.tanks[0].rect.y = 8.0 * CELL;
    state.tanks[0].dir = Dir::Right;
    state.tanks[1].rect.x = 4.0 * CELL + TANK_PX;
    state.tanks[1].rect.y = 8.0 * CELL;
    state.bullets.push(spawn_bullet_for(&state.tanks[0]));
    state
}

#[test]
fn friendly_fire_freezes_partner_without_costing_life_or_tier() {
    let mut state = coop_state_with_bullet_at_partner();
    tick(&mut state, TICK_MS);

    let partner = player_tank(&state, 1).unwrap();
    assert!(!partner.dead, "partner ma przeżyć bratobójcze trafienie");
    assert_eq!(partner.frozen_ms, FRIENDLY_FREEZE_MS);
    assert_eq!(partner.tier, 0);
    assert_eq!(state.players[1].lives, PLAYER_LIVES);
    assert!(state.bullets.is_empty(), "pocisk ginie na partnerze");
    // Efekt i dźwięk idą tą samą drogą co każde niezabójcze trafienie.
    assert!(state
        .effects
        .iter()
        .any(|effect| effect.kind == EffectKind::Boom));
    assert!(state.sounds.contains(&"hit-steel"));
}

#[test]
fn shielded_partner_is_not_frozen_by_friendly_fire() {
    let mut state = coop_state_with_bullet_at_partner();
    give_shield(&mut state.tanks[1], SHIELD_MS);
    tick(&mut state, TICK_MS);

    let partner = player_tank(&state, 1).unwrap();
    assert_eq!(partner.frozen_ms, 0.0, "hełm chroni też przed paraliżem");
    assert!(state.bullets.is_empty(), "pocisk i tak ginie na partnerze");
}

#[test]
fn respawn_on_occupied_spawn_can_drive_out_of_overlap() {
    let mut state = create_game_state(0, 1);
    state.spawner.cooldown_ms = f64::MAX;
    let mut blocker = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        PLAYER_SPAWN.0,
        PLAYER_SPAWN.1,
        Dir::Down,
    );
    blocker.frozen_ms = 10_000.0;
    state.tanks.push(blocker);
    state.tanks[0].shield_ms = 0.0;
    hit_tank(&mut state, 0, Some(0));
    respawn_player(&mut state, 0);

    assert_eq!((state.tanks[0].rect.x, state.tanks[0].rect.y), PLAYER_SPAWN);
    assert!(rects_overlap(&state.tanks[0].rect, &state.tanks[1].rect));
    state.players[0].controls.dir = Some(Dir::Left);
    for _ in 0..30 {
        tick(&mut state, 16.0);
    }
    assert!(state.tanks[0].rect.x < PLAYER_SPAWN.0);
    assert!(!rects_overlap(&state.tanks[0].rect, &state.tanks[1].rect));
}
