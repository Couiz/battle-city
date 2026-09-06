pub const CELL: f64 = 8.0;
pub const GRID: i32 = 26;
pub const FIELD_PX: f64 = CELL * GRID as f64;
pub const TANK_PX: f64 = 16.0;
pub const BULLET_PX: f64 = 4.0;

pub const TICK_MS: f64 = 1000.0 / 60.0;
pub const CLEARED_HOLD_MS: f64 = 3000.0;

pub const STAGE_COUNT: u32 = 35;
pub const ENEMIES_PER_STAGE: usize = 20;
pub const MAX_ENEMIES_ON_FIELD: usize = 4;
pub const PLAYER_LIVES: i32 = 3;

// Pozycje startowe graczy: gracz 1 na lewo od orła (kolumna 8), gracz 2 na prawo
// (kolumna 16) — układ z oryginalnego Battle City. Identyczne na każdej planszy.
pub const PLAYER_SPAWN_X: f64 = 8.0 * CELL;
pub const PLAYER_SPAWN_Y: f64 = 24.0 * CELL;
pub const PLAYER_SPAWNS: [(f64, f64); 2] = [(8.0 * CELL, 24.0 * CELL), (16.0 * CELL, 24.0 * CELL)];
pub const PLAYER_SPAWN: (f64, f64) = (PLAYER_SPAWN_X, PLAYER_SPAWN_Y);
pub const ENEMY_SPAWNS: [(f64, f64); 3] = [(0.0, 0.0), (12.0 * CELL, 0.0), (24.0 * CELL, 0.0)];

pub const KILL_POINTS_BASIC: u32 = 100;
pub const KILL_POINTS_FAST: u32 = 200;
pub const KILL_POINTS_POWER: u32 = 300;
pub const KILL_POINTS_ARMOR: u32 = 400;
pub const POWERUP_POINTS: u32 = 500;
pub const SCORE_POPUP_MS: f64 = 600.0;

pub const SPEED_PLAYER: f64 = 0.75 * 60.0 / 1000.0;
pub const SPEED_BASIC: f64 = 0.5 * 60.0 / 1000.0;
pub const SPEED_FAST: f64 = 1.0 * 60.0 / 1000.0;
pub const SPEED_POWER: f64 = 0.5 * 60.0 / 1000.0;
pub const SPEED_ARMOR: f64 = 0.5 * 60.0 / 1000.0;
pub const BULLET_SPEED: f64 = 2.0 * 60.0 / 1000.0;
pub const BULLET_SPEED_FAST: f64 = 4.0 * 60.0 / 1000.0;
pub const ICE_SLIDE_MS: f64 = 250.0;
pub const SNAP_STEP: f64 = CELL;
pub const TREAD_MS: f64 = 60.0;

pub const MAX_TIER: u8 = 3;
pub const SHIELD_MS: f64 = 640.0 * TICK_MS;
pub const SPAWN_SHIELD_MS: f64 = 192.0 * TICK_MS;
pub const RESPAWN_DELAY_MS: f64 = 1000.0;
pub const ARMOR_HITS: i32 = 4;
pub const CLOCK_FREEZE_MS: f64 = 640.0 * TICK_MS;
// NES bank_FF.asm $E8AA/$DB75–DB8F: 200 odliczeń w 3 z 4 klatek ruchu.
// Średni czas w naszym modelu timerów (w NES zależy od fazy klatki).
// https://github.com/cyneprepou4uk/NES-Games-Disassembly/blob/57972cd64f18e3a718fbd3b0babe55e688599e8f/Battle%20City/bank_FF.asm
pub const FRIENDLY_STUN_MS: f64 = 200.0 / 0.75 * TICK_MS;
pub const SHOVEL_MS: f64 = 1280.0 * TICK_MS;

pub const FLASHING_INDEXES: [usize; 3] = [4, 11, 18];
pub const SPAWN_BLINK_MS: f64 = 1000.0;
pub const AI_TURN_MIN_MS: f64 = 500.0;
pub const AI_TURN_MAX_MS: f64 = 2500.0;
pub const AI_SHOOT_CHANCE: f64 = 1.0 / 32.0;
pub const AI_TARGET_BIAS: f64 = 0.6;

/// Interwał spawnu z JS: 190 − 4 × etap klatek, najdalej dla etapu 35.
pub fn spawn_interval_ms(stage_number: u32) -> f64 {
    (190.0 - 4.0 * stage_number.min(STAGE_COUNT) as f64) * TICK_MS
}
