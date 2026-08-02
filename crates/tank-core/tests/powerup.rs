use tank_core::constants::{
    ARMOR_HITS, CELL, CLOCK_FREEZE_MS, GRID, KILL_POINTS_ARMOR, MAX_TIER, PLAYER_LIVES,
    POWERUP_POINTS, SHIELD_MS, SHOVEL_MS, SPAWN_BLINK_MS, TANK_PX,
};
use tank_core::game::{create_game_state, hit_tank, tick, EffectKind};
use tank_core::geom::{tile, Dir, Rect};
use tank_core::level::{destroy_cell, parse_level, set_tile, tile_at, Level};
use tank_core::powerup::{
    apply_powerup, drop_powerup, random_powerup_spot, update_shovel, Powerup, PowerupKind,
    POWERUP_KINDS,
};
use tank_core::rng::Mulberry32;
use tank_core::tank::{create_tank, Kind, Side};

#[test]
fn six_powerup_kinds_have_js_names_in_draw_order() {
    assert_eq!(
        POWERUP_KINDS,
        [
            PowerupKind::Star,
            PowerupKind::Grenade,
            PowerupKind::Helmet,
            PowerupKind::Clock,
            PowerupKind::Shovel,
            PowerupKind::TankUp,
        ]
    );
    assert_eq!(
        POWERUP_KINDS.map(|kind| kind.as_str()),
        ["star", "grenade", "helmet", "clock", "shovel", "tank"]
    );
}

#[test]
fn star_upgrades_player_and_every_powerup_adds_500_points() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::Star, 0.0, 0.0);
    assert_eq!(state.tanks[0].tier, 1);
    assert_eq!(state.players[0].score, POWERUP_POINTS);
    for _ in 0..5 {
        apply_powerup(&mut state, 0, PowerupKind::Star, 0.0, 0.0);
    }
    assert_eq!(state.tanks[0].tier, MAX_TIER);
}

#[test]
fn grenade_destroys_all_visible_enemies_and_scores_them() {
    let mut state = create_game_state(0, 1);
    for (id, kind, x) in [(2, Kind::Basic, 4.0), (3, Kind::Fast, 7.0)] {
        state.tanks.push(create_tank(
            id,
            Side::Enemy,
            kind,
            x * CELL,
            4.0 * CELL,
            Dir::Down,
        ));
    }
    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);
    assert!(state.tanks[1..].iter().all(|tank| tank.dead));
    assert_eq!(state.players[0].score, POWERUP_POINTS + 100 + 200);
    assert_eq!(state.players[0].kills.basic, 1);
    assert_eq!(state.players[0].kills.fast, 1);
    assert!(!state.tanks[0].dead);
}

#[test]
fn grenade_on_flashing_enemy_requests_powerup_drop() {
    let mut state = create_game_state(0, 1);
    let mut enemy = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Down,
    );
    enemy.flashing = true;
    state.tanks.push(enemy);
    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);
    assert!(state.tanks[1].dead);
    assert!(state.pending_powerup);
}

#[test]
fn grenade_ignores_full_armor_and_kills_in_one_step() {
    let mut state = create_game_state(0, 1);
    state.tanks.push(create_tank(
        2,
        Side::Enemy,
        Kind::Armor,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Down,
    ));
    assert_eq!(state.tanks[1].armor_hits, ARMOR_HITS);
    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);
    assert!(state.tanks[1].dead);
    assert_eq!(state.players[0].kills.armor, 1);
    assert_eq!(state.players[0].score, POWERUP_POINTS + KILL_POINTS_ARMOR);
}

#[test]
fn grenade_skips_enemy_still_blinking_at_spawn() {
    let mut state = create_game_state(0, 1);
    let mut enemy = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Down,
    );
    enemy.spawn_blink_ms = SPAWN_BLINK_MS;
    enemy.flashing = true;
    state.tanks.push(enemy);
    apply_powerup(&mut state, 0, PowerupKind::Grenade, 0.0, 0.0);
    assert!(!state.tanks[1].dead);
    assert_eq!(state.players[0].kills.basic, 0);
    assert_eq!(state.players[0].score, POWERUP_POINTS);
    assert!(!state.pending_powerup);
}

#[test]
fn grenade_and_repeated_hits_score_kills_identically() {
    let kinds = [Kind::Basic, Kind::Fast, Kind::Power, Kind::Armor];
    let mut by_grenade = create_game_state(0, 1);
    for (i, kind) in kinds.into_iter().enumerate() {
        by_grenade.tanks.push(create_tank(
            (i + 2) as u32,
            Side::Enemy,
            kind,
            (2 + i * 3) as f64 * CELL,
            2.0 * CELL,
            Dir::Down,
        ));
    }
    apply_powerup(&mut by_grenade, 0, PowerupKind::Grenade, 0.0, 0.0);

    let mut by_bullet = create_game_state(0, 1);
    for kind in kinds {
        by_bullet.tanks.push(create_tank(
            by_bullet.tanks.len() as u32 + 1,
            Side::Enemy,
            kind,
            2.0 * CELL,
            2.0 * CELL,
            Dir::Down,
        ));
        let index = by_bullet.tanks.len() - 1;
        while !by_bullet.tanks[index].dead {
            hit_tank(&mut by_bullet, index, Some(0));
        }
    }
    assert_eq!(by_grenade.players[0].kills, by_bullet.players[0].kills);
    assert_eq!(
        by_grenade.players[0].score - POWERUP_POINTS,
        by_bullet.players[0].score
    );
}

