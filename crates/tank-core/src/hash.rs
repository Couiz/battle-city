use crate::game::{EffectKind, GameState, Phase};
use crate::powerup::PowerupKind;
use crate::tank::{Kind, Side};

fn push_u32(buf: &mut Vec<u8>, value: u32) {
    buf.extend_from_slice(&value.to_le_bytes());
}

fn push_i32(buf: &mut Vec<u8>, value: i32) {
    buf.extend_from_slice(&value.to_le_bytes());
}

fn push_f64(buf: &mut Vec<u8>, value: f64) {
    if value == 0.0 {
        buf.extend_from_slice(&0_u64.to_le_bytes());
    } else {
        buf.extend_from_slice(&value.to_bits().to_le_bytes());
    }
}

fn push_bool(buf: &mut Vec<u8>, value: bool) {
    buf.push(u8::from(value));
}

fn push_string(buf: &mut Vec<u8>, value: &str) {
    let length =
        u8::try_from(value.len()).expect("kanoniczny napis nie może przekroczyć 255 bajtów");
    buf.push(length);
    buf.extend_from_slice(value.as_bytes());
}

fn phase_value(phase: Phase) -> u8 {
    match phase {
        Phase::Playing => 0,
        Phase::Cleared => 1,
        Phase::Gameover => 2,
    }
}

fn side_value(side: Side) -> u8 {
    match side {
        Side::Player => 0,
        Side::Enemy => 1,
    }
}

fn tank_kind_value(kind: Kind) -> u8 {
    match kind {
        Kind::Player => 0,
        Kind::Basic => 1,
        Kind::Fast => 2,
        Kind::Power => 3,
        Kind::Armor => 4,
    }
}

fn powerup_kind_value(kind: PowerupKind) -> u8 {
    match kind {
        PowerupKind::Star => 0,
        PowerupKind::Grenade => 1,
        PowerupKind::Helmet => 2,
        PowerupKind::Clock => 3,
        PowerupKind::Shovel => 4,
        PowerupKind::TankUp => 5,
    }
}

fn effect_kind_value(kind: EffectKind) -> u8 {
    match kind {
        EffectKind::Boom => 0,
        EffectKind::BigBoom => 1,
        EffectKind::Score => 2,
    }
}

