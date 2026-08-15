use crate::collision::{grid_hits, inside_field, rects_overlap, GridHit};
use crate::constants::{BULLET_PX, BULLET_SPEED, BULLET_SPEED_FAST, TANK_PX};
use crate::geom::{dir_vec, tile, Dir, Rect};
use crate::level::{blocks_bullet, destroy_cell, Level};
use crate::tank::{Kind, Side, Tank};

#[derive(Clone, Debug)]
pub struct Bullet {
    pub owner_id: u32,
    pub side: Side,
    pub rect: Rect,
    pub dir: Dir,
    pub power: u8,
    pub speed: f64,
    pub dead: bool,
}

#[derive(Clone, Debug)]
pub enum BulletEvent {
    Bounds,
    BulletClash,
    Tank { tank_id: u32 },
    /// Pocisk gracza w czołg drugiego gracza — jak w oryginale trafiony
    /// partner nie ginie, tylko zostaje sparaliżowany.
    FriendlyTank { tank_id: u32 },
    Eagle,
    Brick { cells: Vec<(i32, i32)> },
    Steel,
}

/// Pocisk wylatuje z czoła czołgu, wyśrodkowany na jego osi.
pub fn spawn_bullet_for(tank: &Tank) -> Bullet {
    let (vx, vy) = dir_vec(tank.dir);
    let center_x = tank.rect.x + TANK_PX / 2.0 - BULLET_PX / 2.0;
    let center_y = tank.rect.y + TANK_PX / 2.0 - BULLET_PX / 2.0;
    let power = if tank.side == Side::Player {
        tank.tier
    } else if tank.kind == Kind::Power {
        1
    } else {
        0
    };
    Bullet {
        owner_id: tank.id,
        side: tank.side,
        rect: Rect {
            x: if vx == 0.0 {
                center_x
            } else if vx > 0.0 {
                tank.rect.x + TANK_PX
            } else {
                tank.rect.x - BULLET_PX
            },
            y: if vy == 0.0 {
                center_y
            } else if vy > 0.0 {
                tank.rect.y + TANK_PX
            } else {
                tank.rect.y - BULLET_PX
            },
            w: BULLET_PX,
            h: BULLET_PX,
        },
        dir: tank.dir,
        power,
        speed: if power >= 1 {
            BULLET_SPEED_FAST
        } else {
            BULLET_SPEED
        },
        dead: false,
    }
}

pub fn update_bullet(
    bullets: &mut [Bullet],
    bi: usize,
    level: &mut Level,
    tanks: &[Tank],
    dt_ms: f64,
) -> Vec<BulletEvent> {
    if bullets[bi].dead {
        return Vec::new();
    }

    let (vx, vy) = dir_vec(bullets[bi].dir);
    let mut remaining = bullets[bi].speed * dt_ms;
    let mut events = Vec::new();

    // Kroki jednopikselowe — pocisk nie przeskoczy cienkiej ściany.
    while remaining > 0.0 && !bullets[bi].dead {
        let step = remaining.min(1.0);
        remaining -= step;
        bullets[bi].rect.x += vx * step;
        bullets[bi].rect.y += vy * step;
        let rect = bullets[bi].rect;

        if !inside_field(&rect) {
            bullets[bi].dead = true;
            events.push(BulletEvent::Bounds);
            break;
        }

        let other = (0..bullets.len())
            .find(|&i| i != bi && !bullets[i].dead && rects_overlap(&rect, &bullets[i].rect));
        if let Some(oi) = other {
            bullets[bi].dead = true;
            bullets[oi].dead = true;
            events.push(BulletEvent::BulletClash);
            break;
        }

        let owner_id = bullets[bi].owner_id;
        let side = bullets[bi].side;
        // Pocisk gracza zatrzymuje się też na czołgu partnera (jak w
        // oryginalnym co-opie); pociski wrogów przelatują przez inne wrogi.
        // W solo gałąź partnerska jest nieosiągalna — jedyny czołg gracza to
        // właściciel pocisku, wykluczony po `owner_id`.
        let target = tanks.iter().find(|tank| {
            !tank.dead
                && tank.id != owner_id
                && (tank.side != side || side == Side::Player)
                && rects_overlap(&rect, &tank.rect)
        });
        if let Some(tank) = target {
            bullets[bi].dead = true;
            events.push(if tank.side == side {
                BulletEvent::FriendlyTank { tank_id: tank.id }
            } else {
                BulletEvent::Tank { tank_id: tank.id }
            });
            break;
        }

        let hits = grid_hits(&rect, level, blocks_bullet);
        if hits.is_empty() {
            continue;
        }

        if hits.iter().any(|hit| hit.tile == tile::EAGLE) {
            bullets[bi].dead = true;
            events.push(BulletEvent::Eagle);
            break;
        }

        let can_break_steel = bullets[bi].power >= 3;
        let bricks: Vec<&GridHit> = hits.iter().filter(|hit| hit.tile == tile::BRICK).collect();
        let steels: Vec<&GridHit> = hits.iter().filter(|hit| hit.tile == tile::STEEL).collect();
        if !steels.is_empty() {
            for hit in &steels {
                destroy_cell(level, hit.cx, hit.cy, can_break_steel);
            }
            // Pocisk 4 px na granicy komórek może trafić cegłę i stal naraz —
            // zniszczona cegła dostaje własne zdarzenie, jak w JS.
            let destroyed: Vec<(i32, i32)> = bricks
                .iter()
                .filter(|hit| destroy_cell(level, hit.cx, hit.cy, can_break_steel))
                .map(|hit| (hit.cx, hit.cy))
                .collect();
            bullets[bi].dead = true;
            if !destroyed.is_empty() {
                events.push(BulletEvent::Brick { cells: destroyed });
            }
            events.push(BulletEvent::Steel);
            break;
        }

        let destroyed: Vec<(i32, i32)> = bricks
            .iter()
            .filter(|hit| destroy_cell(level, hit.cx, hit.cy, can_break_steel))
            .map(|hit| (hit.cx, hit.cy))
            .collect();
        bullets[bi].dead = true;
        events.push(BulletEvent::Brick { cells: destroyed });
        break;
    }
    events
}
