use std::panic::{catch_unwind, AssertUnwindSafe};

use tank_core::constants::{
    spawn_interval_ms, AI_SHOOT_CHANCE, CELL, ENEMIES_PER_STAGE, ENEMY_SPAWNS, FLASHING_INDEXES,
    MAX_ENEMIES_ON_FIELD, SPAWN_BLINK_MS, TANK_PX,
};
use tank_core::enemy_ai::{
    build_queue, choose_direction, create_spawner, remaining_enemies, try_spawn, update_enemy_ai,
};
use tank_core::geom::{Dir, Rect};
use tank_core::level::{parse_level, Level};
use tank_core::rng::Mulberry32;
use tank_core::tank::{create_tank, move_tank, update_timers, Kind, Side, Tank};

const MIX: &[(&str, u32)] = &[("basic", 10), ("fast", 4), ("power", 4), ("armor", 2)];

fn map_text(overrides: &[((usize, usize), char)]) -> String {
    let mut rows = vec![vec![' '; 26]; 26];
    for row in &mut rows[24..26] {
        row[12] = 'E';
        row[13] = 'E';
    }
    for &((cx, cy), value) in overrides {
        rows[cy][cx] = value;
    }
    rows.into_iter()
        .map(|row| row.into_iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

fn level(overrides: &[((usize, usize), char)]) -> Level {
    parse_level(&map_text(overrides), 1).unwrap()
}

fn enemy(id: u32, x: f64, y: f64, dir: Dir) -> Tank {
    create_tank(id, Side::Enemy, Kind::Basic, x, y, dir)
}

fn panic_message(payload: Box<dyn std::any::Any + Send>) -> String {
    payload
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| {
            payload
                .downcast_ref::<&str>()
                .map(|message| (*message).to_owned())
        })
        .unwrap_or_default()
}

fn seed_with_first(mut predicate: impl FnMut(f64) -> bool) -> u32 {
    (0..=u32::MAX)
        .find(|&seed| predicate(Mulberry32::new(seed).next()))
        .expect("istnieje seed spełniający warunek")
}

#[test]
fn kolejka_ma_dokladnie_20_wrogow_w_proporcjach_z_mieszanki() {
    let mut rng = Mulberry32::new(7);
    let queue = build_queue(MIX, &mut rng);

    assert_eq!(queue.len(), ENEMIES_PER_STAGE);
    for (kind, expected) in [
        (Kind::Basic, 10),
        (Kind::Fast, 4),
        (Kind::Power, 4),
        (Kind::Armor, 2),
    ] {
        assert_eq!(queue.iter().filter(|&&item| item == kind).count(), expected);
    }
}

#[test]
fn tasowanie_kolejki_zachowuje_fisher_yates_i_19_losowan() {
    let mut actual = Mulberry32::new(123456789);
    let queue = build_queue(MIX, &mut actual);
    assert_eq!(
        queue,
        vec![
            Kind::Power,
            Kind::Basic,
            Kind::Basic,
            Kind::Armor,
            Kind::Basic,
            Kind::Basic,
            Kind::Fast,
            Kind::Power,
            Kind::Basic,
            Kind::Fast,
            Kind::Basic,
            Kind::Basic,
            Kind::Power,
            Kind::Fast,
            Kind::Fast,
            Kind::Basic,
            Kind::Basic,
            Kind::Power,
            Kind::Armor,
            Kind::Basic,
        ]
    );

    let mut expected = Mulberry32::new(123456789);
    for _ in 0..ENEMIES_PER_STAGE - 1 {
        expected.next();
    }
    assert_eq!(actual.next().to_bits(), expected.next().to_bits());
}

#[test]
fn spawner_wypuszcza_maksymalnie_czterech_wrogow_naraz() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;

    for _ in 0..400 {
        if let Some(tank) = try_spawn(&mut spawner, &level, &tanks, &mut rng, 100.0, &mut next_id) {
            tanks.push(tank);
        }
        for tank in &mut tanks {
            tank.rect.y = (tank.rect.y + 1.0).min(10.0 * CELL);
        }
    }

    assert_eq!(
        tanks.iter().filter(|tank| !tank.dead).count(),
        MAX_ENEMIES_ON_FIELD
    );
}

