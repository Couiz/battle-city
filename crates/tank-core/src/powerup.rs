use crate::constants::{
    CELL, CLOCK_FREEZE_MS, GRID, POWERUP_POINTS, SCORE_POPUP_MS, SHIELD_MS, SHOVEL_MS, TANK_PX,
};
use crate::game::{destroy_tank, player_tank_index, Effect, EffectKind, GameState};
use crate::geom::{tile, Rect};
use crate::level::{set_tile, tile_at, Level};
use crate::rng::Mulberry32;
use crate::tank::{give_shield, upgrade_tank, Side};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerupKind {
    Star,
    Grenade,
    Helmet,
    Clock,
    Shovel,
    TankUp,
}

impl PowerupKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Star => "star",
            Self::Grenade => "grenade",
            Self::Helmet => "helmet",
            Self::Clock => "clock",
            Self::Shovel => "shovel",
            Self::TankUp => "tank",
        }
    }
}

pub const POWERUP_KINDS: [PowerupKind; 6] = [
    PowerupKind::Star,
    PowerupKind::Grenade,
    PowerupKind::Helmet,
    PowerupKind::Clock,
    PowerupKind::Shovel,
    PowerupKind::TankUp,
];

#[derive(Clone, Debug, PartialEq)]
pub struct Powerup {
    pub kind: PowerupKind,
    pub rect: Rect,
    pub taken: bool,
}

fn create_powerup(kind: PowerupKind, x: f64, y: f64) -> Powerup {
    Powerup {
        kind,
        rect: Rect {
            x,
            y,
            w: TANK_PX,
            h: TANK_PX,
        },
        taken: false,
    }
}

pub fn random_powerup_spot(level: &Level, rng: &mut Mulberry32) -> Option<(f64, f64)> {
    for _ in 0..500 {
        let cx = (rng.next() * (GRID - 2) as f64).floor() as i32;
        let cy = (rng.next() * (GRID - 2) as f64).floor() as i32;
        let fits = [(0, 0), (1, 0), (0, 1), (1, 1)]
            .into_iter()
            .all(|(dx, dy)| {
                matches!(
                    tile_at(level, cx + dx, cy + dy),
                    tile::EMPTY | tile::FOREST | tile::ICE
                )
            });
        if fits {
            return Some((cx as f64 * CELL, cy as f64 * CELL));
        }
    }
    None
}

pub(crate) fn draw_powerup(level: &Level, rng: &mut Mulberry32) -> Option<Powerup> {
    // Rodzaj losujemy przed miejscem także wtedy, gdy 500 prób nie znajdzie
    // wolnego pola. Ta kolejność jest częścią deterministycznego śladu RNG.
    let kind_index = (rng.next() * POWERUP_KINDS.len() as f64).floor() as usize;
    let kind = POWERUP_KINDS[kind_index];
    let (x, y) = random_powerup_spot(level, rng)?;
    Some(create_powerup(kind, x, y))
}

pub fn drop_powerup(state: &mut GameState, rng: &mut Mulberry32) -> Option<Powerup> {
    let powerup = draw_powerup(&state.level, rng)?;
    state.powerups.clear();
    state.powerups.push(powerup.clone());
    Some(powerup)
}

