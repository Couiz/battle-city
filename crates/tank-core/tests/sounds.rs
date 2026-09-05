use tank_core::bullet::Bullet;
use tank_core::constants::{BULLET_PX, BULLET_SPEED, CELL, TICK_MS};
use tank_core::game::{create_game_state, hit_tank, shoot, start_stage, tick, Phase};
use tank_core::geom::{tile, Dir, Rect};
use tank_core::level::set_tile;
use tank_core::powerup::{apply_powerup, PowerupKind};
use tank_core::tank::{create_tank, Kind, Side};

fn enemy(id: u32, kind: Kind, x: f64) -> tank_core::tank::Tank {
    create_tank(id, Side::Enemy, kind, x, 4.0 * CELL, Dir::Down)
}

fn isolated_state() -> tank_core::game::GameState {
    let mut state = create_game_state(0, 1);
    state.spawner.cooldown_ms = f64::MAX;
    state
}

fn bullet(side: Side, x: f64, y: f64, dir: Dir) -> Bullet {
    Bullet {
        owner_id: 999,
        side,
        rect: Rect {
            x,
            y,
            w: BULLET_PX,
            h: BULLET_PX,
        },
        dir,
        power: 0,
        speed: BULLET_SPEED,
        dead: false,
    }
}

#[test]
fn strzal_i_zniszczenie_czolgu_maja_dokladnie_jedno_zdarzenie_audio() {
    let mut state = create_game_state(0, 1);
    state.sounds.clear();
    assert!(shoot(&mut state, 0).is_some());
    assert_eq!(state.sounds, ["shoot"]);

    state.tanks.push(enemy(2, Kind::Basic, 4.0 * CELL));
    state.sounds.clear();
    assert!(hit_tank(&mut state, 1, Some(0)));
    assert_eq!(state.sounds, ["explode-enemy"]);
    assert!(!hit_tank(&mut state, 1, Some(0)));
    assert_eq!(state.sounds, ["explode-enemy"]);

    state.sounds.clear();
    state.tanks[0].shield_ms = 0.0;
    assert!(hit_tank(&mut state, 0, Some(0)));
    assert_eq!(state.sounds, ["explode-player"]);
    assert!(!hit_tank(&mut state, 0, Some(0)));
    assert_eq!(state.sounds, ["explode-player"]);
}

#[test]
fn trafienie_pancernego_bez_zniszczenia_nie_emituje_wybuchu() {
    let mut state = create_game_state(0, 1);
    state.tanks.push(enemy(2, Kind::Armor, 4.0 * CELL));
    state.sounds.clear();

    assert!(!hit_tank(&mut state, 1, Some(0)));
    assert!(state.sounds.is_empty());
}

#[test]
fn granat_emituje_wybuch_dla_kazdego_widocznego_wroga_przed_dzwiekiem_bonusu() {
    let mut state = create_game_state(0, 1);
    for (id, kind, x) in [
        (2, Kind::Basic, 2.0 * CELL),
        (3, Kind::Armor, 4.0 * CELL),
        (4, Kind::Fast, 6.0 * CELL),
    ] {
        state.tanks.push(enemy(id, kind, x));
    }
    state.sounds.clear();

    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);

    assert_eq!(
        state.sounds,
        [
            "explode-enemy",
            "explode-enemy",
            "explode-enemy",
            "powerup-take",
        ]
    );
}

#[test]
fn granat_pomija_migajacego_wroga_i_nie_emituje_dla_niego_wybuchu() {
    let mut state = create_game_state(0, 1);
    let mut blinking = enemy(2, Kind::Basic, 4.0 * CELL);
    blinking.spawn_blink_ms = 500.0;
    state.tanks.push(blinking);
    state.sounds.clear();

    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);

    assert!(!state.tanks[1].dead);
    assert_eq!(state.sounds, ["powerup-take"]);
}

