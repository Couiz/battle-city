use tank_core::bullet::{spawn_bullet_for, update_bullet, Bullet, BulletEvent};
use tank_core::constants::{BULLET_PX, CELL, TANK_PX};
use tank_core::geom::{tile, Dir};
use tank_core::level::{parse_level, tile_at, Level};
use tank_core::tank::{create_tank, Kind, Side, Tank};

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

/// Przesuwa pocisk do pierwszego zdarzenia albo wyczerpania limitu kroków.
fn run_until_event(
    bullets: &mut [Bullet],
    bi: usize,
    level: &mut Level,
    tanks: &[Tank],
    steps: usize,
) -> Vec<BulletEvent> {
    for _ in 0..steps {
        let events = update_bullet(bullets, bi, level, tanks, 16.0);
        if !events.is_empty() {
            return events;
        }
    }
    Vec::new()
}

#[test]
fn pocisk_wylatuje_ze_srodka_lufy_czolgu_w_jego_kierunku() {
    let tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Up,
    );
    let bullet = spawn_bullet_for(&tank);

    assert_eq!(bullet.dir, Dir::Up);
    assert_eq!(bullet.side, Side::Player);
    assert_eq!(bullet.owner_id, tank.id);
    assert_eq!(bullet.rect.x, tank.rect.x + TANK_PX / 2.0 - BULLET_PX / 2.0);
    assert_eq!(bullet.rect.y, tank.rect.y - BULLET_PX);
}

#[test]
fn pocisk_niszczy_cegle_i_zglasza_zniszczone_komorki() {
    let mut level = parse_level(&map_text(&[((8, 4), '#'), ((9, 4), '#')]), 1).unwrap();
    let tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let mut bullets = vec![spawn_bullet_for(&tank)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
    let BulletEvent::Brick { cells } = &events[0] else {
        panic!("pierwszym zdarzeniem powinno być zniszczenie cegły: {events:?}");
    };
    assert!(!cells.is_empty());
    for &(cx, cy) in cells {
        assert_eq!(tile_at(&level, cx, cy), tile::EMPTY);
    }
    assert!(bullets[0].dead);
}

#[test]
fn pocisk_wycentrowany_na_granicy_komorek_niszczy_dwie_komorki() {
    let mut level = parse_level(&map_text(&[((8, 4), '#'), ((8, 5), '#')]), 1).unwrap();
    let tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let mut bullets = vec![spawn_bullet_for(&tank)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
    let BulletEvent::Brick { cells } = &events[0] else {
        panic!("pierwszym zdarzeniem powinno być zniszczenie cegły: {events:?}");
    };
    assert_eq!(cells.len(), 2);
}

#[test]
fn stal_zatrzymuje_pocisk_ale_poziom_trzeci_ja_niszczy() {
    for (power, destroyed) in [(0, false), (2, false), (3, true)] {
        let mut level = parse_level(&map_text(&[((8, 4), '@'), ((8, 5), '@')]), 1).unwrap();
        let mut tank = create_tank(
            1,
            Side::Player,
            Kind::Player,
            4.0 * CELL,
            4.0 * CELL,
            Dir::Right,
        );
        tank.tier = power;
        let mut bullets = vec![spawn_bullet_for(&tank)];

        let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
        assert!(matches!(events[0], BulletEvent::Steel), "poziom {power}");
        assert_eq!(
            tile_at(&level, 8, 4) == tile::EMPTY,
            destroyed,
            "poziom {power}"
        );
        assert!(bullets[0].dead);
    }
}

#[test]
fn jednoczesne_trafienie_cegly_i_stali_zglasza_oba_zdarzenia() {
    let mut level = parse_level(&map_text(&[((8, 4), '#'), ((8, 5), '@')]), 1).unwrap();
    let tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let mut bullets = vec![spawn_bullet_for(&tank)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
    assert!(matches!(events[0], BulletEvent::Brick { .. }));
    let BulletEvent::Brick { cells } = &events[0] else {
        unreachable!();
    };
    assert_eq!(cells, &vec![(8, 4)]);
    assert!(matches!(events[1], BulletEvent::Steel));
    assert_eq!(tile_at(&level, 8, 4), tile::EMPTY);
    assert_eq!(tile_at(&level, 8, 5), tile::STEEL);
    assert!(bullets[0].dead);
}

#[test]
fn jednoczesne_trafienie_cegly_i_stali_przy_maksymalnej_mocy_niszczy_obie() {
    let mut level = parse_level(&map_text(&[((8, 4), '#'), ((8, 5), '@')]), 1).unwrap();
    let mut tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    tank.tier = 3;
    let mut bullets = vec![spawn_bullet_for(&tank)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
    let BulletEvent::Brick { cells } = &events[0] else {
        panic!("pierwszym zdarzeniem powinno być zniszczenie cegły: {events:?}");
    };
    assert_eq!(cells, &vec![(8, 4)]);
    assert!(matches!(events[1], BulletEvent::Steel));
    assert_eq!(tile_at(&level, 8, 4), tile::EMPTY);
    assert_eq!(tile_at(&level, 8, 5), tile::EMPTY);
    assert!(bullets[0].dead);
}

#[test]
fn woda_las_i_lod_nie_zatrzymuja_pocisku() {
    for character in ['~', '%', '-'] {
        let mut level =
            parse_level(&map_text(&[((8, 4), character), ((8, 5), character)]), 1).unwrap();
        let tank = create_tank(
            1,
            Side::Player,
            Kind::Player,
            4.0 * CELL,
            4.0 * CELL,
            Dir::Right,
        );
        let mut bullets = vec![spawn_bullet_for(&tank)];

        let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
        assert!(
            matches!(events[0], BulletEvent::Bounds),
            "kafel '{character}'"
        );
    }
}

#[test]
fn pocisk_poza_plansza_zglasza_bounds_i_ginie() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let tank = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Up,
    );
    let mut bullets = vec![spawn_bullet_for(&tank)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[tank], 400);
    assert!(matches!(events[0], BulletEvent::Bounds));
    assert!(bullets[0].dead);
}

#[test]
fn pocisk_trafia_w_czolg_przeciwnej_strony() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let player = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let enemy = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        12.0 * CELL,
        4.0 * CELL,
        Dir::Left,
    );
    let mut bullets = vec![spawn_bullet_for(&player)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[player, enemy], 400);
    assert!(matches!(events[0], BulletEvent::Tank { tank_id: 2 }));
    assert!(bullets[0].dead);
}

