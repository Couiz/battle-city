#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::CELL;
    use crate::geom::tile;

    fn map_text(overrides: &[((usize, usize), char)]) -> String {
        let mut rows = vec![vec![' '; 26]; 26];
        for row in &mut rows[24..26] {
            row[12] = 'E';
            row[13] = 'E';
        }
        for &((cx, cy), value) in overrides {
            rows[cy][cx] = value;
        }
        rows.into_iter()
            .map(|row| row.into_iter().collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn parser_czyta_wszystkie_rodzaje_kafli() {
        let level = parse_level(
            &map_text(&[
                ((0, 0), '#'),
                ((1, 0), '@'),
                ((2, 0), '~'),
                ((3, 0), '%'),
                ((4, 0), '-'),
            ]),
            1,
        )
        .unwrap();
        assert_eq!(tile_at(&level, 0, 0), tile::BRICK);
        assert_eq!(tile_at(&level, 1, 0), tile::STEEL);
        assert_eq!(tile_at(&level, 2, 0), tile::WATER);
        assert_eq!(tile_at(&level, 3, 0), tile::FOREST);
        assert_eq!(tile_at(&level, 4, 0), tile::ICE);
        assert_eq!(tile_at(&level, 5, 0), tile::EMPTY);
        assert_eq!(level.stage, 1);
    }

    #[test]
    fn parser_odrzuca_zla_liczbe_wierszy() {
        let short = map_text(&[])
            .split('\n')
            .take(25)
            .collect::<Vec<_>>()
            .join("\n");
        assert!(parse_level(&short, 7)
            .unwrap_err()
            .contains("plansza 7: mapa ma 25 wierszy"));
    }

    #[test]
    fn parser_odrzuca_zla_dlugosc_wiersza() {
        let mut rows: Vec<_> = map_text(&[]).split('\n').map(str::to_owned).collect();
        rows[3].truncate(25);
        assert!(parse_level(&rows.join("\n"), 4)
            .unwrap_err()
            .contains("plansza 4: wiersz 3"));
    }

    #[test]
    fn parser_odrzuca_nieznany_znak_i_wskazuje_pozycje() {
        let error = parse_level(&map_text(&[((5, 6), 'X')]), 9).unwrap_err();
        assert!(error.contains("plansza 9") && error.contains("'X'") && error.contains("(5, 6)"));
    }

    #[test]
    fn parser_wymaga_dokladnie_jednego_bloku_bazy_dwa_na_dwa() {
        assert!(parse_level(&map_text(&[((12, 24), ' ')]), 2)
            .unwrap_err()
            .contains("baza"));
    }

    #[test]
    fn poza_plansza_kafel_zachowuje_sie_jak_stal() {
        let level = parse_level(&map_text(&[]), 1).unwrap();
        assert_eq!(tile_at(&level, -1, 0), tile::STEEL);
        assert_eq!(tile_at(&level, 26, 0), tile::STEEL);
        assert_eq!(tile_at(&level, 0, 26), tile::STEEL);
    }

    #[test]
    fn blokowanie_tanka_i_pocisku_jest_zgodne_z_tabela_terenu() {
        let terrain = [
            tile::EMPTY,
            tile::BRICK,
            tile::STEEL,
            tile::WATER,
            tile::FOREST,
            tile::ICE,
            tile::EAGLE,
        ];
        assert_eq!(
            terrain.map(blocks_tank),
            [false, true, true, true, false, false, true]
        );
        assert_eq!(
            terrain.map(blocks_bullet),
            [false, true, true, false, false, false, true]
        );
    }

    #[test]
    fn cegla_znika_po_trafieniu_a_stal_tylko_z_uprawnieniem() {
        let mut level = parse_level(&map_text(&[((3, 3), '#'), ((4, 3), '@')]), 1).unwrap();
        assert!(destroy_cell(&mut level, 3, 3, false));
        assert_eq!(tile_at(&level, 3, 3), tile::EMPTY);
        assert!(!destroy_cell(&mut level, 4, 3, false));
        assert_eq!(tile_at(&level, 4, 3), tile::STEEL);
        assert!(destroy_cell(&mut level, 4, 3, true));
        assert_eq!(tile_at(&level, 4, 3), tile::EMPTY);
    }

    #[test]
    fn woda_las_i_lod_sa_niezniszczalne() {
        let mut level =
            parse_level(&map_text(&[((1, 1), '~'), ((2, 1), '%'), ((3, 1), '-')]), 1).unwrap();
        for cx in [1, 2, 3] {
            assert!(!destroy_cell(&mut level, cx, 1, true));
        }
    }

    #[test]
    fn poza_plansza_destroy_cell_zwraca_false() {
        let mut level = parse_level(&map_text(&[]), 1).unwrap();
        assert!(!destroy_cell(&mut level, -1, 0, true));
        assert!(!destroy_cell(&mut level, 26, 0, true));
        assert!(!destroy_cell(&mut level, 0, 26, true));
    }

    #[test]
    fn set_tile_i_eagle_cells_operuja_na_tych_samych_wspolrzednych() {
        let mut level = parse_level(&map_text(&[]), 1).unwrap();
        assert_eq!(
            eagle_cells(&level),
            vec![(12, 24), (13, 24), (12, 25), (13, 25)]
        );
        set_tile(&mut level, 0, 0, tile::STEEL);
        assert_eq!(tile_at(&level, 0, 0), tile::STEEL);
    }

    #[test]
    fn cell_rect_przelicza_komorke_na_piksele() {
        assert_eq!(
            cell_rect(2, 3),
            crate::geom::Rect {
                x: 2.0 * CELL,
                y: 3.0 * CELL,
                w: CELL,
                h: CELL
            }
        );
    }

    fn ring() -> Vec<((usize, usize), char)> {
        [
            (11, 23),
            (12, 23),
            (13, 23),
            (14, 23),
            (11, 24),
            (14, 24),
            (11, 25),
            (14, 25),
        ]
        .into_iter()
        .map(|point| (point, '#'))
        .collect()
    }

    #[test]
    fn mur_bazy_jest_wyznaczony_dokladnie_i_nie_zawiera_orla() {
        let level = parse_level(&map_text(&ring()), 1).unwrap();
        assert_eq!(
            level.wall_cells,
            vec![
                (11, 23),
                (12, 23),
                (13, 23),
                (14, 23),
                (11, 24),
                (14, 24),
                (11, 25),
                (14, 25)
            ]
        );
        assert!(level
            .wall_cells
            .iter()
            .all(|&(cx, cy)| tile_at(&level, cx, cy) != tile::EAGLE));
    }

    #[test]
    fn cegla_w_pasie_ale_nie_stykajaca_sie_z_oslona_nie_jest_murem() {
        let mut overrides = ring();
        overrides.extend([((10, 22), '#'), ((15, 22), '@')]);
        let level = parse_level(&map_text(&overrides), 1).unwrap();
        assert!(!level.wall_cells.contains(&(10, 22)));
        assert!(!level.wall_cells.contains(&(15, 22)));
    }

    #[test]
    fn mur_bazy_obejmuje_stal_i_pomija_puste_komorki_oraz_wode() {
        let level = parse_level(
            &map_text(&[
                ((11, 23), '@'),
                ((12, 23), '#'),
                ((13, 23), '~'),
                ((14, 23), ' '),
            ]),
            1,
        )
        .unwrap();
        assert_eq!(level.wall_cells, vec![(11, 23), (12, 23)]);
    }

    #[test]
    fn mur_bazy_pochodzi_z_nietknietej_mapy() {
        let mut level = parse_level(&map_text(&ring()), 1).unwrap();
        let before = level.wall_cells.clone();
        let (cx, cy) = level.wall_cells[0];
        assert!(destroy_cell(&mut level, cx, cy, false));
        assert_eq!(tile_at(&level, cx, cy), tile::EMPTY);
        assert_eq!(level.wall_cells, before);
    }
}
use std::collections::HashSet;

use crate::constants::{CELL, GRID};
use crate::geom::{tile, Rect};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Level {
    pub stage: u32,
    pub cells: Vec<u8>,
    /// Mur osłony bazy wyliczony z nietkniętej mapy.
    pub wall_cells: Vec<(i32, i32)>,
}

pub fn blocks_tank(t: u8) -> bool {
    matches!(t, tile::BRICK | tile::STEEL | tile::WATER | tile::EAGLE)
}

pub fn blocks_bullet(t: u8) -> bool {
    matches!(t, tile::BRICK | tile::STEEL | tile::EAGLE)
}

fn char_to_tile(c: char) -> Option<u8> {
    match c {
        ' ' => Some(tile::EMPTY),
        '#' => Some(tile::BRICK),
        '@' => Some(tile::STEEL),
        '~' => Some(tile::WATER),
        '%' => Some(tile::FOREST),
        '-' => Some(tile::ICE),
        'E' => Some(tile::EAGLE),
        _ => None,
    }
}

pub fn parse_level(text: &str, stage: u32) -> Result<Level, String> {
    let rows: Vec<&str> = text.split('\n').collect();
    if rows.len() != GRID as usize {
        return Err(format!(
            "plansza {stage}: mapa ma {} wierszy, oczekiwano {GRID}",
            rows.len()
        ));
    }

    let mut cells = vec![tile::EMPTY; (GRID * GRID) as usize];
    for (cy, row) in rows.iter().enumerate() {
        let length = row.chars().count();
        if length != GRID as usize {
            return Err(format!(
                "plansza {stage}: wiersz {cy} ma {length} znaków, oczekiwano {GRID}"
            ));
        }
        for (cx, c) in row.chars().enumerate() {
            let t = char_to_tile(c).ok_or_else(|| {
                format!("plansza {stage}: nieznany znak '{c}' na pozycji ({cx}, {cy})")
            })?;
            cells[cy * GRID as usize + cx] = t;
        }
    }

    let mut level = Level {
        stage,
        cells,
        wall_cells: Vec::new(),
    };
    validate_eagle(&level, stage)?;
    level.wall_cells = compute_wall_cells(&level);
    Ok(level)
}

fn validate_eagle(level: &Level, stage: u32) -> Result<(), String> {
    let found = eagle_cells(level);
    if found.len() != 4 {
        return Err(format!(
            "plansza {stage}: baza musi zajmować dokładnie 4 komórki, znaleziono {}",
            found.len()
        ));
    }

    let (min_x, max_x) = found
        .iter()
        .map(|&(cx, _)| cx)
        .fold((GRID, 0), |(min, max), x| (min.min(x), max.max(x)));
    let (min_y, max_y) = found
        .iter()
        .map(|&(_, cy)| cy)
        .fold((GRID, 0), |(min, max), y| (min.min(y), max.max(y)));
    let unique_x = found
        .iter()
        .map(|&(cx, _)| cx)
        .collect::<HashSet<_>>()
        .len();
    let unique_y = found
        .iter()
        .map(|&(_, cy)| cy)
        .collect::<HashSet<_>>()
        .len();
    if unique_x != 2 || unique_y != 2 || max_x - min_x != 1 || max_y - min_y != 1 {
        return Err(format!(
            "plansza {stage}: baza musi być spójnym blokiem 2×2"
        ));
    }
    Ok(())
}

pub fn tile_at(level: &Level, cx: i32, cy: i32) -> u8 {
    if cx < 0 || cy < 0 || cx >= GRID || cy >= GRID {
        return tile::STEEL;
    }
    level.cells[(cy * GRID + cx) as usize]
}

pub fn set_tile(level: &mut Level, cx: i32, cy: i32, t: u8) {
    if cx < 0 || cy < 0 || cx >= GRID || cy >= GRID {
        return;
    }
    level.cells[(cy * GRID + cx) as usize] = t;
}

/// Zwraca true, jeśli komórka faktycznie zniknęła.
pub fn destroy_cell(level: &mut Level, cx: i32, cy: i32, can_break_steel: bool) -> bool {
    if cx < 0 || cy < 0 || cx >= GRID || cy >= GRID {
        return false;
    }
    let t = tile_at(level, cx, cy);
    if t == tile::BRICK || (t == tile::STEEL && can_break_steel) {
        set_tile(level, cx, cy, tile::EMPTY);
        return true;
    }
    false
}

pub fn eagle_cells(level: &Level) -> Vec<(i32, i32)> {
    let mut cells = Vec::new();
    for cy in 0..GRID {
        for cx in 0..GRID {
            if tile_at(level, cx, cy) == tile::EAGLE {
                cells.push((cx, cy));
            }
        }
    }
    cells
}

pub fn cell_rect(cx: i32, cy: i32) -> Rect {
    Rect {
        x: cx as f64 * CELL,
        y: cy as f64 * CELL,
        w: CELL,
        h: CELL,
    }
}

const EAGLE_WALL_MARGIN: i32 = 2;

/// Rozrost 4-spójny przez cegłę i stal w ograniczonym pasie wokół bazy.
fn compute_wall_cells(level: &Level) -> Vec<(i32, i32)> {
    let eagle = eagle_cells(level);
    if eagle.is_empty() {
        return Vec::new();
    }
    let min_x = (eagle.iter().map(|&(cx, _)| cx).min().unwrap() - EAGLE_WALL_MARGIN).max(0);
    let max_x = (eagle.iter().map(|&(cx, _)| cx).max().unwrap() + EAGLE_WALL_MARGIN).min(GRID - 1);
    let min_y = (eagle.iter().map(|&(_, cy)| cy).min().unwrap() - EAGLE_WALL_MARGIN).max(0);
    let max_y = (eagle.iter().map(|&(_, cy)| cy).max().unwrap() + EAGLE_WALL_MARGIN).min(GRID - 1);
    let bounds = (min_x, max_x, min_y, max_y);
    let mut found = HashSet::new();
    let mut queue = Vec::new();

    for &(cx, cy) in &eagle {
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx - 1, cy);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx + 1, cy);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx, cy - 1);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx, cy + 1);
    }
    let mut index = 0;
    while index < queue.len() {
        let (cx, cy) = queue[index];
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx - 1, cy);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx + 1, cy);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx, cy - 1);
        visit_wall_cell(level, &mut found, &mut queue, bounds, cx, cy + 1);
        index += 1;
    }
    queue.sort_by_key(|&(cx, cy)| (cy, cx));
    queue
}

fn visit_wall_cell(
    level: &Level,
    found: &mut HashSet<(i32, i32)>,
    queue: &mut Vec<(i32, i32)>,
    (min_x, max_x, min_y, max_y): (i32, i32, i32, i32),
    cx: i32,
    cy: i32,
) {
    if found.contains(&(cx, cy)) || cx < min_x || cx > max_x || cy < min_y || cy > max_y {
        return;
    }
    if !matches!(tile_at(level, cx, cy), tile::BRICK | tile::STEEL) {
        return;
    }
    found.insert((cx, cy));
    queue.push((cx, cy));
}