#[test]
fn czterech_wrogow_prowadzonych_przez_ai_miesci_sie_na_planszy_naraz() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(20260730);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let target = Rect {
        x: 12.0 * CELL,
        y: 24.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };
    let mut tanks = Vec::new();
    let mut next_id = 1;
    let mut max_alive = 0;
    let mut distance = 0.0;

    for _ in 0..1200 {
        if let Some(tank) = try_spawn(&mut spawner, &level, &tanks, &mut rng, 16.0, &mut next_id) {
            tanks.push(tank);
        }
        for tank in &mut tanks {
            update_enemy_ai(tank, &level, &target, &mut rng, 16.0);
        }
        for index in 0..tanks.len() {
            let before = tanks[index].rect;
            move_tank(&mut tanks, &level, index, 16.0);
            distance +=
                (tanks[index].rect.x - before.x).abs() + (tanks[index].rect.y - before.y).abs();
        }
        for tank in &mut tanks {
            update_timers(tank, 16.0);
        }
        max_alive = max_alive.max(tanks.iter().filter(|tank| !tank.dead).count());
    }

    assert!(distance > 0.0, "AI faktycznie prowadzi czołgi");
    assert_eq!(max_alive, MAX_ENEMIES_ON_FIELD);
}

#[test]
fn mieszanka_nie_sumujaca_sie_do_20_jest_bledem_danych_planszy() {
    let invalid = &[("basic", 10), ("fast", 3)];
    let mut rng = Mulberry32::new(7);
    let build_error = catch_unwind(AssertUnwindSafe(|| build_queue(invalid, &mut rng)))
        .expect_err("build_queue powinno spanikować");
    assert!(panic_message(build_error).contains("sumuje się do 13, oczekiwano 20"));

    let mut rng = Mulberry32::new(7);
    let create_error = catch_unwind(AssertUnwindSafe(|| create_spawner(invalid, 1, &mut rng)))
        .expect_err("create_spawner powinno spanikować");
    assert!(panic_message(create_error).contains("sumuje się do 13, oczekiwano 20"));
}

#[test]
fn po_zniszczeniu_wroga_spawner_wypuszcza_nastepnego() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;
    for _ in 0..400 {
        if let Some(tank) = try_spawn(&mut spawner, &level, &tanks, &mut rng, 100.0, &mut next_id) {
            tanks.push(tank);
        }
    }
    tanks[0].dead = true;

    let mut extra = None;
    for _ in 0..400 {
        extra = try_spawn(&mut spawner, &level, &tanks, &mut rng, 100.0, &mut next_id);
        if extra.is_some() {
            break;
        }
    }
    assert!(extra.is_some());
}

#[test]
fn spawner_konczy_prace_po_20_wrogach() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;
    for _ in 0..5000 {
        if let Some(mut tank) =
            try_spawn(&mut spawner, &level, &tanks, &mut rng, 100.0, &mut next_id)
        {
            tank.dead = true;
            tanks.push(tank);
        }
    }

    assert_eq!(spawner.spawned_count, ENEMIES_PER_STAGE);
    assert_eq!(remaining_enemies(&spawner, &tanks), 0);
}

#[test]
fn remaining_enemies_liczy_niewypuszczonych_i_zywych() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;
    assert_eq!(remaining_enemies(&spawner, &tanks), ENEMIES_PER_STAGE);

    tanks.push(
        try_spawn(
            &mut spawner,
            &level,
            &tanks,
            &mut rng,
            10_000.0,
            &mut next_id,
        )
        .unwrap(),
    );
    assert_eq!(remaining_enemies(&spawner, &tanks), ENEMIES_PER_STAGE);
    tanks[0].dead = true;
    assert_eq!(remaining_enemies(&spawner, &tanks), ENEMIES_PER_STAGE - 1);
}

#[test]
fn czwarty_jedenasty_i_osiemnasty_wrog_jest_blyskajacy() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;
    let mut flashing = Vec::new();
    for _ in 0..5000 {
        if let Some(mut tank) =
            try_spawn(&mut spawner, &level, &tanks, &mut rng, 100.0, &mut next_id)
        {
            if tank.flashing {
                flashing.push(spawner.spawned_count);
            }
            tank.dead = true;
            tanks.push(tank);
        }
    }
    assert_eq!(flashing, FLASHING_INDEXES);
}

#[test]
fn spawner_uzywa_interwalu_z_formuly_etapu_nie_stalej() {
    let mut rng = Mulberry32::new(7);
    let spawner = create_spawner(MIX, 35, &mut rng);
    assert_eq!(spawner.interval_ms, spawn_interval_ms(35));
}

#[test]
fn wrog_pojawia_sie_w_punkcie_startowym_z_migotaniem() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut next_id = 1;
    let tank = try_spawn(&mut spawner, &level, &[], &mut rng, 10_000.0, &mut next_id).unwrap();

    assert!(ENEMY_SPAWNS.contains(&(tank.rect.x, tank.rect.y)));
    assert_eq!(tank.spawn_blink_ms, SPAWN_BLINK_MS);
    assert_eq!(tank.side, Side::Enemy);
}

