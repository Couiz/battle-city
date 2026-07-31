# Rdzeń tank-core w Rust + gra solo na WASM — plan implementacji (etap A)

> **Uwaga: stałe i opis AI w tym planie są sprzed korekty fizyki NES z 2026-07-31**
> (plan `2026-07-31-nes-physics-constants.md`). Wartości podane niżej (prędkości,
> tarcza, interwał spawnu, szansa strzału) są nieaktualne — przy wykonaniu bierz je
> z `js/constants.js` i sekcji `physics` w `tests/fidelity-manifest.json`.
> `hasLineOfFire` już nie istnieje: AI strzela czysto 1/32 na klatkę, jak w oryginale.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Przenieść całą logikę gry Tank 1990 z JavaScriptu do deterministycznego crate'a Rust `tank-core`, potwierdzić wierność portu złotymi replayami i uruchomić grę solo na tym rdzeniu skompilowanym do WASM.

**Architecture:** Czysta symulacja krokowa w `crates/tank-core` (zero I/O, seedowany RNG, f64 z semantyką liczbową JS), kompilowana natywnie (testy, przyszły serwer) i przez wasm-pack do `pkg/` (klient). Klient JS zostaje rendererem; adapter `js/core.js` wystawia dotychczasowy interfejs `game.js` na WASM.

**Tech Stack:** Rust stable (edition 2021), wasm-bindgen + serde-wasm-bindgen (tylko za featurem `wasm`), wasm-pack, Node ≥ 18 (testy JS i narzędzia), czysty JS ES modules w przeglądarce.

**Kontekst wieloetapowy:** To plan etapu A speca `docs/superpowers/specs/2026-07-31-multiplayer-coop-design.md`. Etap B (protokół + serwer `tank-server`) i etap C (netcode klienta: pokoje, predykcja) dostaną osobne plany po ukończeniu tego.

## Global Constraints

- Wierność portu jest wymogiem nadrzędnym: semantyka liczbowa JS na f64 (pomocnik `js_round`, normalizacja `-0`), zachowane short-circuity wywołań RNG, zachowana kolejność iteracji. Złote replaye JS↔Rust muszą dawać **identyczne** hashe.
- `tank-core` w domyślnym feature bez żadnych zależności; `wasm-bindgen`/`serde`/`serde-wasm-bindgen`/`serde_bytes` wyłącznie za featurem `wasm`.
- Stały tick: `TICK_MS = 1000.0 / 60.0` (f64, dokładnie jak `1000 / 60` w JS).
- Komentarze w kodzie i komunikaty commitów po polsku (konwencja repo). Identyfikatory po angielsku.
- Na maszynie nie ma cargo ani wasm-pack — Task 1 instaluje toolchain. Node 22 jest dostępny.
- Testy JS: `npm test` (node --test). Testy Rust: `cargo test --manifest-path crates/tank-core/Cargo.toml`.
- Pliki źródłowe JS wymienione w zadaniach portu są **specyfikacją zachowania** — przy każdej wątpliwości rozstrzyga kod JS, nie intuicja.
- `pkg/` (wynik wasm-pack) jest artefaktem budowania — trafia do `.gitignore`, nie do repo.
- Bazą planu jest main **po scaleniu** gałęzi `worktree-battle-city-fidelity` (commit `651645e`): logika zawiera efekt `score` (wyskakująca liczba punktów, stała `SCORE_POPUP_MS`), mapy w `js/levels-data.js` są wersją wierną oryginałowi, a warstwa prezentacji ma geometrię 256×224 i moduły `js/sprites/`. Testy wierności (`tests/fidelity.test.js` + manifest) nie dotykają logiki i muszą przechodzić po każdym zadaniu integracyjnym.

---

### Task 1: Toolchain Rust i szkielet workspace

**Files:**
- Create: `Cargo.toml` (root, workspace)
- Create: `crates/tank-core/Cargo.toml`
- Create: `crates/tank-core/src/lib.rs`
- Modify: `.gitignore` (utwórz — repo go nie ma)

**Interfaces:**
- Consumes: —
- Produces: kompilujący się crate `tank_core` z modułami dodawanymi w kolejnych zadaniach; polecenie testowe `cargo test --manifest-path crates/tank-core/Cargo.toml`.

- [ ] **Step 1: Zainstaluj Rust (brak na maszynie)**

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
cargo --version
```

Oczekiwane: `cargo 1.x` (stable). W kolejnych krokach zakładaj `source "$HOME/.cargo/env"` w każdej sesji.

- [ ] **Step 2: Utwórz workspace i crate**

`Cargo.toml` (root):

```toml
[workspace]
members = ["crates/tank-core"]
resolver = "2"
```

`crates/tank-core/Cargo.toml`:

```toml
[package]
name = "tank-core"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
```

`crates/tank-core/src/lib.rs`:

```rust
//! Deterministyczna symulacja Tank 1990. Zero I/O — czysta funkcja tick.

#[cfg(test)]
mod smoke {
    #[test]
    fn crate_kompiluje_sie() {
        assert_eq!(2 + 2, 4);
    }
}
```

`.gitignore` (root):

```
target/
pkg/
node_modules/
```

- [ ] **Step 3: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: `1 passed`

- [ ] **Step 4: Commit**

```bash
git add Cargo.toml crates .gitignore
git commit -m "feat: szkielet workspace Rust z crate tank-core"
```

---

### Task 2: Stałe, typy geometryczne i RNG mulberry32

**Files:**
- Create: `crates/tank-core/src/constants.rs`
- Create: `crates/tank-core/src/geom.rs`
- Create: `crates/tank-core/src/math.rs`
- Create: `crates/tank-core/src/rng.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/constants.js` (źródło wartości — przenieś wszystkie 1:1)

**Interfaces:**
- Consumes: —
- Produces:
  - `constants::*` — wszystkie stałe z `js/constants.js` jako `f64`/`i32`/`u32` (patrz kod niżej).
  - `geom::{Rect, Dir, dir_vec}` — `Rect {x,y,w,h: f64}`; `Dir {Up=0, Right=1, Down=2, Left=3}` z `Dir::from_u8(u8) -> Option<Dir>`; `dir_vec(Dir) -> (f64, f64)`.
  - `geom::tile` — stałe kafli `EMPTY=0, BRICK=1, STEEL=2, WATER=3, FOREST=4, ICE=5, EAGLE=6` (u8).
  - `math::js_round(f64) -> f64` — semantyka `Math.round` z JS.
  - `rng::Mulberry32` — `new(seed: u32)`, `next(&mut self) -> f64` w `[0,1)`.

- [ ] **Step 1: Wygeneruj wektory testowe RNG z Node**

Ta implementacja JS będzie też używana w rejestratorze replayów (Task 11) — zapisz ją od razu jako moduł `tools/mulberry32.mjs`:

```js
// Deterministyczny PRNG współdzielony przez rejestrator replayów (JS)
// i testy zgodności — implementacja lustrzana istnieje w tank-core (rng.rs).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
```

Wygeneruj bity pierwszych wartości dla dwóch seedów:

```bash
node -e '
import("./tools/mulberry32.mjs").then(({ mulberry32 }) => {
  for (const seed of [1, 123456789]) {
    const r = mulberry32(seed);
    const out = [];
    for (let i = 0; i < 4; i += 1) {
      const b = new ArrayBuffer(8);
      new DataView(b).setFloat64(0, r());
      out.push("0x" + new DataView(b).getBigUint64(0).toString(16));
    }
    console.log(seed, out.join(" "));
  }
});'
```

Zapisz wypisane wartości — wkleisz je do testu w Step 2 w miejsce `WSTAW_WARTOSC_Z_NODE`.

- [ ] **Step 2: Napisz failujące testy**

W `crates/tank-core/src/rng.rs` (sekcja testów) i `math.rs`:

```rust
// rng.rs — testy
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zgodnosc_bitowa_z_mulberry32_js() {
        // Wartości wygenerowane z tools/mulberry32.mjs (Task 2 Step 1); jeśli
        // Twój przebieg Node wypisze inne, wygrywa wynik z Node — popraw stałe.
        let mut r = Mulberry32::new(1);
        for expected in [
            0x3fe410fd5e600000u64, 0x3f66693920000000, 0x3fe0e0d89d600000, 0x3fef64c4ffa00000,
        ] {
            assert_eq!(r.next().to_bits(), expected);
        }
        let mut r = Mulberry32::new(123456789);
        for expected in [
            0x3fd07fa4bf800000u64, 0x3fef1090ace00000, 0x3fe9216837400000, 0x3fca6399d8000000,
        ] {
            assert_eq!(r.next().to_bits(), expected);
        }
    }

    #[test]
    fn zakres_zero_jeden() {
        let mut r = Mulberry32::new(7);
        for _ in 0..1000 {
            let v = r.next();
            assert!((0.0..1.0).contains(&v));
        }
    }
}

// math.rs — testy
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_round_jak_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);  // JS: połówki ku +∞, inaczej niż f64::round
        assert_eq!(js_round(2.4), 2.0);
        assert_eq!(js_round(-2.6), -3.0);
        assert_eq!(js_round(0.49999999999999994), 0.0); // krawędź podwójnego zaokrąglenia
        assert_eq!(js_round(-0.5), 0.0);
    }
}
```

- [ ] **Step 3: Uruchom testy — mają failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: błąd kompilacji (brak `Mulberry32`, `js_round`).

- [ ] **Step 4: Implementacja**

`crates/tank-core/src/rng.rs`:

```rust
/// Mulberry32 — lustrzane odwzorowanie tools/mulberry32.mjs.
/// `Math.imul` z JS to mnożenie u32 z zawijaniem, `>>> 0` to po prostu typ u32.
pub struct Mulberry32 {
    state: u32,
}

impl Mulberry32 {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    pub fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}
```

`crates/tank-core/src/math.rs`:

```rust
use crate::constants::SNAP_STEP;

/// Math.round z JS: połówki ku +∞. floor(x + 0.5) z korektą krawędzi,
/// na której samo dodanie 0.5 zaokrągliłoby w górę (0.49999999999999994).
pub fn js_round(x: f64) -> f64 {
    let r = (x + 0.5).floor();
    if r - x > 0.5 { r - 1.0 } else { r }
}

pub fn snap_axis(value: f64) -> f64 {
    js_round(value / SNAP_STEP) * SNAP_STEP
}
```

`crates/tank-core/src/geom.rs`:

```rust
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
```

`crates/tank-core/src/constants.rs` — wszystkie wartości z `js/constants.js` (stałe czysto prezentacyjne — kolory, wymiary canvasu, czasy ekranów — zostają w JS i NIE są przenoszone):

```rust
pub const CELL: f64 = 8.0;
pub const GRID: i32 = 26;
pub const FIELD_PX: f64 = 208.0;
pub const TANK_PX: f64 = 16.0;
pub const BULLET_PX: f64 = 4.0;

pub const TICK_MS: f64 = 1000.0 / 60.0;

pub const STAGE_COUNT: u32 = 35;
pub const ENEMIES_PER_STAGE: usize = 20;
pub const MAX_ENEMIES_ON_FIELD: usize = 4;
pub const PLAYER_LIVES: i32 = 3;