#[test]
fn podniesienie_bonusu_i_dodatkowe_zycie_maja_odrebne_nazwy_audio() {
    let mut state = create_game_state(0, 1);
    state.sounds.clear();
    apply_powerup(&mut state, 0, PowerupKind::Star, 0.0, 0.0);
    assert_eq!(state.sounds, ["powerup-take"]);

    state.sounds.clear();
    apply_powerup(&mut state, 0, PowerupKind::TankUp, 0.0, 0.0);
    assert_eq!(state.sounds, ["extra-life"]);
}

#[test]
fn wystawienie_bonusu_i_start_planszy_emituja_zdarzenie_dokladnie_raz() {
    let mut state = create_game_state(0, 42);
    state.spawner.cooldown_ms = f64::MAX;
    state.pending_powerup = true;

    tick(&mut state, TICK_MS);
    assert_eq!(state.powerups.len(), 1);
    assert_eq!(state.sounds, ["powerup-appear"]);

    tick(&mut state, TICK_MS);
    assert!(!state.sounds.contains(&"powerup-appear"));

    start_stage(&mut state, 1);
    assert_eq!(state.sounds, ["stage-start"]);
}

#[test]
fn game_over_emituje_dzwiek_tylko_w_pierwszym_kroku_fazy() {
    let mut state = create_game_state(0, 1);
    state.eagle_alive = false;

    tick(&mut state, TICK_MS);
    assert_eq!(state.phase, Phase::Gameover);
    assert_eq!(state.sounds, ["game-over"]);

    tick(&mut state, TICK_MS);
    assert!(state.sounds.is_empty());
}

#[test]
fn pocisk_w_pancernego_ktory_przezyl_emituje_jedno_hit_steel() {
    let mut state = isolated_state();
    let mut armor = enemy(2, Kind::Armor, 4.0 * CELL);
    armor.frozen_ms = 10_000.0;
    state.tanks.push(armor);
    state.bullets.push(bullet(
        Side::Player,
        4.0 * CELL - BULLET_PX,
        4.0 * CELL + 6.0,
        Dir::Right,
    ));

    tick(&mut state, TICK_MS);

    assert_eq!(state.tanks[1].armor_hits, 3);
    assert!(!state.tanks[1].dead);
    assert!(state.bullets.is_empty());
    assert_eq!(state.sounds, ["hit-steel"]);
}

#[test]
fn pocisk_w_migajacego_wroga_emituje_jedno_hit_steel_bez_zabicia() {
    let mut state = isolated_state();
    let mut blinking = enemy(2, Kind::Basic, 4.0 * CELL);
    blinking.frozen_ms = 10_000.0;
    blinking.spawn_blink_ms = 500.0;
    state.tanks.push(blinking);
    state.bullets.push(bullet(
        Side::Player,
        4.0 * CELL - BULLET_PX,
        4.0 * CELL + 6.0,
        Dir::Right,
    ));

    tick(&mut state, TICK_MS);

    assert!(!state.tanks[1].dead);
    assert!(state.bullets.is_empty());
    assert_eq!(state.sounds, ["hit-steel"]);
}

#[test]
fn pocisk_w_gracza_z_tarcza_emituje_jedno_hit_steel_bez_wybuchu() {
    let mut state = isolated_state();
    let (player_x, player_y) = (state.tanks[0].rect.x, state.tanks[0].rect.y);
    state.bullets.push(bullet(
        Side::Enemy,
        player_x - BULLET_PX,
        player_y + 6.0,
        Dir::Right,
    ));

    tick(&mut state, TICK_MS);

    assert!(!state.tanks[0].dead);
    assert!(state.bullets.is_empty());
    assert_eq!(state.sounds, ["hit-steel"]);
}