#[test]
fn zablokowany_punkt_startowy_odracza_pojawienie_sie() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut blocker = enemy(1, ENEMY_SPAWNS[1].0, ENEMY_SPAWNS[1].1, Dir::Down);
    let mut next_id = 2;
    assert!(try_spawn(
        &mut spawner,
        &level,
        &[blocker.clone()],
        &mut rng,
        10_000.0,
        &mut next_id,
    )
    .is_none());
    assert_eq!(spawner.spawned_count, 0);

    blocker.dead = true;
    assert!(try_spawn(
        &mut spawner,
        &level,
        &[blocker],
        &mut rng,
        10_000.0,
        &mut next_id,
    )
    .is_some());
}

#[test]
fn punkty_spawnu_ida_cyklicznie_srodek_prawy_lewy() {
    let level = level(&[]);
    let mut rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut rng);
    let mut tanks = Vec::new();
    let mut next_id = 1;

    for expected in [
        ENEMY_SPAWNS[1],
        ENEMY_SPAWNS[2],
        ENEMY_SPAWNS[0],
        ENEMY_SPAWNS[1],
    ] {
        let mut tank = try_spawn(
            &mut spawner,
            &level,
            &tanks,
            &mut rng,
            spawn_interval_ms(1),
            &mut next_id,
        )
        .unwrap();
        assert_eq!((tank.rect.x, tank.rect.y), expected);
        tank.dead = true;
        tanks.push(tank);
    }
}

#[test]
fn zablokowany_punkt_spawnu_nie_przesuwa_cyklu_ani_rng() {
    let level = level(&[]);
    let mut actual = Mulberry32::new(7);
    let mut expected_rng = Mulberry32::new(7);
    let mut spawner = create_spawner(MIX, 1, &mut actual);
    let _expected_spawner = create_spawner(MIX, 1, &mut expected_rng);
    let mut blocker = enemy(1, ENEMY_SPAWNS[1].0, ENEMY_SPAWNS[1].1, Dir::Down);
    let mut next_id = 2;

    assert!(try_spawn(
        &mut spawner,
        &level,
        &[blocker.clone()],
        &mut actual,
        spawn_interval_ms(1),
        &mut next_id,
    )
    .is_none());
    assert_eq!(spawner.spawn_point_index, 0);
    assert_eq!(actual.next().to_bits(), expected_rng.next().to_bits());

    blocker.dead = true;
    let tank = try_spawn(
        &mut spawner,
        &level,
        &[blocker],
        &mut actual,
        spawn_interval_ms(1),
        &mut next_id,
    )
    .unwrap();
    assert_eq!((tank.rect.x, tank.rect.y), ENEMY_SPAWNS[1]);
}

#[test]
fn choose_direction_nie_wybiera_kierunku_prowadzacego_w_sciane() {
    let level = level(&[
        ((3, 4), '@'),
        ((3, 5), '@'),
        ((6, 4), '@'),
        ((6, 5), '@'),
        ((4, 3), '@'),
        ((5, 3), '@'),
    ]);
    let tank = enemy(1, 4.0 * CELL, 4.0 * CELL, Dir::Up);
    let target = Rect {
        x: 12.0 * CELL,
        y: 24.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };
    for seed in [0, 1, 7, 42, u32::MAX] {
        assert_eq!(
            choose_direction(&tank, &level, &target, &mut Mulberry32::new(seed)),
            Dir::Down
        );
    }
}

#[test]
fn choose_direction_zachowuje_short_circuit_i_kolejnosc_rng() {
    let open = level(&[]);
    let trapped = level(&[
        ((3, 4), '@'),
        ((3, 5), '@'),
        ((6, 4), '@'),
        ((6, 5), '@'),
        ((4, 3), '@'),
        ((5, 3), '@'),
        ((4, 6), '@'),
        ((5, 6), '@'),
    ]);
    let tank = enemy(1, 4.0 * CELL, 4.0 * CELL, Dir::Up);
    let target = Rect {
        x: 12.0 * CELL,
        y: 24.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };

    let bias_seed = seed_with_first(|value| value < 0.6);
    let mut actual = Mulberry32::new(bias_seed);
    choose_direction(&tank, &open, &target, &mut actual);
    let mut expected = Mulberry32::new(bias_seed);
    expected.next();
    expected.next();
    assert_eq!(actual.next().to_bits(), expected.next().to_bits());

    let mut actual = Mulberry32::new(7);
    assert_eq!(
        choose_direction(&tank, &trapped, &target, &mut actual),
        Dir::Up
    );
    let mut expected = Mulberry32::new(7);
    assert_eq!(actual.next().to_bits(), expected.next().to_bits());

    let same_position = tank.rect;
    let mut actual = Mulberry32::new(7);
    choose_direction(&tank, &open, &same_position, &mut actual);
    let mut expected = Mulberry32::new(7);
    expected.next();
    assert_eq!(actual.next().to_bits(), expected.next().to_bits());
}