pub const PLAYER_SPAWN: (f64, f64) = (8.0 * CELL, 24.0 * CELL);
pub const ENEMY_SPAWNS: [(f64, f64); 3] = [(0.0, 0.0), (12.0 * CELL, 0.0), (24.0 * CELL, 0.0)];

pub const POWERUP_POINTS: u32 = 500;
// Jak długo nad wrakiem (albo bonusem) wisi biała liczba punktów.
pub const SCORE_POPUP_MS: f64 = 600.0;

pub const BULLET_SPEED: f64 = 0.18;
pub const BULLET_SPEED_FAST: f64 = 0.27;
pub const ICE_SLIDE_MS: f64 = 250.0;
pub const SNAP_STEP: f64 = CELL;
pub const TREAD_MS: f64 = 60.0;

pub const MAX_TIER: u8 = 3;
pub const SHIELD_MS: f64 = 10000.0;
pub const SPAWN_SHIELD_MS: f64 = 3000.0;
pub const RESPAWN_DELAY_MS: f64 = 1000.0;
pub const ARMOR_HITS: i32 = 4;
pub const CLOCK_FREEZE_MS: f64 = 8000.0;
pub const SHOVEL_MS: f64 = 20000.0;

// Numery kolejnych wrogów (od 1), którzy upuszczają bonus.
pub const FLASHING_INDEXES: [usize; 3] = [4, 11, 18];
pub const SPAWN_BLINK_MS: f64 = 1000.0;
pub const SPAWN_INTERVAL_MS: f64 = 3000.0;
pub const AI_TURN_MIN_MS: f64 = 500.0;
pub const AI_TURN_MAX_MS: f64 = 2500.0;
pub const AI_SHOOT_CHANCE: f64 = 0.02;
pub const AI_TARGET_BIAS: f64 = 0.6;
```

W `lib.rs` zadeklaruj moduły:

```rust
pub mod constants;
pub mod geom;
pub mod math;
pub mod rng;
```

- [ ] **Step 5: Testy przechodzą**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: PASS (wszystkie).

- [ ] **Step 6: Commit**

```bash
git add crates/tank-core/src tools/mulberry32.mjs
git commit -m "feat(core): typy, stałe i RNG mulberry32 zgodny z JS"
```

---

### Task 3: Plansze — parser, kafle, mur bazy

**Files:**
- Create: `crates/tank-core/src/level.rs`
- Modify: `crates/tank-core/src/lib.rs` (dopisz `pub mod level;`)
- Reference: `js/level.js` (specyfikacja zachowania), `tests/level.test.js` (specyfikacja testów)

**Interfaces:**
- Consumes: `geom::tile`, `constants::{CELL, GRID}`
- Produces:
  - `level::Level { stage: u32, cells: Vec<u8> /* 676 */, wall_cells: Vec<(i32, i32)> }`
  - `level::parse_level(text: &str, stage: u32) -> Result<Level, String>`
  - `level::tile_at(&Level, cx: i32, cy: i32) -> u8` (poza planszą → `tile::STEEL`)
  - `level::set_tile(&mut Level, cx: i32, cy: i32, tile: u8)`
  - `level::destroy_cell(&mut Level, cx: i32, cy: i32, can_break_steel: bool) -> bool`
  - `level::eagle_cells(&Level) -> Vec<(i32, i32)>`
  - `level::blocks_tank(u8) -> bool`, `level::blocks_bullet(u8) -> bool`

- [ ] **Step 1: Sportuj testy z `tests/level.test.js`**

Przeczytaj `tests/level.test.js` i przenieś **każdy** przypadek `test(...)` do `#[cfg(test)] mod tests` w `level.rs` — ten plik jest kompletną listą przypadków. Wzorzec portu (dwa przykłady napisane od zachowania w `js/level.js`):

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::tile;

    // Minimalna poprawna mapa: pusta plansza z bazą 2×2 na dole.
    fn simple_map() -> String {
        let mut rows: Vec<String> = (0..26).map(|_| " ".repeat(26)).collect();
        rows[24].replace_range(12..14, "EE");
        rows[25].replace_range(12..14, "EE");
        rows.join("\n")
    }

    #[test]
    fn tile_at_poza_plansza_zwraca_stal() {
        let level = parse_level(&simple_map(), 1).unwrap();
        assert_eq!(tile_at(&level, -1, 0), tile::STEEL);
        assert_eq!(tile_at(&level, 26, 0), tile::STEEL);
        assert_eq!(tile_at(&level, 0, 26), tile::STEEL);
    }

    #[test]
    fn destroy_cell_niszczy_cegle_a_stal_tylko_z_uprawnieniem() {
        let mut level = parse_level(&simple_map(), 1).unwrap();
        set_tile(&mut level, 3, 3, tile::BRICK);
        set_tile(&mut level, 4, 3, tile::STEEL);
        assert!(destroy_cell(&mut level, 3, 3, false));
        assert_eq!(tile_at(&level, 3, 3), tile::EMPTY);
        assert!(!destroy_cell(&mut level, 4, 3, false));
        assert!(destroy_cell(&mut level, 4, 3, true));
    }
}
```

- [ ] **Step 2: Testy failują**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: błąd kompilacji (brak modułu `level`).

- [ ] **Step 3: Implementacja — port `js/level.js` funkcja po funkcji**

```rust
use crate::constants::GRID;
use crate::geom::tile;