pub fn state_hash(state: &GameState) -> u64 {
    let mut bytes = Vec::new();

    push_u32(&mut bytes, state.players[0].score);
    push_i32(&mut bytes, state.players[0].lives);
    push_bool(&mut bytes, state.eagle_alive);
    bytes.push(phase_value(state.phase));
    push_f64(&mut bytes, state.elapsed_ms);
    push_f64(&mut bytes, state.phase_ms);
    push_f64(&mut bytes, state.freeze_ms);
    push_f64(&mut bytes, state.shovel_ms);
    push_bool(&mut bytes, state.pending_powerup);
    push_f64(&mut bytes, state.players[0].respawn_ms);

    bytes.extend_from_slice(&state.level.cells);

    let kills = crate::game::total_kills(state);
    push_u32(&mut bytes, kills.basic);
    push_u32(&mut bytes, kills.fast);
    push_u32(&mut bytes, kills.power);
    push_u32(&mut bytes, kills.armor);

    push_u32(&mut bytes, state.tanks.len() as u32);
    for tank in &state.tanks {
        bytes.push(side_value(tank.side));
        bytes.push(tank_kind_value(tank.kind));
        push_f64(&mut bytes, tank.rect.x);
        push_f64(&mut bytes, tank.rect.y);
        bytes.push(tank.dir as u8);
        bytes.push(tank.move_dir.map_or(0xff, |dir| dir as u8));
        push_bool(&mut bytes, tank.moving);
        bytes.push(tank.tread_phase);
        push_f64(&mut bytes, tank.tread_ms);
        push_bool(&mut bytes, tank.slide.is_some());
        if let Some(slide) = tank.slide {
            bytes.push(slide.dir as u8);
            push_f64(&mut bytes, slide.ms_left);
        }
        push_bool(&mut bytes, tank.dead);
        bytes.push(tank.tier);
        push_f64(&mut bytes, tank.shield_ms);
        push_f64(&mut bytes, tank.frozen_ms);
        push_i32(&mut bytes, tank.armor_hits);
        push_bool(&mut bytes, tank.flashing);
        push_f64(&mut bytes, tank.spawn_blink_ms);
        push_f64(&mut bytes, tank.ai_turn_ms);
    }

    push_u32(&mut bytes, state.bullets.len() as u32);
    for bullet in &state.bullets {
        push_f64(&mut bytes, bullet.rect.x);
        push_f64(&mut bytes, bullet.rect.y);
        bytes.push(bullet.dir as u8);
        bytes.push(bullet.power);
        bytes.push(side_value(bullet.side));
    }

    push_u32(&mut bytes, state.powerups.len() as u32);
    for powerup in &state.powerups {
        bytes.push(powerup_kind_value(powerup.kind));
        push_f64(&mut bytes, powerup.rect.x);
        push_f64(&mut bytes, powerup.rect.y);
    }

    push_u32(&mut bytes, state.effects.len() as u32);
    for effect in &state.effects {
        bytes.push(effect_kind_value(effect.kind));
        push_u32(&mut bytes, effect.value);
        push_f64(&mut bytes, effect.x);
        push_f64(&mut bytes, effect.y);
        push_f64(&mut bytes, effect.ms_left);
    }

    push_u32(&mut bytes, state.sounds.len() as u32);
    for sound in &state.sounds {
        push_string(&mut bytes, sound);
    }

    push_u32(&mut bytes, state.spawner.spawned_count as u32);
    push_f64(&mut bytes, state.spawner.cooldown_ms);
    let remaining_queue = &state.spawner.queue[state.spawner.spawned_count..];
    push_u32(&mut bytes, remaining_queue.len() as u32);
    for &kind in remaining_queue {
        bytes.push(tank_kind_value(kind));
    }

    // Rozszerzenie co-opowe. Warunek jest tu po to, żeby w solo (dokładnie
    // jeden gracz) nie dołożyć ani jednego bajtu — złote replaye solo są
    // wyrocznią i ich strumień musi zostać bitowo identyczny.
    if state.players.len() > 1 {
        for player in state.players.iter().skip(1) {
            push_u32(&mut bytes, player.score);
            push_i32(&mut bytes, player.lives);
            push_f64(&mut bytes, player.respawn_ms);
        }
        // Hashowane wyżej sumy zestrzeleń nie mówią, komu trafienie przypisano,
        // a tally na `StageCleared` jest per gracz. Dlatego przydział idzie do
        // strumienia jawnie, razem ze slotem 0.
        for player in &state.players {
            push_u32(&mut bytes, player.kills.basic);
            push_u32(&mut bytes, player.kills.fast);
            push_u32(&mut bytes, player.kills.power);
            push_u32(&mut bytes, player.kills.armor);
        }
    }

    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::push_f64;

    use super::state_hash;
    use crate::game::{create_coop_game_state, create_game_state};

    /// Wartość policzona z kodu sprzed dopisania per-graczowych zestrzeleń.
    /// Złote replaye solo są wyrocznią, więc ta stała nie ma prawa się ruszyć.
    const SOLO_GOLDEN_HASH: u64 = 8075373808404330341;

    #[test]
    fn coop_hash_distinguishes_kill_allocation() {
        // Obie sumy per rodzaj są identyczne (1 basic, 1 power) i oba wyniki
        // punktowe zostają zerowe — różni się wyłącznie to, komu przypisano
        // które zestrzelenie.
        let mut a = create_coop_game_state(0, 1, 2);
        a.players[0].kills.basic = 1;
        a.players[1].kills.power = 1;

        let mut b = create_coop_game_state(0, 1, 2);
        b.players[0].kills.power = 1;
        b.players[1].kills.basic = 1;

        assert_eq!(
            crate::game::total_kills(&a),
            crate::game::total_kills(&b),
            "kontrprzykład wymaga identycznych sum per rodzaj",
        );
        assert_ne!(state_hash(&a), state_hash(&b));
    }

    #[test]
    fn solo_hash_stays_bitwise_stable() {
        let state = create_game_state(0, 1);
        assert_eq!(state_hash(&state), SOLO_GOLDEN_HASH);
    }

    #[test]
    fn canonical_f64_normalizes_both_zero_signs() {
        let mut positive = Vec::new();
        let mut negative = Vec::new();
        push_f64(&mut positive, 0.0);
        push_f64(&mut negative, -0.0);
        assert_eq!(positive, [0; 8]);
        assert_eq!(negative, positive);
    }
}