#[test]
fn helmet_grants_full_shield_duration() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::Helmet, 0.0, 0.0);
    assert_eq!(state.tanks[0].shield_ms, SHIELD_MS);
}

#[test]
fn clock_freezes_all_enemies_but_not_player() {
    let mut state = create_game_state(0, 1);
    state.tanks.push(create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Down,
    ));
    apply_powerup(&mut state, 0, PowerupKind::Clock, 0.0, 0.0);
    assert_eq!(state.tanks[1].frozen_ms, CLOCK_FREEZE_MS);
    assert_eq!(state.tanks[0].frozen_ms, 0.0);
}

#[test]
fn clock_freeze_is_recorded_for_enemies_spawned_during_effect() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::Clock, 0.0, 0.0);
    assert_eq!(state.freeze_ms, CLOCK_FREEZE_MS);
    tick(&mut state, 16.0);
    let spawned = state
        .tanks
        .iter()
        .find(|tank| tank.side == Side::Enemy)
        .expect("an enemy should spawn on the first tick");
    assert!(spawned.frozen_ms > 0.0);
}

#[test]
fn shovel_steel_wall_restores_brick_after_duration() {
    let mut state = create_game_state(0, 1);
    let wall = state.level.wall_cells.clone();
    assert_eq!(wall.len(), 8);
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    for &(cx, cy) in &wall {
        assert_eq!(tile_at(&state.level, cx, cy), tile::STEEL);
    }
    assert_eq!(state.shovel_ms, SHOVEL_MS);
    update_shovel(&mut state, SHOVEL_MS);
    for &(cx, cy) in &wall {
        assert_eq!(tile_at(&state.level, cx, cy), tile::BRICK);
    }
    assert_eq!(state.shovel_ms, 0.0);
}

#[test]
fn shovel_restores_each_wall_cell_to_its_own_original_tile() {
    let mut state = create_game_state(0, 1);
    let wall = state.level.wall_cells.clone();
    set_tile(&mut state.level, wall[0].0, wall[0].1, tile::STEEL);
    let before: Vec<_> = wall
        .iter()
        .map(|&(cx, cy)| tile_at(&state.level, cx, cy))
        .collect();
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    assert!(wall
        .iter()
        .all(|&(cx, cy)| tile_at(&state.level, cx, cy) == tile::STEEL));
    update_shovel(&mut state, SHOVEL_MS);
    let after: Vec<_> = wall
        .iter()
        .map(|&(cx, cy)| tile_at(&state.level, cx, cy))
        .collect();
    assert_eq!(after, before);
}

#[test]
fn shovel_does_not_restore_wall_cell_already_destroyed_before_pickup() {
    let mut state = create_game_state(0, 1);
    let (cx, cy) = state.level.wall_cells[0];
    set_tile(&mut state.level, cx, cy, tile::EMPTY);
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    update_shovel(&mut state, SHOVEL_MS);
    assert_eq!(tile_at(&state.level, cx, cy), tile::EMPTY);
}

#[test]
fn second_shovel_extends_timer_without_permanently_saving_steel() {
    let mut state = create_game_state(0, 1);
    let wall = state.level.wall_cells.clone();
    let before: Vec<_> = wall
        .iter()
        .map(|&(cx, cy)| tile_at(&state.level, cx, cy))
        .collect();
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    update_shovel(&mut state, SHOVEL_MS / 2.0);
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    assert_eq!(state.shovel_ms, SHOVEL_MS);
    update_shovel(&mut state, SHOVEL_MS);
    let after: Vec<_> = wall
        .iter()
        .map(|&(cx, cy)| tile_at(&state.level, cx, cy))
        .collect();
    assert_eq!(after, before);
}

#[test]
fn shovel_temporarily_fills_hole_destroyed_before_pickup() {
    let mut state = create_game_state(0, 1);
    let (cx, cy) = state.level.wall_cells[0];
    destroy_cell(&mut state.level, cx, cy, false);
    assert_eq!(tile_at(&state.level, cx, cy), tile::EMPTY);
    apply_powerup(&mut state, 0, PowerupKind::Shovel, 0.0, 0.0);
    assert_eq!(tile_at(&state.level, cx, cy), tile::STEEL);
    update_shovel(&mut state, SHOVEL_MS);
    assert_eq!(tile_at(&state.level, cx, cy), tile::EMPTY);
}

