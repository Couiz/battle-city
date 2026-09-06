use tank_core::bullet::spawn_bullet_for;
use tank_core::client_prediction::ClientPrediction;
use tank_core::constants::{PLAYER_LIVES, TICK_MS};
use tank_core::game::{create_coop_game_state, tick, GameState, Kills};
use tank_core::geom::Dir;
use tank_core::proto::snapshot::dynamic_from_state;
use tank_core::tank::{create_tank, Kind, Side, Slide};

fn coop() -> GameState {
    let mut state = create_coop_game_state(0, 1, 2);
    state.level.cells.fill(0);
    state.spawner.cooldown_ms = f64::MAX;
    for (i, tank) in state.tanks.iter_mut().enumerate() {
        tank.rect.x = 32.0 + i as f64 * 16.0;
        tank.rect.y = 64.0;
        tank.dir = if i == 0 { Dir::Right } else { Dir::Up };
        tank.shield_ms = 0.0;
    }
    state
}

fn fire_partner(state: &mut GameState) {
    state.bullets.push(spawn_bullet_for(&state.tanks[0]));
    tick(state, TICK_MS);
}

#[test]
fn friendly_hit_consumes_bullet_and_stuns_without_damage_or_credit() {
    let mut state = coop();
    state.tanks[1].tier = 3;
    fire_partner(&mut state);
    assert!(state.bullets.is_empty(), "partner must stop the projectile");
    // NES $E8AA: 200 decrements, $DB75: three movement updates per four frames.
    assert!((state.tanks[1].frozen_ms - 200.0 / 0.75 * TICK_MS).abs() < 1e-9);
    assert!(!state.tanks[1].dead);
    assert_eq!(state.tanks[1].armor_hits, 1);
    assert_eq!(state.tanks[1].tier, 3);
    assert_eq!(state.tanks[0].frozen_ms, 0.0);
    for player in &state.players {
        assert_eq!(player.lives, PLAYER_LIVES);
        assert_eq!(player.score, 0);
        assert_eq!(player.kills, Kills::default());
        assert_eq!(player.respawn_ms, 0.0);
    }
    assert!(!state
        .sounds
        .iter()
        .any(|sound| sound.starts_with("explode")));
}

#[test]
fn friendly_stun_blocks_movement_and_turning_but_allows_shooting_then_recovers() {
    let mut state = coop();
    fire_partner(&mut state);
    assert!(state.tanks[1].frozen_ms > 0.0);
    let position = state.tanks[1].rect;
    state.tanks[1].slide = Some(Slide {
        dir: Dir::Right,
        ms_left: 100.0,
    });
    state.players[1].controls.dir = Some(Dir::Down);
    state.players[1].controls.shoot = true;
    tick(&mut state, TICK_MS);
    assert_eq!(state.tanks[1].rect, position);
    assert_eq!(state.tanks[1].dir, Dir::Up);
    assert!(!state.tanks[1].moving);
    assert_eq!(state.bullets.len(), 1);
    assert_eq!(state.bullets[0].owner_id, state.tanks[1].id);
    assert_eq!(state.bullets[0].dir, Dir::Up);
    let remaining = state.tanks[1].frozen_ms;
    tick(&mut state, remaining);
    assert_eq!(state.tanks[1].frozen_ms, 0.0);
    assert_eq!(state.tanks[1].rect, position, "movement runs before timers");
    tick(&mut state, TICK_MS);
    assert!(state.tanks[1].rect.y > position.y);
    assert_eq!(state.tanks[1].dir, Dir::Down);
}

#[test]
fn repeated_friendly_hit_does_not_extend_existing_stun() {
    let mut state = coop();
    fire_partner(&mut state);
    let first = state.tanks[1].frozen_ms;
    assert!(first > 0.0);
    fire_partner(&mut state);
    assert!(state.bullets.is_empty());
    assert_eq!(state.tanks[1].frozen_ms, first - TICK_MS);
}

#[test]
fn shield_consumes_friendly_bullet_without_stun() {
    let mut state = coop();
    state.tanks[1].shield_ms = 1000.0;
    fire_partner(&mut state);
    assert!(state.bullets.is_empty());
    assert_eq!(state.tanks[1].frozen_ms, 0.0);
    assert!(!state.tanks[1].dead);
    assert_eq!(state.players[1].lives, PLAYER_LIVES);
}

#[test]
fn spawning_partner_is_not_a_friendly_bullet_target() {
    let mut state = coop();
    state.tanks[1].spawn_blink_ms = 1000.0;
    fire_partner(&mut state);
    assert_eq!(state.bullets.len(), 1);
    assert_eq!(state.tanks[1].frozen_ms, 0.0);
    assert_eq!(state.players[1].lives, PLAYER_LIVES);
}

#[test]
fn player_bullet_never_stuns_its_owner_even_when_overlapping() {
    let mut state = coop();
    state.tanks[1].rect.y = 128.0;
    let mut bullet = spawn_bullet_for(&state.tanks[0]);
    bullet.rect.x = state.tanks[0].rect.x + 4.0;
    state.bullets.push(bullet);
    tick(&mut state, TICK_MS);
    assert_eq!(state.bullets.len(), 1);
    assert_eq!(state.tanks[0].frozen_ms, 0.0);
    assert!(!state.tanks[0].dead);
}

#[test]
fn enemy_bullet_can_kill_a_friendly_stunned_player() {
    let mut state = coop();
    fire_partner(&mut state);
    let enemy = create_tank(900, Side::Enemy, Kind::Basic, 48.0, 44.0, Dir::Down);
    state.bullets.push(spawn_bullet_for(&enemy));
    tick(&mut state, TICK_MS);
    assert!(state.tanks[1].dead);
    assert_eq!(state.players[1].lives, PLAYER_LIVES - 1);
    assert_eq!(state.players[0].score, 0);
}

#[test]
fn friendly_stun_snapshot_preserves_prediction_shooting_and_authoritative_recovery() {
    let mut state = coop();
    fire_partner(&mut state);
    let snap = dynamic_from_state(&state).tanks[1];
    assert!(snap.frozen);
    let mut prediction = ClientPrediction::new(state.level.cells.clone(), snap.id);
    prediction.reset(1, &snap, false);
    assert!(prediction.step(Some(Dir::Down), true, &[]));
    for _ in 0..300 {
        prediction.step(Some(Dir::Down), false, &[]);
    }
    let frozen = prediction.view().tank.unwrap();
    assert_eq!((frozen.x, frozen.y, frozen.dir), (snap.x, snap.y, snap.dir));
    assert!(!frozen.moving);
    assert!(frozen.frozen, "boolean snapshots cannot predict expiry");
    let duration = state.tanks[1].frozen_ms;
    tick(&mut state, duration);
    let recovered = dynamic_from_state(&state).tanks[1];
    assert!(!recovered.frozen);
    prediction.reset(302, &recovered, false);
    prediction.step(Some(Dir::Down), false, &[]);
    state.players[1].controls.dir = Some(Dir::Down);
    tick(&mut state, TICK_MS);
    let authoritative = dynamic_from_state(&state).tanks[1];
    assert_eq!(prediction.view().tank.unwrap(), authoritative);
}
