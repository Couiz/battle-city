use crate::bullet::{spawn_bullet_for, update_bullet, Bullet, BulletEvent};
use crate::collision::rects_overlap;
use crate::constants::{
    CELL, FRIENDLY_STUN_MS, KILL_POINTS_ARMOR, KILL_POINTS_BASIC, KILL_POINTS_FAST,
    KILL_POINTS_POWER, PLAYER_LIVES, PLAYER_SPAWNS, RESPAWN_DELAY_MS, SCORE_POPUP_MS,
    SPAWN_SHIELD_MS, STAGE_COUNT, TANK_PX,
};
use crate::enemy_ai::{create_spawner, remaining_enemies, try_spawn, update_enemy_ai, Spawner};
use crate::geom::{Dir, Rect};
use crate::level::{eagle_cells, parse_level, Level};
use crate::levels_data::{STAGE_ENEMY_MIX, STAGE_MAPS};
use crate::powerup::{apply_powerup, draw_powerup, update_shovel, Powerup};
use crate::rng::Mulberry32;
use crate::tank::{
    create_tank, give_shield, is_shielded, move_tank, update_timers, Kind, Side, Tank,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Playing,
    Cleared,
    Gameover,
}

impl Phase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Playing => "playing",
            Self::Cleared => "cleared",
            Self::Gameover => "gameover",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Controls {
    pub dir: Option<Dir>,
    pub shoot: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EffectKind {
    Boom,
    BigBoom,
    Score,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Effect {
    pub kind: EffectKind,
    pub value: u32,
    pub x: f64,
    pub y: f64,
    pub ms_left: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Kills {
    pub basic: u32,
    pub fast: u32,
    pub power: u32,
    pub armor: u32,
}

/// Jeden gracz przy stole. W solo lista ma dokładnie jeden element, więc
/// wszystkie pętle po `players` degenerują się do jednego przebiegu i tryb
/// jednoosobowy zachowuje się identycznie jak przed refaktorem.
#[derive(Clone, Debug)]
pub struct PlayerSlot {
    pub tank_id: u32,
    pub score: u32,
    pub lives: i32,
    pub kills: Kills,
    pub controls: Controls,
    pub respawn_ms: f64,
    pub spawn_x: f64,
    pub spawn_y: f64,
}

pub struct GameState {
    pub rng: Mulberry32,
    pub stage_index: u32,
    pub level: Level,
    pub spawner: Spawner,
    pub players: Vec<PlayerSlot>,
    pub tanks: Vec<Tank>,
    pub bullets: Vec<Bullet>,
    pub powerups: Vec<Powerup>,
    pub effects: Vec<Effect>,
    pub sounds: Vec<&'static str>,
    /// Właściciele strzałów zaakceptowanych w tym kroku; metadane sieci, poza hashem gry.
    pub accepted_shots: Vec<u32>,
    pub eagle_alive: bool,
    pub freeze_ms: f64,
    pub shovel_ms: f64,
    pub shovel_restore: Option<Vec<(i32, i32, u8)>>,
    pub pending_powerup: bool,
    pub elapsed_ms: f64,
    pub phase: Phase,
    pub phase_ms: f64,
    pub next_tank_id: u32,
}

fn stage_label(stage_index: u32) -> u32 {
    stage_index % STAGE_COUNT + 1
}

pub fn player_tank_index(state: &GameState, slot: usize) -> Option<usize> {
    let id = state.players.get(slot)?.tank_id;
    state.tanks.iter().position(|tank| tank.id == id)
}

pub fn player_tank(state: &GameState, slot: usize) -> Option<&Tank> {
    let idx = player_tank_index(state, slot)?;
    Some(&state.tanks[idx])
}

pub fn total_kills(state: &GameState) -> Kills {
    let mut out = Kills::default();
    for player in &state.players {
        out.basic += player.kills.basic;
        out.fast += player.kills.fast;
        out.power += player.kills.power;
        out.armor += player.kills.armor;
    }
    out
}

/// Slot gracza, do którego należy czołg o danym id. `None` dla wrogów.
pub fn slot_of_tank(state: &GameState, tank_id: u32) -> Option<usize> {
    state
        .players
        .iter()
        .position(|player| player.tank_id == tank_id)
}

fn place_player_at_spawn(player: &mut Tank, spawn_x: f64, spawn_y: f64) {
    player.dead = false;
    player.armor_hits = 1;
    player.rect.x = spawn_x;
    player.rect.y = spawn_y;
    player.dir = Dir::Up;
    player.move_dir = None;
    player.slide = None;
    // Zerujemy przed nadaniem, bo `give_shield` bierze maksimum — resztka hełmu
    // z poprzedniej planszy nie może przedłużać nietykalności startowej.
    player.shield_ms = 0.0;
    give_shield(player, SPAWN_SHIELD_MS);
}

pub fn create_game_state(stage_index: u32, seed: u32) -> GameState {
    create_coop_game_state(stage_index, seed, 1)
}

pub fn create_coop_game_state(stage_index: u32, seed: u32, player_count: usize) -> GameState {
    assert!(
        player_count == 1 || player_count == 2,
        "obsługiwane jest 1 lub 2 graczy, dostano {player_count}",
    );
    let map_index = stage_index as usize % STAGE_MAPS.len();
    let mut rng = Mulberry32::new(seed);
    let level = parse_level(STAGE_MAPS[map_index], stage_label(stage_index))
        .expect("wbudowana plansza musi być poprawna");
    let spawner = create_spawner(
        STAGE_ENEMY_MIX[map_index],
        stage_label(stage_index),
        &mut rng,
    );
    let mut tanks = Vec::with_capacity(player_count);
    let mut players = Vec::with_capacity(player_count);
    for slot in 0..player_count {
        let (spawn_x, spawn_y) = PLAYER_SPAWNS[slot];
        let id = slot as u32 + 1;
        let mut tank = create_tank(id, Side::Player, Kind::Player, spawn_x, spawn_y, Dir::Up);
        // Pierwsze życie jest chronione tak samo jak każde kolejne.
        place_player_at_spawn(&mut tank, spawn_x, spawn_y);
        tanks.push(tank);
        players.push(PlayerSlot {
            tank_id: id,
            score: 0,
            lives: PLAYER_LIVES,
            kills: Kills::default(),
            controls: Controls::default(),
            respawn_ms: 0.0,
            spawn_x,
            spawn_y,
        });
    }
    GameState {
        rng,
        stage_index,
        level,
        spawner,
        players,
        tanks,
        bullets: Vec::new(),
        powerups: Vec::new(),
        effects: Vec::new(),
        sounds: Vec::new(),
        accepted_shots: Vec::new(),
        eagle_alive: true,
        freeze_ms: 0.0,
        shovel_ms: 0.0,
        shovel_restore: None,
        pending_powerup: false,
        elapsed_ms: 0.0,
        phase: Phase::Playing,
        phase_ms: 0.0,
        next_tank_id: player_count as u32 + 1,
    }
}

pub fn stage_number(state: &GameState) -> u32 {
    stage_label(state.stage_index)
}

pub fn is_stage_cleared(state: &GameState) -> bool {
    remaining_enemies(&state.spawner, &state.tanks) == 0
}

pub fn is_game_over(state: &GameState) -> bool {
    !state.eagle_alive
        || state.players.iter().enumerate().all(|(slot, player)| {
            player.lives <= 0 && player_tank(state, slot).map_or(true, |tank| tank.dead)
        })
}

pub fn kill_points(kind: Kind) -> u32 {
    match kind {
        Kind::Player => 0,
        Kind::Basic => KILL_POINTS_BASIC,
        Kind::Fast => KILL_POINTS_FAST,
        Kind::Power => KILL_POINTS_POWER,
        Kind::Armor => KILL_POINTS_ARMOR,
    }
}

pub fn stage_tally(state: &GameState, slot: usize) -> [(Kind, u32, u32); 4] {
    let kills = state.players[slot].kills;
    [
        (Kind::Basic, kills.basic, kills.basic * KILL_POINTS_BASIC),
        (Kind::Fast, kills.fast, kills.fast * KILL_POINTS_FAST),
        (Kind::Power, kills.power, kills.power * KILL_POINTS_POWER),
        (Kind::Armor, kills.armor, kills.armor * KILL_POINTS_ARMOR),
    ]
}

pub fn total_points(state: &GameState, slot: usize) -> u32 {
    stage_tally(state, slot).iter().map(|row| row.2).sum()
}

pub fn destroy_tank(state: &mut GameState, idx: usize, credit: Option<usize>) {
    state.tanks[idx].dead = true;
    let tank = &state.tanks[idx];
    state.effects.push(Effect {
        kind: EffectKind::Boom,
        value: 0,
        x: tank.rect.x,
        y: tank.rect.y,
        ms_left: 150.0,
    });
    state.sounds.push(if tank.side == Side::Player {
        "explode-player"
    } else {
        "explode-enemy"
    });

    if tank.side == Side::Player {
        if let Some(slot) = state
            .players
            .iter()
            .position(|player| player.tank_id == tank.id)
        {
            state.players[slot].lives -= 1;
            state.players[slot].respawn_ms = RESPAWN_DELAY_MS;
        }
        return;
    }

    let kind = tank.kind;
    let points = kill_points(kind);
    let position = (tank.rect.x, tank.rect.y);
    let flashing = tank.flashing;
    if let Some(slot) = credit {
        let player = &mut state.players[slot];
        match kind {
            Kind::Basic => player.kills.basic += 1,
            Kind::Fast => player.kills.fast += 1,
            Kind::Power => player.kills.power += 1,
            Kind::Armor => player.kills.armor += 1,
            Kind::Player => {}
        }
        player.score += points;
    }
    state.effects.push(Effect {
        kind: EffectKind::Score,
        value: points,
        x: position.0,
        y: position.1,
        ms_left: SCORE_POPUP_MS,
    });
    if flashing {
        state.pending_powerup = true;
    }
}

pub fn hit_tank(state: &mut GameState, idx: usize, credit: Option<usize>) -> bool {
    let tank = &state.tanks[idx];
    if tank.dead || tank.spawn_blink_ms > 0.0 || is_shielded(tank) {
        return false;
    }
    state.tanks[idx].armor_hits -= 1;
    if state.tanks[idx].armor_hits > 0 {
        return false;
    }
    destroy_tank(state, idx, credit);
    true
}

pub fn can_shoot(state: &GameState, idx: usize) -> bool {
    let tank = &state.tanks[idx];
    let max_bullets = if tank.side == Side::Player && tank.tier >= 2 {
        2
    } else {
        1
    };
    let live = state
        .bullets
        .iter()
        .filter(|bullet| !bullet.dead && bullet.owner_id == tank.id)
        .count();
    live < max_bullets
}

pub fn shoot(state: &mut GameState, idx: usize) -> Option<Bullet> {
    if !can_shoot(state, idx) {
        return None;
    }
    let bullet = spawn_bullet_for(&state.tanks[idx]);
    state.bullets.push(bullet.clone());
    state.sounds.push("shoot");
    state.accepted_shots.push(state.tanks[idx].id);
    Some(bullet)
}

fn eagle_rect(state: &GameState) -> Rect {
    let cells = eagle_cells(&state.level);
    if cells.is_empty() {
        return player_tank(state, 0)
            .expect("stan gry musi zawierać pierwszy czołg gracza")
            .rect;
    }
    let x = cells.iter().map(|cell| cell.0).min().unwrap() as f64 * CELL;
    let y = cells.iter().map(|cell| cell.1).min().unwrap() as f64 * CELL;
    Rect {
        x,
        y,
        w: TANK_PX,
        h: TANK_PX,
    }
}

pub fn respawn_player(state: &mut GameState, slot: usize) {
    if state.players[slot].lives <= 0 {
        return;
    }
    let (spawn_x, spawn_y) = (state.players[slot].spawn_x, state.players[slot].spawn_y);
    if let Some(idx) = player_tank_index(state, slot) {
        state.tanks[idx].tier = 0;
        place_player_at_spawn(&mut state.tanks[idx], spawn_x, spawn_y);
        state.players[slot].respawn_ms = 0.0;
    }
}

pub fn start_stage(state: &mut GameState, stage_index: u32) {
    let map_index = stage_index as usize % STAGE_MAPS.len();
    state.stage_index = stage_index;
    state.level = parse_level(STAGE_MAPS[map_index], stage_label(stage_index))
        .expect("wbudowana plansza musi być poprawna");
    state.spawner = create_spawner(
        STAGE_ENEMY_MIX[map_index],
        stage_label(stage_index),
        &mut state.rng,
    );
    state.bullets.clear();
    state.powerups.clear();
    state.effects.clear();
    state.tanks.retain(|tank| tank.side == Side::Player);
    state.eagle_alive = true;
    state.freeze_ms = 0.0;
    state.shovel_ms = 0.0;
    state.shovel_restore = None;
    state.pending_powerup = false;
    state.phase = Phase::Playing;
    state.phase_ms = 0.0;
    state.sounds.clear();
    state.accepted_shots.clear();
    state.sounds.push("stage-start");
    for slot in 0..state.players.len() {
        let (spawn_x, spawn_y) = (state.players[slot].spawn_x, state.players[slot].spawn_y);
        state.players[slot].respawn_ms = 0.0;
        state.players[slot].kills = Kills::default();
        let Some(idx) = player_tank_index(state, slot) else {
            continue;
        };
        // `place_player_at_spawn` bezwarunkowo ożywia czołg, więc gracz bez żyć
        // musi zniknąć z planszy, zanim zdąży zmartwychwstać.
        if state.players[slot].lives <= 0 {
            state.tanks.remove(idx);
            continue;
        }
        place_player_at_spawn(&mut state.tanks[idx], spawn_x, spawn_y);
    }
}

fn apply_bullet_event(
    state: &mut GameState,
    bullet_rect: Rect,
    bullet_owner_id: u32,
    event: BulletEvent,
) {
    match event {
        BulletEvent::Bounds => {}
        BulletEvent::Eagle => {
            state.eagle_alive = false;
            state.effects.push(Effect {
                kind: EffectKind::BigBoom,
                value: 0,
                x: bullet_rect.x - 8.0,
                y: bullet_rect.y - 8.0,
                ms_left: 400.0,
            });
            state.sounds.push("base-destroyed");
        }
        BulletEvent::Brick { .. } => {
            state.effects.push(Effect {
                kind: EffectKind::Boom,
                value: 0,
                x: bullet_rect.x - 6.0,
                y: bullet_rect.y - 6.0,
                ms_left: 150.0,
            });
            state.sounds.push("hit-brick");
        }
        BulletEvent::Steel => {
            state.effects.push(Effect {
                kind: EffectKind::Boom,
                value: 0,
                x: bullet_rect.x - 6.0,
                y: bullet_rect.y - 6.0,
                ms_left: 150.0,
            });
            state.sounds.push("hit-steel");
        }
        BulletEvent::BulletClash => state.effects.push(Effect {
            kind: EffectKind::Boom,
            value: 0,
            x: bullet_rect.x - 6.0,
            y: bullet_rect.y - 6.0,
            ms_left: 150.0,
        }),
        BulletEvent::FriendlyTank { tank_id } => {
            if let Some(tank) = state.tanks.iter_mut().find(|tank| tank.id == tank_id) {
                if tank.dead || tank.spawn_blink_ms > 0.0 || is_shielded(tank) {
                    return;
                }
                // NES $E8A0: kolejne trafienia nie przedłużają blokady.
                if tank.frozen_ms <= 0.0 {
                    tank.frozen_ms = FRIENDLY_STUN_MS;
                }
                tank.moving = false;
                state.effects.push(Effect {
                    kind: EffectKind::Boom,
                    value: 0,
                    x: bullet_rect.x - 6.0,
                    y: bullet_rect.y - 6.0,
                    ms_left: 150.0,
                });
            }
        }
        BulletEvent::Tank { tank_id } => {
            let credit = slot_of_tank(state, bullet_owner_id);
            if let Some(idx) = state.tanks.iter().position(|tank| tank.id == tank_id) {
                if !hit_tank(state, idx, credit) {
                    state.effects.push(Effect {
                        kind: EffectKind::Boom,
                        value: 0,
                        x: bullet_rect.x - 6.0,
                        y: bullet_rect.y - 6.0,
                        ms_left: 150.0,
                    });
                    state.sounds.push("hit-steel");
                }
            }
        }
    }
}

pub fn tick(state: &mut GameState, dt_ms: f64) {
    // Kolejność faz tego kroku jest częścią formatu replayu. Każda mutacja
    // poniżej pozostaje w tej samej pozycji co jej odpowiednik w `js/game.js`.
    state.sounds.clear();
    state.accepted_shots.clear();
    state.phase_ms += dt_ms;
    if state.phase != Phase::Playing {
        return;
    }
    state.elapsed_ms += dt_ms;
    for slot in 0..state.players.len() {
        if let Some(idx) = player_tank_index(state, slot) {
            state.tanks[idx].move_dir = state.players[slot].controls.dir;
        }
    }

    let spawned = {
        let GameState {
            spawner,
            level,
            tanks,
            rng,
            next_tank_id,
            ..
        } = &mut *state;
        try_spawn(spawner, level, tanks, rng, dt_ms, next_tank_id)
    };
    if let Some(mut tank) = spawned {
        if state.freeze_ms > 0.0 {
            tank.frozen_ms = state.freeze_ms;
        }
        state.tanks.push(tank);
    }

    let target_rect = (0..state.players.len())
        .find_map(|slot| {
            player_tank(state, slot)
                .filter(|tank| !tank.dead)
                .map(|tank| tank.rect)
        })
        .unwrap_or_else(|| eagle_rect(state));
    for index in 0..state.tanks.len() {
        if state.tanks[index].side != Side::Enemy {
            continue;
        }
        let wants_shoot = {
            let GameState {
                tanks, level, rng, ..
            } = &mut *state;
            update_enemy_ai(&mut tanks[index], level, &target_rect, rng, dt_ms)
        };
        if wants_shoot {
            shoot(state, index);
        }
    }

    for index in 0..state.tanks.len() {
        let GameState { tanks, level, .. } = &mut *state;
        move_tank(tanks, level, index, dt_ms);
    }
    for tank in &mut state.tanks {
        update_timers(tank, dt_ms);
    }

    for slot in 0..state.players.len() {
        let dead = player_tank(state, slot).map_or(false, |tank| tank.dead);
        if dead && state.players[slot].lives > 0 {
            state.players[slot].respawn_ms -= dt_ms;
            if state.players[slot].respawn_ms <= 0.0 {
                respawn_player(state, slot);
            }
        }
    }

    for slot in 0..state.players.len() {
        let wants = state.players[slot].controls.shoot;
        let idx = player_tank_index(state, slot);
        if let (true, Some(idx)) = (wants, idx) {
            if !state.tanks[idx].dead {
                shoot(state, idx);
            }
        }
        state.players[slot].controls.shoot = false;
    }

    for bi in 0..state.bullets.len() {
        let events = {
            let GameState {
                bullets,
                level,
                tanks,
                ..
            } = &mut *state;
            update_bullet(bullets, bi, level, tanks, dt_ms)
        };
        let rect = state.bullets[bi].rect;
        let owner_id = state.bullets[bi].owner_id;
        // Zdarzenia jednego pocisku wpływają na następny jeszcze w tym samym
        // kroku (np. zabity czołg nie może przyjąć kolejnego trafienia).
        for event in events {
            apply_bullet_event(state, rect, owner_id, event);
        }
    }
    state.bullets.retain(|bullet| !bullet.dead);

    if state.pending_powerup {
        let powerup = {
            let GameState { level, rng, .. } = &mut *state;
            draw_powerup(level, rng)
        };
        if let Some(powerup) = powerup {
            state.powerups.clear();
            state.powerups.push(powerup);
            state.pending_powerup = false;
            state.sounds.push("powerup-appear");
        }
    }

    if state.freeze_ms > 0.0 {
        state.freeze_ms = (state.freeze_ms - dt_ms).max(0.0);
    }
    update_shovel(state, dt_ms);

    for index in 0..state.powerups.len() {
        if state.powerups[index].taken {
            continue;
        }
        let powerup = &state.powerups[index];
        let taker = (0..state.players.len()).find(|&slot| {
            player_tank(state, slot)
                .is_some_and(|tank| !tank.dead && rects_overlap(&powerup.rect, &tank.rect))
        });
        if let Some(slot) = taker {
            let powerup = &mut state.powerups[index];
            powerup.taken = true;
            let (kind, x, y) = (powerup.kind, powerup.rect.x, powerup.rect.y);
            apply_powerup(state, slot, kind, x, y);
        }
    }
    state.powerups.retain(|powerup| !powerup.taken);

    for effect in &mut state.effects {
        effect.ms_left -= dt_ms;
    }
    state.effects.retain(|effect| effect.ms_left > 0.0);

    // Martwi wrogowie znikają, a czołgi graczy zostają do obsługi respawnu.
    state
        .tanks
        .retain(|tank| tank.side == Side::Player || !tank.dead);

    // Przegrana ma pierwszeństwo przy jednoczesnym zniszczeniu bazy i
    // ostatniego wroga.
    if is_game_over(state) {
        state.phase = Phase::Gameover;
        state.phase_ms = 0.0;
        state.sounds.push("game-over");
    } else if is_stage_cleared(state) {
        state.phase = Phase::Cleared;
        state.phase_ms = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solo_ma_dokladnie_jeden_slot_gracza() {
        let state = create_game_state(0, 1);
        assert_eq!(state.players.len(), 1);
        assert_eq!(state.players[0].lives, crate::constants::PLAYER_LIVES);
        assert_eq!(state.players[0].score, 0);
        assert_eq!(state.players[0].tank_id, 1);
        assert_eq!(state.players[0].spawn_x, crate::constants::PLAYER_SPAWN_X);
        // Czołg gracza jest pierwszy na liście — kolejność decyduje o hashu replayów.
        assert_eq!(player_tank_index(&state, 0), Some(0));
    }

    #[test]
    fn total_kills_sumuje_sloty() {
        let mut state = create_game_state(0, 1);
        state.players[0].kills.basic = 3;
        state.players.push(PlayerSlot {
            tank_id: 2,
            score: 0,
            lives: 3,
            kills: Kills {
                basic: 1,
                fast: 2,
                power: 0,
                armor: 0,
            },
            controls: Controls {
                dir: None,
                shoot: false,
            },
            respawn_ms: 0.0,
            spawn_x: 0.0,
            spawn_y: 0.0,
        });
        let total = total_kills(&state);
        assert_eq!((total.basic, total.fast), (4, 2));
    }

    #[test]
    fn coop_stawia_dwoch_graczy_po_obu_stronach_orla() {
        let state = create_coop_game_state(0, 1, 2);
        assert_eq!(state.players.len(), 2);
        let p0 = player_tank(&state, 0).unwrap();
        let p1 = player_tank(&state, 1).unwrap();
        assert_eq!((p0.rect.x, p0.rect.y), crate::constants::PLAYER_SPAWNS[0]);
        assert_eq!((p1.rect.x, p1.rect.y), crate::constants::PLAYER_SPAWNS[1]);
        // Obaj dostają tarczę powitalną i są na liście czołgów przed wrogami.
        assert!(crate::tank::is_shielded(p0) && crate::tank::is_shielded(p1));
        assert_eq!(state.tanks.len(), 2);
        assert_eq!(state.next_tank_id, 3);
    }

    #[test]
    fn punkty_za_wroga_ida_do_strzelca() {
        let mut state = create_coop_game_state(0, 1, 2);
        // Wróg wstawiony ręcznie — nie czekamy na spawner.
        let enemy = crate::tank::create_tank(
            99,
            crate::tank::Side::Enemy,
            crate::tank::Kind::Basic,
            100.0,
            100.0,
            crate::geom::Dir::Down,
        );
        state.tanks.push(enemy);
        let idx = state.tanks.len() - 1;
        destroy_tank(&mut state, idx, Some(1));
        assert_eq!(state.players[0].score, 0);
        assert_eq!(state.players[1].score, 100);
        assert_eq!(state.players[1].kills.basic, 1);
        assert_eq!(total_kills(&state).basic, 1);
    }

    #[test]
    fn slot_of_tank_mapuje_wlasciciela_pocisku() {
        let state = create_coop_game_state(0, 1, 2);
        assert_eq!(slot_of_tank(&state, 1), Some(0));
        assert_eq!(slot_of_tank(&state, 2), Some(1));
        assert_eq!(slot_of_tank(&state, 99), None);
    }

    #[test]
    fn gra_trwa_dopoki_zyje_ktorykolwiek_gracz() {
        let mut state = create_coop_game_state(0, 1, 2);
        state.players[0].lives = 0;
        let idx = player_tank_index(&state, 0).unwrap();
        state.tanks[idx].dead = true;
        assert!(!is_game_over(&state));
        state.players[1].lives = 0;
        let idx = player_tank_index(&state, 1).unwrap();
        state.tanks[idx].dead = true;
        assert!(is_game_over(&state));
    }

    #[test]
    fn wyeliminowany_gracz_nie_wraca_na_kolejnej_planszy() {
        let mut state = create_coop_game_state(0, 1, 2);
        state.players[1].lives = 0;
        let idx = player_tank_index(&state, 1).unwrap();
        state.tanks[idx].dead = true;

        start_stage(&mut state, 1);

        assert!(
            player_tank(&state, 1).is_none(),
            "gracz bez żyć dostał czołg na nowej planszy"
        );
        assert!(player_tank(&state, 0).is_some_and(|tank| !tank.dead));
    }

    #[test]
    fn zniszczenie_orla_konczy_gre_mimo_zywych_graczy() {
        let mut state = create_coop_game_state(0, 1, 2);
        state.eagle_alive = false;
        assert!(is_game_over(&state));
    }
}