pub struct Level {
    pub stage: u32,
    pub cells: Vec<u8>,
    /// Mur osłony bazy wyliczony z nietkniętej mapy (patrz compute_wall_cells).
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
        return Err(format!("plansza {stage}: mapa ma {} wierszy, oczekiwano {GRID}", rows.len()));
    }
    let mut cells = vec![0u8; (GRID * GRID) as usize];
    for (cy, row) in rows.iter().enumerate() {
        if row.chars().count() != GRID as usize {
            return Err(format!(
                "plansza {stage}: wiersz {cy} ma {} znaków, oczekiwano {GRID}",
                row.chars().count()
            ));
        }
        for (cx, c) in row.chars().enumerate() {
            let t = char_to_tile(c)
                .ok_or_else(|| format!("plansza {stage}: nieznany znak '{c}' na pozycji ({cx}, {cy})"))?;
            cells[cy * GRID as usize + cx] = t;
        }
    }
    let mut level = Level { stage, cells, wall_cells: Vec::new() };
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
    let xs: Vec<i32> = found.iter().map(|c| c.0).collect();
    let ys: Vec<i32> = found.iter().map(|c| c.1).collect();
    let (min_x, max_x) = (*xs.iter().min().unwrap(), *xs.iter().max().unwrap());
    let (min_y, max_y) = (*ys.iter().min().unwrap(), *ys.iter().max().unwrap());
    let unique = |v: &[i32]| { let mut s = v.to_vec(); s.sort(); s.dedup(); s.len() };
    if unique(&xs) != 2 || unique(&ys) != 2 || max_x - min_x != 1 || max_y - min_y != 1 {
        return Err(format!("plansza {stage}: baza musi być spójnym blokiem 2×2"));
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

const EAGLE_WALL_MARGIN: i32 = 2;

/// Rozrost 4-spójny przez cegłę i stal w pasie EAGLE_WALL_MARGIN wokół orła,
/// zarodkowany komórkami stykającymi się z blokiem bazy. Wynik posortowany
/// wierszami — identycznie jak computeWallCells w js/level.js.
fn compute_wall_cells(level: &Level) -> Vec<(i32, i32)> {
    let eagle = eagle_cells(level);
    if eagle.is_empty() {
        return Vec::new();
    }
    let min_x = (eagle.iter().map(|c| c.0).min().unwrap() - EAGLE_WALL_MARGIN).max(0);
    let max_x = (eagle.iter().map(|c| c.0).max().unwrap() + EAGLE_WALL_MARGIN).min(GRID - 1);
    let min_y = (eagle.iter().map(|c| c.1).min().unwrap() - EAGLE_WALL_MARGIN).max(0);
    let max_y = (eagle.iter().map(|c| c.1).max().unwrap() + EAGLE_WALL_MARGIN).min(GRID - 1);

    let mut found = std::collections::HashSet::new();
    let mut queue: Vec<(i32, i32)> = Vec::new();

    fn visit(
        level: &Level, found: &mut std::collections::HashSet<(i32, i32)>,
        queue: &mut Vec<(i32, i32)>, bounds: (i32, i32, i32, i32), cx: i32, cy: i32,
    ) {
        let (min_x, max_x, min_y, max_y) = bounds;
        if found.contains(&(cx, cy)) { return; }
        if cx < min_x || cx > max_x || cy < min_y || cy > max_y { return; }
        let t = tile_at(level, cx, cy);
        if t != tile::BRICK && t != tile::STEEL { return; }
        found.insert((cx, cy));
        queue.push((cx, cy));
    }

    let bounds = (min_x, max_x, min_y, max_y);
    for &(cx, cy) in &eagle {
        visit(level, &mut found, &mut queue, bounds, cx - 1, cy);
        visit(level, &mut found, &mut queue, bounds, cx + 1, cy);
        visit(level, &mut found, &mut queue, bounds, cx, cy - 1);
        visit(level, &mut found, &mut queue, bounds, cx, cy + 1);
    }
    let mut i = 0;
    while i < queue.len() {
        let (cx, cy) = queue[i];
        visit(level, &mut found, &mut queue, bounds, cx - 1, cy);
        visit(level, &mut found, &mut queue, bounds, cx + 1, cy);
        visit(level, &mut found, &mut queue, bounds, cx, cy - 1);
        visit(level, &mut found, &mut queue, bounds, cx, cy + 1);
        i += 1;
    }
    queue.sort_by(|a, b| (a.1, a.0).cmp(&(b.1, b.0)));
    queue
}
```

- [ ] **Step 4: Testy przechodzą**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): parser plansz i mur bazy"
```

---

### Task 4: Dane 35 plansz generowane z levels-data.js

**Files:**
- Create: `tools/gen-levels-rs.mjs`
- Create: `crates/tank-core/src/levels_data.rs` (wygenerowany — commitowany do repo)
- Modify: `crates/tank-core/src/lib.rs` (dopisz `pub mod levels_data;`)

**Interfaces:**
- Consumes: `js/levels-data.js` (`STAGE_MAPS: string[]`, `STAGE_ENEMY_MIX: {basic?,fast?,power?,armor?}[]`)
- Produces:
  - `levels_data::STAGE_MAPS: [&str; 35]`
  - `levels_data::STAGE_ENEMY_MIX: [&[(Kind, u32)]; 35]` — pary w **kolejności kluczy z obiektu JS** (o tej kolejności decyduje `Object.entries` w `buildQueue`, więc musi być zachowana bit w bit).
  - `Kind` importowany z `tank::Kind` — Task 4 definiuje go zapowiedzianie w `levels_data.rs`? NIE: `Kind` powstaje w Task 6. Żeby uniknąć zależności wstecz, generator emituje pary `(&str, u32)`; konwersję na `Kind` robi `build_queue` w Task 8.

- [ ] **Step 1: Napisz generator**

`tools/gen-levels-rs.mjs`:

```js
// Generuje crates/tank-core/src/levels_data.rs z js/levels-data.js.
// Uruchamiaj po każdej zmianie danych plansz: node tools/gen-levels-rs.mjs
import { writeFileSync } from 'node:fs';
import { STAGE_MAPS, STAGE_ENEMY_MIX } from '../js/levels-data.js';

const maps = STAGE_MAPS.map((m, i) => `    // Plansza ${i + 1}\n    "${m.replaceAll('\n', '\\n')}",`).join('\n');
const mixes = STAGE_ENEMY_MIX.map((mix) => {
  const pairs = Object.entries(mix).map(([kind, count]) => `("${kind}", ${count})`).join(', ');
  return `    &[${pairs}],`;
}).join('\n');

const out = `//! PLIK GENEROWANY przez tools/gen-levels-rs.mjs — nie edytuj ręcznie.
//! Źródłem prawdy jest js/levels-data.js.

pub static STAGE_MAPS: [&str; ${STAGE_MAPS.length}] = [
${maps}
];

/// Pary (rodzaj, liczba) w kolejności kluczy z obiektu JS — buildQueue
/// iteruje Object.entries, więc kolejność wpływa na wynik tasowania.
pub static STAGE_ENEMY_MIX: [&[(&str, u32)]; ${STAGE_ENEMY_MIX.length}] = [
${mixes}
];
`;
writeFileSync(new URL('../crates/tank-core/src/levels_data.rs', import.meta.url), out);
console.log(`zapisano ${STAGE_MAPS.length} plansz`);
```

- [ ] **Step 2: Napisz failujący test w `levels_data.rs`... (test dopisz do pliku po wygenerowaniu — generator nadpisuje całość, więc test umieść w `lib.rs`)**

W `lib.rs`:

```rust
#[cfg(test)]
mod levels_data_tests {
    use crate::level::parse_level;
    use crate::levels_data::{STAGE_MAPS, STAGE_ENEMY_MIX};

    #[test]
    fn wszystkie_mapy_parsuja_sie() {
        for (i, map) in STAGE_MAPS.iter().enumerate() {
            parse_level(map, (i + 1) as u32)
                .unwrap_or_else(|e| panic!("plansza {}: {e}", i + 1));
        }
    }

    #[test]
    fn kazda_mieszanka_sumuje_sie_do_20() {
        for (i, mix) in STAGE_ENEMY_MIX.iter().enumerate() {
            let total: u32 = mix.iter().map(|(_, n)| n).sum();
            assert_eq!(total, 20, "plansza {}", i + 1);
        }
    }
}
```

- [ ] **Step 3: Uruchom generator i testy**

```bash
node tools/gen-levels-rs.mjs
cargo test --manifest-path crates/tank-core/Cargo.toml
```

Expected: `zapisano 35 plansz`, potem PASS.

- [ ] **Step 4: Commit**

```bash
git add tools/gen-levels-rs.mjs crates/tank-core/src
git commit -m "feat(core): dane 35 plansz generowane z levels-data.js"
```

---

### Task 5: Kolizje

**Files:**
- Create: `crates/tank-core/src/collision.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/collision.js`, `tests/collision.test.js`

**Interfaces:**
- Consumes: `geom::Rect`, `level::{Level, tile_at, blocks_tank}`, `constants::{CELL, FIELD_PX}`
- Produces:
  - `collision::rects_overlap(&Rect, &Rect) -> bool`
  - `collision::inside_field(&Rect) -> bool`
  - `collision::cells_under(&Rect) -> Vec<(i32, i32)>`
  - `collision::GridHit { cx: i32, cy: i32, tile: u8 }`
  - `collision::grid_hits(&Rect, &Level, fn(u8) -> bool) -> Vec<GridHit>`
  - `collision::tank_blocked(&Rect, &Level) -> bool`

- [ ] **Step 1: Sportuj wszystkie przypadki z `tests/collision.test.js`** (plik = kompletna lista; wzorzec jak w Task 3)

- [ ] **Step 2: Testy failują** — Run: `cargo test ...` Expected: błąd kompilacji.

- [ ] **Step 3: Implementacja — port 1:1 `js/collision.js`**

```rust
use crate::constants::{CELL, FIELD_PX};
use crate::geom::Rect;
use crate::level::{blocks_tank, tile_at, Level};

pub fn rects_overlap(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

pub fn inside_field(r: &Rect) -> bool {
    r.x >= 0.0 && r.y >= 0.0 && r.x + r.w <= FIELD_PX && r.y + r.h <= FIELD_PX
}

/// Ostatnia komórka to "sufit prawej/dolnej krawędzi minus 1" — działa dla
/// ułamkowych współrzędnych, jak w js/collision.js.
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

pub struct GridHit {
    pub cx: i32,
    pub cy: i32,
    pub tile: u8,
}

pub fn grid_hits(r: &Rect, level: &Level, blocks: fn(u8) -> bool) -> Vec<GridHit> {
    let mut hits = Vec::new();
    for (cx, cy) in cells_under(r) {
        let t = tile_at(level, cx, cy);
        if blocks(t) {
            hits.push(GridHit { cx, cy, tile: t });
        }
    }
    hits
}

pub fn tank_blocked(r: &Rect, level: &Level) -> bool {
    if !inside_field(r) {
        return true;
    }
    !grid_hits(r, level, blocks_tank).is_empty()
}
```

(`firstTankOverlap` przenosi się do Task 6 — potrzebuje typu `Tank`.)

- [ ] **Step 4: Testy przechodzą** — Run: `cargo test ...` Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): kolizje siatki i prostokątów"
```

---

### Task 6: Czołg — encja i ruch

**Files:**
- Create: `crates/tank-core/src/tank.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/entities/tank.js`, `tests/tank-move.test.js`

**Interfaces:**
- Consumes: `collision::*`, `level::*`, `math::{snap_axis}`, `geom::*`, `constants::*`
- Produces:
  - `tank::Side { Player, Enemy }` (Copy, PartialEq)
  - `tank::Kind { Player, Basic, Fast, Power, Armor }` z `Kind::from_str(&str) -> Option<Kind>` i `Kind::as_str(&self) -> &'static str`
  - `tank::Slide { dir: Dir, ms_left: f64 }` (Copy)
  - `tank::Tank { id: u32, side, kind, rect: Rect, dir: Dir, move_dir: Option<Dir>, moving: bool, tread_phase: u8, tread_ms: f64, slide: Option<Slide>, dead: bool, tier: u8, shield_ms: f64, frozen_ms: f64, armor_hits: i32, flashing: bool, spawn_blink_ms: f64, ai_turn_ms: f64 }`
  - `tank::create_tank(id: u32, side: Side, kind: Kind, x: f64, y: f64, dir: Dir) -> Tank`
  - `tank::upgrade_tank(&mut Tank)`, `tank::give_shield(&mut Tank, ms: f64)`, `tank::is_shielded(&Tank) -> bool`, `tank::update_timers(&mut Tank, dt_ms: f64)`
  - `tank::tank_speed(&Tank) -> f64` (player 0.048, basic/power/armor 0.036, fast 0.072)
  - `tank::standing_on_ice(&Tank, &Level) -> bool`
  - `tank::first_tank_overlap(rect: &Rect, tanks: &[Tank], exclude_id: Option<u32>) -> Option<usize>` — pomija martwe i wykluczony id; zwraca indeks pierwszego nachodzącego (kolejność Vec).
  - `tank::move_tank(tanks: &mut [Tank], level: &Level, idx: usize, dt_ms: f64)`

- [ ] **Step 1: Sportuj wszystkie przypadki z `tests/tank-move.test.js`.** Przykład wzorca (od zachowania `advance` + snap):

```rust
#[test]
fn czolg_zatrzymuje_sie_dokladnie_przy_scianie() {
    let mut level = parse_level(&simple_map(), 1).unwrap();
    // ściana z cegły na kolumnach 10-11, wiersze 0-25 → x ściany = 80 px
    for cy in 0..26 { set_tile(&mut level, 10, cy, tile::BRICK); }
    let mut tanks = vec![create_tank(1, Side::Player, Kind::Player, 40.0, 64.0, Dir::Right)];
    tanks[0].move_dir = Some(Dir::Right);
    for _ in 0..120 { move_tank(&mut tanks, &level, 0, 1000.0 / 60.0); }
    // czoło czołgu (x + 16) styka się z krawędzią komórki 10 (x = 80)
    assert_eq!(tanks[0].rect.x, 64.0);
    assert!(!tanks[0].moving);
}
```

- [ ] **Step 2: Testy failują** — Run: `cargo test ...`

- [ ] **Step 3: Implementacja — port 1:1 `js/entities/tank.js`**

```rust
use crate::collision::{rects_overlap, tank_blocked};
use crate::constants::*;
use crate::geom::{dir_vec, tile, Dir, Rect};
use crate::level::{tile_at, Level};
use crate::math::snap_axis;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side { Player, Enemy }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind { Player, Basic, Fast, Power, Armor }

impl Kind {
    pub fn from_str(s: &str) -> Option<Kind> {
        match s {
            "player" => Some(Kind::Player),
            "basic" => Some(Kind::Basic),
            "fast" => Some(Kind::Fast),
            "power" => Some(Kind::Power),
            "armor" => Some(Kind::Armor),
            _ => None,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Kind::Player => "player", Kind::Basic => "basic", Kind::Fast => "fast",
            Kind::Power => "power", Kind::Armor => "armor",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Slide { pub dir: Dir, pub ms_left: f64 }

#[derive(Clone, Debug)]
pub struct Tank {
    pub id: u32,
    pub side: Side,
    pub kind: Kind,
    pub rect: Rect,
    pub dir: Dir,
    pub move_dir: Option<Dir>,
    pub moving: bool,
    pub tread_phase: u8,
    pub tread_ms: f64,
    pub slide: Option<Slide>,
    pub dead: bool,
    pub tier: u8,
    pub shield_ms: f64,
    pub frozen_ms: f64,
    pub armor_hits: i32,
    pub flashing: bool,
    pub spawn_blink_ms: f64,
    pub ai_turn_ms: f64,
}

pub fn create_tank(id: u32, side: Side, kind: Kind, x: f64, y: f64, dir: Dir) -> Tank {
    Tank {
        id, side, kind,
        rect: Rect { x, y, w: TANK_PX, h: TANK_PX },
        dir,
        move_dir: None,
        moving: false,
        tread_phase: 0,
        tread_ms: 0.0,
        slide: None,
        dead: false,
        tier: 0,
        shield_ms: 0.0,
        frozen_ms: 0.0,
        armor_hits: if kind == Kind::Armor { ARMOR_HITS } else { 1 },
        flashing: false,
        spawn_blink_ms: 0.0,
        ai_turn_ms: 0.0,
    }
}

pub fn upgrade_tank(t: &mut Tank) {
    t.tier = (t.tier + 1).min(MAX_TIER);
}

pub fn give_shield(t: &mut Tank, ms: f64) {
    t.shield_ms = t.shield_ms.max(ms);
}

pub fn is_shielded(t: &Tank) -> bool {
    t.shield_ms > 0.0
}

pub fn update_timers(t: &mut Tank, dt_ms: f64) {
    if t.shield_ms > 0.0 { t.shield_ms = (t.shield_ms - dt_ms).max(0.0); }
    if t.frozen_ms > 0.0 { t.frozen_ms = (t.frozen_ms - dt_ms).max(0.0); }
    if t.spawn_blink_ms > 0.0 { t.spawn_blink_ms = (t.spawn_blink_ms - dt_ms).max(0.0); }
}

pub fn tank_speed(t: &Tank) -> f64 {
    match t.kind {
        Kind::Player => 0.048,
        Kind::Fast => 0.072,
        Kind::Basic | Kind::Power | Kind::Armor => 0.036,
    }
}

pub fn standing_on_ice(t: &Tank, level: &Level) -> bool {
    let cx = ((t.rect.x + TANK_PX / 2.0) / CELL).floor() as i32;
    let cy = ((t.rect.y + TANK_PX / 2.0) / CELL).floor() as i32;
    tile_at(level, cx, cy) == tile::ICE
}

pub fn first_tank_overlap(rect: &Rect, tanks: &[Tank], exclude_id: Option<u32>) -> Option<usize> {
    tanks.iter().position(|t| {
        Some(t.id) != exclude_id && !t.dead && rects_overlap(rect, &t.rect)
    })
}

/// Pozycja kontaktu ze ścianą siatki — jak wallContact w JS.
/// `+ 0.0` normalizuje ewentualne -0.0 (IEEE: -0.0 + 0.0 = +0.0), tak samo
/// jak `+ 0` w JS — istotne dla bitowej zgodności hashy replayów.
fn wall_contact(next_pos: f64, size: f64, forward: bool) -> f64 {
    if forward {
        ((next_pos + size) / CELL).floor() * CELL - size + 0.0
    } else {
        (next_pos / CELL).ceil() * CELL + 0.0
    }
}

fn tank_contact(other: &Tank, size: f64, horizontal: bool, forward: bool) -> f64 {
    if forward {
        if horizontal { other.rect.x - size } else { other.rect.y - size }
    } else if horizontal {
        other.rect.x + other.rect.w
    } else {
        other.rect.y + other.rect.h
    }
}

/// Port advance z js/entities/tank.js — kroki jednopikselowe z domknięciem
/// kontaktu. Czołgi nachodzące na starcie ruchu nie blokują (patrz komentarz
/// w JS o odrodzeniu na zajętym punkcie startowym).
fn advance(tanks: &mut [Tank], level: &Level, idx: usize, dir: Dir, distance: f64) -> bool {
    let (vx, vy) = dir_vec(dir);
    let horizontal = vx != 0.0;
    let size = if horizontal { tanks[idx].rect.w } else { tanks[idx].rect.h };
    let forward = if horizontal { vx > 0.0 } else { vy > 0.0 };

    let start = tanks[idx].rect;
    let blockers: Vec<usize> = (0..tanks.len())
        .filter(|&i| i != idx && !tanks[i].dead && !rects_overlap(&start, &tanks[i].rect))
        .collect();
    let overlap_at = |tanks: &[Tank], rect: &Rect| -> Option<usize> {
        blockers.iter().copied().find(|&i| rects_overlap(rect, &tanks[i].rect))
    };

    // Dociąganie osi prostopadłej do siatki.
    let mut snapped = start;
    if horizontal { snapped.y = snap_axis(start.y); } else { snapped.x = snap_axis(start.x); }
    if !tank_blocked(&snapped, level) && overlap_at(tanks, &snapped).is_none() {
        tanks[idx].rect.x = snapped.x;
        tanks[idx].rect.y = snapped.y;
    }

    let mut moved = 0.0;
    let mut remaining = distance;
    while remaining > 0.0 {
        let step = remaining.min(1.0);
        let mut next = tanks[idx].rect;
        next.x += vx * step;
        next.y += vy * step;
        let blocked_by_wall = tank_blocked(&next, level);
        let blocking = overlap_at(tanks, &next);
        if blocked_by_wall || blocking.is_some() {
            let next_axis = if horizontal { next.x } else { next.y };
            let mut candidates: Vec<f64> = Vec::new();
            if blocked_by_wall {
                candidates.push(wall_contact(next_axis, size, forward));
            }
            if let Some(b) = blocking {
                candidates.push(tank_contact(&tanks[b], size, horizontal, forward));
            }
            let contact = if forward {
                candidates.iter().copied().fold(f64::INFINITY, f64::min)
            } else {
                candidates.iter().copied().fold(f64::NEG_INFINITY, f64::max)
            };
            let before = if horizontal { tanks[idx].rect.x } else { tanks[idx].rect.y };
            // Kontakt nigdy nie cofa czołgu za ostatnią bezpieczną pozycję.
            let clamped = if forward { before.max(contact) } else { before.min(contact) };
            if horizontal { tanks[idx].rect.x = clamped; } else { tanks[idx].rect.y = clamped; }
            moved += (clamped - before).abs();
            break;
        }
        tanks[idx].rect = next;
        moved += step;
        remaining -= step;
    }
    moved > 0.0
}

pub fn move_tank(tanks: &mut [Tank], level: &Level, idx: usize, dt_ms: f64) {
    tanks[idx].moving = false;
    if tanks[idx].dead { return; }
    if tanks[idx].frozen_ms > 0.0 || tanks[idx].spawn_blink_ms > 0.0 { return; }

    let speed = tank_speed(&tanks[idx]);
    let on_ice = standing_on_ice(&tanks[idx], level);

    if let Some(dir) = tanks[idx].move_dir {
        tanks[idx].dir = dir;
        let moving = advance(tanks, level, idx, dir, speed * dt_ms);
        tanks[idx].moving = moving;
        tanks[idx].slide = if on_ice { Some(Slide { dir, ms_left: ICE_SLIDE_MS }) } else { None };
    } else if let Some(slide) = tanks[idx].slide {
        let used = dt_ms.min(slide.ms_left);
        let moving = advance(tanks, level, idx, slide.dir, speed * used);
        tanks[idx].moving = moving;
        if let Some(s) = tanks[idx].slide.as_mut() { s.ms_left -= dt_ms; }
        let expired = tanks[idx].slide.map_or(true, |s| s.ms_left <= 0.0);
        if expired || !moving { tanks[idx].slide = None; }
    }

    if tanks[idx].moving {
        tanks[idx].tread_ms += dt_ms;
        while tanks[idx].tread_ms >= TREAD_MS {
            tanks[idx].tread_ms -= TREAD_MS;
            tanks[idx].tread_phase = if tanks[idx].tread_phase == 0 { 1 } else { 0 };
        }
    }
}
```

Uwaga: `tank_speed` używa literałów zamiast stałych `SPEED.*` — dopisz do `constants.rs`:

```rust
pub const SPEED_PLAYER: f64 = 0.048;
pub const SPEED_BASIC: f64 = 0.036;
pub const SPEED_FAST: f64 = 0.072;
```

i użyj ich w `tank_speed` (power/armor = `SPEED_BASIC`, jak w JS).

- [ ] **Step 4: Testy przechodzą** — Run: `cargo test ...` Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): ruch czołgu z dociąganiem do siatki i lodem"
```

---

### Task 7: Pociski

**Files:**
- Create: `crates/tank-core/src/bullet.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/entities/bullet.js`, `tests/bullet.test.js`

**Interfaces:**
- Consumes: `tank::{Tank, Side, Kind}`, `collision::*`, `level::*`, `geom::*`, `constants::*`
- Produces:
  - `bullet::Bullet { owner_id: u32, side: Side, rect: Rect, dir: Dir, power: u8, speed: f64, dead: bool }`
  - `bullet::spawn_bullet_for(&Tank) -> Bullet`
  - `bullet::BulletEvent { Bounds, BulletClash, Tank { tank_id: u32 }, Eagle, Brick { cells: Vec<(i32, i32)> }, Steel }`
  - `bullet::update_bullet(bullets: &mut [Bullet], bi: usize, level: &mut Level, tanks: &[Tank], dt_ms: f64) -> Vec<BulletEvent>`

- [ ] **Step 1: Sportuj wszystkie przypadki z `tests/bullet.test.js`.**

- [ ] **Step 2: Testy failują.**

- [ ] **Step 3: Implementacja — port 1:1 `js/entities/bullet.js`**

```rust
use crate::collision::{grid_hits, inside_field, rects_overlap, GridHit};
use crate::constants::{BULLET_PX, BULLET_SPEED, BULLET_SPEED_FAST, TANK_PX};
use crate::geom::{dir_vec, tile, Dir, Rect};
use crate::level::{blocks_bullet, destroy_cell, Level};
use crate::tank::{Kind, Side, Tank};

#[derive(Clone, Debug)]
pub struct Bullet {
    pub owner_id: u32,
    pub side: Side,
    pub rect: Rect,
    pub dir: Dir,
    pub power: u8,
    pub speed: f64,
    pub dead: bool,
}

#[derive(Clone, Debug)]
pub enum BulletEvent {
    Bounds,
    BulletClash,
    Tank { tank_id: u32 },
    Eagle,
    Brick { cells: Vec<(i32, i32)> },
    Steel,
}

/// Pocisk wylatuje z czoła czołgu, wyśrodkowany na jego osi.
pub fn spawn_bullet_for(tank: &Tank) -> Bullet {
    let (vx, vy) = dir_vec(tank.dir);
    let center_x = tank.rect.x + TANK_PX / 2.0 - BULLET_PX / 2.0;
    let center_y = tank.rect.y + TANK_PX / 2.0 - BULLET_PX / 2.0;
    let power = if tank.side == Side::Player {
        tank.tier
    } else if tank.kind == Kind::Power { 1 } else { 0 };
    Bullet {
        owner_id: tank.id,
        side: tank.side,
        rect: Rect {
            x: if vx == 0.0 { center_x } else if vx > 0.0 { tank.rect.x + TANK_PX } else { tank.rect.x - BULLET_PX },
            y: if vy == 0.0 { center_y } else if vy > 0.0 { tank.rect.y + TANK_PX } else { tank.rect.y - BULLET_PX },
            w: BULLET_PX,
            h: BULLET_PX,
        },
        dir: tank.dir,
        power,
        speed: if power >= 1 { BULLET_SPEED_FAST } else { BULLET_SPEED },
        dead: false,
    }
}

pub fn update_bullet(
    bullets: &mut [Bullet], bi: usize, level: &mut Level, tanks: &[Tank], dt_ms: f64,
) -> Vec<BulletEvent> {
    if bullets[bi].dead { return Vec::new(); }
    let (vx, vy) = dir_vec(bullets[bi].dir);
    let mut remaining = bullets[bi].speed * dt_ms;
    let mut events = Vec::new();

    // Kroki jednopikselowe — pocisk nie przeskoczy cienkiej ściany.
    while remaining > 0.0 && !bullets[bi].dead {
        let step = remaining.min(1.0);
        remaining -= step;
        bullets[bi].rect.x += vx * step;
        bullets[bi].rect.y += vy * step;
        let rect = bullets[bi].rect;

        if !inside_field(&rect) {
            bullets[bi].dead = true;
            events.push(BulletEvent::Bounds);
            break;
        }

        let other = (0..bullets.len())
            .find(|&i| i != bi && !bullets[i].dead && rects_overlap(&rect, &bullets[i].rect));
        if let Some(oi) = other {
            bullets[bi].dead = true;
            bullets[oi].dead = true;
            events.push(BulletEvent::BulletClash);
            break;
        }

        let owner_id = bullets[bi].owner_id;
        let side = bullets[bi].side;
        let target = tanks.iter().find(|t| {
            !t.dead && t.id != owner_id && t.side != side && rects_overlap(&rect, &t.rect)
        });
        if let Some(t) = target {
            bullets[bi].dead = true;
            events.push(BulletEvent::Tank { tank_id: t.id });
            break;
        }

        let hits = grid_hits(&rect, level, blocks_bullet);
        if hits.is_empty() { continue; }

        if hits.iter().any(|h| h.tile == tile::EAGLE) {
            bullets[bi].dead = true;
            events.push(BulletEvent::Eagle);
            break;
        }

        let can_break_steel = bullets[bi].power >= 3;
        let bricks: Vec<&GridHit> = hits.iter().filter(|h| h.tile == tile::BRICK).collect();
        let steels: Vec<&GridHit> = hits.iter().filter(|h| h.tile == tile::STEEL).collect();
        if !steels.is_empty() {
            for h in &steels { destroy_cell(level, h.cx, h.cy, can_break_steel); }
            // Pocisk 4 px na granicy komórek może trafić cegłę i stal naraz —
            // zniszczona cegła dostaje własne zdarzenie, jak w JS.
            let destroyed: Vec<(i32, i32)> = bricks.iter()
                .filter(|h| destroy_cell(level, h.cx, h.cy, can_break_steel))
                .map(|h| (h.cx, h.cy)).collect();
            bullets[bi].dead = true;
            if !destroyed.is_empty() {
                events.push(BulletEvent::Brick { cells: destroyed });
            }
            events.push(BulletEvent::Steel);
            break;
        }
        let destroyed: Vec<(i32, i32)> = bricks.iter()
            .filter(|h| destroy_cell(level, h.cx, h.cy, can_break_steel))
            .map(|h| (h.cx, h.cy)).collect();
        bullets[bi].dead = true;
        events.push(BulletEvent::Brick { cells: destroyed });
        break;
    }
    events
}
```

- [ ] **Step 4: Testy przechodzą.**

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): pociski i zdarzenia trafień"
```

---

### Task 8: Spawner i AI wrogów

**Files:**
- Create: `crates/tank-core/src/enemy_ai.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/enemy-ai.js`, `tests/enemy-ai.test.js`

**Interfaces:**
- Consumes: `tank::*`, `collision::*`, `rng::Mulberry32`, `constants::*`, `levels_data` (format mieszanki `&[(&str, u32)]`)
- Produces:
  - `enemy_ai::Spawner { queue: Vec<Kind>, spawned_count: usize, cooldown_ms: f64 }`
  - `enemy_ai::build_queue(mix: &[(&str, u32)], rng: &mut Mulberry32) -> Vec<Kind>` — panikuje z komunikatem `"mieszanka wrogów sumuje się do {n}, oczekiwano 20"` przy złej sumie (odpowiednik `throw` z JS)
  - `enemy_ai::create_spawner(mix: &[(&str, u32)], rng: &mut Mulberry32) -> Spawner`
  - `enemy_ai::remaining_enemies(&Spawner, &[Tank]) -> usize`
  - `enemy_ai::try_spawn(&mut Spawner, &Level, &[Tank], rng: &mut Mulberry32, dt_ms: f64, next_id: &mut u32) -> Option<Tank>`
  - `enemy_ai::has_line_of_fire(&Tank, &Rect) -> bool`
  - `enemy_ai::choose_direction(&Tank, &Level, &Rect, rng: &mut Mulberry32) -> Dir`
  - `enemy_ai::update_enemy_ai(t: &mut Tank, &Level, target: &Rect, rng: &mut Mulberry32, dt_ms: f64) -> bool` (zwraca `wants_shoot`)

**KRYTYCZNE dla replayów — kolejność i short-circuity wywołań RNG (muszą być identyczne z JS):**
- `build_queue`: Fisher-Yates od `i = len-1` w dół do 1, `j = floor(rng * (i+1))`.
- `try_spawn`: rng dla punktu startowego losowany **przed** sprawdzeniem zajętości; przy zajętym punkcie licznik i cooldown **nie** zmieniają się.
- `choose_direction`: `towards` budowane w kolejności DOWN, UP, RIGHT, LEFT; gdy `preferred` puste, rng dla progu BIAS **nie jest wołany** (short-circuit `&&`); rng indeksu wołany tylko w wybranej gałęzi.
- `update_enemy_ai`: `has_line_of_fire(...) || rng() < AI_SHOOT_CHANCE` — przy linii ognia rng **nie jest wołany** (short-circuit `||`).

- [ ] **Step 1: Sportuj wszystkie przypadki z `tests/enemy-ai.test.js`.**

- [ ] **Step 2: Testy failują.**

- [ ] **Step 3: Implementacja — port 1:1 `js/enemy-ai.js`**

```rust
use crate::collision::tank_blocked;
use crate::constants::*;
use crate::geom::{dir_vec, Dir, Rect};
use crate::level::Level;
use crate::rng::Mulberry32;
use crate::tank::{create_tank, first_tank_overlap, Kind, Side, Tank};

pub struct Spawner {
    pub queue: Vec<Kind>,
    pub spawned_count: usize,
    pub cooldown_ms: f64,
}

pub fn build_queue(mix: &[(&str, u32)], rng: &mut Mulberry32) -> Vec<Kind> {
    let mut queue: Vec<Kind> = Vec::new();
    for (kind, count) in mix {
        let k = Kind::from_str(kind).expect("nieznany rodzaj wroga w mieszance");
        for _ in 0..*count { queue.push(k); }
    }
    // Błąd w danych planszy musi ujawnić się głośno, jak throw w JS.
    assert!(
        queue.len() == ENEMIES_PER_STAGE,
        "mieszanka wrogów sumuje się do {}, oczekiwano {}", queue.len(), ENEMIES_PER_STAGE,
    );
    let mut i = queue.len() - 1;
    while i > 0 {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        queue.swap(i, j);
        i -= 1;
    }
    queue
}

pub fn create_spawner(mix: &[(&str, u32)], rng: &mut Mulberry32) -> Spawner {
    Spawner { queue: build_queue(mix, rng), spawned_count: 0, cooldown_ms: 0.0 }
}

pub fn remaining_enemies(spawner: &Spawner, tanks: &[Tank]) -> usize {
    let pending = spawner.queue.len() - spawner.spawned_count;
    let alive = tanks.iter().filter(|t| t.side == Side::Enemy && !t.dead).count();
    pending + alive
}

pub fn try_spawn(
    spawner: &mut Spawner, level: &Level, tanks: &[Tank],
    rng: &mut Mulberry32, dt_ms: f64, next_id: &mut u32,
) -> Option<Tank> {
    spawner.cooldown_ms -= dt_ms;
    if spawner.spawned_count >= spawner.queue.len() { return None; }
    if spawner.cooldown_ms > 0.0 { return None; }
    let alive = tanks.iter().filter(|t| t.side == Side::Enemy && !t.dead).count();
    if alive >= MAX_ENEMIES_ON_FIELD { return None; }

    let point = ENEMY_SPAWNS[(rng.next() * ENEMY_SPAWNS.len() as f64).floor() as usize % ENEMY_SPAWNS.len()];
    let rect = Rect { x: point.0, y: point.1, w: TANK_PX, h: TANK_PX };
    // Zajęty punkt startowy — spróbujemy w następnym kroku.
    if tank_blocked(&rect, level) || first_tank_overlap(&rect, tanks, None).is_some() {
        return None;
    }

    let kind = spawner.queue[spawner.spawned_count];
    spawner.spawned_count += 1;
    spawner.cooldown_ms = SPAWN_INTERVAL_MS;

    let id = *next_id;
    *next_id += 1;
    let mut tank = create_tank(id, Side::Enemy, kind, point.0, point.1, Dir::Down);
    tank.spawn_blink_ms = SPAWN_BLINK_MS;
    tank.flashing = FLASHING_INDEXES.contains(&spawner.spawned_count);
    Some(tank)
}

/// Cel w linii ognia: przed czołgiem i pokrywa się z jego osią.
pub fn has_line_of_fire(tank: &Tank, target: &Rect) -> bool {
    let (vx, vy) = dir_vec(tank.dir);
    let overlaps_axis = if vx == 0.0 {
        target.x < tank.rect.x + tank.rect.w && tank.rect.x < target.x + target.w
    } else {
        target.y < tank.rect.y + tank.rect.h && tank.rect.y < target.y + target.h
    };
    if !overlaps_axis { return false; }
    if vx > 0.0 { return target.x > tank.rect.x; }
    if vx < 0.0 { return target.x < tank.rect.x; }
    if vy > 0.0 { return target.y > tank.rect.y; }
    target.y < tank.rect.y
}

/// JS woła canGo z listą czołgów [tank] i wykluczeniem tank — czyli inne
/// czołgi nigdy nie blokują sondy AI. Zostaje tylko test ściany.
fn can_go(tank: &Tank, level: &Level, dir: Dir) -> bool {
    let (vx, vy) = dir_vec(dir);
    let probe = Rect {
        x: tank.rect.x + vx * CELL / 2.0,
        y: tank.rect.y + vy * CELL / 2.0,
        w: TANK_PX,
        h: TANK_PX,
    };
    !tank_blocked(&probe, level)
}

pub fn choose_direction(tank: &Tank, level: &Level, target: &Rect, rng: &mut Mulberry32) -> Dir {
    let mut towards: Vec<Dir> = Vec::new();
    if target.y > tank.rect.y { towards.push(Dir::Down); }
    if target.y < tank.rect.y { towards.push(Dir::Up); }
    if target.x > tank.rect.x { towards.push(Dir::Right); }
    if target.x < tank.rect.x { towards.push(Dir::Left); }

    let all = [Dir::Up, Dir::Right, Dir::Down, Dir::Left];
    let preferred: Vec<Dir> = towards.into_iter().filter(|&d| can_go(tank, level, d)).collect();
    let available: Vec<Dir> = all.into_iter().filter(|&d| can_go(tank, level, d)).collect();

    // Short-circuit jak w JS: rng progu NIE jest wołany przy pustym preferred.
    if !preferred.is_empty() && rng.next() < AI_TARGET_BIAS {
        return preferred[(rng.next() * preferred.len() as f64).floor() as usize % preferred.len()];
    }
    if !available.is_empty() {
        return available[(rng.next() * available.len() as f64).floor() as usize % available.len()];
    }
    tank.dir
}

pub fn update_enemy_ai(
    tank: &mut Tank, level: &Level, target: &Rect, rng: &mut Mulberry32, dt_ms: f64,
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

    // Short-circuit jak w JS: przy linii ognia rng NIE jest wołany.
    has_line_of_fire(tank, target) || rng.next() < AI_SHOOT_CHANCE
}
```

- [ ] **Step 4: Testy przechodzą.**

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): spawner i AI wrogów"
```

---

### Task 9: Stan gry, power-upy i pełny tick

**Files:**
- Create: `crates/tank-core/src/game.rs`
- Create: `crates/tank-core/src/powerup.rs`
- Modify: `crates/tank-core/src/lib.rs`
- Reference: `js/game.js`, `js/kill.js`, `js/entities/powerup.js`, `tests/game-state.test.js`, `tests/player.test.js`, `tests/powerup.test.js`, `tests/stage-lifecycle.test.js`

**Interfaces:**
- Consumes: wszystko z zadań 2–8
- Produces:
  - `game::Phase { Playing, Cleared, Gameover }` z `as_str() -> &'static str` (`"playing"` / `"cleared"` / `"gameover"`)
  - `game::Controls { dir: Option<Dir>, shoot: bool }`
  - `game::Effect { kind: EffectKind, value: u32, x: f64, y: f64, ms_left: f64 }`, `game::EffectKind { Boom, BigBoom, Score }` — `value` to liczba punktów dla `Score`, `0` dla wybuchów (JS w efektach boom nie ma pola `value`)
  - `game::Kills { basic: u32, fast: u32, power: u32, armor: u32 }`
  - `game::GameState { rng: Mulberry32, stage_index: u32, level: Level, spawner: Spawner, score: u32, lives: i32, tanks: Vec<Tank>, bullets: Vec<Bullet>, powerups: Vec<Powerup>, effects: Vec<Effect>, sounds: Vec<&'static str>, eagle_alive: bool, freeze_ms: f64, shovel_ms: f64, shovel_restore: Option<Vec<(i32, i32, u8)>>, pending_powerup: bool, elapsed_ms: f64, kills: Kills, phase: Phase, phase_ms: f64, controls: Controls, respawn_ms: f64, next_tank_id: u32 }`
  - `game::create_game_state(stage_index: u32, seed: u32) -> GameState` — gracz zawsze pod indeksem 0, `id = 1`
  - `game::tick(&mut GameState, dt_ms: f64)`
  - `game::start_stage(&mut GameState, stage_index: u32)`
  - `game::stage_number(&GameState) -> u32`, `game::is_stage_cleared`, `game::is_game_over`
  - `game::stage_tally(&GameState) -> [(Kind, u32, u32); 4]` (rodzaj, liczba, punkty; kolejność basic, fast, power, armor)
  - `game::total_points(&GameState) -> u32`
  - `game::hit_tank(&mut GameState, idx: usize) -> bool`, `game::destroy_tank(&mut GameState, idx: usize)` (port `js/kill.js`)
  - `game::{can_shoot, shoot}` — `max_bullets`: gracz z `tier >= 2` → 2, inaczej 1
  - `powerup::PowerupKind { Star, Grenade, Helmet, Clock, Shovel, TankUp }` z `as_str()` (`"star"`, `"grenade"`, `"helmet"`, `"clock"`, `"shovel"`, `"tank"`) — kolejność losowania jak `POWERUP_KINDS` w JS
  - `powerup::Powerup { kind: PowerupKind, rect: Rect, taken: bool }`
  - `powerup::random_powerup_spot(&Level, rng) -> Option<(f64, f64)>` (500 prób, dozwolone EMPTY/FOREST/ICE, blok 2×2)
  - `powerup::{drop_powerup, apply_powerup, update_shovel}` — działają na `&mut GameState`; `apply_powerup(state, kind, x: f64, y: f64)` — współrzędne podniesionego bonusu, z których wyskakuje liczba punktów (sygnatura po zmianach z gałęzi fidelity)

