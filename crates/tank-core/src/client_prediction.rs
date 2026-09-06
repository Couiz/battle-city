//! Predykcja własnego gracza; trafienia i zmiany świata należą do serwera.
use crate::constants::{FIELD_PX, TICK_MS};
use crate::geom::{dir_vec, Dir};
use crate::level::Level;
use crate::proto::snapshot::{SnapBullet, SnapTank};
use crate::tank::{create_tank, move_tank, update_timers, Kind, Side, Slide, Tank};

// Horyzont historii klienta: 12 ticków nie pokrywa RTT 150 ms i utraty migawki.
const BULLET_LIFETIME_TICKS: u8 = 64;

#[derive(Clone, Debug)]
pub struct PredictionView {
    pub tick: u32,
    pub tank: Option<SnapTank>,
    pub bullets: Vec<SnapBullet>,
}

pub struct ClientPrediction {
    tick: u32,
    tank_id: u16,
    level: Level,
    tank: Option<Tank>,
    bullets: Vec<(SnapBullet, u8)>,
    authoritative_bullet_count: usize,
}

fn restore_tank(snap: &SnapTank) -> Tank {
    let (side, kind) = match snap.kind {
        0 => (Side::Player, Kind::Player),
        1 => (Side::Enemy, Kind::Basic),
        2 => (Side::Enemy, Kind::Fast),
        3 => (Side::Enemy, Kind::Power),
        _ => (Side::Enemy, Kind::Armor),
    };
    let mut tank = create_tank(
        u32::from(snap.id),
        side,
        kind,
        snap.x,
        snap.y,
        Dir::from_u8(snap.dir).unwrap_or(Dir::Up),
    );
    tank.tier = snap.tier;
    tank.moving = snap.moving;
    tank.armor_hits = i32::from(snap.armor_hits);
    tank.flashing = snap.flashing;
    // Flaga nie koduje czasu do końca; następna migawka rozstrzyga wygaśnięcie.
    tank.shield_ms = if snap.shielded { f64::INFINITY } else { 0.0 };
    tank.frozen_ms = if snap.frozen { f64::INFINITY } else { 0.0 };
    tank.spawn_blink_ms = if snap.blinking { f64::INFINITY } else { 0.0 };
    tank.slide = (snap.slide_ticks > 0).then_some(Slide {
        dir: Dir::from_u8(snap.slide_dir).unwrap_or(Dir::Up),
        ms_left: f64::from(snap.slide_ticks) * TICK_MS,
    });
    tank
}

impl ClientPrediction {
    pub fn new(cells: Vec<u8>, tank_id: u16) -> Self {
        assert_eq!(cells.len(), 676, "plansza predykcji ma mieć 676 kafli");
        Self {
            tick: 0,
            tank_id,
            level: Level {
                stage: 0,
                cells,
                wall_cells: Vec::new(),
            },
            tank: None,
            bullets: Vec::new(),
            authoritative_bullet_count: 0,
        }
    }

    pub fn tick(&self) -> u32 {
        self.tick
    }

    pub fn set_cells(&mut self, cells: Vec<u8>) {
        assert_eq!(cells.len(), 676, "plansza predykcji ma mieć 676 kafli");
        self.level.cells = cells;
    }

