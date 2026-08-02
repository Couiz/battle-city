use crate::collision::{rects_overlap, tank_blocked};
use crate::constants::{
    ARMOR_HITS, CELL, ICE_SLIDE_MS, MAX_TIER, SPEED_BASIC, SPEED_FAST, SPEED_PLAYER, TANK_PX,
    TREAD_MS,
};
use crate::geom::{dir_vec, tile, Dir, Rect};
use crate::level::{tile_at, Level};
use crate::math::snap_axis;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Player,
    Enemy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Player,
    Basic,
    Fast,
    Power,
    Armor,
}

impl Kind {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "player" => Some(Self::Player),
            "basic" => Some(Self::Basic),
            "fast" => Some(Self::Fast),
            "power" => Some(Self::Power),
            "armor" => Some(Self::Armor),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Player => "player",
            Self::Basic => "basic",
            Self::Fast => "fast",
            Self::Power => "power",
            Self::Armor => "armor",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slide {
    pub dir: Dir,
    pub ms_left: f64,
}

#[derive(Clone, Debug)]
pub struct Tank {
    pub id: u32,
    pub side: Side,
    pub kind: Kind,
    pub rect: Rect,
    pub dir: Dir,
    pub move_dir: Option<Dir>,
    pub moving: bool,
    pub tread_phase: u8,
    pub tread_ms: f64,
    pub slide: Option<Slide>,
    pub dead: bool,
    pub tier: u8,
    pub shield_ms: f64,
    pub frozen_ms: f64,
    pub armor_hits: i32,
    pub flashing: bool,
    pub spawn_blink_ms: f64,
    pub ai_turn_ms: f64,
}

pub fn create_tank(id: u32, side: Side, kind: Kind, x: f64, y: f64, dir: Dir) -> Tank {
    Tank {
        id,
        side,
        kind,
        rect: Rect {
            x,
            y,
            w: TANK_PX,
            h: TANK_PX,
        },
        dir,
        move_dir: None,
        moving: false,
        tread_phase: 0,
        tread_ms: 0.0,
        slide: None,
        dead: false,
        tier: 0,
        shield_ms: 0.0,
        frozen_ms: 0.0,
        armor_hits: if kind == Kind::Armor { ARMOR_HITS } else { 1 },
        flashing: false,
        spawn_blink_ms: 0.0,
        ai_turn_ms: 0.0,
    }
}

pub fn upgrade_tank(tank: &mut Tank) {
    tank.tier = (tank.tier + 1).min(MAX_TIER);
}

pub fn give_shield(tank: &mut Tank, ms: f64) {
    tank.shield_ms = tank.shield_ms.max(ms);
}

pub fn is_shielded(tank: &Tank) -> bool {
    tank.shield_ms > 0.0
}

pub fn update_timers(tank: &mut Tank, dt_ms: f64) {
    if tank.shield_ms > 0.0 {
        tank.shield_ms = (tank.shield_ms - dt_ms).max(0.0);
    }
    if tank.frozen_ms > 0.0 {
        tank.frozen_ms = (tank.frozen_ms - dt_ms).max(0.0);
    }
    if tank.spawn_blink_ms > 0.0 {
        tank.spawn_blink_ms = (tank.spawn_blink_ms - dt_ms).max(0.0);
    }
}

pub fn tank_speed(tank: &Tank) -> f64 {
    match tank.kind {
        Kind::Player => SPEED_PLAYER,
        Kind::Fast => SPEED_FAST,
        Kind::Basic | Kind::Power | Kind::Armor => SPEED_BASIC,
    }
}

pub fn standing_on_ice(tank: &Tank, level: &Level) -> bool {
    let cx = ((tank.rect.x + TANK_PX / 2.0) / CELL).floor() as i32;
    let cy = ((tank.rect.y + TANK_PX / 2.0) / CELL).floor() as i32;
    tile_at(level, cx, cy) == tile::ICE
}

pub fn first_tank_overlap(rect: &Rect, tanks: &[Tank], exclude_id: Option<u32>) -> Option<usize> {
    tanks.iter().position(|tank| {
        Some(tank.id) != exclude_id && !tank.dead && rects_overlap(rect, &tank.rect)
    })
}

/// Ustala współrzędną styku ze ścianą siatki z sondy, która wykryła blokadę.
/// Dodanie `0.0` normalizuje ujemne zero zgodnie z JavaScriptem.
fn wall_contact(next_pos: f64, size: f64, forward: bool) -> f64 {
    if forward {
        ((next_pos + size) / CELL).floor() * CELL - size + 0.0
    } else {
        (next_pos / CELL).ceil() * CELL + 0.0
    }
}

fn tank_contact(other: &Tank, size: f64, horizontal: bool, forward: bool) -> f64 {
    if forward {
        if horizontal {
            other.rect.x - size
        } else {
            other.rect.y - size
        }
    } else if horizontal {
        other.rect.x + other.rect.w
    } else {
        other.rect.y + other.rect.h
    }
}

/// Przesuwa o dystans podzielony na sondy jednopikselowe i domyka kontakt.
fn advance(tanks: &mut [Tank], level: &Level, idx: usize, dir: Dir, distance: f64) -> bool {
    let (vx, vy) = dir_vec(dir);
    let horizontal = vx != 0.0;
    let size = if horizontal {
        tanks[idx].rect.w
    } else {
        tanks[idx].rect.h
    };
    let forward = if horizontal { vx > 0.0 } else { vy > 0.0 };
    let start = tanks[idx].rect;

    // Czołgi nachodzące przy rozpoczęciu kroku są celowo ignorowane: gracz
    // może odrodzić się na wrogu i musi móc z tego nałożenia wyjechać.
    let blockers: Vec<usize> = (0..tanks.len())
        .filter(|&other| {
            other != idx && !tanks[other].dead && !rects_overlap(&start, &tanks[other].rect)
        })
        .collect();

    let mut snapped = start;
    if horizontal {
        snapped.y = snap_axis(start.y);
    } else {
        snapped.x = snap_axis(start.x);
    }
    let snapped_overlaps = blockers
        .iter()
        .copied()
        .any(|other| rects_overlap(&snapped, &tanks[other].rect));
    if !tank_blocked(&snapped, level) && !snapped_overlaps {
        tanks[idx].rect = snapped;
    }

    let mut moved = 0.0;
    let mut remaining = distance;
    while remaining > 0.0 {
        let step = remaining.min(1.0);
        let mut next = tanks[idx].rect;
        next.x += vx * step;
        next.y += vy * step;
        let blocked_by_wall = tank_blocked(&next, level);
        let blocking = blockers
            .iter()
            .copied()
            .find(|&other| rects_overlap(&next, &tanks[other].rect));

        if blocked_by_wall || blocking.is_some() {
            let next_axis = if horizontal { next.x } else { next.y };
            let mut candidates = Vec::with_capacity(2);
            if blocked_by_wall {
                candidates.push(wall_contact(next_axis, size, forward));
            }
            if let Some(other) = blocking {
                candidates.push(tank_contact(&tanks[other], size, horizontal, forward));
            }
            let contact = if forward {
                candidates.into_iter().fold(f64::INFINITY, f64::min)
            } else {
                candidates.into_iter().fold(f64::NEG_INFINITY, f64::max)
            };
            let before = if horizontal {
                tanks[idx].rect.x
            } else {
                tanks[idx].rect.y
            };
            let clamped = if forward {
                before.max(contact)
            } else {
                before.min(contact)
            };
            if horizontal {
                tanks[idx].rect.x = clamped;
            } else {
                tanks[idx].rect.y = clamped;
            }
            moved += (clamped - before).abs();
            break;
        }

        tanks[idx].rect = next;
        moved += step;
        remaining -= step;
    }
    moved > 0.0
}

pub fn move_tank(tanks: &mut [Tank], level: &Level, idx: usize, dt_ms: f64) {
    tanks[idx].moving = false;
    if tanks[idx].dead || tanks[idx].frozen_ms > 0.0 || tanks[idx].spawn_blink_ms > 0.0 {
        return;
    }

    let speed = tank_speed(&tanks[idx]);
    let on_ice = standing_on_ice(&tanks[idx], level);
    if let Some(dir) = tanks[idx].move_dir {
        tanks[idx].dir = dir;
        tanks[idx].moving = advance(tanks, level, idx, dir, speed * dt_ms);
        tanks[idx].slide = on_ice.then_some(Slide {
            dir,
            ms_left: ICE_SLIDE_MS,
        });
    } else if let Some(slide) = tanks[idx].slide {
        let used = dt_ms.min(slide.ms_left);
        tanks[idx].moving = advance(tanks, level, idx, slide.dir, speed * used);
        if let Some(current_slide) = tanks[idx].slide.as_mut() {
            current_slide.ms_left -= dt_ms;
        }
        if tanks[idx]
            .slide
            .is_none_or(|current_slide| current_slide.ms_left <= 0.0)
            || !tanks[idx].moving
        {
            tanks[idx].slide = None;
        }
    }

    if tanks[idx].moving {
        tanks[idx].tread_ms += dt_ms;
        while tanks[idx].tread_ms >= TREAD_MS {
            tanks[idx].tread_ms -= TREAD_MS;
            tanks[idx].tread_phase = if tanks[idx].tread_phase == 0 { 1 } else { 0 };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collision::rects_overlap;
    use crate::constants::{
        ARMOR_HITS, CELL, ICE_SLIDE_MS, MAX_TIER, SHIELD_MS, SPEED_BASIC, SPEED_FAST, SPEED_PLAYER,
        TANK_PX,
    };
    use crate::geom::{tile, Dir};
    use crate::level::{parse_level, set_tile};

    fn map_text() -> String {
        let mut rows = vec![vec![' '; 26]; 26];
        for row in &mut rows[24..26] {
            row[12] = 'E';
            row[13] = 'E';
        }
        rows.into_iter()
            .map(|row| row.into_iter().collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn empty_level() -> crate::level::Level {
        parse_level(&map_text(), 1).unwrap()
    }

    #[test]
    fn tworzenie_i_nazwy_typow_odwzorowuja_kontrakt_encji() {
        let armor = create_tank(7, Side::Enemy, Kind::Armor, 24.0, 32.0, Dir::Down);
        assert_eq!(armor.id, 7);
        assert_eq!(armor.rect.w, TANK_PX);
        assert_eq!(armor.rect.h, TANK_PX);
        assert_eq!(armor.armor_hits, ARMOR_HITS);
        assert_eq!(armor.move_dir, None);
        assert_eq!(armor.ai_turn_ms, 0.0);
        for (name, kind) in [
            ("player", Kind::Player),
            ("basic", Kind::Basic),
            ("fast", Kind::Fast),
            ("power", Kind::Power),
            ("armor", Kind::Armor),
        ] {
            assert_eq!(Kind::from_str(name), Some(kind));
            assert_eq!(kind.as_str(), name);
        }
        assert_eq!(Kind::from_str("unknown"), None);
    }

    #[test]
    fn ulepszenie_tarcza_i_timery_maja_gorne_i_dolne_ograniczenia() {
        let mut tank = create_tank(1, Side::Player, Kind::Player, 0.0, 0.0, Dir::Up);
        for _ in 0..10 {
            upgrade_tank(&mut tank);
        }
        assert_eq!(tank.tier, MAX_TIER);
        give_shield(&mut tank, SHIELD_MS);
        give_shield(&mut tank, 1.0);
        tank.frozen_ms = 5.0;
        tank.spawn_blink_ms = 3.0;
        update_timers(&mut tank, SHIELD_MS - 1.0);
        assert!(is_shielded(&tank));
        assert_eq!(tank.frozen_ms, 0.0);
        assert_eq!(tank.spawn_blink_ms, 0.0);
        update_timers(&mut tank, 2.0);
        assert!(!is_shielded(&tank));
        assert_eq!(tank.shield_ms, 0.0);
    }

    #[test]
    fn predkosci_uzywaja_aktualnych_stalych_fizyki() {
        let player = create_tank(1, Side::Player, Kind::Player, 0.0, 0.0, Dir::Right);
        let basic = create_tank(2, Side::Enemy, Kind::Basic, 0.0, 0.0, Dir::Right);
        let fast = create_tank(3, Side::Enemy, Kind::Fast, 0.0, 0.0, Dir::Right);
        let power = create_tank(4, Side::Enemy, Kind::Power, 0.0, 0.0, Dir::Right);
        let armor = create_tank(5, Side::Enemy, Kind::Armor, 0.0, 0.0, Dir::Right);
        assert_eq!(tank_speed(&player), SPEED_PLAYER);
        assert_eq!(tank_speed(&basic), SPEED_BASIC);
        assert_eq!(tank_speed(&fast), SPEED_FAST);
        assert_eq!(tank_speed(&power), SPEED_BASIC);
        assert_eq!(tank_speed(&armor), SPEED_BASIC);
    }

    #[test]
    fn czolg_jedzie_w_zadanym_kierunku_z_predkoscia_swojego_typu() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            4.0 * CELL,
            4.0 * CELL,
            Dir::Right,
        )];
        tanks[0].move_dir = Some(Dir::Right);
        move_tank(&mut tanks, &level, 0, 100.0);
        assert_eq!(tanks[0].rect.x, 4.0 * CELL + SPEED_PLAYER * 100.0);
        assert_eq!(tanks[0].rect.y, 4.0 * CELL);
        assert!(tanks[0].moving);
        assert_eq!(tanks[0].dir, Dir::Right);
    }

    #[test]
    fn brak_kierunku_oznacza_brak_ruchu() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            32.0,
            32.0,
            Dir::Up,
        )];
        move_tank(&mut tanks, &level, 0, 100.0);
        assert_eq!((tanks[0].rect.x, tanks[0].rect.y), (32.0, 32.0));
        assert!(!tanks[0].moving);
    }

    #[test]
    fn ruch_poziomy_dociaga_os_pionowa_do_siatki() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            32.0,
            34.0,
            Dir::Right,
        )];
        tanks[0].move_dir = Some(Dir::Right);
        move_tank(&mut tanks, &level, 0, 100.0);
        assert_eq!(tanks[0].rect.y, 32.0);
    }

    #[test]
    fn sciany_zatrzymuja_dokladnie_we_wszystkich_kierunkach() {
        let cases = [
            (Dir::Right, 4, 4, 6, 4, 32.0, true),
            (Dir::Left, 6, 4, 2, 4, 24.0, true),
            (Dir::Up, 4, 6, 4, 2, 24.0, false),
            (Dir::Down, 4, 4, 4, 8, 48.0, false),
        ];
        for (dir, start_x, start_y, wall_x, wall_y, expected_axis, horizontal) in cases {
            let mut level = empty_level();
            if horizontal {
                set_tile(&mut level, wall_x, wall_y, tile::BRICK);
                set_tile(&mut level, wall_x, wall_y + 1, tile::BRICK);
            } else {
                set_tile(&mut level, wall_x, wall_y, tile::BRICK);
                set_tile(&mut level, wall_x + 1, wall_y, tile::BRICK);
            }
            let mut tanks = vec![create_tank(
                1,
                Side::Player,
                Kind::Player,
                start_x as f64 * CELL,
                start_y as f64 * CELL,
                dir,
            )];
            tanks[0].move_dir = Some(dir);
            for _ in 0..60 {
                move_tank(&mut tanks, &level, 0, 16.0);
            }
            assert_eq!(
                if horizontal {
                    tanks[0].rect.x
                } else {
                    tanks[0].rect.y
                },
                expected_axis,
                "{dir:?}"
            );
            assert!(!tanks[0].moving, "{dir:?}");
        }
    }

    #[test]
    fn granica_planszy_zatrzymuje_czolg() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            0.0,
            0.0,
            Dir::Left,
        )];
        tanks[0].move_dir = Some(Dir::Left);
        move_tank(&mut tanks, &level, 0, 100.0);
        assert_eq!(tanks[0].rect.x, 0.0);
        assert!(!tanks[0].rect.x.is_sign_negative());
    }

    #[test]
    fn woda_blokuje_a_las_i_lod_przepuszczaja() {
        for (terrain, blocked) in [
            (tile::WATER, true),
            (tile::FOREST, false),
            (tile::ICE, false),
        ] {
            let mut level = empty_level();
            set_tile(&mut level, 6, 4, terrain);
            set_tile(&mut level, 6, 5, terrain);
            let mut tanks = vec![create_tank(
                1,
                Side::Player,
                Kind::Player,
                4.0 * CELL,
                4.0 * CELL,
                Dir::Right,
            )];
            tanks[0].move_dir = Some(Dir::Right);
            for _ in 0..20 {
                move_tank(&mut tanks, &level, 0, 16.0);
            }
            assert_eq!(tanks[0].rect.x + TANK_PX <= 6.0 * CELL, blocked);
        }
    }

    #[test]
    fn pierwszy_nachodzacy_czolg_pomija_martwy_i_wykluczony_id() {
        let me = create_tank(1, Side::Player, Kind::Player, 32.0, 32.0, Dir::Up);
        let mut dead = create_tank(2, Side::Enemy, Kind::Basic, 32.0, 32.0, Dir::Up);
        dead.dead = true;
        let other = create_tank(3, Side::Enemy, Kind::Basic, 32.0, 32.0, Dir::Up);
        let far = create_tank(4, Side::Enemy, Kind::Basic, 80.0, 32.0, Dir::Up);
        let tanks = vec![me.clone(), dead, other, far.clone()];
        assert_eq!(first_tank_overlap(&me.rect, &tanks, Some(me.id)), Some(2));
        assert_eq!(first_tank_overlap(&far.rect, &tanks, Some(far.id)), None);
    }

    #[test]
    fn czolgi_stykaja_sie_bez_przenikania() {
        let level = empty_level();
        let mover = create_tank(1, Side::Player, Kind::Player, 32.0, 32.0, Dir::Right);
        let wall = create_tank(2, Side::Enemy, Kind::Basic, 64.0, 32.0, Dir::Left);
        let mut tanks = vec![mover, wall];
        tanks[0].move_dir = Some(Dir::Right);
        for _ in 0..60 {
            move_tank(&mut tanks, &level, 0, 16.0);
        }
        assert_eq!(tanks[0].rect.x + TANK_PX, tanks[1].rect.x);
        assert!(!tanks[0].moving);
    }

    #[test]
    fn czolgi_nachodzace_na_starcie_moga_sie_rozjechac_ale_trzeci_blokuje() {
        let level = empty_level();
        let a = create_tank(1, Side::Player, Kind::Player, 32.0, 32.0, Dir::Right);
        let b = create_tank(2, Side::Enemy, Kind::Basic, 32.0, 32.0, Dir::Left);
        let far_wall = create_tank(3, Side::Enemy, Kind::Basic, 80.0, 32.0, Dir::Left);
        let mut tanks = vec![a, b, far_wall];
        assert!(rects_overlap(&tanks[0].rect, &tanks[1].rect));
        tanks[0].move_dir = Some(Dir::Right);
        tanks[1].move_dir = Some(Dir::Left);
        for _ in 0..20 {
            move_tank(&mut tanks, &level, 0, 16.0);
            move_tank(&mut tanks, &level, 1, 16.0);
        }
        assert!(tanks[0].rect.x > 32.0);
        assert!(tanks[1].rect.x < 32.0);
        assert!(!rects_overlap(&tanks[0].rect, &tanks[1].rect));
        for _ in 0..80 {
            move_tank(&mut tanks, &level, 0, 16.0);
        }
        assert_eq!(tanks[0].rect.x + TANK_PX, tanks[2].rect.x);
    }

    #[test]
    fn martwy_czolg_nie_blokuje_ruchu() {
        let level = empty_level();
        let mover = create_tank(1, Side::Player, Kind::Player, 32.0, 32.0, Dir::Right);
        let mut ghost = create_tank(2, Side::Enemy, Kind::Basic, 64.0, 32.0, Dir::Left);
        ghost.dead = true;
        let mut tanks = vec![mover, ghost];
        tanks[0].move_dir = Some(Dir::Right);
        for _ in 0..100 {
            move_tank(&mut tanks, &level, 0, 16.0);
        }
        assert!(tanks[0].rect.x > 64.0);
    }

    #[test]
    fn lod_uruchamia_i_wygasza_poslizg() {
        let mut level = empty_level();
        for cx in 4..12 {
            set_tile(&mut level, cx, 4, tile::ICE);
            set_tile(&mut level, cx, 5, tile::ICE);
        }
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            32.0,
            32.0,
            Dir::Right,
        )];
        assert!(standing_on_ice(&tanks[0], &level));
        tanks[0].move_dir = Some(Dir::Right);
        move_tank(&mut tanks, &level, 0, 16.0);
        let after_input = tanks[0].rect.x;
        tanks[0].move_dir = None;
        move_tank(&mut tanks, &level, 0, 16.0);
        assert!(tanks[0].rect.x > after_input);
        assert_eq!(tanks[0].slide.unwrap().dir, Dir::Right);
        move_tank(&mut tanks, &level, 0, ICE_SLIDE_MS);
        let settled = tanks[0].rect.x;
        move_tank(&mut tanks, &level, 0, 16.0);
        assert_eq!(tanks[0].rect.x, settled);
        assert_eq!(tanks[0].slide, None);
    }

    #[test]
    fn poza_lodem_frozen_i_spawn_blink_zatrzymuja_ruch() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            32.0,
            32.0,
            Dir::Right,
        )];
        tanks[0].move_dir = Some(Dir::Right);
        move_tank(&mut tanks, &level, 0, 16.0);
        let stopped = tanks[0].rect.x;
        tanks[0].move_dir = None;
        move_tank(&mut tanks, &level, 0, 16.0);
        assert_eq!(tanks[0].rect.x, stopped);
        tanks[0].move_dir = Some(Dir::Right);
        tanks[0].frozen_ms = 1.0;
        move_tank(&mut tanks, &level, 0, 16.0);
        assert_eq!(tanks[0].rect.x, stopped);
        tanks[0].frozen_ms = 0.0;
        tanks[0].spawn_blink_ms = 1.0;
        move_tank(&mut tanks, &level, 0, 16.0);
        assert_eq!(tanks[0].rect.x, stopped);
    }

    #[test]
    fn faza_gasienic_zmienia_sie_tylko_podczas_ruchu() {
        let level = empty_level();
        let mut tanks = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            32.0,
            32.0,
            Dir::Right,
        )];
        tanks[0].move_dir = Some(Dir::Right);
        move_tank(&mut tanks, &level, 0, 100.0);
        let phase = tanks[0].tread_phase;
        tanks[0].move_dir = None;
        move_tank(&mut tanks, &level, 0, 100.0);
        assert_eq!(tanks[0].tread_phase, phase);
    }
}
