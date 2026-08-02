use crate::collision::tank_blocked;
use crate::constants::{
    spawn_interval_ms, AI_SHOOT_CHANCE, AI_TARGET_BIAS, AI_TURN_MAX_MS, AI_TURN_MIN_MS, CELL,
    ENEMIES_PER_STAGE, ENEMY_SPAWNS, FLASHING_INDEXES, MAX_ENEMIES_ON_FIELD, SPAWN_BLINK_MS,
    TANK_PX,
};
use crate::geom::{dir_vec, Dir, Rect};
use crate::level::Level;
use crate::rng::Mulberry32;
use crate::tank::{create_tank, first_tank_overlap, Kind, Side, Tank};

#[derive(Clone, Debug)]
pub struct Spawner {
    pub queue: Vec<Kind>,
    pub spawned_count: usize,
    pub cooldown_ms: f64,
    pub interval_ms: f64,
    /// Ostatni użyty punkt; cykl zwiększa indeks przed kolejnym spawnem.
    pub spawn_point_index: usize,
}

pub fn build_queue(mix: &[(&str, u32)], rng: &mut Mulberry32) -> Vec<Kind> {
    let mut queue = Vec::new();
    for &(kind, count) in mix {
        let kind = Kind::from_str(kind).expect("nieznany rodzaj wroga w mieszance");
        for _ in 0..count {
            queue.push(kind);
        }
    }

    assert!(
        queue.len() == ENEMIES_PER_STAGE,
        "mieszanka wrogów sumuje się do {}, oczekiwano {}",
        queue.len(),
        ENEMIES_PER_STAGE,
    );

    for i in (1..queue.len()).rev() {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        queue.swap(i, j);
    }
    queue
}

/// Tworzy spawner dla konkretnego numeru etapu.
///
/// Numer etapu jest obowiązkowy; stara dwuargumentowa sygnatura JS nie ma
/// odpowiednika, który mógłby po cichu utworzyć interwał `NaN`.
///
/// ```compile_fail
/// use tank_core::enemy_ai::create_spawner;
/// use tank_core::rng::Mulberry32;
///
/// let mut rng = Mulberry32::new(1);
/// let _ = create_spawner(&[("basic", 20)], &mut rng);
/// ```
pub fn create_spawner(mix: &[(&str, u32)], stage_number: u32, rng: &mut Mulberry32) -> Spawner {
    Spawner {
        queue: build_queue(mix, rng),
        spawned_count: 0,
        cooldown_ms: 0.0,
        interval_ms: spawn_interval_ms(stage_number),
        // Tak jak w $E37C: pierwszy użyty indeks to 1, czyli środek planszy.
        spawn_point_index: 0,
    }
}

pub fn remaining_enemies(spawner: &Spawner, tanks: &[Tank]) -> usize {
    let pending = spawner.queue.len() - spawner.spawned_count;
    let alive = tanks
        .iter()
        .filter(|tank| tank.side == Side::Enemy && !tank.dead)
        .count();
    pending + alive
}

pub fn try_spawn(
    spawner: &mut Spawner,
    level: &Level,
    tanks: &[Tank],
    _rng: &mut Mulberry32,
    dt_ms: f64,
    next_id: &mut u32,
) -> Option<Tank> {
    spawner.cooldown_ms -= dt_ms;
    if spawner.spawned_count >= spawner.queue.len() || spawner.cooldown_ms > 0.0 {
        return None;
    }
    let alive = tanks
        .iter()
        .filter(|tank| tank.side == Side::Enemy && !tank.dead)
        .count();
    if alive >= MAX_ENEMIES_ON_FIELD {
        return None;
    }

    let next_index = (spawner.spawn_point_index + 1) % ENEMY_SPAWNS.len();
    let point = ENEMY_SPAWNS[next_index];
    let rect = Rect {
        x: point.0,
        y: point.1,
        w: TANK_PX,
        h: TANK_PX,
    };
    // Zajęty punkt nie przesuwa cyklu; kolejny tick ponawia ten sam punkt.
    if tank_blocked(&rect, level) || first_tank_overlap(&rect, tanks, None).is_some() {
        return None;
    }
    spawner.spawn_point_index = next_index;

    let kind = spawner.queue[spawner.spawned_count];
    spawner.spawned_count += 1;
    spawner.cooldown_ms = spawner.interval_ms;

    let id = *next_id;
    *next_id += 1;
    let mut tank = create_tank(id, Side::Enemy, kind, point.0, point.1, Dir::Down);
    tank.spawn_blink_ms = SPAWN_BLINK_MS;
    tank.flashing = FLASHING_INDEXES.contains(&spawner.spawned_count);
    tank.ai_turn_ms = 0.0;
    Some(tank)
}

fn can_go(tank: &Tank, level: &Level, dir: Dir) -> bool {
    let (vx, vy) = dir_vec(dir);
    let probe = Rect {
        x: tank.rect.x + vx * CELL / 2.0,
        y: tank.rect.y + vy * CELL / 2.0,
        w: TANK_PX,
        h: TANK_PX,
    };
    // JS przekazuje do sondy tylko badany czołg i jednocześnie go wyklucza.
    !tank_blocked(&probe, level)
}

pub fn choose_direction(tank: &Tank, level: &Level, target: &Rect, rng: &mut Mulberry32) -> Dir {
    let mut towards = Vec::new();
    if target.y > tank.rect.y {
        towards.push(Dir::Down);
    }
    if target.y < tank.rect.y {
        towards.push(Dir::Up);
    }
    if target.x > tank.rect.x {
        towards.push(Dir::Right);
    }
    if target.x < tank.rect.x {
        towards.push(Dir::Left);
    }

    let preferred: Vec<_> = towards
        .into_iter()
        .filter(|&dir| can_go(tank, level, dir))
        .collect();
    let available: Vec<_> = [Dir::Up, Dir::Right, Dir::Down, Dir::Left]
        .into_iter()
        .filter(|&dir| can_go(tank, level, dir))
        .collect();

    // Krótki obieg jest częścią kontraktu RNG: pusty `preferred` nie losuje biasu.
    if !preferred.is_empty() && rng.next() < AI_TARGET_BIAS {
        let index = (rng.next() * preferred.len() as f64).floor() as usize;
        return preferred[index % preferred.len()];
    }
    if !available.is_empty() {
        let index = (rng.next() * available.len() as f64).floor() as usize;
        return available[index % available.len()];
    }
    tank.dir
}

pub fn update_enemy_ai(
    tank: &mut Tank,
    level: &Level,
    target: &Rect,
    rng: &mut Mulberry32,
    dt_ms: f64,
) -> bool {
    if tank.dead || tank.frozen_ms > 0.0 || tank.spawn_blink_ms > 0.0 {
        tank.move_dir = None;
        return false;
    }

    tank.ai_turn_ms -= dt_ms;
    let stuck = tank.move_dir.is_some() && !tank.moving;
    if stuck || tank.ai_turn_ms <= 0.0 || tank.move_dir.is_none() {
        tank.move_dir = Some(choose_direction(tank, level, target, rng));
        tank.ai_turn_ms = AI_TURN_MIN_MS + rng.next() * (AI_TURN_MAX_MS - AI_TURN_MIN_MS);
    }

    // Oryginał wykonuje dokładnie jedno losowanie strzału na aktywny tick.
    rng.next() < AI_SHOOT_CHANCE
}