pub fn apply_powerup(state: &mut GameState, slot: usize, kind: PowerupKind, x: f64, y: f64) {
    // Premia i jej efekt powstają przed skutkiem bonusu. Dla granatu oznacza to,
    // że „500” poprzedza na liście wybuchy i punkty zniszczonych wrogów.
    state.players[slot].score += POWERUP_POINTS;
    state.effects.push(Effect {
        kind: EffectKind::Score,
        value: POWERUP_POINTS,
        x,
        y,
        ms_left: SCORE_POPUP_MS,
    });

    match kind {
        PowerupKind::Star => {
            if let Some(index) = player_tank_index(state, slot) {
                upgrade_tank(&mut state.tanks[index]);
            }
        }
        PowerupKind::Grenade => {
            let targets: Vec<_> = state
                .tanks
                .iter()
                .enumerate()
                .filter_map(|(index, tank)| {
                    (tank.side == Side::Enemy && !tank.dead && tank.spawn_blink_ms <= 0.0)
                        .then_some(index)
                })
                .collect();
            // Rosnąco, bo kolejność par Boom/Score trafia do hasha stanu.
            for index in targets {
                destroy_tank(state, index, Some(slot));
            }
        }
        PowerupKind::Helmet => {
            if let Some(index) = player_tank_index(state, slot) {
                give_shield(&mut state.tanks[index], SHIELD_MS);
            }
        }
        PowerupKind::Clock => {
            state.freeze_ms = CLOCK_FREEZE_MS;
            for tank in &mut state.tanks {
                if tank.side == Side::Enemy && !tank.dead {
                    tank.frozen_ms = CLOCK_FREEZE_MS;
                }
            }
        }
        PowerupKind::Shovel => {
            // Kolejna łopata tylko odnawia czas. Nowa migawka zapisałaby stal
            // pierwszej łopaty jako stan pierwotny i mur nie wróciłby do mapy.
            if state.shovel_ms <= 0.0 {
                state.shovel_restore = Some(
                    state
                        .level
                        .wall_cells
                        .iter()
                        .map(|&(cx, cy)| (cx, cy, tile_at(&state.level, cx, cy)))
                        .collect(),
                );
            }
            let wall_cells = state.level.wall_cells.clone();
            for (cx, cy) in wall_cells {
                set_tile(&mut state.level, cx, cy, tile::STEEL);
            }
            state.shovel_ms = SHOVEL_MS;
        }
        PowerupKind::TankUp => state.players[slot].lives += 1,
    }

    state.sounds.push(if kind == PowerupKind::TankUp {
        "extra-life"
    } else {
        "powerup-take"
    });
}

pub fn update_shovel(state: &mut GameState, dt_ms: f64) {
    if state.shovel_ms <= 0.0 {
        return;
    }
    state.shovel_ms = (state.shovel_ms - dt_ms).max(0.0);
    if state.shovel_ms > 0.0 {
        return;
    }
    if let Some(restore) = state.shovel_restore.take() {
        for (cx, cy, saved_tile) in restore {
            set_tile(&mut state.level, cx, cy, saved_tile);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bonus_zalicza_sie_temu_kto_go_podniosl() {
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        apply_powerup(&mut state, 1, PowerupKind::TankUp, 40.0, 40.0);
        assert_eq!(state.players[1].score, crate::constants::POWERUP_POINTS);
        assert_eq!(state.players[1].lives, crate::constants::PLAYER_LIVES + 1);
        assert_eq!(state.players[0].score, 0);
        assert_eq!(state.players[0].lives, crate::constants::PLAYER_LIVES);
    }

    #[test]
    fn gwiazdka_ulepsza_tylko_czolg_zbierajacego() {
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        apply_powerup(&mut state, 0, PowerupKind::Star, 40.0, 40.0);
        assert_eq!(crate::game::player_tank(&state, 0).unwrap().tier, 1);
        assert_eq!(crate::game::player_tank(&state, 1).unwrap().tier, 0);
    }

    #[test]
    fn granat_zalicza_zabojstwa_zbierajacemu() {
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        for id in [50, 51] {
            state.tanks.push(crate::tank::create_tank(
                id,
                crate::tank::Side::Enemy,
                crate::tank::Kind::Basic,
                100.0,
                40.0,
                crate::geom::Dir::Down,
            ));
        }
        apply_powerup(&mut state, 1, PowerupKind::Grenade, 40.0, 40.0);
        assert_eq!(state.players[1].kills.basic, 2);
        assert_eq!(state.players[0].kills.basic, 0);
    }

    #[test]
    fn granat_niszczy_wrogow_w_kolejnosci_rosnacych_indeksow() {
        // Kolejność par Boom/Score w `state.effects` jest częścią hasha stanu,
        // więc musi odpowiadać kolejności czołgów w `state.tanks`, tak jak w JS.
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        let positions = [100.0, 200.0, 300.0];
        for (offset, x) in positions.iter().enumerate() {
            state.tanks.push(crate::tank::create_tank(
                50 + offset as u32,
                crate::tank::Side::Enemy,
                crate::tank::Kind::Basic,
                *x,
                40.0,
                crate::geom::Dir::Down,
            ));
        }

        apply_powerup(&mut state, 0, PowerupKind::Grenade, 40.0, 40.0);

        let kill_scores: Vec<f64> = state
            .effects
            .iter()
            .filter(|effect| effect.kind == EffectKind::Score && effect.value != POWERUP_POINTS)
            .map(|effect| effect.x)
            .collect();
        assert_eq!(
            kill_scores,
            positions.to_vec(),
            "punkty za zniszczone czołgi muszą lecieć w kolejności rosnących indeksów"
        );
    }
}
