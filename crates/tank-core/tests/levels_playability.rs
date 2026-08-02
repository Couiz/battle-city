use std::collections::{HashSet, VecDeque};

use tank_core::constants::{CELL, ENEMY_SPAWNS, GRID, PLAYER_SPAWN};
use tank_core::geom::tile;
use tank_core::level::{blocks_tank, eagle_cells, parse_level, tile_at, Level};
use tank_core::levels_data::STAGE_MAPS;

const MIN_REACHABLE_RATIO: f64 = 0.85;

fn blocked_for_tank(level: &Level, cx: i32, cy: i32) -> bool {
    for dx in 0..2 {
        for dy in 0..2 {
            if matches!(
                tile_at(level, cx + dx, cy + dy),
                tile::STEEL | tile::WATER | tile::EAGLE
            ) {
                return true;
            }
        }
    }
    false
}

fn reachable_windows(level: &Level, start: (i32, i32)) -> HashSet<(i32, i32)> {
    let mut seen = HashSet::new();
    let mut queue = VecDeque::from([start]);
    while let Some((cx, cy)) = queue.pop_front() {
        if !seen.insert((cx, cy)) {
            continue;
        }
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let (nx, ny) = (cx + dx, cy + dy);
            if nx >= 0
                && ny >= 0
                && nx + 1 < GRID
                && ny + 1 < GRID
                && !blocked_for_tank(level, nx, ny)
            {
                queue.push_back((nx, ny));
            }
        }
    }
    seen
}

fn reaches_eagle(level: &Level) -> bool {
    let target = eagle_cells(level)[0];
    let mut seen = HashSet::new();
    let mut queue: VecDeque<_> = ENEMY_SPAWNS
        .iter()
        .map(|&(x, y)| ((x / CELL) as i32, (y / CELL) as i32))
        .filter(|&(cx, cy)| !blocked_for_tank(level, cx, cy))
        .collect();
    while let Some((cx, cy)) = queue.pop_front() {
        if !seen.insert((cx, cy)) {
            continue;
        }
        if cx <= target.0 + 1 && cx + 1 >= target.0 && cy + 2 >= target.1 && cy < target.1 {
            return true;
        }
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let (nx, ny) = (cx + dx, cy + dy);
            if nx >= 0
                && ny >= 0
                && nx + 1 < GRID
                && ny + 1 < GRID
                && !blocked_for_tank(level, nx, ny)
            {
                queue.push_back((nx, ny));
            }
        }
    }
    false
}

fn each_level(mut check: impl FnMut(usize, &Level)) {
    for (index, source) in STAGE_MAPS.iter().enumerate() {
        let level = parse_level(source, (index + 1) as u32)
            .unwrap_or_else(|error| panic!("plansza {}: {error}", index + 1));
        check(index, &level);
    }
}

#[test]
fn pozycja_startowa_gracza_jest_pusta_na_kazdej_planszy() {
    each_level(|index, level| {
        let start = (
            (PLAYER_SPAWN.0 / CELL) as i32,
            (PLAYER_SPAWN.1 / CELL) as i32,
        );
        for dx in 0..2 {
            for dy in 0..2 {
                assert_eq!(
                    tile_at(level, start.0 + dx, start.1 + dy),
                    tile::EMPTY,
                    "plansza {}: zajety start gracza",
                    index + 1
                );
            }
        }
    });
}

#[test]
fn punkty_startu_wrogow_nie_sa_zablokowane_na_zadnej_planszy() {
    each_level(|index, level| {
        for &(x, y) in &ENEMY_SPAWNS {
            let (cx, cy) = ((x / CELL) as i32, (y / CELL) as i32);
            for dx in 0..2 {
                for dy in 0..2 {
                    assert!(
                        !blocks_tank(tile_at(level, cx + dx, cy + dy)),
                        "plansza {}: zajety start wroga ({cx}, {cy})",
                        index + 1
                    );
                }
            }
        }
    });
}

#[test]
fn kazda_plansza_ma_dojazd_dwa_na_dwa_od_wrogow_do_bazy() {
    each_level(|index, level| {
        assert!(
            reaches_eagle(level),
            "plansza {}: brak drogi od wrogow do bazy",
            index + 1
        );
    });
}

#[test]
fn gracz_dojezdza_do_kazdego_punktu_startu_wrogow() {
    each_level(|index, level| {
        let start = (
            (PLAYER_SPAWN.0 / CELL) as i32,
            (PLAYER_SPAWN.1 / CELL) as i32,
        );
        let seen = reachable_windows(level, start);
        for &(x, y) in &ENEMY_SPAWNS {
            let enemy_start = ((x / CELL) as i32, (y / CELL) as i32);
            assert!(
                seen.contains(&enemy_start),
                "plansza {}: gracz nie dojedzie do startu wroga {enemy_start:?}",
                index + 1
            );
        }
    });
}

#[test]
fn zadna_plansza_nie_ma_duzego_odcietego_obszaru() {
    each_level(|index, level| {
        let mut open = 0;
        for cy in 0..GRID - 1 {
            for cx in 0..GRID - 1 {
                if !blocked_for_tank(level, cx, cy) {
                    open += 1;
                }
            }
        }
        let start = (
            (PLAYER_SPAWN.0 / CELL) as i32,
            (PLAYER_SPAWN.1 / CELL) as i32,
        );
        let reachable = reachable_windows(level, start).len();
        let ratio = reachable as f64 / open as f64;
        assert!(
            ratio >= MIN_REACHABLE_RATIO,
            "plansza {}: osiagalne {reachable}/{open} ({:.1}%), wymagane {}%",
            index + 1,
            ratio * 100.0,
            MIN_REACHABLE_RATIO * 100.0
        );
    });
}

#[test]
fn oslona_bazy_jest_szczelna_na_kazdej_planszy() {
    each_level(|index, level| {
        assert!(
            !level.wall_cells.is_empty(),
            "plansza {}: baza bez oslony",
            index + 1
        );
        for (cx, cy) in eagle_cells(level) {
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let (nx, ny) = (cx + dx, cy + dy);
                if nx < 0 || ny < 0 || nx >= GRID || ny >= GRID {
                    continue;
                }
                assert!(
                    matches!(
                        tile_at(level, nx, ny),
                        tile::BRICK | tile::STEEL | tile::EAGLE
                    ),
                    "plansza {}: dziura w oslonie bazy ({nx}, {ny})",
                    index + 1
                );
            }
        }
    });
}

#[test]
fn zadna_plansza_nie_jest_kopia_innej() {
    let unique: HashSet<_> = STAGE_MAPS.iter().copied().collect();
    assert_eq!(unique.len(), STAGE_MAPS.len());
}
