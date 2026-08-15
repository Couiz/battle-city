use crate::constants::{CELL, FIELD_PX};
use crate::geom::Rect;
use crate::level::{blocks_tank, tile_at, Level};

pub fn rects_overlap(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

pub fn inside_field(r: &Rect) -> bool {
    r.x >= 0.0 && r.y >= 0.0 && r.x + r.w <= FIELD_PX && r.y + r.h <= FIELD_PX
}

/// Ostatnia komórka to sufit prawej lub dolnej krawędzi minus jeden.
/// Zachowuje to ciągłe, także ułamkowe współrzędne z JavaScriptu.
pub fn cells_under(r: &Rect) -> Vec<(i32, i32)> {
    let first = ((r.x / CELL).floor() as i32, (r.y / CELL).floor() as i32);
    let last = (
        ((r.x + r.w) / CELL).ceil() as i32 - 1,
        ((r.y + r.h) / CELL).ceil() as i32 - 1,
    );
    let mut cells = Vec::new();
    for cy in first.1..=last.1 {
        for cx in first.0..=last.0 {
            cells.push((cx, cy));
        }
    }
    cells
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GridHit {
    pub cx: i32,
    pub cy: i32,
    pub tile: u8,
}

pub fn grid_hits(r: &Rect, level: &Level, blocks: fn(u8) -> bool) -> Vec<GridHit> {
    let mut hits = Vec::new();
    for (cx, cy) in cells_under(r) {
        let tile = tile_at(level, cx, cy);
        if blocks(tile) {
            hits.push(GridHit { cx, cy, tile });
        }
    }
    hits
}

pub fn tank_blocked(r: &Rect, level: &Level) -> bool {
    !inside_field(r) || !grid_hits(r, level, blocks_tank).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{BULLET_PX, CELL, FIELD_PX, TANK_PX};
    use crate::geom::{tile, Rect};
    use crate::level::{blocks_bullet, blocks_tank, parse_level};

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
    fn prostokaty_wymagaja_rzeczywistego_nachodzenia() {
        let a = Rect {
            x: 0.0,
            y: 0.0,
            w: 10.0,
            h: 10.0,
        };
        assert!(rects_overlap(
            &a,
            &Rect {
                x: 5.0,
                y: 5.0,
                w: 10.0,
                h: 10.0
            }
        ));
        assert!(!rects_overlap(
            &a,
            &Rect {
                x: 10.0,
                y: 0.0,
                w: 10.0,
                h: 10.0
            }
        ));
        assert!(!rects_overlap(
            &a,
            &Rect {
                x: 0.0,
                y: 10.0,
                w: 10.0,
                h: 10.0
            }
        ));
        assert!(!rects_overlap(
            &a,
            &Rect {
                x: -10.0,
                y: 0.0,
                w: 10.0,
                h: 10.0
            }
        ));
    }

    #[test]
    fn pole_gry_obejmuje_dokladnie_swoje_granice() {
        assert!(inside_field(&Rect {
            x: 0.0,
            y: 0.0,
            w: TANK_PX,
            h: TANK_PX
        }));
        assert!(inside_field(&Rect {
            x: FIELD_PX - TANK_PX,
            y: 0.0,
            w: TANK_PX,
            h: TANK_PX
        }));
        assert!(!inside_field(&Rect {
            x: -1.0,
            y: 0.0,
            w: TANK_PX,
            h: TANK_PX
        }));
        assert!(!inside_field(&Rect {
            x: FIELD_PX - TANK_PX + 1.0,
            y: 0.0,
            w: TANK_PX,
            h: TANK_PX
        }));
    }

    #[test]
    fn komorki_pod_prostokatem_uwzgledniaja_krawedzie_i_kolejnosc() {
        assert_eq!(
            cells_under(&Rect {
                x: 0.0,
                y: 0.0,
                w: CELL,
                h: CELL
            }),
            vec![(0, 0)]
        );
        assert_eq!(
            cells_under(&Rect {
                x: 0.0,
                y: 0.0,
                w: TANK_PX,
                h: TANK_PX
            })
            .len(),
            4
        );
        assert_eq!(
            cells_under(&Rect {
                x: CELL - BULLET_PX / 2.0,
                y: 0.0,
                w: BULLET_PX,
                h: BULLET_PX
            }),
            vec![(0, 0), (1, 0)]
        );
    }

    #[test]
    fn komorki_pod_prostokatem_uwzgledniaja_ulamkowy_ciagly_ruch() {
        assert_eq!(
            cells_under(&Rect {
                x: 48.5,
                y: 0.0,
                w: TANK_PX,
                h: CELL
            }),
            vec![(6, 0), (7, 0), (8, 0)]
        );
    }

    #[test]
    fn trafienia_siatki_filtruja_kafel_funkcja_blokowania() {
        let level = parse_level(&map_text(&[((0, 0), '#'), ((1, 0), '~')]), 1).unwrap();
        let rect = Rect {
            x: 0.0,
            y: 0.0,
            w: TANK_PX,
            h: CELL,
        };
        assert_eq!(
            grid_hits(&rect, &level, blocks_tank),
            vec![
                GridHit {
                    cx: 0,
                    cy: 0,
                    tile: tile::BRICK
                },
                GridHit {
                    cx: 1,
                    cy: 0,
                    tile: tile::WATER
                },
            ]
        );
        assert_eq!(
            grid_hits(&rect, &level, blocks_bullet),
            vec![GridHit {
                cx: 0,
                cy: 0,
                tile: tile::BRICK
            }]
        );
    }

    #[test]
    fn blokada_czolgu_zalezy_od_typu_kafla() {
        for (character, expected) in [
            ('#', true),
            ('@', true),
            ('~', true),
            ('%', false),
            ('-', false),
            (' ', false),
        ] {
            let level = parse_level(&map_text(&[((4, 4), character)]), 1).unwrap();
            let rect = Rect {
                x: 4.0 * CELL,
                y: 4.0 * CELL,
                w: CELL,
                h: CELL,
            };
            assert_eq!(tank_blocked(&rect, &level), expected, "kafel '{character}'");
        }
    }

    #[test]
    fn blokada_czolgu_obejmuje_granice_i_baze() {
        let level = parse_level(&map_text(&[]), 1).unwrap();
        assert!(tank_blocked(
            &Rect {
                x: -1.0,
                y: 0.0,
                w: TANK_PX,
                h: TANK_PX
            },
            &level
        ));
        assert!(tank_blocked(
            &Rect {
                x: 12.0 * CELL,
                y: 24.0 * CELL,
                w: CELL,
                h: CELL
            },
            &level
        ));
    }
}