**Punkty zapalne portu `tick` (kolejność musi być identyczna z `js/game.js` — to jest serce replayów):**
1. `sounds.clear()`; `phase_ms += dt`; jeśli `phase != Playing` → return; `elapsed_ms += dt`; `player.move_dir = controls.dir`.
2. `try_spawn` → jeśli spawn i `freeze_ms > 0` → `frozen_ms = freeze_ms`; push do `tanks`.
3. `target_rect` = rect gracza, a po jego śmierci `eagle_rect` (min-x/min-y komórek orła, rozmiar TANK_PX; brak orła → rect gracza).
4. AI dla każdego wroga (w kolejności `tanks`, łącznie ze świeżo zespawnowanym) → ewentualny `shoot`.
5. `move_tank` dla wszystkich; potem `update_timers` dla wszystkich.
6. Odliczanie `respawn_ms` i `respawn_player` (tier → 0, `place_player_at_spawn`: pozycja startowa, dir UP, `armor_hits = 1`, `shield_ms = 0` **przed** `give_shield(SPAWN_SHIELD_MS)`).
7. Strzał gracza (`controls.shoot && !player.dead`) — **po** ruchach, inaczej niż AI.
8. Pętla pocisków po indeksach; zdarzenia aplikowane **natychmiast po** każdym pocisku (`apply_bullet_event` z rectem pocisku); potem `bullets.retain(!dead)`.
9. `pending_powerup && drop_powerup` → dźwięk `powerup-appear`.
10. Zanik `freeze_ms`; `update_shovel` (przywrócenie muru z migawki przy zejściu do zera).
11. Zbieranie power-upów (pomijane gdy `taken` albo martwy gracz); `apply_powerup` dostaje `powerup.rect.x/y`; `powerups.retain(!taken)`.
12. Zanik efektów i `effects.retain(ms_left > 0)`.
13. `tanks.retain(side == Player || !dead)`.
14. Najpierw `is_game_over` (priorytet przegranej), potem `is_stage_cleared`.