#[test]
fn pocisk_wroga_przelatuje_przez_wroga_i_wlasciciela() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let enemy1 = create_tank(
        1,
        Side::Enemy,
        Kind::Basic,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let enemy2 = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        12.0 * CELL,
        4.0 * CELL,
        Dir::Left,
    );
    let mut bullets = vec![spawn_bullet_for(&enemy1)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[enemy1, enemy2], 400);
    assert!(matches!(events[0], BulletEvent::Bounds));
}

#[test]
fn pocisk_gracza_zatrzymuje_sie_na_partnerze_zdarzeniem_friendly() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let player_a = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        4.0 * CELL,
        Dir::Right,
    );
    let player_b = create_tank(
        2,
        Side::Player,
        Kind::Player,
        12.0 * CELL,
        4.0 * CELL,
        Dir::Left,
    );
    let mut bullets = vec![spawn_bullet_for(&player_a)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[player_a, player_b], 400);
    assert!(
        matches!(events[0], BulletEvent::FriendlyTank { tank_id: 2 }),
        "bratobójcze trafienie ma własne zdarzenie: {events:?}"
    );
    assert!(bullets[0].dead);
}

#[test]
fn pociski_niszcza_sie_wzajemnie() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let player = create_tank(
        1,
        Side::Player,
        Kind::Player,
        4.0 * CELL,
        10.0 * CELL,
        Dir::Right,
    );
    let enemy = create_tank(
        2,
        Side::Enemy,
        Kind::Basic,
        16.0 * CELL,
        10.0 * CELL,
        Dir::Left,
    );
    let mut bullets = vec![spawn_bullet_for(&player), spawn_bullet_for(&enemy)];

    let mut hit = false;
    for _ in 0..200 {
        for bi in 0..bullets.len() {
            if bullets[bi].dead {
                continue;
            }
            let events = update_bullet(
                &mut bullets,
                bi,
                &mut level,
                &[player.clone(), enemy.clone()],
                16.0,
            );
            hit |= events
                .iter()
                .any(|event| matches!(event, BulletEvent::BulletClash));
        }
        if hit {
            break;
        }
    }
    assert!(hit, "doszło do zderzenia pocisków");
    assert!(bullets[0].dead);
    assert!(bullets[1].dead);
}

#[test]
fn trafienie_w_baze_zglasza_zdarzenie_eagle() {
    let mut level = parse_level(&map_text(&[]), 1).unwrap();
    let enemy = create_tank(
        1,
        Side::Enemy,
        Kind::Basic,
        12.0 * CELL,
        20.0 * CELL,
        Dir::Down,
    );
    let mut bullets = vec![spawn_bullet_for(&enemy)];

    let events = run_until_event(&mut bullets, 0, &mut level, &[enemy], 400);
    assert!(matches!(events[0], BulletEvent::Eagle));
}

#[test]
fn pocisk_poziomu_pierwszego_i_wyzszego_leci_szybciej() {
    let slow_tank = create_tank(1, Side::Player, Kind::Player, 0.0, 0.0, Dir::Up);
    let mut fast_tank = slow_tank.clone();
    fast_tank.tier = 1;

    let slow = spawn_bullet_for(&slow_tank);
    let fast = spawn_bullet_for(&fast_tank);
    assert!(fast.speed > slow.speed);
}