#[test]
fn ai_zmienia_kierunek_po_napotkaniu_przeszkody() {
    let level = level(&[((4, 3), '@'), ((5, 3), '@')]);
    let mut tank = enemy(1, 4.0 * CELL, 4.0 * CELL, Dir::Up);
    tank.move_dir = Some(Dir::Up);
    tank.moving = false;
    let target = Rect {
        x: 12.0 * CELL,
        y: 24.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };

    update_enemy_ai(&mut tank, &level, &target, &mut Mulberry32::new(7), 16.0);
    assert_ne!(tank.move_dir, Some(Dir::Up));
}

#[test]
fn ai_zachowuje_js_owa_kolejnosc_kierunku_timera_i_strzalu() {
    let level = level(&[]);
    let mut tank = enemy(1, 4.0 * CELL, 4.0 * CELL, Dir::Up);
    let target = Rect {
        x: 12.0 * CELL,
        y: 24.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };
    let mut rng = Mulberry32::new(123456789);

    assert!(!update_enemy_ai(&mut tank, &level, &target, &mut rng, 16.0,));
    assert_eq!(tank.move_dir, Some(Dir::Right));
    assert_eq!(tank.ai_turn_ms.to_bits(), 0x40a02d4fe2fa4000);
    assert_eq!(rng.next().to_bits(), 0x3fd36587a1400000);
}

#[test]
fn linia_ognia_nie_zmienia_losowania_strzalu_ani_rng() {
    let level = level(&[]);
    let mut ahead = enemy(1, 12.0 * CELL, 4.0 * CELL, Dir::Down);
    ahead.moving = true;
    ahead.move_dir = Some(Dir::Down);
    ahead.ai_turn_ms = 1000.0;
    let mut behind = ahead.clone();
    let ahead_target = Rect {
        x: 12.0 * CELL,
        y: 20.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };
    let behind_target = Rect {
        x: 12.0 * CELL,
        y: 0.0,
        w: TANK_PX,
        h: TANK_PX,
    };
    let seed = seed_with_first(|value| value >= AI_SHOOT_CHANCE);
    let mut ahead_rng = Mulberry32::new(seed);
    let mut behind_rng = Mulberry32::new(seed);

    let ahead_shoot = update_enemy_ai(&mut ahead, &level, &ahead_target, &mut ahead_rng, 16.0);
    let behind_shoot = update_enemy_ai(&mut behind, &level, &behind_target, &mut behind_rng, 16.0);

    assert!(!ahead_shoot);
    assert_eq!(ahead_shoot, behind_shoot);
    assert_eq!(ahead_rng.next().to_bits(), behind_rng.next().to_bits());
}

#[test]
fn ai_strzela_z_losowania_takze_bez_celu_przed_lufa() {
    let level = level(&[]);
    let mut tank = enemy(1, 12.0 * CELL, 4.0 * CELL, Dir::Down);
    tank.moving = true;
    tank.move_dir = Some(Dir::Down);
    tank.ai_turn_ms = 1000.0;
    let target = Rect {
        x: 12.0 * CELL,
        y: 0.0,
        w: TANK_PX,
        h: TANK_PX,
    };
    let seed = seed_with_first(|value| value < AI_SHOOT_CHANCE);

    assert!(update_enemy_ai(
        &mut tank,
        &level,
        &target,
        &mut Mulberry32::new(seed),
        16.0,
    ));
}

#[test]
fn ai_nie_dziala_dla_zamrozonego_wroga_i_nie_zuzywa_rng() {
    let level = level(&[]);
    let mut tank = enemy(1, 12.0 * CELL, 4.0 * CELL, Dir::Down);
    tank.frozen_ms = 1000.0;
    let target = Rect {
        x: 12.0 * CELL,
        y: 20.0 * CELL,
        w: TANK_PX,
        h: TANK_PX,
    };
    let mut actual = Mulberry32::new(7);

    assert!(!update_enemy_ai(
        &mut tank,
        &level,
        &target,
        &mut actual,
        16.0,
    ));
    assert_eq!(tank.move_dir, None);
    assert_eq!(actual.next().to_bits(), Mulberry32::new(7).next().to_bits());
}