`apply_bullet_event` — port `applyBulletEvent`: Eagle → `eagle_alive = false`, efekt BigBoom (x−8, y−8, 400 ms), dźwięk `base-destroyed`; Brick/Steel/BulletClash → efekt Boom (x−6, y−6, 150 ms) + dźwięk `hit-brick`/`hit-steel` (clash bez dźwięku); Tank → jeśli `hit_tank` zwróci false → Boom + `hit-steel`. `hit_tank`: false gdy dead/`spawn_blink_ms > 0`/tarcza; `armor_hits -= 1`; śmierć dopiero przy zejściu do zera → `destroy_tank`. `destroy_tank` (port `kill.js` w wersji po fidelity): efekt Boom na rogu czołgu (150 ms), dźwięk `explode-player`/`explode-enemy`; gracz → `lives -= 1`, `respawn_ms = RESPAWN_DELAY_MS`; wróg → `kills`, punkty `kill_points`, dodatkowo efekt `Score { value: kill_points(kind) }` na rogu wraku z `ms_left = SCORE_POPUP_MS`, `flashing` → `pending_powerup = true`. Kolejność pushowania efektów jak w JS: najpierw Boom, po punktach Score.

`apply_powerup` — port z `powerup.js` (wersja po fidelity): `score += 500` i **od razu** efekt `Score { value: POWERUP_POINTS }` na (x, y) bonusu z `ms_left = SCORE_POPUP_MS` — przed rozgałęzieniem po rodzaju; Star → upgrade; Grenade → `destroy_tank` dla każdego żywego wroga bez `spawn_blink_ms` (pancerz nie chroni); Helmet → `give_shield(SHIELD_MS)`; Clock → `freeze_ms = CLOCK_FREEZE_MS` + `frozen_ms` żywym wrogom; Shovel → migawka `wall_cells` **tylko gdy** `shovel_ms <= 0`, potem stal na wszystkich `wall_cells`, `shovel_ms = SHOVEL_MS`; TankUp → `lives += 1`. Dźwięk `extra-life` dla TankUp, inaczej `powerup-take`.