    pub fn reset(&mut self, tick: u32, snap: &SnapTank, keep_bullets: bool) {
        self.tick = tick;
        if !keep_bullets || self.tank_id != snap.id {
            self.bullets.clear();
            self.authoritative_bullet_count = 0;
        }
        self.tank_id = snap.id;
        self.tank = Some(restore_tank(snap));
    }

    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.tick = tick;
        self.tank = None;
        if !keep_bullets {
            self.bullets.clear();
            self.authoritative_bullet_count = 0;
        }
    }

    pub fn set_authoritative_bullet_count(&mut self, count: usize) {
        self.authoritative_bullet_count = count;
    }

    /// Wejście N daje stan N+1. Wynik oznacza nowy strzał, nie potwierdzenie trafienia.
    pub fn step(&mut self, dir: Option<Dir>, shoot: bool, remote: &[SnapTank]) -> bool {
        let mut fired = false;
        if let Some(player) = self.tank.take() {
            let mut tanks = vec![player];
            tanks.extend(
                remote
                    .iter()
                    .filter(|t| t.id != self.tank_id)
                    .map(restore_tank),
            );
            tanks[0].move_dir = dir;
            move_tank(&mut tanks, &self.level, 0, TICK_MS);
            update_timers(&mut tanks[0], TICK_MS);
            let limit = if tanks[0].tier >= 2 { 2 } else { 1 };
            if shoot && self.bullets.len() + self.authoritative_bullet_count < limit {
                let bullet = crate::bullet::spawn_bullet_for(&tanks[0]);
                self.bullets.push((
                    SnapBullet {
                        x: bullet.rect.x,
                        y: bullet.rect.y,
                        dir: bullet.dir as u8,
                        power: bullet.power,
                        enemy: false,
                        owner_id: self.tank_id,
                    },
                    0,
                ));
                fired = true;
            }
            self.tank = Some(tanks.remove(0));
        }
        // Również po zniknięciu gracza pociski muszą się przesuwać i wygasać.
        for (bullet, age) in &mut self.bullets {
            let (vx, vy) = dir_vec(Dir::from_u8(bullet.dir).unwrap_or(Dir::Up));
            let speed = if bullet.power >= 1 {
                crate::constants::BULLET_SPEED_FAST
            } else {
                crate::constants::BULLET_SPEED
            };
            bullet.x += vx * speed * TICK_MS;
            bullet.y += vy * speed * TICK_MS;
            *age = age.saturating_add(1);
        }
        self.bullets.retain(|(b, age)| {
            *age <= BULLET_LIFETIME_TICKS
                && b.x > -8.0
                && b.y > -8.0
                && b.x < FIELD_PX
                && b.y < FIELD_PX
        });
        self.tick = self.tick.wrapping_add(1);
        fired
    }

    pub fn view(&self) -> PredictionView {
        PredictionView {
            tick: self.tick,
            tank: self.tank.as_ref().map(|t| SnapTank {
                id: t.id as u16,
                x: t.rect.x,
                y: t.rect.y,
                kind: match t.kind {
                    Kind::Player => 0,
                    Kind::Basic => 1,
                    Kind::Fast => 2,
                    Kind::Power => 3,
                    Kind::Armor => 4,
                },
                dir: t.dir as u8,
                moving: t.moving,
                tier: t.tier,
                armor_hits: t.armor_hits as u8,
                slide_dir: t.slide.map_or(0, |s| s.dir as u8),
                slide_ticks: t
                    .slide
                    .map_or(0, |s| (s.ms_left / TICK_MS).round().clamp(0.0, 15.0) as u8),
                shielded: t.shield_ms > 0.0,
                frozen: t.frozen_ms > 0.0,
                blinking: t.spawn_blink_ms > 0.0,
                flashing: t.flashing,
            }),
            bullets: self.bullets.iter().map(|(bullet, _)| *bullet).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player() -> SnapTank {
        SnapTank {
            id: 1,
            x: 64.0,
            y: 64.0,
            kind: 0,
            dir: 0,
            moving: false,
            tier: 0,
            armor_hits: 1,
            slide_dir: 0,
            slide_ticks: 0,
            shielded: false,
            frozen: false,
            blinking: false,
            flashing: false,
        }
    }

    #[test]
    fn client_prediction_odwzorowuje_move_tank_i_kolejnosc_timerow() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(0, &player(), false);
        let mut reference = vec![create_tank(
            1,
            Side::Player,
            Kind::Player,
            64.0,
            64.0,
            Dir::Up,
        )];
        // Jednotickowy timer rozróżnia ruch przed timerami od odwrotnej kolejności.
        p.tank.as_mut().unwrap().frozen_ms = TICK_MS;
        reference[0].frozen_ms = TICK_MS;
        for dir in [Some(Dir::Right), Some(Dir::Right), Some(Dir::Down), None] {
            reference[0].move_dir = dir;
            move_tank(&mut reference, &p.level, 0, TICK_MS);
            update_timers(&mut reference[0], TICK_MS);
            p.step(dir, false, &[]);
            let predicted = p.view().tank.unwrap();
            assert_eq!(predicted.x, reference[0].rect.x);
            assert_eq!(predicted.y, reference[0].rect.y);
            assert_eq!(predicted.moving, reference[0].moving);
        }
        assert_eq!(p.view().tank.unwrap().y, 64.75);
    }

    #[test]
    fn client_prediction_ruch_i_checkpoint_przechodza_przez_u32_zero() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(u32::MAX, &player(), false);
        p.step(Some(Dir::Right), false, &[]);
        assert_eq!(p.tick(), 0);
        assert!((p.view().tank.unwrap().x - 64.75).abs() < 1e-9);
    }

    #[test]
    fn client_prediction_sciana_i_migoczacy_czolg_blokuja_ruch() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        let blocker = SnapTank {
            id: 2,
            x: 80.0,
            blinking: true,
            ..player()
        };
        p.reset(0, &player(), false);
        p.step(Some(Dir::Right), false, &[blocker]);
        assert_eq!(p.view().tank.unwrap().x, 64.0);
        let mut cells = vec![0; 676];
        cells[8 * 26 + 10] = crate::geom::tile::BRICK;
        p.set_cells(cells);
        p.step(Some(Dir::Right), true, &[]);
        assert_eq!(p.view().tank.unwrap().x, 64.0);
        assert_eq!(p.level.cells[8 * 26 + 10], crate::geom::tile::BRICK);
    }

    #[test]
    fn client_prediction_poslizg_i_pelne_wlasciwosci_sa_odtwarzane() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        let snap = SnapTank {
            tier: 3,
            armor_hits: 4,
            flashing: true,
            shielded: true,
            slide_dir: 1,
            slide_ticks: 1,
            ..player()
        };
        p.reset(5, &snap, false);
        assert_eq!(p.view().tank, Some(snap));
        p.step(None, false, &[]);
        let moved = p.view().tank.unwrap();
        assert!((moved.x - 64.75).abs() < 1e-9);
        assert_eq!(moved.slide_ticks, 0);
        p.step(None, false, &[]);
        assert_eq!(p.view().tank.unwrap().x, moved.x);
    }

    #[test]
    fn client_prediction_flaga_timera_nie_wymysla_chwili_wygasniecia() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            0,
            &SnapTank {
                frozen: true,
                ..player()
            },
            false,
        );
        for _ in 0..8 {
            p.step(Some(Dir::Right), false, &[]);
        }
        assert_eq!(p.view().tank.unwrap().x, 64.0);
        p.reset(8, &player(), true);
        p.step(Some(Dir::Right), false, &[]);
        assert!((p.view().tank.unwrap().x - 64.75).abs() < 1e-9);
    }

    #[test]
    fn client_prediction_pocisk_natychmiastowy_limit_i_wygasanie_bez_gracza() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            0,
            &SnapTank {
                y: 160.0,
                ..player()
            },
            false,
        );
        assert!(p.step(None, true, &[]));
        let bullet = p.view().bullets[0];
        assert_eq!(bullet.owner_id, 1);
        assert_eq!(bullet.x, 70.0);
        assert_eq!(bullet.y, 154.0);
        assert!(!p.step(None, true, &[]));
        p.clear_player(2, true);
        for _ in 0..11 {
            p.step(None, true, &[]);
        }
        assert!(p.view().tank.is_none());
        assert_eq!(p.view().bullets.len(), 1);
        for _ in 13..64 {
            p.step(None, false, &[]);
        }
        assert_eq!(p.tick(), 64);
        assert_eq!(p.view().bullets.len(), 1);
        p.step(None, false, &[]);
        assert!(p.view().bullets.is_empty());
        assert_eq!(p.tick(), 65);
    }

    #[test]
    fn client_prediction_autorytatywne_pociski_zajmuja_limit_a_reset_usuwa_duchy() {
        let mut p = ClientPrediction::new(vec![0; 676], 1);
        p.reset(
            0,
            &SnapTank {
                tier: 2,
                ..player()
            },
            false,
        );
        p.set_authoritative_bullet_count(1);
        assert!(p.step(None, true, &[]));
        assert_eq!(p.view().bullets[0].power, 2);
        assert!(!p.step(None, true, &[]));
        p.reset(2, &player(), false);
        assert!(p.view().bullets.is_empty());
        assert!(p.step(None, true, &[]));
        p.clear_player(3, false);
        assert!(p.view().bullets.is_empty());
    }
}
