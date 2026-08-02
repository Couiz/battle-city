#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Up = 0,
    Right = 1,
    Down = 2,
    Left = 3,
}

impl Dir {
    pub fn from_u8(v: u8) -> Option<Dir> {
        match v {
            0 => Some(Dir::Up),
            1 => Some(Dir::Right),
            2 => Some(Dir::Down),
            3 => Some(Dir::Left),
            _ => None,
        }
    }
}

pub fn dir_vec(dir: Dir) -> (f64, f64) {
    match dir {
        Dir::Up => (0.0, -1.0),
        Dir::Right => (1.0, 0.0),
        Dir::Down => (0.0, 1.0),
        Dir::Left => (-1.0, 0.0),
    }
}

/// Kafle jak w TILE z js/constants.js — trzymane jako u8, bo mapa to Uint8Array.
pub mod tile {
    pub const EMPTY: u8 = 0;
    pub const BRICK: u8 = 1;
    pub const STEEL: u8 = 2;
    pub const WATER: u8 = 3;
    pub const FOREST: u8 = 4;
    pub const ICE: u8 = 5;
    pub const EAGLE: u8 = 6;
}
