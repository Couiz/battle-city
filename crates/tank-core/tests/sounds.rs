use tank_core::constants::{CELL, TICK_MS};
use tank_core::game::{create_game_state, hit_tank, shoot, start_stage, tick, Phase};
use tank_core::geom::Dir;
use tank_core::powerup::{apply_powerup, PowerupKind};
use tank_core::tank::{create_tank, Kind, Side};

fn enemy(id: u32, kind: Kind, x: f64) -> tank_core::tank::Tank {
    create_tank(id, Side::Enemy, kind, x, 4.0 * CELL, Dir::Down)
}

#[test]
fn strzal_i_zniszczenie_czolgu_maja_dokladnie_jedno_zdarzenie_audio() {
    let mut state = create_game_state(0, 1);
    state.sounds.clear();
    assert!(shoot(&mut state, 0).is_some());
    assert_eq!(state.sounds, ["shoot"]);

    state.tanks.push(enemy(2, Kind::Basic, 4.0 * CELL));
    state.sounds.clear();
    assert!(hit_tank(&mut state, 1));
    assert_eq!(state.sounds, ["explode-enemy"]);
    assert!(!hit_tank(&mut state, 1));
    assert_eq!(state.sounds, ["explode-enemy"]);

    state.sounds.clear();
    state.tanks[0].shield_ms = 0.0;
    assert!(hit_tank(&mut state, 0));
    assert_eq!(state.sounds, ["explode-player"]);
    assert!(!hit_tank(&mut state, 0));
    assert_eq!(state.sounds, ["explode-player"]);
}

#[test]
fn trafienie_pancernego_bez_zniszczenia_nie_emituje_wybuchu() {
    let mut state = create_game_state(0, 1);
    state.tanks.push(enemy(2, Kind::Armor, 4.0 * CELL));
    state.sounds.clear();

    assert!(!hit_tank(&mut state, 1));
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

    apply_powerup(&mut state, PowerupKind::Grenade, 0.0, 0.0);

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

    apply_powerup(&mut state, PowerupKind::Grenade, 0.0, 0.0);

    assert!(!state.tanks[1].dead);
    assert_eq!(state.sounds, ["powerup-take"]);
}

#[test]
fn podniesienie_bonusu_i_dodatkowe_zycie_maja_odrebne_nazwy_audio() {
    let mut state = create_game_state(0, 1);
    state.sounds.clear();
    apply_powerup(&mut state, PowerupKind::Star, 0.0, 0.0);
    assert_eq!(state.sounds, ["powerup-take"]);

    state.sounds.clear();
    apply_powerup(&mut state, PowerupKind::TankUp, 0.0, 0.0);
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