fn blocked_level() -> Level {
    let mut rows = vec![vec!['@'; GRID as usize]; GRID as usize];
    rows[24][12] = 'E';
    rows[24][13] = 'E';
    rows[25][12] = 'E';
    rows[25][13] = 'E';
    let map = rows
        .into_iter()
        .map(|row| row.into_iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    parse_level(&map, 1).unwrap()
}

#[test]
fn random_spot_returns_none_when_no_two_by_two_space_exists() {
    let mut rng = Mulberry32::new(1);
    assert_eq!(random_powerup_spot(&blocked_level(), &mut rng), None);
}

#[test]
fn drop_powerup_does_nothing_when_no_space_exists() {
    let mut state = create_game_state(0, 1);
    state.level = blocked_level();
    let mut rng = Mulberry32::new(7);
    assert!(drop_powerup(&mut state, &mut rng).is_none());
    assert!(state.powerups.is_empty());
}

#[test]
fn failed_drop_keeps_pending_request_and_retries_after_space_opens() {
    let mut state = create_game_state(0, 1);
    state.level = blocked_level();
    state.pending_powerup = true;
    tick(&mut state, 16.0);
    assert!(state.powerups.is_empty());
    assert!(state.pending_powerup);

    for cy in 0..GRID {
        for cx in 0..GRID {
            if tile_at(&state.level, cx, cy) != tile::EAGLE {
                set_tile(&mut state.level, cx, cy, tile::EMPTY);
            }
        }
    }
    tick(&mut state, 16.0);
    assert!(!state.pending_powerup);
    assert_eq!(state.powerups.len(), 1);
}

#[test]
fn applied_powerup_emits_500_point_popup_at_pickup_position() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::Helmet, 3.0 * CELL, 5.0 * CELL);
    let score = state
        .effects
        .iter()
        .find(|effect| effect.kind == EffectKind::Score)
        .expect("missing score popup");
    assert_eq!(score.value, POWERUP_POINTS);
    assert_eq!((score.x, score.y), (3.0 * CELL, 5.0 * CELL));
    assert!(score.ms_left > 0.0);
}

#[test]
fn collecting_powerup_in_tick_uses_powerup_position_for_popup() {
    let mut state = create_game_state(0, 1);
    state.spawner.cooldown_ms = f64::MAX;
    let (x, y) = (state.tanks[0].rect.x, state.tanks[0].rect.y);
    state.powerups.push(Powerup {
        kind: PowerupKind::Clock,
        rect: Rect {
            x,
            y,
            w: TANK_PX,
            h: TANK_PX,
        },
        taken: false,
    });
    tick(&mut state, 16.0);
    let score = state
        .effects
        .iter()
        .find(|effect| effect.kind == EffectKind::Score)
        .expect("missing score popup");
    assert_eq!((score.x, score.y), (x, y));
}

#[test]
fn tank_powerup_adds_one_life() {
    let mut state = create_game_state(0, 1);
    apply_powerup(&mut state, 0, PowerupKind::TankUp, 0.0, 0.0);
    assert_eq!(state.players[0].lives, PLAYER_LIVES + 1);
}

#[test]
fn random_spot_stays_in_field_and_avoids_water_and_eagle() {
    let mut rows = vec![vec![' '; GRID as usize]; GRID as usize];
    rows[24][12] = 'E';
    rows[24][13] = 'E';
    rows[25][12] = 'E';
    rows[25][13] = 'E';
    rows[10].fill('~');
    rows[11].fill('~');
    let map = rows
        .into_iter()
        .map(|row| row.into_iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    let level = parse_level(&map, 1).unwrap();
    let mut rng = Mulberry32::new(17);
    for _ in 0..200 {
        let (x, y) = random_powerup_spot(&level, &mut rng).unwrap();
        assert!(x >= 0.0 && x + TANK_PX <= GRID as f64 * CELL);
        assert!(y >= 0.0 && y + TANK_PX <= GRID as f64 * CELL);
        let cx = (x / CELL).floor() as i32;
        let cy = (y / CELL).floor() as i32;
        assert_ne!(tile_at(&level, cx, cy), tile::WATER);
        assert_ne!(tile_at(&level, cx, cy), tile::EAGLE);
    }
}

#[test]
fn powerup_struct_carries_kind_size_and_untaken_state() {
    let powerup = Powerup {
        kind: PowerupKind::Star,
        rect: Rect {
            x: 32.0,
            y: 48.0,
            w: TANK_PX,
            h: TANK_PX,
        },
        taken: false,
    };
    assert_eq!(powerup.kind, PowerupKind::Star);
    assert_eq!(
        powerup.rect,
        Rect {
            x: 32.0,
            y: 48.0,
            w: TANK_PX,
            h: TANK_PX,
        }
    );
    assert!(!powerup.taken);
}