#[test]
fn smiertelne_trafienia_pociskiem_emituja_wlasciwy_wybuch_dokladnie_raz() {
    let mut enemy_state = isolated_state();
    let mut target = enemy(2, Kind::Basic, 4.0 * CELL);
    target.frozen_ms = 10_000.0;
    enemy_state.tanks.push(target);
    enemy_state.bullets.push(bullet(
        Side::Player,
        4.0 * CELL - BULLET_PX,
        4.0 * CELL + 6.0,
        Dir::Right,
    ));
    tick(&mut enemy_state, TICK_MS);
    assert_eq!(enemy_state.sounds, ["explode-enemy"]);

    let mut player_state = isolated_state();
    player_state.tanks[0].shield_ms = 0.0;
    let (player_x, player_y) = (player_state.tanks[0].rect.x, player_state.tanks[0].rect.y);
    player_state.bullets.push(bullet(
        Side::Enemy,
        player_x - BULLET_PX,
        player_y + 6.0,
        Dir::Right,
    ));
    tick(&mut player_state, TICK_MS);
    assert_eq!(player_state.sounds, ["explode-player"]);
}

#[test]
fn pocisk_w_cegle_i_stal_emituje_dokladne_zdarzenie_terenu() {
    for (target, expected) in [(tile::BRICK, "hit-brick"), (tile::STEEL, "hit-steel")] {
        let mut state = isolated_state();
        set_tile(&mut state.level, 7, 4, tile::EMPTY);
        set_tile(&mut state.level, 8, 4, target);
        state.bullets.push(bullet(
            Side::Player,
            8.0 * CELL - BULLET_PX,
            4.0 * CELL + 2.0,
            Dir::Right,
        ));

        tick(&mut state, TICK_MS);

        assert!(state.bullets.is_empty());
        assert_eq!(state.sounds, [expected]);
    }
}

#[test]
fn jednoczesne_trafienie_cegly_i_stali_zachowuje_kolejnosc_audio() {
    let mut state = isolated_state();
    for cy in [4, 5] {
        set_tile(&mut state.level, 7, cy, tile::EMPTY);
    }
    set_tile(&mut state.level, 8, 4, tile::BRICK);
    set_tile(&mut state.level, 8, 5, tile::STEEL);
    state.bullets.push(bullet(
        Side::Player,
        8.0 * CELL - BULLET_PX,
        4.0 * CELL + 6.0,
        Dir::Right,
    ));

    tick(&mut state, TICK_MS);

    assert!(state.bullets.is_empty());
    assert_eq!(state.sounds, ["hit-brick", "hit-steel"]);
}

#[test]
fn pocisk_w_baze_emituje_base_destroyed_przed_game_over_dokladnie_raz() {
    let mut state = isolated_state();
    set_tile(&mut state.level, 12, 23, tile::EMPTY);
    state.bullets.push(bullet(
        Side::Enemy,
        12.0 * CELL + 2.0,
        24.0 * CELL - BULLET_PX,
        Dir::Down,
    ));

    tick(&mut state, TICK_MS);

    assert!(!state.eagle_alive);
    assert_eq!(state.phase, Phase::Gameover);
    assert!(state.bullets.is_empty());
    assert_eq!(state.sounds, ["base-destroyed", "game-over"]);

    tick(&mut state, TICK_MS);
    assert!(state.sounds.is_empty());
}

#[test]
fn metadane_strzalow_rejestruja_tylko_akceptacje_i_czyszcza_sie_co_tick_oraz_plansze() {
    let mut state = isolated_state();
    assert!(shoot(&mut state, 0).is_some());
    assert!(shoot(&mut state, 0).is_none());
    assert_eq!(state.accepted_shots, [1]);
    assert_eq!(state.sounds, ["shoot"]);
    state.tanks.push(enemy(7, Kind::Basic, 4.0 * CELL));
    assert!(shoot(&mut state, 1).is_some());
    assert_eq!(state.accepted_shots, [1, 7]);
    assert_eq!(state.sounds, ["shoot", "shoot"]);
    state.phase = Phase::Cleared;
    tick(&mut state, TICK_MS);
    assert!(state.accepted_shots.is_empty());
    state.bullets.clear();
    assert!(shoot(&mut state, 0).is_some());
    start_stage(&mut state, 1);
    assert!(state.accepted_shots.is_empty());
    assert_eq!(state.sounds, ["stage-start"]);
}
