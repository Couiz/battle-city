//! JavaScript bindings and render-facing snapshots for the deterministic core.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::enemy_ai;
use crate::game::{self, EffectKind, GameState};
use crate::geom::{Dir, Rect};
use crate::tank::Side;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    stage_index: u32,
    stage_number: u32,
    score: u32,
    lives: i32,
    eagle_alive: bool,
    elapsed_ms: f64,
    phase: &'static str,
    remaining_enemies: usize,
    pending_powerup: bool,
    kills: SnapshotKills,
    level: SnapshotLevel,
    tanks: Vec<SnapshotTank>,
    bullets: Vec<SnapshotBullet>,
    powerups: Vec<SnapshotPowerup>,
    effects: Vec<SnapshotEffect>,
    sounds: Vec<&'static str>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotKills {
    basic: u32,
    fast: u32,
    power: u32,
    armor: u32,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotLevel {
    stage: u32,
    #[serde(with = "serde_bytes")]
    cells: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl From<Rect> for SnapshotRect {
    fn from(rect: Rect) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotTank {
    side: &'static str,
    kind: &'static str,
    rect: SnapshotRect,
    dir: u8,
    moving: bool,
    tread_phase: u8,
    tier: u8,
    shield_ms: f64,
    frozen_ms: f64,
    spawn_blink_ms: f64,
    flashing: bool,
    armor_hits: i32,
    dead: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotBullet {
    rect: SnapshotRect,
    dir: u8,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotPowerup {
    kind: &'static str,
    rect: SnapshotRect,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotEffect {
    kind: &'static str,
    value: u32,
    x: f64,
    y: f64,
    ms_left: f64,
}

fn side_name(side: Side) -> &'static str {
    match side {
        Side::Player => "player",
        Side::Enemy => "enemy",
    }
}

fn effect_kind_name(kind: EffectKind) -> &'static str {
    match kind {
        EffectKind::Boom => "boom",
        EffectKind::BigBoom => "bigboom",
        EffectKind::Score => "score",
    }
}

fn build_snapshot(state: &GameState) -> Snapshot {
    Snapshot {
        stage_index: state.stage_index,
        stage_number: game::stage_number(state),
        score: state.players[0].score,
        lives: state.players[0].lives,
        eagle_alive: state.eagle_alive,
        elapsed_ms: state.elapsed_ms,
        phase: state.phase.as_str(),
        remaining_enemies: enemy_ai::remaining_enemies(&state.spawner, &state.tanks),
        pending_powerup: state.pending_powerup,
        kills: {
            let kills = game::total_kills(state);
            SnapshotKills {
                basic: kills.basic,
                fast: kills.fast,
                power: kills.power,
                armor: kills.armor,
            }
        },
        level: SnapshotLevel {
            stage: state.level.stage,
            cells: state.level.cells.clone(),
        },
        tanks: state
            .tanks
            .iter()
            .map(|tank| SnapshotTank {
                side: side_name(tank.side),
                kind: tank.kind.as_str(),
                rect: tank.rect.into(),
                dir: tank.dir as u8,
                moving: tank.moving,
                tread_phase: tank.tread_phase,
                tier: tank.tier,
                shield_ms: tank.shield_ms,
                frozen_ms: tank.frozen_ms,
                spawn_blink_ms: tank.spawn_blink_ms,
                flashing: tank.flashing,
                armor_hits: tank.armor_hits,
                dead: tank.dead,
            })
            .collect(),
        bullets: state
            .bullets
            .iter()
            .map(|bullet| SnapshotBullet {
                rect: bullet.rect.into(),
                dir: bullet.dir as u8,
            })
            .collect(),
        powerups: state
            .powerups
            .iter()
            .map(|powerup| SnapshotPowerup {
                kind: powerup.kind.as_str(),
                rect: powerup.rect.into(),
            })
            .collect(),
        effects: state
            .effects
            .iter()
            .map(|effect| SnapshotEffect {
                kind: effect_kind_name(effect.kind),
                value: effect.value,
                x: effect.x,
                y: effect.y,
                ms_left: effect.ms_left,
            })
            .collect(),
        sounds: state.sounds.clone(),
    }
}

#[wasm_bindgen]
pub struct GameCore {
    state: GameState,
}

#[wasm_bindgen]
impl GameCore {
    #[wasm_bindgen(constructor)]
    pub fn new(stage_index: u32, seed: u32) -> GameCore {
        GameCore {
            state: game::create_game_state(stage_index, seed),
        }
    }

    pub fn set_controls(&mut self, dir: i32, shoot: bool) {
        self.state.players[0].controls.dir = if dir < 0 {
            None
        } else {
            Dir::from_u8(dir as u8)
        };
        self.state.players[0].controls.shoot = shoot;
    }

    pub fn tick(&mut self, dt_ms: f64) {
        game::tick(&mut self.state, dt_ms);
    }

    pub fn start_stage(&mut self, stage_index: u32) {
        game::start_stage(&mut self.state, stage_index);
    }

    pub fn snapshot(&self) -> JsValue {
        serde_wasm_bindgen::to_value(&build_snapshot(&self.state)).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bullet::Bullet;
    use crate::game::{self, Effect, EffectKind, Kills, Phase};
    use crate::geom::{Dir, Rect};
    use crate::powerup::{Powerup, PowerupKind};
    use crate::tank::{create_tank, Kind, Side};

    #[test]
    fn snapshot_maps_every_render_visible_field() {
        let mut state = game::create_game_state(35, 42);
        state.players[0].score = 1_700;
        state.players[0].lives = 2;
        state.eagle_alive = false;
        state.elapsed_ms = 123.25;
        state.phase = Phase::Cleared;
        state.pending_powerup = true;
        state.players[0].kills = Kills {
            basic: 1,
            fast: 2,
            power: 3,
            armor: 4,
        };
        state.level.cells[0] = 5;
        state.spawner.spawned_count = state.spawner.queue.len();
        state.tanks[0].moving = true;
        state.tanks[0].tread_phase = 1;
        state.tanks[0].tier = 3;
        state.tanks[0].shield_ms = 250.5;
        state.tanks[0].frozen_ms = 125.25;
        state.tanks[0].spawn_blink_ms = 62.5;
        state.tanks[0].flashing = true;
        state.tanks[0].armor_hits = 2;

        let mut enemy = create_tank(2, Side::Enemy, Kind::Armor, 16.0, 24.0, Dir::Left);
        enemy.dead = true;
        state.tanks.push(enemy);
        state.bullets.push(Bullet {
            owner_id: 1,
            side: Side::Player,
            rect: Rect {
                x: 1.0,
                y: 2.0,
                w: 3.0,
                h: 4.0,
            },
            dir: Dir::Right,
            power: 0,
            speed: 0.0,
            dead: false,
        });
        state.powerups.push(Powerup {
            kind: PowerupKind::TankUp,
            rect: Rect {
                x: 5.0,
                y: 6.0,
                w: 16.0,
                h: 16.0,
            },
            taken: false,
        });
        state.effects.push(Effect {
            kind: EffectKind::Score,
            value: 500,
            x: 7.0,
            y: 8.0,
            ms_left: 9.0,
        });
        state.sounds = vec!["shoot", "hit-steel"];

        let snapshot = build_snapshot(&state);

        assert_eq!(snapshot.stage_index, 35);
        assert_eq!(snapshot.stage_number, 1);
        assert_eq!(snapshot.score, 1_700);
        assert_eq!(snapshot.lives, 2);
        assert!(!snapshot.eagle_alive);
        assert_eq!(snapshot.elapsed_ms, 123.25);
        assert_eq!(snapshot.phase, "cleared");
        assert_eq!(snapshot.remaining_enemies, 0);
        assert!(snapshot.pending_powerup);
        assert_eq!(snapshot.kills.basic, 1);
        assert_eq!(snapshot.kills.fast, 2);
        assert_eq!(snapshot.kills.power, 3);
        assert_eq!(snapshot.kills.armor, 4);
        assert_eq!(snapshot.level.stage, 1);
        assert_eq!(snapshot.level.cells.len(), 676);
        assert_eq!(snapshot.level.cells[0], 5);

        let player = &snapshot.tanks[0];
        assert_eq!(player.side, "player");
        assert_eq!(player.kind, "player");
        assert_eq!(player.rect, SnapshotRect::from(state.tanks[0].rect));
        assert_eq!(player.dir, 0);
        assert!(player.moving);
        assert_eq!(player.tread_phase, 1);
        assert_eq!(player.tier, 3);
        assert_eq!(player.shield_ms, 250.5);
        assert_eq!(player.frozen_ms, 125.25);
        assert_eq!(player.spawn_blink_ms, 62.5);
        assert!(player.flashing);
        assert_eq!(player.armor_hits, 2);
        assert!(!player.dead);
        assert_eq!(snapshot.tanks[1].side, "enemy");
        assert_eq!(snapshot.tanks[1].kind, "armor");
        assert!(snapshot.tanks[1].dead);

        assert_eq!(
            snapshot.bullets[0].rect,
            SnapshotRect::from(state.bullets[0].rect)
        );
        assert_eq!(snapshot.bullets[0].dir, 1);
        assert_eq!(snapshot.powerups[0].kind, "tank");
        assert_eq!(
            snapshot.powerups[0].rect,
            SnapshotRect::from(state.powerups[0].rect)
        );
        assert_eq!(snapshot.effects[0].kind, "score");
        assert_eq!(snapshot.effects[0].value, 500);
        assert_eq!(snapshot.effects[0].x, 7.0);
        assert_eq!(snapshot.effects[0].y, 8.0);
        assert_eq!(snapshot.effects[0].ms_left, 9.0);
        assert_eq!(snapshot.sounds, ["shoot", "hit-steel"]);
    }
}