`start_stage` — port: nowa mapa/spawner, czyszczenie list, `kills` wyzerowane, `tanks = [player]`, `sounds = ["stage-start"]`, `place_player_at_spawn` (tier zostaje!). `kill_points`: dopisz do `constants.rs` `pub fn kill_points(kind: Kind) -> u32` (basic 100, fast 200, power 300, armor 400, player 0) — albo umieść w `game.rs`, żeby `constants.rs` nie zależał od `tank.rs`; wybierz `game.rs`.

- [ ] **Step 1: Sportuj wszystkie przypadki z `tests/game-state.test.js`, `tests/player.test.js`, `tests/powerup.test.js`, `tests/stage-lifecycle.test.js`** (cztery pliki = kompletna lista). API produkcyjne trzyma `&mut Mulberry32` — bez uogólniania na closure. Tam, gdzie test JS wstrzykuje spreparowaną sekwencję rng przez stub, przepisz asercje na niezmienniki niezależne od konkretnych losowań (np. „po granacie wszyscy wrogowie bez migotania są martwi" zamiast „wróg pojawił się w punkcie 2"); konkretną sekwencję odtwarzaj tylko tam, gdzie to konieczne, pętlą szukającą seeda dającego pożądany pierwszy wynik (`(0..).find(|s| Mulberry32::new(*s).next() < 0.5)`).

- [ ] **Step 2: Testy failują.**

- [ ] **Step 3: Implementacja `powerup.rs` + `game.rs` według specyfikacji interfejsów powyżej, z portem 1:1 z plików referencyjnych.** Pętla pocisków z rozdzielonym pożyczaniem pól:

```rust
for bi in 0..state.bullets.len() {
    let events = {
        let GameState { bullets, level, tanks, .. } = &mut *state;
        crate::bullet::update_bullet(bullets, bi, level, tanks, dt_ms)
    };
    let rect = state.bullets[bi].rect;
    for event in events {
        apply_bullet_event(state, rect, event);
    }
}
state.bullets.retain(|b| !b.dead);
```

