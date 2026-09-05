//! Migawka stanu dynamicznego: 30 Hz, samowystarczalna, kwantowana do u16
//! na oś. Ten sam zapis wchodzi w skład pełnego stanu przy reconnect.

use super::bits::{BitReader, BitWriter};
use super::{ProtoError, DG_SNAPSHOT};
use crate::constants::TICK_MS;
use crate::game::GameState;
use crate::powerup::PowerupKind;
use crate::tank::{Kind, Side};

pub const POS_OFFSET: f64 = 8.0;
pub const POS_SCALE: f64 = 16.0;
pub const MAX_SNAPSHOT_BYTES: usize = 120;

/// Twarde sufity wynikające z szerokości pól liczności.
pub const MAX_TANKS: usize = 15;
pub const MAX_BULLETS: usize = 15;
pub const MAX_POWERUPS: usize = 3;

pub fn quantize_pos(v: f64) -> u16 {
    let q = ((v + POS_OFFSET) * POS_SCALE).round();
    if q < 0.0 {
        0
    } else if q > f64::from(u16::MAX) {
        u16::MAX
    } else {
        q as u16
    }
}

pub fn dequantize_pos(q: u16) -> f64 {
    f64::from(q) / POS_SCALE - POS_OFFSET
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapTank {
    pub id: u16,
    pub x: f64,
    pub y: f64,
    pub kind: u8,
    pub dir: u8,
    pub moving: bool,
    pub tier: u8,
    pub armor_hits: u8,
    pub slide_dir: u8,
    pub slide_ticks: u8,
    pub shielded: bool,
    pub frozen: bool,
    pub blinking: bool,
    pub flashing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapBullet {
    pub x: f64,
    pub y: f64,
    pub dir: u8,
    pub power: u8,
    pub enemy: bool,
    pub owner_id: u16,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapPowerup {
    pub x: f64,
    pub y: f64,
    pub kind: u8,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dynamic {
    pub tanks: Vec<SnapTank>,
    pub bullets: Vec<SnapBullet>,
    pub powerups: Vec<SnapPowerup>,
}

impl Dynamic {
    /// Te same dane po przejściu przez siatkę kwantyzacji.
    pub fn quantized(&self) -> Dynamic {
        let q = |v: f64| dequantize_pos(quantize_pos(v));
        Dynamic {
            tanks: self
                .tanks
                .iter()
                .map(|t| SnapTank {
                    x: q(t.x),
                    y: q(t.y),
                    ..*t
                })
                .collect(),
            bullets: self
                .bullets
                .iter()
                .map(|b| SnapBullet {
                    x: q(b.x),
                    y: q(b.y),
                    ..*b
                })
                .collect(),
            powerups: self
                .powerups
                .iter()
                .map(|p| SnapPowerup {
                    x: q(p.x),
                    y: q(p.y),
                    ..*p
                })
                .collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub tick: u32,
    pub remaining_enemies: u8,
    pub dynamic: Dynamic,
}

fn kind_id(k: Kind) -> u8 {
    match k {
        Kind::Player => 0,
        Kind::Basic => 1,
        Kind::Fast => 2,
        Kind::Power => 3,
        Kind::Armor => 4,
    }
}

/// Identyfikator bonusu w protokole. Publiczny, bo różnicowanie po stronie
/// serwera musi nazywać bonusy tak samo jak migawka.
pub fn powerup_id(k: PowerupKind) -> u8 {
    match k {
        PowerupKind::Star => 0,
        PowerupKind::Grenade => 1,
        PowerupKind::Helmet => 2,
        PowerupKind::Clock => 3,
        PowerupKind::Shovel => 4,
        PowerupKind::TankUp => 5,
    }
}

pub fn dynamic_from_state(state: &GameState) -> Dynamic {
    Dynamic {
        tanks: state
            .tanks
            .iter()
            .filter(|t| !t.dead)
            .take(MAX_TANKS)
            .map(|t| {
                let (slide_dir, slide_ticks) = t.slide.map_or((0, 0), |slide| {
                    let ticks = (slide.ms_left / TICK_MS).round().clamp(0.0, 15.0) as u8;
                    (slide.dir as u8, ticks)
                });
                SnapTank {
                    id: t.id as u16,
                    x: t.rect.x,
                    y: t.rect.y,
                    kind: kind_id(t.kind),
                    dir: t.dir as u8,
                    moving: t.moving,
                    tier: t.tier.min(3),
                    armor_hits: t.armor_hits.clamp(0, 4) as u8,
                    slide_dir,
                    slide_ticks,
                    shielded: t.shield_ms > 0.0,
                    frozen: t.frozen_ms > 0.0,
                    blinking: t.spawn_blink_ms > 0.0,
                    flashing: t.flashing,
                }
            })
            .collect(),
        bullets: state
            .bullets
            .iter()
            .filter(|b| !b.dead)
            .take(MAX_BULLETS)
            .map(|b| SnapBullet {
                x: b.rect.x,
                y: b.rect.y,
                dir: b.dir as u8,
                power: b.power.min(3),
                enemy: b.side == Side::Enemy,
                owner_id: b.owner_id as u16,
            })
            .collect(),
        powerups: state
            .powerups
            .iter()
            .filter(|p| !p.taken)
            .take(MAX_POWERUPS)
            .map(|p| SnapPowerup {
                x: p.rect.x,
                y: p.rect.y,
                kind: powerup_id(p.kind),
            })
            .collect(),
    }
}

pub fn write_dynamic(w: &mut BitWriter, d: &Dynamic) {
    w.write(d.tanks.len().min(MAX_TANKS) as u32, 4);
    w.write(d.bullets.len().min(MAX_BULLETS) as u32, 4);
    w.write(d.powerups.len().min(MAX_POWERUPS) as u32, 2);
    for t in d.tanks.iter().take(MAX_TANKS) {
        w.write(u32::from(t.id), 16);
        w.write(u32::from(quantize_pos(t.x)), 16);
        w.write(u32::from(quantize_pos(t.y)), 16);
        w.write(u32::from(t.kind), 3);
        w.write(u32::from(t.dir), 2);
        w.write_bool(t.moving);
        w.write(u32::from(t.tier), 2);
        w.write(u32::from(t.armor_hits.min(4)), 3);
        w.write(u32::from(t.slide_dir), 2);
        w.write(u32::from(t.slide_ticks.min(15)), 4);
        w.write_bool(t.shielded);
        w.write_bool(t.frozen);
        w.write_bool(t.blinking);
        w.write_bool(t.flashing);
    }
    for b in d.bullets.iter().take(MAX_BULLETS) {
        w.write(u32::from(quantize_pos(b.x)), 16);
        w.write(u32::from(quantize_pos(b.y)), 16);
        w.write(u32::from(b.dir), 2);
        w.write(u32::from(b.power), 2);
        w.write_bool(b.enemy);
        w.write(u32::from(b.owner_id), 16);
    }
    for p in d.powerups.iter().take(MAX_POWERUPS) {
        w.write(u32::from(quantize_pos(p.x)), 16);
        w.write(u32::from(quantize_pos(p.y)), 16);
        w.write(u32::from(p.kind), 3);
    }
}

pub fn read_dynamic(r: &mut BitReader<'_>) -> Result<Dynamic, ProtoError> {
    let n_tanks = r.read(4)? as usize;
    let n_bullets = r.read(4)? as usize;
    let n_powerups = r.read(2)? as usize;

    let mut tanks = Vec::with_capacity(n_tanks);
    for _ in 0..n_tanks {
        let id = r.read(16)? as u16;
        let x = dequantize_pos(r.read(16)? as u16);
        let y = dequantize_pos(r.read(16)? as u16);
        let kind = r.read(3)? as u8;
        if kind > 4 {
            return Err(ProtoError::BadValue("rodzaj czołgu"));
        }
        tanks.push(SnapTank {
            id,
            x,
            y,
            kind,
            dir: r.read(2)? as u8,
            moving: r.read_bool()?,
            tier: r.read(2)? as u8,
            armor_hits: r.read(3)? as u8,
            slide_dir: r.read(2)? as u8,
            slide_ticks: r.read(4)? as u8,
            shielded: r.read_bool()?,
            frozen: r.read_bool()?,
            blinking: r.read_bool()?,
            flashing: r.read_bool()?,
        });
    }

    let mut bullets = Vec::with_capacity(n_bullets);
    for _ in 0..n_bullets {
        bullets.push(SnapBullet {
            x: dequantize_pos(r.read(16)? as u16),
            y: dequantize_pos(r.read(16)? as u16),
            dir: r.read(2)? as u8,
            power: r.read(2)? as u8,
            enemy: r.read_bool()?,
            owner_id: r.read(16)? as u16,
        });
    }

    let mut powerups = Vec::with_capacity(n_powerups);
    for _ in 0..n_powerups {
        let x = dequantize_pos(r.read(16)? as u16);
        let y = dequantize_pos(r.read(16)? as u16);
        let kind = r.read(3)? as u8;
        if kind > 5 {
            return Err(ProtoError::BadValue("rodzaj bonusu"));
        }
        powerups.push(SnapPowerup { x, y, kind });
    }
    Ok(Dynamic {
        tanks,
        bullets,
        powerups,
    })
}

pub fn encode_snapshot(snap: &Snapshot) -> Vec<u8> {
    let mut w = BitWriter::new();
    w.write(u32::from(DG_SNAPSHOT), 8);
    w.write(snap.tick, 32);
    w.write(u32::from(snap.remaining_enemies.min(31)), 5);
    write_dynamic(&mut w, &snap.dynamic);
    w.finish()
}

pub fn decode_snapshot(bytes: &[u8]) -> Result<Snapshot, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    if tag != DG_SNAPSHOT {
        return Err(ProtoError::BadTag(tag));
    }
    let tick = r.read(32)?;
    let remaining_enemies = r.read(5)? as u8;
    let dynamic = read_dynamic(&mut r)?;
    Ok(Snapshot {
        tick,
        remaining_enemies,
        dynamic,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn przykladowy_dynamic() -> Dynamic {
        Dynamic {
            tanks: vec![
                SnapTank {
                    id: 1,
                    x: 64.0,
                    y: 192.0,
                    kind: 0,
                    dir: 0,
                    moving: true,
                    tier: 2,
                    armor_hits: 1,
                    slide_dir: 3,
                    slide_ticks: 15,
                    shielded: true,
                    frozen: false,
                    blinking: false,
                    flashing: false,
                },
                SnapTank {
                    id: 2,
                    x: 128.0,
                    y: 192.0,
                    kind: 0,
                    dir: 2,
                    moving: false,
                    tier: 0,
                    armor_hits: 1,
                    slide_dir: 0,
                    slide_ticks: 0,
                    shielded: false,
                    frozen: false,
                    blinking: false,
                    flashing: false,
                },
                SnapTank {
                    id: 7,
                    x: 96.5,
                    y: 8.25,
                    kind: 4,
                    dir: 2,
                    moving: true,
                    tier: 0,
                    armor_hits: 3,
                    slide_dir: 1,
                    slide_ticks: 6,
                    shielded: false,
                    frozen: true,
                    blinking: true,
                    flashing: true,
                },
            ],
            bullets: vec![
                SnapBullet {
                    x: 70.0,
                    y: 180.0,
                    dir: 0,
                    power: 1,
                    enemy: false,
                    owner_id: 1,
                },
                SnapBullet {
                    x: 100.0,
                    y: 40.0,
                    dir: 2,
                    power: 0,
                    enemy: true,
                    owner_id: 7,
                },
            ],
            powerups: vec![SnapPowerup {
                x: 32.0,
                y: 32.0,
                kind: 3,
            }],
        }
    }

    #[test]
    fn roundtrip_migawki() {
        let snap = Snapshot {
            tick: 4242,
            remaining_enemies: 20,
            dynamic: przykladowy_dynamic(),
        };
        let bytes = encode_snapshot(&snap);
        let out = decode_snapshot(&bytes).unwrap();
        assert_eq!(out.tick, 4242);
        assert_eq!(out.dynamic, snap.dynamic.quantized());
    }

    #[test]
    fn pelna_migawka_miesci_sie_w_budzecie() {
        let mut d = przykladowy_dynamic();
        while d.tanks.len() < 6 {
            let n = d.tanks.len() as u16;
            d.tanks.push(SnapTank {
                id: 10 + n,
                x: 10.0,
                y: 10.0,
                kind: 1,
                dir: 1,
                moving: true,
                tier: 0,
                armor_hits: 1,
                slide_dir: 0,
                slide_ticks: 0,
                shielded: false,
                frozen: false,
                blinking: false,
                flashing: false,
            });
        }
        while d.bullets.len() < 8 {
            d.bullets.push(SnapBullet {
                x: 5.0,
                y: 5.0,
                dir: 3,
                power: 0,
                enemy: true,
                owner_id: 12,
            });
        }
        let bytes = encode_snapshot(&Snapshot {
            tick: u32::MAX,
            remaining_enemies: 20,
            dynamic: d,
        });
        assert!(
            bytes.len() <= MAX_SNAPSHOT_BYTES,
            "migawka ma {} B",
            bytes.len()
        );
    }

    #[test]
    fn blad_kwantyzacji_jest_ponizej_jednej_trzydziestej_drugiej_piksela() {
        for i in 0..2000 {
            let v = i as f64 * 0.1037;
            let back = dequantize_pos(quantize_pos(v));
            assert!((back - v).abs() <= 1.0 / 32.0 + 1e-9, "v={v} back={back}");
        }
    }

    #[test]
    fn ujemne_wspolrzedne_pociskow_przezywaja_kwantyzacje() {
        let back = dequantize_pos(quantize_pos(-4.0));
        assert!((back + 4.0).abs() < 1e-9);
    }

    #[test]
    fn zly_tag_i_urwana_migawka_sa_odrzucane() {
        let snap = Snapshot {
            tick: 1,
            remaining_enemies: 20,
            dynamic: przykladowy_dynamic(),
        };
        let mut bytes = encode_snapshot(&snap);
        assert_eq!(decode_snapshot(&bytes[..3]), Err(ProtoError::Truncated));
        bytes[0] = 0x55;
        assert_eq!(decode_snapshot(&bytes), Err(ProtoError::BadTag(0x55)));
    }

    #[test]
    fn migawka_ze_stanu_gry_ma_obu_graczy_i_wrogow() {
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        for _ in 0..600 {
            crate::game::tick(&mut state, crate::constants::TICK_MS);
        }
        let d = dynamic_from_state(&state);
        assert!(d.tanks.len() >= 2, "obaj gracze muszą być w migawce");
        assert_eq!(d.tanks[0].id, 1);
        assert_eq!(d.tanks[0].kind, 0, "gracz ma rodzaj 0");
        let bytes = encode_snapshot(&Snapshot {
            tick: 600,
            remaining_enemies: crate::enemy_ai::remaining_enemies(&state.spawner, &state.tanks)
                as u8,
            dynamic: d,
        });
        assert!(
            bytes.len() <= MAX_SNAPSHOT_BYTES,
            "migawka {} B",
            bytes.len()
        );
    }

    #[test]
    fn migawka_nie_gubi_czolgow_przy_limicie_pola() {
        let d = Dynamic {
            tanks: (0..15)
                .map(|i| SnapTank {
                    id: i,
                    x: 0.0,
                    y: 0.0,
                    kind: 1,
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
                })
                .collect(),
            bullets: Vec::new(),
            powerups: Vec::new(),
        };
        let out = decode_snapshot(&encode_snapshot(&Snapshot {
            tick: 0,
            remaining_enemies: 20,
            dynamic: d.clone(),
        }))
        .unwrap();
        assert_eq!(out.dynamic.tanks.len(), 15);
    }

    #[test]
    fn snapshot_zachowuje_pancerz_wlasciciela_pocisku_i_poslizg() {
        let dynamic = Dynamic {
            tanks: vec![SnapTank {
                id: 9,
                x: 10.0,
                y: 20.0,
                kind: 4,
                dir: 0,
                moving: true,
                tier: 0,
                armor_hits: 3,
                slide_dir: 2,
                slide_ticks: 11,
                shielded: false,
                frozen: false,
                blinking: false,
                flashing: false,
            }],
            bullets: vec![SnapBullet {
                x: 12.0,
                y: 16.0,
                dir: 0,
                power: 2,
                enemy: false,
                owner_id: 9,
            }],
            powerups: vec![],
        };
        let out = decode_snapshot(&encode_snapshot(&Snapshot {
            tick: 7,
            remaining_enemies: 20,
            dynamic,
        }))
        .unwrap();
        assert_eq!(out.dynamic.tanks[0].armor_hits, 3);
        assert_eq!(out.dynamic.tanks[0].slide_dir, 2);
        assert_eq!(out.dynamic.tanks[0].slide_ticks, 11);
        assert_eq!(out.dynamic.bullets[0].owner_id, 9);
    }

    #[test]
    fn snapshot_zachowuje_liczbe_pozostalych_wrogow() {
        let snapshot = Snapshot {
            tick: 7,
            remaining_enemies: 20,
            dynamic: Dynamic::default(),
        };
        assert_eq!(
            decode_snapshot(&encode_snapshot(&snapshot))
                .unwrap()
                .remaining_enemies,
            20
        );
    }

    #[test]
    fn stan_gry_mapuje_poslizg_na_najblizszy_tick() {
        let mut state = crate::game::create_game_state(0, 1);
        state.tanks[0].slide = Some(crate::tank::Slide {
            dir: crate::geom::Dir::Left,
            ms_left: crate::constants::TICK_MS * 8.6,
        });

        let dynamic = dynamic_from_state(&state);

        assert_eq!(dynamic.tanks[0].slide_dir, crate::geom::Dir::Left as u8);
        assert_eq!(dynamic.tanks[0].slide_ticks, 9);
    }

    #[test]
    fn stan_gry_mapuje_pancerz_czolgu_i_wlasciciela_pocisku() {
        let mut state = crate::game::create_game_state(0, 1);
        state.tanks[0].armor_hits = 4;
        state
            .bullets
            .push(crate::bullet::spawn_bullet_for(&state.tanks[0]));

        let dynamic = dynamic_from_state(&state);

        assert_eq!(dynamic.tanks[0].armor_hits, 4);
        assert_eq!(dynamic.bullets[0].owner_id, state.tanks[0].id as u16);
    }
}