- [ ] **Step 4: Testy przechodzą** — Run: `cargo test ...` Expected: PASS (cały crate).

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src
git commit -m "feat(core): stan gry, power-upy i pełny tick"
```

---

### Task 10: Hash stanu i złote replaye JS↔Rust

**Files:**
- Create: `crates/tank-core/src/hash.rs`
- Create: `tools/hash-state.mjs`
- Create: `tools/record-replay.mjs`
- Create: `tests/fixtures/replays/` (wygenerowane pliki JSON — commitowane)
- Create: `crates/tank-core/tests/replays.rs` (test integracyjny)
- Modify: `crates/tank-core/src/lib.rs`

**Interfaces:**
- Consumes: `game::GameState` i wszystkie moduły rdzenia; po stronie JS — `js/game.js` (jeszcze istniejący), `tools/mulberry32.mjs`
- Produces:
  - `hash::state_hash(&GameState) -> u64` — FNV-1a 64 nad kanonicznym strumieniem bajtów (specyfikacja niżej)
  - fixtures JSON: `{ "seed": u32, "stageIndex": u32, "ticks": u32, "hashEvery": 60, "hashes": ["0x…", …] }`

**Kanoniczny strumień bajtów (identyczny w `tools/hash-state.mjs` i `hash.rs`; f64 zapisywane little-endian jako bity, przy czym wartość `== 0` zapisuje się jako 8 bajtów zerowych — normalizacja `-0`; liczby całkowite little-endian; enumy jako u8 wg kolejności definicji; stringi jako u8 długości + bajty UTF-8):**

1. `score` u32, `lives` i32, `eagle_alive` u8, `phase` u8 (playing=0, cleared=1, gameover=2), `elapsed_ms` f64, `phase_ms` f64, `freeze_ms` f64, `shovel_ms` f64, `pending_powerup` u8, `respawn_ms` f64
2. `level.cells` — 676 bajtów
3. `kills` — 4×u32 (basic, fast, power, armor)
4. `tanks`: u32 liczba, potem dla każdego (w kolejności listy): side u8 (player=0, enemy=1), kind u8 (player=0, basic=1, fast=2, power=3, armor=4), x f64, y f64, dir u8, move_dir u8 (255 = brak), moving u8, tread_phase u8, tread_ms f64, slide u8 (0/1) + przy 1: dir u8 + ms_left f64, dead u8, tier u8, shield_ms f64, frozen_ms f64, armor_hits i32, flashing u8, spawn_blink_ms f64, ai_turn_ms f64
5. `bullets`: u32 liczba, potem x f64, y f64, dir u8, power u8, side u8
6. `powerups`: u32 liczba, potem kind u8 (star=0, grenade=1, helmet=2, clock=3, shovel=4, tank=5), x f64, y f64
7. `effects`: u32 liczba, potem kind u8 (boom=0, bigboom=1, score=2), value u32 (w JS `effect.value ?? 0` — wybuchy nie mają tego pola), x f64, y f64, ms_left f64
8. `sounds`: u32 liczba, potem stringi
9. `spawner`: `spawned_count` u32, `cooldown_ms` f64, pozostała kolejka: u32 liczba + kind u8 każdego

Uwaga: **id czołgów i stan wewnętrzny rng NIE wchodzą do hasha** — JS ich nie ma w tej samej postaci.

**Skrypt sterowania (lustrzany w JS i Rust):**

```
ctrl = mulberry32((seed ^ 0x9E3779B9) >>> 0)
dla t = 0 … ticks-1:
  jeśli t % 30 == 0: d = floor(ctrl() * 5); dir = (d == 4) ? brak : d
  shoot = ctrl() < 0.25          // ctrl wołany w KAŻDYM ticku
  controls = { dir, shoot }
  tick(state, 1000/60)
  jeśli phase == cleared: start_stage(state, stage_index + 1)
  jeśli (t+1) % 60 == 0: hashes.push(hash(state))
```

- [ ] **Step 1: Napisz `tools/hash-state.mjs`** — funkcja `stateHash(state)` zwracająca `"0x" + BigInt.toString(16)`, FNV-1a 64 (offset `0xcbf29ce484222325n`, prime `0x100000001b3n`, maska 64-bit po każdym mnożeniu), bajty składane wg specyfikacji wyżej (DataView little-endian; `v === 0 ? zapis 0n : bity przez setFloat64`). Stan JS ma pola: `state.spawner.queue.slice(state.spawner.spawnedCount)` to pozostała kolejka; `state.tanks[i].slide` to `null` albo `{dir, msLeft}`; brakujące w JS `ai_turn_ms` martwego gracza: `state.player.aiTurnMs ?? 0`.

- [ ] **Step 2: Napisz `tools/record-replay.mjs`**

```js
// Nagrywa złote replaye z implementacji JS. Uruchom raz, fixtures commitujemy.
// Po skasowaniu js/game.js (Task 12) skrypt przestaje działać — to celowe:
// fixtures są zamrożoną prawdą o zachowaniu wersji JS.
import { writeFileSync, mkdirSync } from 'node:fs';
import { createGameState, tick, startStage } from '../js/game.js';
import { TICK_MS } from '../js/constants.js';
import { mulberry32 } from './mulberry32.mjs';
import { stateHash } from './hash-state.mjs';

const SCENARIOS = [
  { seed: 1, stageIndex: 0, ticks: 3600 },
  { seed: 7, stageIndex: 4, ticks: 3600 },
  { seed: 42, stageIndex: 11, ticks: 3600 },
  { seed: 123456789, stageIndex: 30, ticks: 7200 },
];

mkdirSync(new URL('../tests/fixtures/replays/', import.meta.url), { recursive: true });
for (const { seed, stageIndex, ticks } of SCENARIOS) {
  const state = createGameState({ stageIndex, rng: mulberry32(seed) });
  const ctrl = mulberry32((seed ^ 0x9E3779B9) >>> 0);
  let dir = null;
  const hashes = [];
  for (let t = 0; t < ticks; t += 1) {
    if (t % 30 === 0) {
      const d = Math.floor(ctrl() * 5);
      dir = d === 4 ? null : d;
    }
    state.controls.dir = dir;
    state.controls.shoot = ctrl() < 0.25;
    tick(state, TICK_MS);
    if (state.phase === 'cleared') startStage(state, state.stageIndex + 1);
    if ((t + 1) % 60 === 0) hashes.push(stateHash(state));
  }
  const name = `replay-s${seed}-st${stageIndex}.json`;
  writeFileSync(
    new URL(`../tests/fixtures/replays/${name}`, import.meta.url),
    JSON.stringify({ seed, stageIndex, ticks, hashEvery: 60, hashes }, null, 2),
  );
  console.log(`${name}: ${hashes.length} hashy`);
}
```

Run: `node tools/record-replay.mjs`
Expected: 4 pliki w `tests/fixtures/replays/`, po `ticks/60` hashy każdy.

- [ ] **Step 3: Napisz `hash.rs` i failujący test `crates/tank-core/tests/replays.rs`**

`hash.rs`: budowa identycznego strumienia bajtów + FNV-1a 64 (`u64`, `wrapping_mul`). Pomocnik `push_f64(buf, v)` z normalizacją zera: `if v == 0.0 { buf.extend_from_slice(&0u64.to_le_bytes()) } else { buf.extend_from_slice(&v.to_bits().to_le_bytes()) }`.

`tests/replays.rs`:

```rust
use tank_core::constants::TICK_MS;
use tank_core::game::{create_game_state, start_stage, tick, Phase};
use tank_core::geom::Dir;
use tank_core::hash::state_hash;
use tank_core::rng::Mulberry32;

// include_str! zamraża fixtures w binarce testu.
// Krotki: (json, seed, stage_index, ticks).
const FIXTURES: &[(&str, u32, u32, u32)] = &[
    (include_str!("../../../tests/fixtures/replays/replay-s1-st0.json"), 1, 0, 3600),
    (include_str!("../../../tests/fixtures/replays/replay-s7-st4.json"), 7, 4, 3600),
    (include_str!("../../../tests/fixtures/replays/replay-s42-st11.json"), 42, 11, 3600),
    (include_str!("../../../tests/fixtures/replays/replay-s123456789-st30.json"), 123456789, 30, 7200),
];

/// Minimalny parser pola "hashes" — bez zależności serde w domyślnym feature.
fn parse_hashes(json: &str) -> Vec<u64> {
    json.split('"')
        .filter(|s| s.starts_with("0x"))
        .map(|s| u64::from_str_radix(&s[2..], 16).unwrap())
        .collect()
}

#[test]
fn zlote_replaye_daja_identyczne_hashe() {
    for (json, seed, stage_index, ticks) in FIXTURES {
        let expected = parse_hashes(json);
        let mut state = create_game_state(*stage_index, *seed);
        let mut ctrl = Mulberry32::new(*seed ^ 0x9E3779B9);
        let mut dir: Option<Dir> = None;
        let mut got = Vec::new();
        for t in 0..*ticks {
            if t % 30 == 0 {
                let d = (ctrl.next() * 5.0).floor() as u8;
                dir = if d == 4 { None } else { Dir::from_u8(d) };
            }
            state.controls.dir = dir;
            state.controls.shoot = ctrl.next() < 0.25;
            tick(&mut state, TICK_MS);
            if state.phase == Phase::Cleared {
                let next = state.stage_index + 1;
                start_stage(&mut state, next);
            }
            if (t + 1) % 60 == 0 { got.push(state_hash(&state)); }
        }
        assert_eq!(got, expected, "rozjazd replayu seed={seed} stage={stage_index}");
    }
}
```

- [ ] **Step 4: Test failuje albo przechodzi — diagnoza rozjazdów**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml --test replays`

Jeśli hashe się różnią: znajdź **pierwszy** rozjeżdżający się hash (indeks × 60 ticków), następnie zawęź binarnie, hashując co tick w obu implementacjach (tymczasowo zmień `hashEvery` na 1 w obu i porównaj). Typowe przyczyny: pominięty short-circuit rng (Task 8), inna kolejność zdarzeń w ticku (Task 9), `Math.round` vs `js_round`, brak normalizacji `-0`. Nie zmieniaj fixtures, żeby „przeszło" — fixtures są prawdą.

Expected (po poprawkach): PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core tools tests/fixtures
git commit -m "test(core): złote replaye JS-Rust z identycznymi hashami"
```

---

### Task 11: API WASM ze snapshotem

**Files:**
- Create: `crates/tank-core/src/wasm_api.rs`
- Modify: `crates/tank-core/Cargo.toml` (zależności featura `wasm`)
- Modify: `crates/tank-core/src/lib.rs` (`#[cfg(feature = "wasm")] pub mod wasm_api;`)
- Modify: `package.json` (skrypty budowania)

**Interfaces:**
- Consumes: `game::*` i moduły rdzenia
- Produces (JS przez wasm-bindgen):
  - `new GameCore(stageIndex: number, seed: number)`
  - `core.set_controls(dir: number /* -1 = brak, 0-3 = Dir */, shoot: boolean)`
  - `core.tick(dtMs: number)`
  - `core.start_stage(stageIndex: number)`
  - `core.snapshot() -> object` — kształt zgodny z dzisiejszym `state` JS (pola i nazwy niżej)
  - Snapshot: `{ stageIndex, stageNumber, score, lives, eagleAlive, elapsedMs, phase: "playing"|"cleared"|"gameover", remainingEnemies, pendingPowerup, kills: {basic,fast,power,armor}, level: { stage, cells: Uint8Array }, tanks: [{ side: "player"|"enemy", kind: "player"|"basic"|"fast"|"power"|"armor", rect: {x,y,w,h}, dir: 0-3, moving, treadPhase, tier, shieldMs, frozenMs, spawnBlinkMs, flashing, dead }], bullets: [{ rect: {x,y,w,h}, dir }], powerups: [{ kind: "star"|…|"tank", rect }], effects: [{ kind: "boom"|"bigboom"|"score", value, x, y, msLeft }], sounds: string[] }` — `value` jest potrzebne rendererowi do rysowania wyskakującej liczby punktów

- [ ] **Step 1: Dopisz zależności featura `wasm`**

`crates/tank-core/Cargo.toml`:

```toml
[features]
wasm = ["dep:wasm-bindgen", "dep:serde", "dep:serde-wasm-bindgen", "dep:serde_bytes"]

[dependencies]
wasm-bindgen = { version = "0.2", optional = true }
serde = { version = "1", features = ["derive"], optional = true }
serde-wasm-bindgen = { version = "0.6", optional = true }
serde_bytes = { version = "0.11", optional = true }
```

- [ ] **Step 2: Napisz `wasm_api.rs`**

Struktury snapshotu z `#[derive(serde::Serialize)]` i `#[serde(rename_all = "camelCase")]`; `cells` jako `#[serde(with = "serde_bytes")] Vec<u8>` (serializuje się do `Uint8Array`). Budowa snapshotu z `GameState` to proste mapowanie pól; `remaining_enemies` z `enemy_ai::remaining_enemies`, `stage_number` z `game::stage_number`. Serializacja: `serde_wasm_bindgen::to_value(&snapshot).unwrap()`.

```rust
use wasm_bindgen::prelude::*;
use crate::game::{self, GameState};
use crate::geom::Dir;

#[wasm_bindgen]
pub struct GameCore {
    state: GameState,
}

#[wasm_bindgen]
impl GameCore {
    #[wasm_bindgen(constructor)]
    pub fn new(stage_index: u32, seed: u32) -> GameCore {
        GameCore { state: game::create_game_state(stage_index, seed) }
    }

    pub fn set_controls(&mut self, dir: i32, shoot: bool) {
        self.state.controls.dir = if dir < 0 { None } else { Dir::from_u8(dir as u8) };
        self.state.controls.shoot = shoot;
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
```

(`build_snapshot` + struktury `Snapshot*` w tym samym pliku — mapowanie pole-po-polu według interfejsu wyżej.)

- [ ] **Step 3: Zainstaluj narzędzia WASM i zbuduj**

```bash
source "$HOME/.cargo/env"
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
wasm-pack build crates/tank-core --target web --out-dir ../../pkg --features wasm
```

Expected: katalog `pkg/` z `tank_core.js`, `tank_core_bg.wasm`.

Do `package.json` dodaj:

```json
"scripts": {
  "test": "node --test tests/*.test.js",
  "test:core": "cargo test --manifest-path crates/tank-core/Cargo.toml",
  "build:wasm": "wasm-pack build crates/tank-core --target web --out-dir ../../pkg --features wasm"
}
```

- [ ] **Step 4: Test dymny snapshotu w Node**

```bash
node -e '
import("./pkg/tank_core.js").then(async (m) => {
  const { readFileSync } = await import("node:fs");
  await m.default(readFileSync("./pkg/tank_core_bg.wasm"));
  const core = new m.GameCore(0, 42);
  core.set_controls(1, false);
  for (let i = 0; i < 60; i += 1) core.tick(1000 / 60);
  const s = core.snapshot();
  console.log(s.phase, s.lives, s.tanks.length, s.level.cells.length);
});'
```

Expected: `playing 3 <1-2> 676` (gracz + ewentualny pierwszy wróg), bez wyjątków.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core package.json
git commit -m "feat(core): API WASM ze snapshotem stanu"
```

---

### Task 12: Gra solo na rdzeniu WASM

**Files:**
- Create: `js/core.js` (adapter)
- Modify: `js/main.js` (inicjalizacja WASM)
- Modify: `js/screens.js` (import z `./core.js`, seed z `app.rng`)
- Modify: `js/hud.js` (pola snapshotu zamiast importów logiki)
- Modify: `js/level.js` (zredukuj do pomocników widoku: `tileAt`, `eagleCells`, `cellRect` działających na `{cells}`)
- Delete: `js/game.js`, `js/collision.js`, `js/enemy-ai.js`, `js/kill.js`, `js/entities/`
- Keep: `js/levels-data.js` — mimo braku konsumenta w kliencie zostaje jako źródło prawdy dla `tools/gen-levels-rs.mjs` (dane plansz edytuje się tu, potem regeneruje `levels_data.rs`)
- Delete: `tests/bullet.test.js`, `tests/collision.test.js`, `tests/enemy-ai.test.js`, `tests/game-state.test.js`, `tests/player.test.js`, `tests/powerup.test.js`, `tests/stage-lifecycle.test.js`, `tests/tank-move.test.js` (treść żyje w testach Rust)
- Modify: `tests/level.test.js` (zostają tylko testy pomocników widoku), `tests/hud.test.js`, `tests/screens.test.js`
- Create: `tests/helpers/wasm.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: `pkg/tank_core.js` (Task 11)
- Produces — `js/core.js` eksportuje dokładnie to, co screens.js importował z game.js:
  - `initCore(wasmBytes?)` — async; w przeglądarce bez argumentu, w Node z bajtami `.wasm`
  - `createGameState({ stageIndex = 0, seed } = {})` — zwraca obiekt-fasadę `state`
  - `tick(state, dtMs)`, `startStage(state, stageIndex)`, `stageNumber(state)`, `stageTally(state)`, `totalPoints(state)`

- [ ] **Step 1: Napisz adapter `js/core.js`**

```js
// Adapter rdzenia WASM: wystawia interfejs dawnego game.js, a stan gry
// utrzymuje jako plain-objectową fasadę odświeżaną po każdym ticku.
import init, { GameCore } from '../pkg/tank_core.js';
import { KILL_POINTS } from './constants.js';

export async function initCore(wasmBytes) {
  await init(wasmBytes);
}

function refresh(state) {
  const snap = state.core.snapshot();
  Object.assign(state, {
    stageIndex: snap.stageIndex,
    stageNumber: snap.stageNumber,
    score: snap.score,
    lives: snap.lives,
    eagleAlive: snap.eagleAlive,
    elapsedMs: snap.elapsedMs,
    phase: snap.phase,
    remainingEnemies: snap.remainingEnemies,
    kills: snap.kills,
    level: snap.level,
    tanks: snap.tanks,
    bullets: snap.bullets,
    powerups: snap.powerups,
    effects: snap.effects,
  });
  state.player = snap.tanks.find((t) => t.side === 'player');
  // Tożsamość tablicy sounds musi przetrwać — main.js i screens.js mutują ją
  // w miejscu (push('pause'), length = 0).
  state.sounds.length = 0;
  state.sounds.push(...snap.sounds);
}

export function createGameState({ stageIndex = 0, seed } = {}) {
  const s = seed ?? (Math.random() * 2 ** 32) >>> 0;
  const state = {
    core: new GameCore(stageIndex >>> 0, s >>> 0),
    controls: { dir: null, shoot: false },
    sounds: [],
  };
  refresh(state);
  return state;
}

export function tick(state, dtMs) {
  state.core.set_controls(state.controls.dir ?? -1, state.controls.shoot);
  state.core.tick(dtMs);
  refresh(state);
}

export function startStage(state, stageIndex) {
  state.core.start_stage(stageIndex >>> 0);
  refresh(state);
}

export function stageNumber(state) {
  return state.stageNumber;
}

export function stageTally(state) {
  return ['basic', 'fast', 'power', 'armor'].map((kind) => ({
    kind,
    count: state.kills[kind],
    points: state.kills[kind] * KILL_POINTS[kind],
  }));
}

export function totalPoints(state) {
  return stageTally(state).reduce((sum, row) => sum + row.points, 0);
}
```

- [ ] **Step 2: Podłącz moduły**

`js/screens.js` — linia 5: import z `./core.js` zamiast `./game.js`; w `stepTitle` seed z wstrzykniętego rng (zachowuje deterministyczność testów):

```js
app.state = createGameState({
  stageIndex: app.startStageIndex,
  seed: (app.rng() * 2 ** 32) >>> 0,
});
```

`js/hud.js` — usuń importy z `enemy-ai.js` i `game.js` (linie 4–5); w `draw`: `enemyIconLayout(state.remainingEnemies)` zamiast wywołania `remainingEnemies(state.spawner, state.tanks)` (linia 46) oraz `String(state.stageNumber)` zamiast `String(stageNumber(state))` (linia 57).

`js/main.js` — na górze:

```js
import { initCore } from './core.js';
await initCore();
```

`js/level.js` — zostaw wyłącznie `tileAt`, `eagleCells`, `cellRect` (renderer ich używa); `tileAt`/`eagleCells` działają na obiekcie `{cells}` ze snapshotu bez zmian składni. Usuń `parseLevel`, `setTile`, `destroyCell`, `blocksTank`, `blocksBullet`, `computeWallCells`, `CHAR_TO_TILE` i zbędne importy.

- [ ] **Step 3: Dostosuj testy JS**

`tests/helpers/wasm.mjs`:

```js
// Ładuje rdzeń WASM w Node — target web wymaga podania bajtów ręcznie.
import { readFileSync } from 'node:fs';
import { initCore } from '../../js/core.js';

let ready;
export function loadCore() {
  ready ??= initCore(readFileSync(new URL('../../pkg/tank_core_bg.wasm', import.meta.url)));
  return ready;
}
```

- `tests/screens.test.js`: na początku `before(async () => { await loadCore(); })` (node:test); przejrzyj asercje zależne od szczegółów stanu — stan jest teraz fasadą snapshotu, więc np. mutowanie `state.lives` w teście nie wpłynie na rdzeń; takie testy przepisz na przepływ przez `tick`/`startStage`.
- `tests/hud.test.js`: mock stanu dostaje pola `remainingEnemies` i `stageNumber` zamiast `spawner`/`tanks`.
- `tests/level.test.js`: zostaw tylko przypadki `tileAt`/`eagleCells`/`cellRect` (na ręcznie zbudowanym `{cells: new Uint8Array(676)}`), resztę usuń.
- Usuń osiem plików testów logiki wymienionych w **Files**.

Run: `npm run build:wasm && npm test`
Expected: PASS (audio, constants, fidelity, hud, input, level, renderer, screens, sprites, storage). `tests/fidelity.test.js` z manifestem nie dotyka logiki (mrozi paletę, sprite'y i mapy z `js/levels-data.js`, który zostaje) — musi przejść bez modyfikacji.

- [ ] **Step 4: Weryfikacja ręczna w przeglądarce**

```bash
python3 -m http.server 8000
```

Otwórz `http://localhost:8000/`: tytuł → Enter → rozgrywka. Sprawdź: ruch, strzały, niszczenie cegieł, wrogowie się pojawiają i strzelają, power-up po 4. wrogu, HUD (ikony wrogów, życia, numer planszy), pauza, przejście planszy, game over. Porównaj czucie sterowania z wersją sprzed zmian (`git stash` / branch).

- [ ] **Step 5: Zaktualizuj README**

Sekcja „Uruchomienie": wymagany Rust + wasm-pack, `npm run build:wasm` przed pierwszym startem, dalej dowolny serwer statyczny. Skoryguj akapit o „zero kroku budowania" — gra wymaga teraz zbudowania rdzenia WASM; zaznacz, że w repo nadal nie ma plików binarnych (`pkg/` jest generowany lokalnie).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: gra solo działa na rdzeniu tank-core w WASM"
```

---

## Self-review planu (wykonana)

- **Pokrycie speca (zakres etapu A):** rdzeń deterministyczny ✓ (T2–T9), złote replaye ✓ (T10), WASM + solo ✓ (T11–T12), toolchain i README ✓ (T1, T12). Protokół, serwer, pokoje, predykcja — celowo poza planem (etapy B i C).
- **Typy spójne:** `Mulberry32`, `Level`, `Tank`, `Bullet`, `GameState` używane jednolicie; `first_tank_overlap` zdefiniowany w T6, używany w T8; format mieszanki `&[(&str, u32)]` (T4) konsumowany przez `build_queue` (T8).
- **Bez placeholderów:** kroki „sportuj testy z pliku X" wskazują istniejący plik źródłowy jako kompletną listę przypadków i podają wzorzec portu — to zamierzona forma dla zadań przenoszących istniejące artefakty.
