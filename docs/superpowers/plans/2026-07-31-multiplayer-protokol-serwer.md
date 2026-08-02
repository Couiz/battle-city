# Protokół sieciowy i serwer tank-server — plan implementacji (etap B)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Postawić autorytatywny serwer co-opu w Rust, który przez WebTransport prowadzi pokój dwóch graczy na deterministycznym rdzeniu `tank-core` i rozmawia z klientami binarnym protokołem o pakietach mieszczących się w budżecie speca.

**Architecture:** Rdzeń dostaje wielu graczy (`GameState.players: Vec<PlayerSlot>`) tak, żeby tryb solo pozostał bitowo identyczny — złote replaye z etapu A są testem regresji. Protokół żyje w `tank-core::proto` (czyste funkcje na bajtach, bez I/O), więc ten sam kod koduje na serwerze i będzie dekodował w kliencie WASM. Serwer to jeden aktor `Hub` na kanałach tokio: sesje WebTransport nie dotykają stanu gry, tylko przekazują ramki do huba, który 60 razy na sekundę tickuje każdy `Room`. `Room` jest synchroniczny i czysty (`step(now_ms) -> Vec<Outbound>`), więc cała logika rozgrywki sieciowej testuje się bez gniazd.

**Tech Stack:** Rust stable (edition 2021), tokio 1, wtransport 0.7, tracing, `tank-core` z etapu A. Bez serde w ścieżce gorącej — ręczne pakowanie bitów.

**Kontekst wieloetapowy:** To plan etapu B speca `docs/superpowers/specs/2026-07-31-multiplayer-coop-design.md`. Etap A (`docs/superpowers/plans/2026-07-31-multiplayer-core-wasm.md`, rdzeń Rust + solo na WASM) **musi być ukończony przed startem**. Etap C (netcode klienta: ekrany multiplayer, transport w JS, predykcja i interpolacja) dostanie osobny plan po tym.

## Global Constraints

- Tryb solo nie może zmienić zachowania. Po **każdym** zadaniu dotykającym `tank-core` musi przejść `cargo test --manifest-path crates/tank-core/Cargo.toml --test replays` — złote replaye z etapu A są wyrocznią.
- `tank-core` w domyślnym feature nadal bez żadnych zależności zewnętrznych. Moduł `proto` to czyste funkcje na `&[u8]`/`Vec<u8>` — zero I/O, zero `std::net`.
- Wersja protokołu w pierwszym bajcie handshake'u: `PROTOCOL_VERSION: u8 = 1`. Niezgodna wersja → `S_ERROR` z kodem `VERSION_MISMATCH` i zamknięcie sesji.
- Budżety pakietów (kryteria sukcesu speca): datagram wejścia **≤ 16 bajtów**, typowa migawka **≤ 120 bajtów**. Każdy z tych limitów ma własny test.
- Stały tick serwera: `TICK_MS = 1000.0 / 60.0` z `tank_core::constants`. Migawki co drugi tick (30 Hz).
- Maks. 2 graczy w pokoju (`MAX_SLOTS = 2`). Więcej graczy jest poza zakresem etapu 1.
- Komentarze w kodzie i komunikaty commitów po polsku (konwencja repo). Identyfikatory po angielsku.
- Serwer nie ufa niczemu, co przyszło od klienta: każde dekodowanie zwraca `Result`, zniekształcona ramka jest ignorowana (datagram) albo kończy sesję (strumień niezawodny). Limit tempa: 120 datagramów/s na sesję.
- W developmencie serwer generuje certyfikat self-signed i zapisuje jego hash SHA-256 do `dev-cert-hash.json` w katalogu głównym repo (plik jest w `.gitignore`). Wdrożenie produkcyjne jest poza zakresem.
- Testy Rust: `cargo test --workspace`. Testy JS: `npm test` (nie powinny się zmienić w tym etapie).

## Struktura plików

Nowe i modyfikowane pliki, każdy z jedną odpowiedzialnością:

```
crates/tank-core/src/
  game.rs                 MODYFIKOWANY — PlayerSlot, players: Vec<PlayerSlot>, tick po slotach
  hash.rs                 MODYFIKOWANY — czyta players[0], dopisuje graczy 2+ na końcu strumienia
  constants.rs            MODYFIKOWANY — PLAYER_SPAWNS
  proto/mod.rs            NOWY — wersja, tagi, ProtoError, kody błędów, tabela dźwięków
  proto/bits.rs           NOWY — BitWriter / BitReader (MSB-first)
  proto/input.rs          NOWY — datagram wejścia z redundancją
  proto/snapshot.rs       NOWY — kwantyzacja, Dynamic, migawka, pełny stan
  proto/messages.rs       NOWY — ClientMessage / ServerMessage strumienia niezawodnego

crates/tank-server/
  Cargo.toml              NOWY
  src/main.rs             NOWY — bootstrap: config, certyfikat, endpoint, pętla accept
  src/config.rs           NOWY — opcje z env
  src/rooms.rs            NOWY — RoomCode i Registry (czysta logika, bez sieci)
  src/room.rs             NOWY — Room: autorytatywna pętla, bufory wejść, różnicowanie zdarzeń
  src/hub.rs              NOWY — aktor: kanały tokio, spinanie sesji z pokojami, tick 60 Hz
  src/session.rs          NOWY — obsługa jednej sesji WebTransport
  tests/e2e.rs            NOWY — test integracyjny na localhost

Cargo.toml                MODYFIKOWANY — nowy member workspace
package.json              MODYFIKOWANY — skrypt `npm run server`
.gitignore                MODYFIKOWANY — dev-cert-hash.json
README.md                 MODYFIKOWANY — uruchomienie serwera
```

---

### Task 1: Rdzeń — `players: Vec<PlayerSlot>` bez zmiany zachowania solo

Refaktor przygotowawczy: skalary gracza w `GameState` stają się listą slotów. Zachowanie trybu jednoosobowego musi zostać **bitowo identyczne** — dowodem są złote replaye z etapu A.

**Files:**
- Modify: `crates/tank-core/src/game.rs`
- Modify: `crates/tank-core/src/hash.rs`
- Modify: `crates/tank-core/src/wasm_api.rs`
- Modify: `crates/tank-core/tests/replays.rs`

**Interfaces:**
- Consumes: `game::{GameState, Controls, Kills, Phase}`, `tank::{Tank, Side, Kind}`, `hash::state_hash` (etap A)
- Produces:
  - `game::PlayerSlot { tank_id: u32, score: u32, lives: i32, kills: Kills, controls: Controls, respawn_ms: f64, spawn_x: f64, spawn_y: f64 }`
  - `game::GameState` bez pól `score`, `lives`, `kills`, `controls`, `respawn_ms`; z nowym `players: Vec<PlayerSlot>`
  - `game::player_tank_index(&GameState, slot: usize) -> Option<usize>`
  - `game::player_tank(&GameState, slot: usize) -> Option<&Tank>`
  - `game::total_kills(&GameState) -> Kills` — suma po wszystkich slotach
  - `game::create_game_state(stage_index: u32, seed: u32) -> GameState` — sygnatura bez zmian, tworzy jeden slot

- [ ] **Step 1: Napisz failujący test równoważności solo**

Dopisz w `crates/tank-core/src/game.rs` w sekcji `#[cfg(test)] mod tests`:

```rust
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
        tank_id: 2, score: 0, lives: 3,
        kills: Kills { basic: 1, fast: 2, power: 0, armor: 0 },
        controls: Controls { dir: None, shoot: false },
        respawn_ms: 0.0, spawn_x: 0.0, spawn_y: 0.0,
    });
    let total = total_kills(&state);
    assert_eq!((total.basic, total.fast), (4, 2));
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: błąd kompilacji — `no field 'players' on GameState`.

- [ ] **Step 3: Przeprowadź refaktor w `game.rs`**

Dodaj strukturę i zamień pola:

```rust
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

pub fn player_tank_index(state: &GameState, slot: usize) -> Option<usize> {
    let id = state.players.get(slot)?.tank_id;
    state.tanks.iter().position(|t| t.id == id)
}

pub fn player_tank(state: &GameState, slot: usize) -> Option<&Tank> {
    let idx = player_tank_index(state, slot)?;
    Some(&state.tanks[idx])
}

pub fn total_kills(state: &GameState) -> Kills {
    let mut out = Kills { basic: 0, fast: 0, power: 0, armor: 0 };
    for p in &state.players {
        out.basic += p.kills.basic;
        out.fast += p.kills.fast;
        out.power += p.kills.power;
        out.armor += p.kills.armor;
    }
    out
}
```

W `constants.rs` rozbij `PLAYER_SPAWN` na osie i dodaj listę punktów startowych (drugi punkt wykorzystasz w Task 2):

```rust
// Pozycje startowe graczy: gracz 1 na lewo od orła (kolumna 8), gracz 2 na prawo
// (kolumna 16) — układ z oryginalnego Battle City. Identyczne na każdej planszy.
pub const PLAYER_SPAWN_X: f64 = 8.0 * CELL;
pub const PLAYER_SPAWN_Y: f64 = 24.0 * CELL;
pub const PLAYER_SPAWNS: [(f64, f64); 2] = [
    (8.0 * CELL, 24.0 * CELL),
    (16.0 * CELL, 24.0 * CELL),
];
```

Zamiany w `game.rs` — mechaniczne, po jednym miejscu użycia:

| Było | Jest |
|---|---|
| `state.score` | `state.players[slot].score` |
| `state.lives` | `state.players[slot].lives` |
| `state.kills` | `state.players[slot].kills` (zapis), `total_kills(state)` (odczyt zbiorczy) |
| `state.controls` | `state.players[slot].controls` |
| `state.respawn_ms` | `state.players[slot].respawn_ms` |
| `state.player` / `state.tanks[0]` | `player_tank_index(state, slot)` |

`place_player_at_spawn` przyjmuje pozycję zamiast czytać stałą:

```rust
fn place_player_at_spawn(t: &mut Tank, spawn_x: f64, spawn_y: f64) {
    t.dead = false;
    t.armor_hits = 1;
    t.rect.x = spawn_x;
    t.rect.y = spawn_y;
    t.dir = Dir::Up;
    t.move_dir = None;
    t.slide = None;
    // Zerujemy przed nadaniem, bo `give_shield` bierze maksimum — resztka hełmu
    // z poprzedniej planszy nie może przedłużać nietykalności startowej.
    t.shield_ms = 0.0;
    give_shield(t, SPAWN_SHIELD_MS);
}
```

`respawn_player`, `hit_tank`, `destroy_tank`, `can_shoot`, `shoot`, `stage_tally`, `total_points`, `is_game_over`, `start_stage` biorą teraz `slot: usize` tam, gdzie dotykały skalarów gracza. Sygnatury po zmianie:

```rust
pub fn respawn_player(state: &mut GameState, slot: usize)
pub fn hit_tank(state: &mut GameState, idx: usize, credit: Option<usize>) -> bool
pub fn destroy_tank(state: &mut GameState, idx: usize, credit: Option<usize>)
pub fn stage_tally(state: &GameState, slot: usize) -> [(Kind, u32, u32); 4]
pub fn total_points(state: &GameState, slot: usize) -> u32
```

W tym zadaniu `credit` to zawsze `Some(0)` (jedyny gracz) — właściwe przypisanie punktów strzelcowi robi Task 2. `is_game_over` przepisz na:

```rust
pub fn is_game_over(state: &GameState) -> bool {
    !state.eagle_alive
        || state.players.iter().enumerate().all(|(slot, p)| {
            p.lives <= 0 && player_tank(state, slot).map_or(true, |t| t.dead)
        })
}
```

Pętle w `tick` — kolejność kroków z etapu A zostaje, zmienia się tylko to, że kroki 1, 6 i 7 iterują po slotach w kolejności indeksów:

```rust
// Krok 1 — kierunek jazdy z wejścia
for slot in 0..state.players.len() {
    if let Some(idx) = player_tank_index(state, slot) {
        state.tanks[idx].move_dir = state.players[slot].controls.dir;
    }
}

// Krok 6 — odliczanie respawnu
for slot in 0..state.players.len() {
    let dead = player_tank(state, slot).map_or(false, |t| t.dead);
    if dead && state.players[slot].lives > 0 {
        state.players[slot].respawn_ms -= dt_ms;
        if state.players[slot].respawn_ms <= 0.0 {
            respawn_player(state, slot);
        }
    }
}

// Krok 7 — strzał gracza; `shoot` w controls to zdarzenie wciśnięcia, nie stan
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
```

Krok 3 (cel AI) zostaje jednym prostokątem na tick — najniższy slot z żyjącym graczem, a gdy nikt nie żyje, orzeł:

```rust
// Cel AI: pierwszy żyjący gracz wg numeru slotu. Świadome uproszczenie co-opu —
// wybór najbliższego gracza nic nie zmienia w solo, a komplikuje pętlę.
let target_rect = (0..state.players.len())
    .find_map(|slot| player_tank(state, slot).filter(|t| !t.dead).map(|t| t.rect))
    .unwrap_or_else(|| eagle_rect(state));
```

- [ ] **Step 4: Zaktualizuj `hash.rs` — strumień bajtów solo bez zmian**

Pozycje 1 i 3 kanonicznego strumienia czytają teraz slot 0 i sumę zabójstw, a gracze 2+ dopisywani są **na końcu**, po pozycji 9 (spawner). Dla `players.len() == 1` nie dopisuje się nic, więc bajty są identyczne jak w etapie A:

```rust
// Pozycja 1: skalary gracza 0 — kolejność bajtów zamrożona przez fixtures replayów.
push_u32(&mut buf, state.players[0].score);
push_i32(&mut buf, state.players[0].lives);
// … eagle_alive, phase, elapsed_ms, phase_ms, freeze_ms, shovel_ms, pending_powerup …
push_f64(&mut buf, state.players[0].respawn_ms);

// … pozycje 2–9 bez zmian; `kills` (pozycja 3) to teraz suma po slotach …
let kills = crate::game::total_kills(state);

// Rozszerzenie co-opowe: gracze 2+ na samym końcu strumienia. W solo pętla
// jest pusta, więc hash zostaje bitowo taki sam jak przed refaktorem.
for p in state.players.iter().skip(1) {
    push_u32(&mut buf, p.score);
    push_i32(&mut buf, p.lives);
    push_f64(&mut buf, p.respawn_ms);
}
```

`tools/hash-state.mjs` **nie zmienia się** — po stronie JS nic nie doszło.

- [ ] **Step 5: Zaktualizuj `wasm_api.rs` i `tests/replays.rs`**

`wasm_api.rs`: `set_controls` pisze do `players[0].controls`; snapshot bierze `score`/`lives` z `players[0]`, a `kills` z `total_kills`. Kształt snapshotu widziany z JS **nie zmienia się** — `js/core.js` z etapu A działa bez modyfikacji.

`tests/replays.rs`: zamień dwie linie sterowania.

```rust
state.players[0].controls.dir = dir;
state.players[0].controls.shoot = ctrl.next() < 0.25;
```

- [ ] **Step 6: Uruchom pełne testy rdzenia**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: PASS, w tym `zlote_replaye_daja_identyczne_hashe`. **Jeśli replaye failują, refaktor zmienił zachowanie — szukaj różnicy w kolejności kroków `tick`, nie poprawiaj fixtures.**

- [ ] **Step 7: Sprawdź, że solo w przeglądarce dalej działa**

```bash
npm run build:wasm && npm test
```

Expected: PASS. Potem `python3 -m http.server 8000`, otwórz `http://localhost:8000/`, przejdź jedną planszę — ruch, strzał, respawn po śmierci, power-up, HUD.

- [ ] **Step 8: Commit**

```bash
git add crates/tank-core
git commit -m "refactor(core): stan gracza w liście slotów, solo bez zmian"
```

---

### Task 2: Rdzeń — drugi gracz w co-opie

**Files:**
- Modify: `crates/tank-core/src/game.rs`
- Modify: `crates/tank-core/src/powerup.rs`
- Modify: `crates/tank-core/src/lib.rs` (eksport `create_coop_game_state`)

**Interfaces:**
- Consumes: wszystko z Task 1
- Produces:
  - `game::create_coop_game_state(stage_index: u32, seed: u32, player_count: usize) -> GameState` — `player_count` 1 lub 2; panika przy innej wartości z komunikatem `"obsługiwane jest 1 lub 2 graczy, dostano {n}"`
  - `game::slot_of_tank(&GameState, tank_id: u32) -> Option<usize>` — mapowanie właściciela pocisku na slot
  - `powerup::apply_powerup(&mut GameState, slot: usize, kind: PowerupKind, x: f64, y: f64)` — nowy pierwszy parametr

**Decyzje projektowe (spec ich nie rozstrzyga — tu je zamrażamy):**
- **Brak friendly fire.** `update_bullet` z etapu A odrzuca cel, gdy `t.side == bullet.side`, więc pocisk gracza przelatuje przez drugiego gracza. Zostawiamy tak: oryginał zamrażał trafionego sojusznika, ale to osobna mechanika, a spec o niej nie mówi (YAGNI).
- **Czołgi graczy blokują się nawzajem.** `first_tank_overlap` wyklucza tylko własne `id`, więc kolizja gracz–gracz działa sama z siebie i tak jest w oryginale.
- **Punkty i zabójstwa trafiają do strzelca**, wyznaczonego z `bullet.owner_id`. Granat zalicza wszystkie zniszczenia temu, kto go podniósł.
- **Wrogów nadal jest 20 na planszę** — spec nie zmienia liczby ani interwału spawnu w co-opie.

- [ ] **Step 1: Napisz failujące testy co-opu**

W `crates/tank-core/src/game.rs`, sekcja testów:

```rust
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
        99, crate::tank::Side::Enemy, crate::tank::Kind::Basic, 100.0, 100.0, crate::geom::Dir::Down,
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
fn zniszczenie_orla_konczy_gre_mimo_zywych_graczy() {
    let mut state = create_coop_game_state(0, 1, 2);
    state.eagle_alive = false;
    assert!(is_game_over(&state));
}
```

W `crates/tank-core/src/powerup.rs`:

```rust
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
            id, crate::tank::Side::Enemy, crate::tank::Kind::Basic, 100.0, 40.0, crate::geom::Dir::Down,
        ));
    }
    apply_powerup(&mut state, 1, PowerupKind::Grenade, 40.0, 40.0);
    assert_eq!(state.players[1].kills.basic, 2);
    assert_eq!(state.players[0].kills.basic, 0);
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: błąd kompilacji — `cannot find function 'create_coop_game_state'`.

- [ ] **Step 3: Implementacja**

`game.rs`:

```rust
pub fn create_game_state(stage_index: u32, seed: u32) -> GameState {
    create_coop_game_state(stage_index, seed, 1)
}

pub fn create_coop_game_state(stage_index: u32, seed: u32, player_count: usize) -> GameState {
    assert!(
        player_count == 1 || player_count == 2,
        "obsługiwane jest 1 lub 2 graczy, dostano {player_count}",
    );
    let map_index = (stage_index as usize) % STAGE_MAPS.len();
    let mut rng = Mulberry32::new(seed);
    let level = parse_level(STAGE_MAPS[map_index], stage_label(stage_index))
        .expect("mapa wbudowana w crate musi się parsować");
    let spawner = create_spawner(STAGE_ENEMY_MIX[map_index], stage_label(stage_index), &mut rng);

    let mut tanks = Vec::with_capacity(player_count);
    let mut players = Vec::with_capacity(player_count);
    for slot in 0..player_count {
        let (sx, sy) = PLAYER_SPAWNS[slot];
        let id = slot as u32 + 1;
        let mut t = create_tank(id, Side::Player, Kind::Player, sx, sy, Dir::Up);
        // Pierwsze życie jest chronione tak samo jak każde kolejne.
        place_player_at_spawn(&mut t, sx, sy);
        tanks.push(t);
        players.push(PlayerSlot {
            tank_id: id,
            score: 0,
            lives: PLAYER_LIVES,
            kills: Kills { basic: 0, fast: 0, power: 0, armor: 0 },
            controls: Controls { dir: None, shoot: false },
            respawn_ms: 0.0,
            spawn_x: sx,
            spawn_y: sy,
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

/// Slot gracza, do którego należy czołg o danym id. `None` dla wrogów.
pub fn slot_of_tank(state: &GameState, tank_id: u32) -> Option<usize> {
    state.players.iter().position(|p| p.tank_id == tank_id)
}
```

Uwaga na kolejność losowań: `create_spawner` musi być wołany **po** `parse_level` i z tym samym `rng`, dokładnie jak w etapie A — inaczej rozjadą się replaye solo.

`start_stage` stawia obu graczy na ich punktach i zeruje ich `respawn_ms`, nie ruszając `tier` ani `lives`:

```rust
for slot in 0..state.players.len() {
    let (sx, sy) = (state.players[slot].spawn_x, state.players[slot].spawn_y);
    state.players[slot].respawn_ms = 0.0;
    state.players[slot].kills = Kills { basic: 0, fast: 0, power: 0, armor: 0 };
    if let Some(idx) = state.tanks.iter().position(|t| t.id == state.players[slot].tank_id) {
        place_player_at_spawn(&mut state.tanks[idx], sx, sy);
    }
}
```

Kredytowanie w `apply_bullet_event` — właściciel pocisku wyznacza slot:

```rust
let credit = slot_of_tank(state, bullet_owner_id);
// … BulletEvent::Tank { tank_id } →
let idx = state.tanks.iter().position(|t| t.id == tank_id);
if let Some(idx) = idx {
    if !hit_tank(state, idx, credit) {
        // pancerz wytrzymał — wybuch i dźwięk jak w etapie A
    }
}
```

`destroy_tank(state, idx, credit)`: punkty i licznik zabójstw idą do `credit`, a gdy `credit` to `None` (wróg zniszczył wroga — dziś niemożliwe, ale zabezpieczamy) punkty przepadają:

```rust
if let Some(slot) = credit {
    state.players[slot].score += points;
    bump_kill(&mut state.players[slot].kills, kind);
}
```

Śmierć gracza dalej odejmuje życie **jego** slotowi:

```rust
if let Some(slot) = slot_of_tank(state, state.tanks[idx].id) {
    state.players[slot].lives -= 1;
    state.players[slot].respawn_ms = RESPAWN_DELAY_MS;
}
```

`powerup.rs` — `apply_powerup` dostaje slot i kieruje efekty do jego czołgu:

```rust
pub fn apply_powerup(state: &mut GameState, slot: usize, kind: PowerupKind, x: f64, y: f64) {
    state.players[slot].score += POWERUP_POINTS;
    state.effects.push(Effect {
        kind: EffectKind::Score, value: POWERUP_POINTS, x, y, ms_left: SCORE_POPUP_MS,
    });
    match kind {
        PowerupKind::Star => {
            if let Some(idx) = player_tank_index(state, slot) { upgrade_tank(&mut state.tanks[idx]); }
        }
        PowerupKind::Grenade => {
            let victims: Vec<usize> = state.tanks.iter().enumerate()
                .filter(|(_, t)| t.side == Side::Enemy && !t.dead && t.spawn_blink_ms <= 0.0)
                .map(|(i, _)| i)
                .collect();
            // Od końca, żeby indeksy nie zjeżdżały przy ewentualnym usuwaniu.
            for idx in victims.into_iter().rev() { destroy_tank(state, idx, Some(slot)); }
        }
        PowerupKind::Helmet => {
            if let Some(idx) = player_tank_index(state, slot) { give_shield(&mut state.tanks[idx], SHIELD_MS); }
        }
        PowerupKind::TankUp => state.players[slot].lives += 1,
        // Zegar i łopata działają globalnie — bez zmian wobec etapu A.
        PowerupKind::Clock | PowerupKind::Shovel => apply_global_powerup(state, kind),
    }
    state.sounds.push(if kind == PowerupKind::TankUp { "extra-life" } else { "powerup-take" });
}
```

Zbieranie bonusów w kroku 11 `tick` — pierwszy slot, który nachodzi, bierze:

```rust
for pi in 0..state.powerups.len() {
    if state.powerups[pi].taken { continue; }
    let prect = state.powerups[pi].rect;
    let taker = (0..state.players.len()).find(|&slot| {
        player_tank(state, slot).map_or(false, |t| !t.dead && rects_overlap(&prect, &t.rect))
    });
    if let Some(slot) = taker {
        state.powerups[pi].taken = true;
        let kind = state.powerups[pi].kind;
        apply_powerup(state, slot, kind, prect.x, prect.y);
    }
}
state.powerups.retain(|p| !p.taken);
```

- [ ] **Step 4: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: PASS — nowe testy co-opu **oraz** `zlote_replaye_daja_identyczne_hashe`.

- [ ] **Step 5: Napisz test determinizmu co-opu**

W `crates/tank-core/tests/replays.rs` dopisz:

```rust
/// Dwie symulacje co-opu z tym samym seedem i tymi samymi wejściami muszą dać
/// identyczne hashe — to fundament, na którym stoi uzgadnianie predykcji.
#[test]
fn coop_jest_deterministyczny() {
    fn run(seed: u32) -> Vec<u64> {
        let mut state = create_coop_game_state(0, seed, 2);
        let mut ctrl = Mulberry32::new(seed ^ 0x5BF03635);
        let mut hashes = Vec::new();
        for t in 0..1800u32 {
            for slot in 0..2 {
                if t % 20 == slot as u32 {
                    let d = (ctrl.next() * 5.0).floor() as u8;
                    state.players[slot].controls.dir = if d == 4 { None } else { Dir::from_u8(d) };
                }
                state.players[slot].controls.shoot = ctrl.next() < 0.2;
            }
            tick(&mut state, TICK_MS);
            if state.phase == Phase::Cleared {
                let next = state.stage_index + 1;
                start_stage(&mut state, next);
            }
            if (t + 1) % 60 == 0 { hashes.push(state_hash(&state)); }
        }
        hashes
    }
    assert_eq!(run(2024), run(2024));
    assert_ne!(run(2024), run(2025), "różne seedy nie mogą dać tej samej historii");
}
```

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml --test replays`
Expected: PASS.

- [ ] **Step 6: Sprawdź solo i commit**

```bash
npm run build:wasm && npm test
git add crates/tank-core
git commit -m "feat(core): tryb co-op dwóch graczy z osobnymi wynikami i życiami"
```

---

### Task 3: Protokół — fundament (bity, wersja, tagi, błędy)

**Files:**
- Create: `crates/tank-core/src/proto/mod.rs`
- Create: `crates/tank-core/src/proto/bits.rs`
- Modify: `crates/tank-core/src/lib.rs` (dopisz `pub mod proto;`)

**Interfaces:**
- Consumes: —
- Produces:
  - `proto::PROTOCOL_VERSION: u8 = 1`
  - `proto::ProtoError { Truncated, BadTag(u8), BadVersion(u8), BadValue(&'static str) }` z `impl std::fmt::Display`
  - `proto::bits::BitWriter` — `new()`, `write(value: u32, bits: u32)`, `write_bool(bool)`, `write_bytes(&[u8])`, `finish() -> Vec<u8>`, `bit_len() -> usize`
  - `proto::bits::BitReader<'a>` — `new(&'a [u8])`, `read(bits: u32) -> Result<u32, ProtoError>`, `read_bool() -> Result<bool, ProtoError>`, `read_bytes(&mut [u8]) -> Result<(), ProtoError>`, `remaining_bits() -> usize`
  - stałe tagów: `DG_INPUT = 0x01`, `DG_SNAPSHOT = 0x02`, `C_HELLO = 0x10`, `C_CREATE_ROOM = 0x11`, `C_JOIN_ROOM = 0x12`, `C_SET_STAGE = 0x13`, `C_START = 0x14`, `C_TOGGLE_PAUSE = 0x15`, `C_CONTINUE_SOLO = 0x16`, `C_LEAVE = 0x17`, `S_WELCOME = 0x80`, `S_ROOM = 0x81`, `S_PEER = 0x82`, `S_STAGE_START = 0x83`, `S_FULL_STATE = 0x84`, `S_TERRAIN = 0x85`, `S_POWERUP = 0x86`, `S_FX = 0x87`, `S_EAGLE = 0x88`, `S_STATS = 0x89`, `S_STAGE_CLEARED = 0x8A`, `S_GAME_OVER = 0x8B`, `S_PAUSE = 0x8C`, `S_ERROR = 0x8D`
  - `proto::ErrorCode { RoomNotFound = 1, RoomFull = 2, VersionMismatch = 3, BadRequest = 4, NotHost = 5, RoomClosed = 6 }` z `from_u8`/`as_u8`
  - `proto::sound_id(&str) -> Option<u8>` i `proto::sound_name(u8) -> Option<&'static str>`
  - `proto::MAX_FRAME_BYTES: usize = 2048` — górna granica ramki strumienia niezawodnego

- [ ] **Step 1: Napisz failujące testy `bits.rs`**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zapis_i_odczyt_pol_niebajtowych() {
        let mut w = BitWriter::new();
        w.write(5, 3);        // 101
        w.write(1023, 10);
        w.write_bool(true);
        w.write(0xABCD, 16);
        let bytes = w.finish();
        // 3 + 10 + 1 + 16 = 30 bitów → 4 bajty z dopełnieniem zerami
        assert_eq!(bytes.len(), 4);

        let mut r = BitReader::new(&bytes);
        assert_eq!(r.read(3).unwrap(), 5);
        assert_eq!(r.read(10).unwrap(), 1023);
        assert!(r.read_bool().unwrap());
        assert_eq!(r.read(16).unwrap(), 0xABCD);
    }

    #[test]
    fn odczyt_poza_bufor_daje_truncated() {
        let mut r = BitReader::new(&[0xFF]);
        assert_eq!(r.read(8).unwrap(), 0xFF);
        assert_eq!(r.read(1), Err(ProtoError::Truncated));
    }

    #[test]
    fn bajty_przechodza_bez_zmian() {
        let mut w = BitWriter::new();
        w.write(7, 4);
        w.write_bytes(&[1, 2, 3, 250]);
        let bytes = w.finish();
        let mut r = BitReader::new(&bytes);
        assert_eq!(r.read(4).unwrap(), 7);
        let mut out = [0u8; 4];
        r.read_bytes(&mut out).unwrap();
        assert_eq!(out, [1, 2, 3, 250]);
    }

    #[test]
    fn dopelnienie_koncowe_to_zera() {
        let mut w = BitWriter::new();
        w.write(1, 1);
        assert_eq!(w.finish(), vec![0b1000_0000]);
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::`
Expected: błąd kompilacji — brak modułu `proto`.

- [ ] **Step 3: Implementacja `bits.rs`**

```rust
//! Ręczne pakowanie bitów — protokół nie używa serde w ścieżce gorącej.
//! Kolejność bitów w bajcie: MSB-first (bit 7 zapisywany jako pierwszy).

use super::ProtoError;

pub struct BitWriter {
    buf: Vec<u8>,
    bit: u32, // pozycja w ostatnim bajcie, 0..8
}

impl BitWriter {
    pub fn new() -> Self {
        Self { buf: Vec::new(), bit: 0 }
    }

    pub fn write(&mut self, value: u32, bits: u32) {
        debug_assert!(bits <= 32, "pole szersze niż u32");
        debug_assert!(bits == 32 || value < (1u32 << bits), "wartość nie mieści się w polu");
        for i in (0..bits).rev() {
            if self.bit == 0 {
                self.buf.push(0);
            }
            let last = self.buf.last_mut().expect("bajt dopisany wyżej");
            *last |= (((value >> i) & 1) as u8) << (7 - self.bit);
            self.bit = (self.bit + 1) % 8;
        }
    }

    pub fn write_bool(&mut self, v: bool) {
        self.write(u32::from(v), 1);
    }

    pub fn write_bytes(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.write(u32::from(*b), 8);
        }
    }

    pub fn bit_len(&self) -> usize {
        if self.bit == 0 { self.buf.len() * 8 } else { (self.buf.len() - 1) * 8 + self.bit as usize }
    }

    pub fn finish(self) -> Vec<u8> {
        self.buf
    }
}

impl Default for BitWriter {
    fn default() -> Self { Self::new() }
}

pub struct BitReader<'a> {
    buf: &'a [u8],
    pos: usize, // pozycja w bitach
}

impl<'a> BitReader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn read(&mut self, bits: u32) -> Result<u32, ProtoError> {
        debug_assert!(bits <= 32);
        if self.pos + bits as usize > self.buf.len() * 8 {
            return Err(ProtoError::Truncated);
        }
        let mut out: u32 = 0;
        for _ in 0..bits {
            let byte = self.buf[self.pos / 8];
            let bit = (byte >> (7 - (self.pos % 8) as u8)) & 1;
            out = (out << 1) | u32::from(bit);
            self.pos += 1;
        }
        Ok(out)
    }

    pub fn read_bool(&mut self) -> Result<bool, ProtoError> {
        Ok(self.read(1)? == 1)
    }

    pub fn read_bytes(&mut self, out: &mut [u8]) -> Result<(), ProtoError> {
        for slot in out.iter_mut() {
            *slot = self.read(8)? as u8;
        }
        Ok(())
    }

    pub fn remaining_bits(&self) -> usize {
        self.buf.len() * 8 - self.pos
    }
}
```

- [ ] **Step 4: Implementacja `mod.rs`**

```rust
//! Binarny protokół co-opu. Czyste funkcje na bajtach — bez I/O, bez sieci,
//! żeby ten sam kod działał na serwerze natywnie i w kliencie po kompilacji
//! do WASM.

pub mod bits;
pub mod input;
pub mod messages;
pub mod snapshot;

pub const PROTOCOL_VERSION: u8 = 1;

/// Górna granica ramki strumienia niezawodnego. Największa wiadomość to
/// `S_FULL_STATE` z siatką 676 kafli — z zapasem mieści się poniżej limitu.
pub const MAX_FRAME_BYTES: usize = 2048;

pub const DG_INPUT: u8 = 0x01;
pub const DG_SNAPSHOT: u8 = 0x02;

pub const C_HELLO: u8 = 0x10;
pub const C_CREATE_ROOM: u8 = 0x11;
pub const C_JOIN_ROOM: u8 = 0x12;
pub const C_SET_STAGE: u8 = 0x13;
pub const C_START: u8 = 0x14;
pub const C_TOGGLE_PAUSE: u8 = 0x15;
pub const C_CONTINUE_SOLO: u8 = 0x16;
pub const C_LEAVE: u8 = 0x17;

pub const S_WELCOME: u8 = 0x80;
pub const S_ROOM: u8 = 0x81;
pub const S_PEER: u8 = 0x82;
pub const S_STAGE_START: u8 = 0x83;
pub const S_FULL_STATE: u8 = 0x84;
pub const S_TERRAIN: u8 = 0x85;
pub const S_POWERUP: u8 = 0x86;
pub const S_FX: u8 = 0x87;
pub const S_EAGLE: u8 = 0x88;
pub const S_STATS: u8 = 0x89;
pub const S_STAGE_CLEARED: u8 = 0x8A;
pub const S_GAME_OVER: u8 = 0x8B;
pub const S_PAUSE: u8 = 0x8C;
pub const S_ERROR: u8 = 0x8D;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProtoError {
    Truncated,
    BadTag(u8),
    BadVersion(u8),
    BadValue(&'static str),
}

impl std::fmt::Display for ProtoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProtoError::Truncated => write!(f, "ramka urwana"),
            ProtoError::BadTag(t) => write!(f, "nieznany tag 0x{t:02X}"),
            ProtoError::BadVersion(v) => write!(f, "wersja protokołu {v}, oczekiwano {PROTOCOL_VERSION}"),
            ProtoError::BadValue(what) => write!(f, "niepoprawna wartość pola {what}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorCode {
    RoomNotFound = 1,
    RoomFull = 2,
    VersionMismatch = 3,
    BadRequest = 4,
    NotHost = 5,
    RoomClosed = 6,
}

impl ErrorCode {
    pub fn as_u8(self) -> u8 { self as u8 }

    pub fn from_u8(v: u8) -> Option<ErrorCode> {
        match v {
            1 => Some(ErrorCode::RoomNotFound),
            2 => Some(ErrorCode::RoomFull),
            3 => Some(ErrorCode::VersionMismatch),
            4 => Some(ErrorCode::BadRequest),
            5 => Some(ErrorCode::NotHost),
            6 => Some(ErrorCode::RoomClosed),
            _ => None,
        }
    }
}

/// Tabela dźwięków — kolejność zamrożona, bo po sieci lecą numery, nie nazwy.
/// Zgodna z kluczami `SOUNDS` w `js/audio.js`.
pub const SOUND_NAMES: [&str; 12] = [
    "stage-start",     // 0
    "shoot",           // 1
    "hit-brick",       // 2
    "hit-steel",       // 3
    "explode-enemy",   // 4
    "explode-player",  // 5
    "powerup-appear",  // 6
    "powerup-take",    // 7
    "extra-life",      // 8
    "base-destroyed",  // 9
    "pause",           // 10
    "game-over",       // 11
];

pub fn sound_id(name: &str) -> Option<u8> {
    SOUND_NAMES.iter().position(|n| *n == name).map(|i| i as u8)
}

pub fn sound_name(id: u8) -> Option<&'static str> {
    SOUND_NAMES.get(id as usize).copied()
}
```

- [ ] **Step 5: Dopisz test tabeli dźwięków**

W `mod.rs`, sekcja testów:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tabela_dzwiekow_jest_odwracalna() {
        for (i, name) in SOUND_NAMES.iter().enumerate() {
            assert_eq!(sound_id(name), Some(i as u8));
            assert_eq!(sound_name(i as u8), Some(*name));
        }
        assert_eq!(sound_id("nie-ma-takiego"), None);
        assert_eq!(sound_name(12), None);
    }

    #[test]
    fn tabela_pokrywa_wszystkie_dzwieki_rdzenia() {
        // Rdzeń zgłasza dźwięki jako &'static str — każdy musi mieć numer,
        // inaczej serwer nie umiałby go przesłać.
        for name in ["stage-start", "shoot", "hit-brick", "hit-steel", "explode-enemy",
                     "explode-player", "powerup-appear", "powerup-take", "extra-life",
                     "base-destroyed", "pause", "game-over"] {
            assert!(sound_id(name).is_some(), "brak numeru dla dźwięku {name}");
        }
    }

    #[test]
    fn kody_bledow_sa_odwracalne() {
        for code in [ErrorCode::RoomNotFound, ErrorCode::RoomFull, ErrorCode::VersionMismatch,
                     ErrorCode::BadRequest, ErrorCode::NotHost, ErrorCode::RoomClosed] {
            assert_eq!(ErrorCode::from_u8(code.as_u8()), Some(code));
        }
        assert_eq!(ErrorCode::from_u8(0), None);
    }
}
```

Zanim to skompilujesz, `proto/input.rs`, `proto/snapshot.rs` i `proto/messages.rs` muszą istnieć — utwórz je jako puste pliki z nagłówkiem `//! (wypełnia Task 4/5/6)`, żeby `mod.rs` się zbudował.

- [ ] **Step 6: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add crates/tank-core/src/proto crates/tank-core/src/lib.rs
git commit -m "feat(proto): fundament protokołu — bity, tagi, kody błędów"
```

---

### Task 4: Protokół — datagram wejścia

Wejście gracza leci datagramem 60 Hz. Datagramy giną, więc każdy niesie trzy ostatnie ramki jako redundancję. **Bit strzału jest zdarzeniem wciśnięcia, nie stanem trzymania** (`controls.shoot` w rdzeniu zeruje się po każdym ticku), więc serwer musi stosować każdą ramkę dokładnie raz — dedup po numerze ticku jest częścią kontraktu, nie optymalizacją.

**Files:**
- Modify: `crates/tank-core/src/proto/input.rs`

**Interfaces:**
- Consumes: `proto::bits::{BitWriter, BitReader}`, `proto::{ProtoError, DG_INPUT}`, `geom::Dir`
- Produces:
  - `proto::input::InputFrame { dir: Option<Dir>, shoot: bool }` (Copy, PartialEq, Default — `Default` to `{ dir: None, shoot: false }`)
  - `proto::input::REDUNDANCY: usize = 3`
  - `proto::input::InputDatagram { tick: u32, frames: [InputFrame; REDUNDANCY] }` — `frames[0]` dotyczy `tick`, `frames[1]` ticku `tick - 1`, `frames[2]` ticku `tick - 2`
  - `proto::input::encode_input(&InputDatagram) -> Vec<u8>`
  - `proto::input::decode_input(&[u8]) -> Result<InputDatagram, ProtoError>`
  - `proto::input::MAX_INPUT_BYTES: usize = 16`

**Układ bajtów (8 bajtów):**

| Offset | Rozmiar | Pole |
|---|---|---|
| 0 | 1 B | `DG_INPUT` |
| 1 | 4 B | numer ticku, u32 big-endian (kolejność `BitWriter`) |
| 5 | 1 B | ramka dla `tick` |
| 6 | 1 B | ramka dla `tick - 1` |
| 7 | 1 B | ramka dla `tick - 2` |

Bajt ramki: bit 7–6 kierunek (0 = góra, 1 = prawo, 2 = dół, 3 = lewo), bit 5 = kierunek wciśnięty, bit 4 = strzał, bity 3–0 zarezerwowane (zera; dekoder je ignoruje).

Kierunek jest **rozstrzygnięty po stronie klienta** — spec mówi o „bitmasce 4 kierunków", ale rdzeń przyjmuje jeden `Option<Dir>`, a regułę „wygrywa ostatnio wciśnięty" zna tylko klient (stos w `js/input.js`). Wysyłanie surowej maski zmusiłoby serwer do zgadywania kolejności wciśnięć, której nie widzi. Ilość informacji jest ta sama, pakiet mniejszy.

- [ ] **Step 1: Napisz failujące testy**

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Dir;

    fn dg() -> InputDatagram {
        InputDatagram {
            tick: 123_456,
            frames: [
                InputFrame { dir: Some(Dir::Left), shoot: true },
                InputFrame { dir: Some(Dir::Up), shoot: false },
                InputFrame { dir: None, shoot: true },
            ],
        }
    }

    #[test]
    fn roundtrip_datagramu_wejscia() {
        let bytes = encode_input(&dg());
        assert_eq!(decode_input(&bytes).unwrap(), dg());
    }

    #[test]
    fn datagram_wejscia_miesci_sie_w_budzecie() {
        // Kryterium sukcesu speca: pakiet wejścia ≤ 16 bajtów.
        assert_eq!(encode_input(&dg()).len(), 8);
        assert!(encode_input(&dg()).len() <= MAX_INPUT_BYTES);
    }

    #[test]
    fn zly_tag_jest_odrzucany() {
        let mut bytes = encode_input(&dg());
        bytes[0] = 0x7F;
        assert_eq!(decode_input(&bytes), Err(ProtoError::BadTag(0x7F)));
    }

    #[test]
    fn urwany_datagram_jest_odrzucany() {
        let bytes = encode_input(&dg());
        assert_eq!(decode_input(&bytes[..5]), Err(ProtoError::Truncated));
        assert_eq!(decode_input(&[]), Err(ProtoError::Truncated));
    }

    #[test]
    fn brak_kierunku_przezywa_roundtrip() {
        let d = InputDatagram { tick: 0, frames: [InputFrame::default(); REDUNDANCY] };
        let out = decode_input(&encode_input(&d)).unwrap();
        assert_eq!(out.frames[0].dir, None);
        assert!(!out.frames[0].shoot);
    }

    #[test]
    fn zarezerwowane_bity_sa_ignorowane_przy_odczycie() {
        let mut bytes = encode_input(&dg());
        bytes[5] |= 0b0000_1111; // śmieci w polach zarezerwowanych
        assert_eq!(decode_input(&bytes).unwrap().frames[0], dg().frames[0]);
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::input`
Expected: błąd kompilacji — brak `InputDatagram`.

- [ ] **Step 3: Implementacja**

```rust
//! Datagram wejścia gracza: 60 Hz, 8 bajtów, trzy ostatnie ramki jako
//! redundancja na wypadek zgubionego pakietu.

use super::bits::{BitReader, BitWriter};
use super::{ProtoError, DG_INPUT};
use crate::geom::Dir;

pub const REDUNDANCY: usize = 3;
pub const MAX_INPUT_BYTES: usize = 16;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InputFrame {
    pub dir: Option<Dir>,
    /// Zdarzenie wciśnięcia, nie stan trzymania. Serwer stosuje każdą ramkę
    /// dokładnie raz — powtórka z redundancji nie może wystrzelić drugi raz.
    pub shoot: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InputDatagram {
    pub tick: u32,
    /// `frames[i]` opisuje tick `tick - i`.
    pub frames: [InputFrame; REDUNDANCY],
}

fn write_frame(w: &mut BitWriter, f: &InputFrame) {
    match f.dir {
        Some(d) => {
            w.write(d as u32, 2);
            w.write_bool(true);
        }
        None => {
            w.write(0, 2);
            w.write_bool(false);
        }
    }
    w.write_bool(f.shoot);
    w.write(0, 4); // zarezerwowane
}

fn read_frame(r: &mut BitReader<'_>) -> Result<InputFrame, ProtoError> {
    let raw_dir = r.read(2)? as u8;
    let has_dir = r.read_bool()?;
    let shoot = r.read_bool()?;
    r.read(4)?; // zarezerwowane — ignorujemy zawartość
    Ok(InputFrame {
        dir: if has_dir { Dir::from_u8(raw_dir) } else { None },
        shoot,
    })
}

pub fn encode_input(dg: &InputDatagram) -> Vec<u8> {
    let mut w = BitWriter::new();
    w.write(u32::from(DG_INPUT), 8);
    w.write(dg.tick, 32);
    for f in &dg.frames {
        write_frame(&mut w, f);
    }
    w.finish()
}

pub fn decode_input(bytes: &[u8]) -> Result<InputDatagram, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    if tag != DG_INPUT {
        return Err(ProtoError::BadTag(tag));
    }
    let tick = r.read(32)?;
    let mut frames = [InputFrame::default(); REDUNDANCY];
    for f in frames.iter_mut() {
        *f = read_frame(&mut r)?;
    }
    Ok(InputDatagram { tick, frames })
}
```

- [ ] **Step 4: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::input`
Expected: PASS (6 testów).

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src/proto/input.rs
git commit -m "feat(proto): datagram wejścia z redundancją trzech ramek"
```

---

### Task 5: Protokół — migawka stanu

Migawka leci datagramem co drugi tick (30 Hz) i jest **samowystarczalna**: klient, który zgubił poprzednie, używa następnej bez żadnej historii. Zawiera tylko stan, który szybko się dezaktualizuje — pozycje czołgów, pocisków i bonusów. Wynik, życia, teren i eksplozje idą strumieniem niezawodnym (Task 6), bo są rzadkie i trwałe.

**Files:**
- Modify: `crates/tank-core/src/proto/snapshot.rs`

**Interfaces:**
- Consumes: `proto::bits::*`, `proto::{ProtoError, DG_SNAPSHOT}`, `game::{GameState, player_tank}`, `tank::{Kind, Side}`, `powerup::PowerupKind`
- Produces:
  - `proto::snapshot::{POS_OFFSET: f64 = 8.0, POS_SCALE: f64 = 16.0}`
  - `proto::snapshot::quantize_pos(f64) -> u16`, `proto::snapshot::dequantize_pos(u16) -> f64`
  - `proto::snapshot::SnapTank { id: u16, x: f64, y: f64, kind: u8, dir: u8, moving: bool, tier: u8, shielded: bool, frozen: bool, blinking: bool, flashing: bool }`
  - `proto::snapshot::SnapBullet { x: f64, y: f64, dir: u8, power: u8, enemy: bool }`
  - `proto::snapshot::SnapPowerup { x: f64, y: f64, kind: u8 }`
  - `proto::snapshot::Dynamic { tanks: Vec<SnapTank>, bullets: Vec<SnapBullet>, powerups: Vec<SnapPowerup> }` (Clone, Debug, PartialEq)
  - `proto::snapshot::Snapshot { tick: u32, dynamic: Dynamic }`
  - `proto::snapshot::dynamic_from_state(&GameState) -> Dynamic`
  - `proto::snapshot::write_dynamic(&mut BitWriter, &Dynamic)`, `proto::snapshot::read_dynamic(&mut BitReader) -> Result<Dynamic, ProtoError>` — używane też przez `S_FULL_STATE` w Task 6
  - `proto::snapshot::encode_snapshot(&Snapshot) -> Vec<u8>`, `proto::snapshot::decode_snapshot(&[u8]) -> Result<Snapshot, ProtoError>`
  - `proto::snapshot::MAX_SNAPSHOT_BYTES: usize = 120`
  - `proto::snapshot::Dynamic::quantized(&self) -> Dynamic` — pomocnik testowy: te same dane po przejściu przez kwantyzację

**Układ bitów.** Po tagu (8 b) i numerze ticku (32 b) idzie strumień bitowy:

| Pole | Bity |
|---|---|
| liczba czołgów | 4 |
| liczba pocisków | 4 |
| liczba bonusów | 2 |
| **na czołg (60 b):** id | 16 |
| x, y (kwantowane) | 16 + 16 |
| rodzaj (`player/basic/fast/power/armor`) | 3 |
| kierunek | 2 |
| jedzie | 1 |
| stopień ulepszenia | 2 |
| tarcza / zamrożony / miga po spawnie / błyska (bonusowy) | 1 + 1 + 1 + 1 |
| **na pocisk (37 b):** x, y | 16 + 16 |
| kierunek | 2 |
| moc | 2 |
| wroga strona | 1 |
| **na bonus (35 b):** x, y | 16 + 16 |
| rodzaj | 3 |

Pełny stan (2 graczy + 4 wrogów + 6 pocisków + 1 bonus) = 8 + 32 + 10 + 360 + 222 + 35 = 667 bitów = **84 bajty**. Typowa migawka (6 czołgów, 2 pociski, 0 bonusów) = **61 bajtów**. Budżet speca to 120 bajtów.

Kwantyzacja: `q = round((v + 8) * 16)`. Przesunięcie o 8 px daje zapas na ujemne współrzędne pocisków wylatujących poza planszę, skala 1/16 px trzyma błąd poniżej 1/32 px — wielokrotnie poniżej progu, przy którym korekta predykcji byłaby widoczna. Zakres `(208 + 8) * 16 = 3456` mieści się w u16.

Identyfikatory czołgów lecą jako u16 (`id as u16`) — rdzeń liczy je od 1 w górę przez całą grę, a klient potrzebuje ich do sparowania czołgów między migawkami przy interpolacji.

- [ ] **Step 1: Napisz failujące testy**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn przykladowy_dynamic() -> Dynamic {
        Dynamic {
            tanks: vec![
                SnapTank { id: 1, x: 64.0, y: 192.0, kind: 0, dir: 0, moving: true,
                           tier: 2, shielded: true, frozen: false, blinking: false, flashing: false },
                SnapTank { id: 2, x: 128.0, y: 192.0, kind: 0, dir: 2, moving: false,
                           tier: 0, shielded: false, frozen: false, blinking: false, flashing: false },
                SnapTank { id: 7, x: 96.5, y: 8.25, kind: 4, dir: 2, moving: true,
                           tier: 0, shielded: false, frozen: true, blinking: true, flashing: true },
            ],
            bullets: vec![
                SnapBullet { x: 70.0, y: 180.0, dir: 0, power: 1, enemy: false },
                SnapBullet { x: 100.0, y: 40.0, dir: 2, power: 0, enemy: true },
            ],
            powerups: vec![SnapPowerup { x: 32.0, y: 32.0, kind: 3 }],
        }
    }

    #[test]
    fn roundtrip_migawki() {
        let snap = Snapshot { tick: 4242, dynamic: przykladowy_dynamic() };
        let bytes = encode_snapshot(&snap);
        let out = decode_snapshot(&bytes).unwrap();
        assert_eq!(out.tick, 4242);
        assert_eq!(out.dynamic, snap.dynamic.quantized());
    }

    #[test]
    fn pelna_migawka_miesci_sie_w_budzecie() {
        // Kryterium sukcesu speca: typowa migawka ≤ 120 bajtów.
        let mut d = przykladowy_dynamic();
        // Najgorszy realny przypadek: 2 graczy + 4 wrogów, 6 pocisków, 1 bonus.
        while d.tanks.len() < 6 {
            let n = d.tanks.len() as u16;
            d.tanks.push(SnapTank { id: 10 + n, x: 10.0, y: 10.0, kind: 1, dir: 1, moving: true,
                                    tier: 0, shielded: false, frozen: false, blinking: false, flashing: false });
        }
        while d.bullets.len() < 6 {
            d.bullets.push(SnapBullet { x: 5.0, y: 5.0, dir: 3, power: 0, enemy: true });
        }
        let bytes = encode_snapshot(&Snapshot { tick: u32::MAX, dynamic: d });
        assert_eq!(bytes.len(), 84, "układ bitów zmienił rozmiar migawki");
        assert!(bytes.len() <= MAX_SNAPSHOT_BYTES);
    }

    #[test]
    fn blad_kwantyzacji_jest_ponizej_jednej_trzydziestej_drugiej_piksela() {
        for i in 0..2000 {
            let v = i as f64 * 0.1037; // wartości nieleżące na siatce 1/16
            let back = dequantize_pos(quantize_pos(v));
            assert!((back - v).abs() <= 1.0 / 32.0 + 1e-9, "v={v} back={back}");
        }
    }

    #[test]
    fn ujemne_wspolrzedne_pociskow_przezywaja_kwantyzacje() {
        let back = dequantize_pos(quantize_pos(-4.0));
        assert!((back + 4.0).abs() < 1e-9);
    }

    #[test]
    fn zly_tag_i_urwana_migawka_sa_odrzucane() {
        let snap = Snapshot { tick: 1, dynamic: przykladowy_dynamic() };
        let mut bytes = encode_snapshot(&snap);
        assert_eq!(decode_snapshot(&bytes[..3]), Err(ProtoError::Truncated));
        bytes[0] = 0x55;
        assert_eq!(decode_snapshot(&bytes), Err(ProtoError::BadTag(0x55)));
    }

    #[test]
    fn migawka_ze_stanu_gry_ma_obu_graczy_i_wrogow() {
        let mut state = crate::game::create_coop_game_state(0, 1, 2);
        for _ in 0..600 {
            crate::game::tick(&mut state, crate::constants::TICK_MS);
        }
        let d = dynamic_from_state(&state);
        assert!(d.tanks.len() >= 2, "obaj gracze muszą być w migawce");
        assert_eq!(d.tanks[0].id, 1);
        assert_eq!(d.tanks[0].kind, 0, "gracz ma rodzaj 0");
        let bytes = encode_snapshot(&Snapshot { tick: 600, dynamic: d });
        assert!(bytes.len() <= MAX_SNAPSHOT_BYTES, "migawka {} B", bytes.len());
    }

    #[test]
    fn migawka_nie_gubi_czolgow_przy_limicie_pola() {
        // Kodowanie liczności ma 4 bity — 15 czołgów to twardy sufit.
        let d = Dynamic {
            tanks: (0..15).map(|i| SnapTank { id: i, x: 0.0, y: 0.0, kind: 1, dir: 0, moving: false,
                tier: 0, shielded: false, frozen: false, blinking: false, flashing: false }).collect(),
            bullets: Vec::new(),
            powerups: Vec::new(),
        };
        let out = decode_snapshot(&encode_snapshot(&Snapshot { tick: 0, dynamic: d.clone() })).unwrap();
        assert_eq!(out.dynamic.tanks.len(), 15);
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::snapshot`
Expected: błąd kompilacji.

- [ ] **Step 3: Implementacja**

```rust
//! Migawka stanu dynamicznego: 30 Hz, samowystarczalna, kwantowana do u16
//! na oś. Ten sam zapis wchodzi w skład pełnego stanu przy reconnect.

use super::bits::{BitReader, BitWriter};
use super::{ProtoError, DG_SNAPSHOT};
use crate::game::GameState;
use crate::powerup::PowerupKind;
use crate::tank::{Kind, Side};

pub const POS_OFFSET: f64 = 8.0;
pub const POS_SCALE: f64 = 16.0;
pub const MAX_SNAPSHOT_BYTES: usize = 120;

/// Twarde sufity wynikające z szerokości pól liczności.
pub const MAX_TANKS: usize = 15;
pub const MAX_BULLETS: usize = 15;
pub const MAX_POWERUPS: usize = 3;

pub fn quantize_pos(v: f64) -> u16 {
    let q = ((v + POS_OFFSET) * POS_SCALE).round();
    if q < 0.0 {
        0
    } else if q > f64::from(u16::MAX) {
        u16::MAX
    } else {
        q as u16
    }
}

pub fn dequantize_pos(q: u16) -> f64 {
    f64::from(q) / POS_SCALE - POS_OFFSET
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapTank {
    pub id: u16,
    pub x: f64,
    pub y: f64,
    pub kind: u8,
    pub dir: u8,
    pub moving: bool,
    pub tier: u8,
    pub shielded: bool,
    pub frozen: bool,
    pub blinking: bool,
    pub flashing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapBullet {
    pub x: f64,
    pub y: f64,
    pub dir: u8,
    pub power: u8,
    pub enemy: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapPowerup {
    pub x: f64,
    pub y: f64,
    pub kind: u8,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dynamic {
    pub tanks: Vec<SnapTank>,
    pub bullets: Vec<SnapBullet>,
    pub powerups: Vec<SnapPowerup>,
}

impl Dynamic {
    /// Te same dane po przejściu przez siatkę kwantyzacji. Dekodowana migawka
    /// jest równa `quantized()` oryginału — to definicja poprawności roundtripu.
    pub fn quantized(&self) -> Dynamic {
        let q = |v: f64| dequantize_pos(quantize_pos(v));
        Dynamic {
            tanks: self.tanks.iter().map(|t| SnapTank { x: q(t.x), y: q(t.y), ..*t }).collect(),
            bullets: self.bullets.iter().map(|b| SnapBullet { x: q(b.x), y: q(b.y), ..*b }).collect(),
            powerups: self.powerups.iter().map(|p| SnapPowerup { x: q(p.x), y: q(p.y), ..*p }).collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub tick: u32,
    pub dynamic: Dynamic,
}

fn kind_id(k: Kind) -> u8 {
    match k {
        Kind::Player => 0,
        Kind::Basic => 1,
        Kind::Fast => 2,
        Kind::Power => 3,
        Kind::Armor => 4,
    }
}

fn powerup_id(k: PowerupKind) -> u8 {
    match k {
        PowerupKind::Star => 0,
        PowerupKind::Grenade => 1,
        PowerupKind::Helmet => 2,
        PowerupKind::Clock => 3,
        PowerupKind::Shovel => 4,
        PowerupKind::TankUp => 5,
    }
}

pub fn dynamic_from_state(state: &GameState) -> Dynamic {
    Dynamic {
        tanks: state
            .tanks
            .iter()
            .filter(|t| !t.dead)
            .take(MAX_TANKS)
            .map(|t| SnapTank {
                id: t.id as u16,
                x: t.rect.x,
                y: t.rect.y,
                kind: kind_id(t.kind),
                dir: t.dir as u8,
                moving: t.moving,
                tier: t.tier.min(3),
                shielded: t.shield_ms > 0.0,
                frozen: t.frozen_ms > 0.0,
                blinking: t.spawn_blink_ms > 0.0,
                flashing: t.flashing,
            })
            .collect(),
        bullets: state
            .bullets
            .iter()
            .filter(|b| !b.dead)
            .take(MAX_BULLETS)
            .map(|b| SnapBullet {
                x: b.rect.x,
                y: b.rect.y,
                dir: b.dir as u8,
                power: b.power.min(3),
                enemy: b.side == Side::Enemy,
            })
            .collect(),
        powerups: state
            .powerups
            .iter()
            .filter(|p| !p.taken)
            .take(MAX_POWERUPS)
            .map(|p| SnapPowerup { x: p.rect.x, y: p.rect.y, kind: powerup_id(p.kind) })
            .collect(),
    }
}

pub fn write_dynamic(w: &mut BitWriter, d: &Dynamic) {
    w.write(d.tanks.len().min(MAX_TANKS) as u32, 4);
    w.write(d.bullets.len().min(MAX_BULLETS) as u32, 4);
    w.write(d.powerups.len().min(MAX_POWERUPS) as u32, 2);
    for t in d.tanks.iter().take(MAX_TANKS) {
        w.write(u32::from(t.id), 16);
        w.write(u32::from(quantize_pos(t.x)), 16);
        w.write(u32::from(quantize_pos(t.y)), 16);
        w.write(u32::from(t.kind), 3);
        w.write(u32::from(t.dir), 2);
        w.write_bool(t.moving);
        w.write(u32::from(t.tier), 2);
        w.write_bool(t.shielded);
        w.write_bool(t.frozen);
        w.write_bool(t.blinking);
        w.write_bool(t.flashing);
    }
    for b in d.bullets.iter().take(MAX_BULLETS) {
        w.write(u32::from(quantize_pos(b.x)), 16);
        w.write(u32::from(quantize_pos(b.y)), 16);
        w.write(u32::from(b.dir), 2);
        w.write(u32::from(b.power), 2);
        w.write_bool(b.enemy);
    }
    for p in d.powerups.iter().take(MAX_POWERUPS) {
        w.write(u32::from(quantize_pos(p.x)), 16);
        w.write(u32::from(quantize_pos(p.y)), 16);
        w.write(u32::from(p.kind), 3);
    }
}

pub fn read_dynamic(r: &mut BitReader<'_>) -> Result<Dynamic, ProtoError> {
    let n_tanks = r.read(4)? as usize;
    let n_bullets = r.read(4)? as usize;
    let n_powerups = r.read(2)? as usize;

    let mut tanks = Vec::with_capacity(n_tanks);
    for _ in 0..n_tanks {
        let id = r.read(16)? as u16;
        let x = dequantize_pos(r.read(16)? as u16);
        let y = dequantize_pos(r.read(16)? as u16);
        let kind = r.read(3)? as u8;
        if kind > 4 {
            return Err(ProtoError::BadValue("rodzaj czołgu"));
        }
        tanks.push(SnapTank {
            id, x, y, kind,
            dir: r.read(2)? as u8,
            moving: r.read_bool()?,
            tier: r.read(2)? as u8,
            shielded: r.read_bool()?,
            frozen: r.read_bool()?,
            blinking: r.read_bool()?,
            flashing: r.read_bool()?,
        });
    }

    let mut bullets = Vec::with_capacity(n_bullets);
    for _ in 0..n_bullets {
        bullets.push(SnapBullet {
            x: dequantize_pos(r.read(16)? as u16),
            y: dequantize_pos(r.read(16)? as u16),
            dir: r.read(2)? as u8,
            power: r.read(2)? as u8,
            enemy: r.read_bool()?,
        });
    }

    let mut powerups = Vec::with_capacity(n_powerups);
    for _ in 0..n_powerups {
        let x = dequantize_pos(r.read(16)? as u16);
        let y = dequantize_pos(r.read(16)? as u16);
        let kind = r.read(3)? as u8;
        if kind > 5 {
            return Err(ProtoError::BadValue("rodzaj bonusu"));
        }
        powerups.push(SnapPowerup { x, y, kind });
    }

    Ok(Dynamic { tanks, bullets, powerups })
}

pub fn encode_snapshot(snap: &Snapshot) -> Vec<u8> {
    let mut w = BitWriter::new();
    w.write(u32::from(DG_SNAPSHOT), 8);
    w.write(snap.tick, 32);
    write_dynamic(&mut w, &snap.dynamic);
    w.finish()
}

pub fn decode_snapshot(bytes: &[u8]) -> Result<Snapshot, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    if tag != DG_SNAPSHOT {
        return Err(ProtoError::BadTag(tag));
    }
    let tick = r.read(32)?;
    let dynamic = read_dynamic(&mut r)?;
    Ok(Snapshot { tick, dynamic })
}
```

- [ ] **Step 4: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::snapshot`
Expected: PASS (7 testów). Jeśli `pelna_migawka_miesci_sie_w_budzecie` pokaże inny rozmiar niż 84 — przelicz układ bitów z tabeli i popraw kod albo tabelę, nie asercję.

- [ ] **Step 5: Commit**

```bash
git add crates/tank-core/src/proto/snapshot.rs
git commit -m "feat(proto): migawka stanu kwantowana do 84 bajtów"
```

---

### Task 6: Protokół — strumień niezawodny

Zdarzenia rzadkie i trwałe. Transport: **jeden strumień dwukierunkowy** na sesję, otwierany przez klienta zaraz po połączeniu. Każda wiadomość jest poprzedzona długością: `u16 big-endian` + ładunek. Jeden strumień, a nie strumień na wiadomość, bo tylko wtedy QUIC gwarantuje kolejność między zdarzeniami (zniszczenie cegły przed przyznaniem bonusu, który na niej leżał).

**Files:**
- Modify: `crates/tank-core/src/proto/messages.rs`

**Interfaces:**
- Consumes: `proto::bits::*`, `proto::*`, `proto::snapshot::{Dynamic, write_dynamic, read_dynamic}`
- Produces:
  - `proto::messages::RoomCodeBytes = [u8; 4]`, `proto::messages::SessionToken = [u8; 16]`
  - `proto::messages::PlayerStats { slot: u8, score: u32, lives: i8, tier: u8, connected: bool }`
  - `proto::messages::TallyRow { kind: u8, count: u16, points: u32 }`
  - `proto::messages::FullState { tick: u32, stage_index: u8, cells: Vec<u8> /* 676 */, eagle_alive: bool, freeze_ms: u16, shovel_ms: u16, pending_powerup: bool, spawned_count: u8, remaining_kinds: Vec<u8>, stats: Vec<PlayerStats>, dynamic: Dynamic }`
  - `proto::messages::ClientMessage { Hello { version: u8, token: Option<SessionToken> }, CreateRoom { stage_index: u8 }, JoinRoom { code: RoomCodeBytes }, SetStage { stage_index: u8 }, Start, TogglePause, ContinueSolo, Leave }`
  - `proto::messages::ServerMessage { Welcome { version: u8, token: SessionToken, slot: u8 }, Room { code: RoomCodeBytes, stage_index: u8, slot: u8, peers: u8 }, Peer { slot: u8, event: PeerEvent }, StageStart { stage_index: u8, tick: u32 }, Full(FullState), Terrain { changes: Vec<(u16, u8)> }, Powerup { spawned: bool, kind: u8, x: u16, y: u16 }, Fx { effects: Vec<(u8, u32, u16, u16)>, sounds: Vec<u8> }, Eagle, Stats(Vec<PlayerStats>), StageCleared { stage_index: u8, rows: Vec<(u8, Vec<TallyRow>, u32)> }, GameOver, Pause { paused: bool, by_slot: u8 }, Error { code: u8 } }`
  - `proto::messages::PeerEvent { Joined = 0, Left = 1, Disconnected = 2, Reconnected = 3, Gone = 4 }` — `Gone` po wyczerpaniu 60 s na powrót
  - `encode_client(&ClientMessage) -> Vec<u8>`, `decode_client(&[u8]) -> Result<ClientMessage, ProtoError>`
  - `encode_server(&ServerMessage) -> Vec<u8>`, `decode_server(&[u8]) -> Result<ServerMessage, ProtoError>`
  - `frame(payload: &[u8]) -> Vec<u8>` — dokleja prefiks długości
  - `proto::messages::FrameReader` — `new()`, `push(&mut self, chunk: &[u8]) -> Result<(), ProtoError>`, `next(&mut self) -> Option<Vec<u8>>`; składa ramki ze strumienia bajtów, odrzuca ramki dłuższe niż `MAX_FRAME_BYTES`

**Pola `Fx`:** krotka efektu to `(kind, value, x, y)` — `kind` 0 = boom, 1 = bigboom, 2 = score; `value` to liczba punktów (0 dla wybuchów); `x`/`y` kwantowane funkcją z Task 5. `sounds` to numery z `SOUND_NAMES`.

**Dlaczego `Fx`, a nie osobne zdarzenia:** rdzeń i tak produkuje co tick listy `effects` i `sounds`, a klient ma gotowy renderer i mikser na tych samych nazwach. Przepakowanie ich 1:1 jest krótsze niż wyliczanie „co się stało" z różnicy migawek i nie gubi niczego, czego renderer dziś używa.

- [ ] **Step 1: Napisz failujące testy**

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::snapshot::{Dynamic, SnapTank};

    fn token() -> SessionToken {
        let mut t = [0u8; 16];
        for (i, b) in t.iter_mut().enumerate() { *b = i as u8 * 7; }
        t
    }

    #[test]
    fn roundtrip_wszystkich_wiadomosci_klienta() {
        let msgs = vec![
            ClientMessage::Hello { version: PROTOCOL_VERSION, token: None },
            ClientMessage::Hello { version: PROTOCOL_VERSION, token: Some(token()) },
            ClientMessage::CreateRoom { stage_index: 34 },
            ClientMessage::JoinRoom { code: *b"K7XM" },
            ClientMessage::SetStage { stage_index: 0 },
            ClientMessage::Start,
            ClientMessage::TogglePause,
            ClientMessage::ContinueSolo,
            ClientMessage::Leave,
        ];
        for m in msgs {
            assert_eq!(decode_client(&encode_client(&m)).unwrap(), m, "rozjazd dla {m:?}");
        }
    }

    #[test]
    fn roundtrip_wszystkich_wiadomosci_serwera() {
        let stats = vec![
            PlayerStats { slot: 0, score: 12_300, lives: 2, tier: 3, connected: true },
            PlayerStats { slot: 1, score: 0, lives: -1, tier: 0, connected: false },
        ];
        let msgs = vec![
            ServerMessage::Welcome { version: PROTOCOL_VERSION, token: token(), slot: 1 },
            ServerMessage::Room { code: *b"K7XM", stage_index: 5, slot: 0, peers: 2 },
            ServerMessage::Peer { slot: 1, event: PeerEvent::Disconnected },
            ServerMessage::StageStart { stage_index: 5, tick: 0 },
            ServerMessage::Terrain { changes: vec![(0, 0), (675, 2), (300, 1)] },
            ServerMessage::Powerup { spawned: true, kind: 4, x: 512, y: 640 },
            ServerMessage::Fx { effects: vec![(2, 500, 100, 200), (0, 0, 10, 20)], sounds: vec![1, 2] },
            ServerMessage::Eagle,
            ServerMessage::Stats(stats.clone()),
            ServerMessage::StageCleared {
                stage_index: 5,
                rows: vec![(0, vec![TallyRow { kind: 1, count: 7, points: 700 }], 700)],
            },
            ServerMessage::GameOver,
            ServerMessage::Pause { paused: true, by_slot: 1 },
            ServerMessage::Error { code: ErrorCode::RoomFull.as_u8() },
        ];
        for m in msgs {
            assert_eq!(decode_server(&encode_server(&m)).unwrap(), m, "rozjazd dla {m:?}");
        }
    }

    #[test]
    fn roundtrip_pelnego_stanu() {
        let full = FullState {
            tick: 9001,
            stage_index: 12,
            cells: (0..676).map(|i| (i % 7) as u8).collect(),
            eagle_alive: true,
            freeze_ms: 5000,
            shovel_ms: 0,
            pending_powerup: true,
            spawned_count: 9,
            remaining_kinds: vec![1, 1, 2, 4, 3],
            stats: vec![PlayerStats { slot: 0, score: 500, lives: 3, tier: 1, connected: true }],
            dynamic: Dynamic {
                tanks: vec![SnapTank { id: 1, x: 64.0, y: 192.0, kind: 0, dir: 0, moving: false,
                    tier: 1, shielded: true, frozen: false, blinking: false, flashing: false }],
                bullets: Vec::new(),
                powerups: Vec::new(),
            },
        };
        let msg = ServerMessage::Full(full.clone());
        let bytes = encode_server(&msg);
        assert!(bytes.len() < MAX_FRAME_BYTES, "pełny stan {} B", bytes.len());
        match decode_server(&bytes).unwrap() {
            ServerMessage::Full(out) => {
                assert_eq!(out.cells, full.cells);
                assert_eq!(out.remaining_kinds, full.remaining_kinds);
                assert_eq!(out.stats, full.stats);
                assert_eq!(out.dynamic, full.dynamic.quantized());
                assert_eq!((out.tick, out.stage_index, out.freeze_ms), (9001, 12, 5000));
            }
            other => panic!("zdekodowano {other:?}"),
        }
    }

    #[test]
    fn nieznany_tag_jest_odrzucany() {
        assert_eq!(decode_client(&[0x99]), Err(ProtoError::BadTag(0x99)));
        assert_eq!(decode_server(&[0x00]), Err(ProtoError::BadTag(0x00)));
        assert_eq!(decode_client(&[]), Err(ProtoError::Truncated));
    }

    #[test]
    fn ramkowanie_sklada_wiadomosci_z_kawalkow() {
        let a = frame(&encode_client(&ClientMessage::Start));
        let b = frame(&encode_client(&ClientMessage::JoinRoom { code: *b"AB2X" }));
        let mut all = a.clone();
        all.extend_from_slice(&b);

        let mut fr = FrameReader::new();
        // Bajt po bajcie — najgorszy możliwy podział strumienia.
        let mut got = Vec::new();
        for byte in &all {
            fr.push(&[*byte]).unwrap();
            while let Some(f) = fr.next() { got.push(f); }
        }
        assert_eq!(got.len(), 2);
        assert_eq!(decode_client(&got[0]).unwrap(), ClientMessage::Start);
        assert_eq!(decode_client(&got[1]).unwrap(), ClientMessage::JoinRoom { code: *b"AB2X" });
    }

    #[test]
    fn ramka_ponad_limitem_jest_bledem() {
        let mut fr = FrameReader::new();
        let too_big = (MAX_FRAME_BYTES + 1) as u16;
        assert_eq!(fr.push(&too_big.to_be_bytes()), Err(ProtoError::BadValue("długość ramki")));
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::messages`
Expected: błąd kompilacji.

- [ ] **Step 3: Implementacja — typy i ramkowanie**

```rust
//! Wiadomości strumienia niezawodnego: zdarzenia rzadkie i trwałe.
//! Ramkowanie: u16 big-endian z długością ładunku, potem ładunek.

use super::bits::{BitReader, BitWriter};
use super::snapshot::{read_dynamic, write_dynamic, Dynamic};
use super::*;

pub type RoomCodeBytes = [u8; 4];
pub type SessionToken = [u8; 16];

pub const CELL_COUNT: usize = 676;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlayerStats {
    pub slot: u8,
    pub score: u32,
    pub lives: i8,
    pub tier: u8,
    pub connected: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TallyRow {
    pub kind: u8,
    pub count: u16,
    pub points: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PeerEvent {
    Joined = 0,
    Left = 1,
    Disconnected = 2,
    Reconnected = 3,
    Gone = 4,
}

impl PeerEvent {
    fn from_u8(v: u8) -> Option<PeerEvent> {
        match v {
            0 => Some(PeerEvent::Joined),
            1 => Some(PeerEvent::Left),
            2 => Some(PeerEvent::Disconnected),
            3 => Some(PeerEvent::Reconnected),
            4 => Some(PeerEvent::Gone),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct FullState {
    pub tick: u32,
    pub stage_index: u8,
    pub cells: Vec<u8>,
    pub eagle_alive: bool,
    pub freeze_ms: u16,
    pub shovel_ms: u16,
    pub pending_powerup: bool,
    pub spawned_count: u8,
    pub remaining_kinds: Vec<u8>,
    pub stats: Vec<PlayerStats>,
    pub dynamic: Dynamic,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ClientMessage {
    Hello { version: u8, token: Option<SessionToken> },
    CreateRoom { stage_index: u8 },
    JoinRoom { code: RoomCodeBytes },
    SetStage { stage_index: u8 },
    Start,
    TogglePause,
    ContinueSolo,
    Leave,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ServerMessage {
    Welcome { version: u8, token: SessionToken, slot: u8 },
    Room { code: RoomCodeBytes, stage_index: u8, slot: u8, peers: u8 },
    Peer { slot: u8, event: PeerEvent },
    StageStart { stage_index: u8, tick: u32 },
    Full(FullState),
    Terrain { changes: Vec<(u16, u8)> },
    Powerup { spawned: bool, kind: u8, x: u16, y: u16 },
    Fx { effects: Vec<(u8, u32, u16, u16)>, sounds: Vec<u8> },
    Eagle,
    Stats(Vec<PlayerStats>),
    StageCleared { stage_index: u8, rows: Vec<(u8, Vec<TallyRow>, u32)> },
    GameOver,
    Pause { paused: bool, by_slot: u8 },
    Error { code: u8 },
}

pub fn frame(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 2);
    out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// Składa ramki z bajtów przychodzących kawałkami dowolnej wielkości.
pub struct FrameReader {
    buf: Vec<u8>,
}

impl FrameReader {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<(), ProtoError> {
        self.buf.extend_from_slice(chunk);
        if self.buf.len() >= 2 {
            let len = u16::from_be_bytes([self.buf[0], self.buf[1]]) as usize;
            if len > MAX_FRAME_BYTES {
                return Err(ProtoError::BadValue("długość ramki"));
            }
        }
        Ok(())
    }

    pub fn next(&mut self) -> Option<Vec<u8>> {
        if self.buf.len() < 2 {
            return None;
        }
        let len = u16::from_be_bytes([self.buf[0], self.buf[1]]) as usize;
        if self.buf.len() < 2 + len {
            return None;
        }
        let payload = self.buf[2..2 + len].to_vec();
        self.buf.drain(..2 + len);
        Some(payload)
    }
}

impl Default for FrameReader {
    fn default() -> Self { Self::new() }
}
```

- [ ] **Step 4: Implementacja — kodowanie i dekodowanie**

Pomocniki na statystyki i tally (używane w kilku wiadomościach):

```rust
fn write_stats(w: &mut BitWriter, stats: &[PlayerStats]) {
    w.write(stats.len() as u32, 4);
    for s in stats {
        w.write(u32::from(s.slot), 4);
        w.write(s.score, 32);
        w.write((s.lives as i32 as u32) & 0xFF, 8); // i8 w uzupełnieniu do dwóch
        w.write(u32::from(s.tier), 2);
        w.write_bool(s.connected);
    }
}

fn read_stats(r: &mut BitReader<'_>) -> Result<Vec<PlayerStats>, ProtoError> {
    let n = r.read(4)? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(PlayerStats {
            slot: r.read(4)? as u8,
            score: r.read(32)?,
            lives: r.read(8)? as u8 as i8,
            tier: r.read(2)? as u8,
            connected: r.read_bool()?,
        });
    }
    Ok(out)
}
```

Kodowanie klienta:

```rust
pub fn encode_client(msg: &ClientMessage) -> Vec<u8> {
    let mut w = BitWriter::new();
    match msg {
        ClientMessage::Hello { version, token } => {
            w.write(u32::from(C_HELLO), 8);
            w.write(u32::from(*version), 8);
            match token {
                Some(t) => { w.write(1, 8); w.write_bytes(t); }
                None => w.write(0, 8),
            }
        }
        ClientMessage::CreateRoom { stage_index } => {
            w.write(u32::from(C_CREATE_ROOM), 8);
            w.write(u32::from(*stage_index), 8);
        }
        ClientMessage::JoinRoom { code } => {
            w.write(u32::from(C_JOIN_ROOM), 8);
            w.write_bytes(code);
        }
        ClientMessage::SetStage { stage_index } => {
            w.write(u32::from(C_SET_STAGE), 8);
            w.write(u32::from(*stage_index), 8);
        }
        ClientMessage::Start => w.write(u32::from(C_START), 8),
        ClientMessage::TogglePause => w.write(u32::from(C_TOGGLE_PAUSE), 8),
        ClientMessage::ContinueSolo => w.write(u32::from(C_CONTINUE_SOLO), 8),
        ClientMessage::Leave => w.write(u32::from(C_LEAVE), 8),
    }
    w.finish()
}

pub fn decode_client(bytes: &[u8]) -> Result<ClientMessage, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    Ok(match tag {
        C_HELLO => {
            let version = r.read(8)? as u8;
            let has = r.read(8)? as u8;
            let token = if has == 1 {
                let mut t = [0u8; 16];
                r.read_bytes(&mut t)?;
                Some(t)
            } else {
                None
            };
            ClientMessage::Hello { version, token }
        }
        C_CREATE_ROOM => ClientMessage::CreateRoom { stage_index: r.read(8)? as u8 },
        C_JOIN_ROOM => {
            let mut code = [0u8; 4];
            r.read_bytes(&mut code)?;
            ClientMessage::JoinRoom { code }
        }
        C_SET_STAGE => ClientMessage::SetStage { stage_index: r.read(8)? as u8 },
        C_START => ClientMessage::Start,
        C_TOGGLE_PAUSE => ClientMessage::TogglePause,
        C_CONTINUE_SOLO => ClientMessage::ContinueSolo,
        C_LEAVE => ClientMessage::Leave,
        other => return Err(ProtoError::BadTag(other)),
    })
}
```

Kodowanie serwera — te same wzorce, z pełnym stanem jako największą wiadomością:

```rust
pub fn encode_server(msg: &ServerMessage) -> Vec<u8> {
    let mut w = BitWriter::new();
    match msg {
        ServerMessage::Welcome { version, token, slot } => {
            w.write(u32::from(S_WELCOME), 8);
            w.write(u32::from(*version), 8);
            w.write_bytes(token);
            w.write(u32::from(*slot), 8);
        }
        ServerMessage::Room { code, stage_index, slot, peers } => {
            w.write(u32::from(S_ROOM), 8);
            w.write_bytes(code);
            w.write(u32::from(*stage_index), 8);
            w.write(u32::from(*slot), 8);
            w.write(u32::from(*peers), 8);
        }
        ServerMessage::Peer { slot, event } => {
            w.write(u32::from(S_PEER), 8);
            w.write(u32::from(*slot), 8);
            w.write(*event as u32, 8);
        }
        ServerMessage::StageStart { stage_index, tick } => {
            w.write(u32::from(S_STAGE_START), 8);
            w.write(u32::from(*stage_index), 8);
            w.write(*tick, 32);
        }
        ServerMessage::Full(f) => {
            w.write(u32::from(S_FULL_STATE), 8);
            w.write(f.tick, 32);
            w.write(u32::from(f.stage_index), 8);
            w.write_bytes(&f.cells);
            w.write_bool(f.eagle_alive);
            w.write_bool(f.pending_powerup);
            w.write(u32::from(f.freeze_ms), 16);
            w.write(u32::from(f.shovel_ms), 16);
            w.write(u32::from(f.spawned_count), 8);
            w.write(f.remaining_kinds.len() as u32, 8);
            w.write_bytes(&f.remaining_kinds);
            write_stats(&mut w, &f.stats);
            write_dynamic(&mut w, &f.dynamic);
        }
        ServerMessage::Terrain { changes } => {
            w.write(u32::from(S_TERRAIN), 8);
            w.write(changes.len() as u32, 16);
            for (index, tile) in changes {
                w.write(u32::from(*index), 16);
                w.write(u32::from(*tile), 4);
            }
        }
        ServerMessage::Powerup { spawned, kind, x, y } => {
            w.write(u32::from(S_POWERUP), 8);
            w.write_bool(*spawned);
            w.write(u32::from(*kind), 3);
            w.write(u32::from(*x), 16);
            w.write(u32::from(*y), 16);
        }
        ServerMessage::Fx { effects, sounds } => {
            w.write(u32::from(S_FX), 8);
            w.write(effects.len() as u32, 8);
            for (kind, value, x, y) in effects {
                w.write(u32::from(*kind), 2);
                w.write(*value, 16);
                w.write(u32::from(*x), 16);
                w.write(u32::from(*y), 16);
            }
            w.write(sounds.len() as u32, 8);
            w.write_bytes(sounds);
        }
        ServerMessage::Eagle => w.write(u32::from(S_EAGLE), 8),
        ServerMessage::Stats(stats) => {
            w.write(u32::from(S_STATS), 8);
            write_stats(&mut w, stats);
        }
        ServerMessage::StageCleared { stage_index, rows } => {
            w.write(u32::from(S_STAGE_CLEARED), 8);
            w.write(u32::from(*stage_index), 8);
            w.write(rows.len() as u32, 4);
            for (slot, tally, total) in rows {
                w.write(u32::from(*slot), 4);
                w.write(tally.len() as u32, 4);
                for row in tally {
                    w.write(u32::from(row.kind), 3);
                    w.write(u32::from(row.count), 16);
                    w.write(row.points, 32);
                }
                w.write(*total, 32);
            }
        }
        ServerMessage::GameOver => w.write(u32::from(S_GAME_OVER), 8),
        ServerMessage::Pause { paused, by_slot } => {
            w.write(u32::from(S_PAUSE), 8);
            w.write_bool(*paused);
            w.write(u32::from(*by_slot), 7);
        }
        ServerMessage::Error { code } => {
            w.write(u32::from(S_ERROR), 8);
            w.write(u32::from(*code), 8);
        }
    }
    w.finish()
}
```

`decode_server` jest lustrem powyższego — czyta tag, potem pola w tej samej kolejności i tych samych szerokościach. Dwie pułapki, na które trzeba uważać przy pisaniu:

1. `Full` czyta `cells` przez `read_bytes(&mut vec![0u8; CELL_COUNT])`, a długość `remaining_kinds` z osobnego bajtu — nie z pozostałej długości bufora.
2. `Terrain` ma licznik 16-bitowy (przy łopacie potrafi zmienić się kilkadziesiąt komórek naraz), a numer kafla 4-bitowy (7 rodzajów).

```rust
pub fn decode_server(bytes: &[u8]) -> Result<ServerMessage, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    Ok(match tag {
        S_WELCOME => {
            let version = r.read(8)? as u8;
            let mut token = [0u8; 16];
            r.read_bytes(&mut token)?;
            ServerMessage::Welcome { version, token, slot: r.read(8)? as u8 }
        }
        S_ROOM => {
            let mut code = [0u8; 4];
            r.read_bytes(&mut code)?;
            ServerMessage::Room {
                code,
                stage_index: r.read(8)? as u8,
                slot: r.read(8)? as u8,
                peers: r.read(8)? as u8,
            }
        }
        S_PEER => {
            let slot = r.read(8)? as u8;
            let raw = r.read(8)? as u8;
            let event = PeerEvent::from_u8(raw).ok_or(ProtoError::BadValue("zdarzenie gracza"))?;
            ServerMessage::Peer { slot, event }
        }
        S_STAGE_START => ServerMessage::StageStart {
            stage_index: r.read(8)? as u8,
            tick: r.read(32)?,
        },
        S_FULL_STATE => {
            let tick = r.read(32)?;
            let stage_index = r.read(8)? as u8;
            let mut cells = vec![0u8; CELL_COUNT];
            r.read_bytes(&mut cells)?;
            let eagle_alive = r.read_bool()?;
            let pending_powerup = r.read_bool()?;
            let freeze_ms = r.read(16)? as u16;
            let shovel_ms = r.read(16)? as u16;
            let spawned_count = r.read(8)? as u8;
            let n = r.read(8)? as usize;
            let mut remaining_kinds = vec![0u8; n];
            r.read_bytes(&mut remaining_kinds)?;
            let stats = read_stats(&mut r)?;
            let dynamic = read_dynamic(&mut r)?;
            ServerMessage::Full(FullState {
                tick, stage_index, cells, eagle_alive, freeze_ms, shovel_ms,
                pending_powerup, spawned_count, remaining_kinds, stats, dynamic,
            })
        }
        S_TERRAIN => {
            let n = r.read(16)? as usize;
            let mut changes = Vec::with_capacity(n);
            for _ in 0..n {
                changes.push((r.read(16)? as u16, r.read(4)? as u8));
            }
            ServerMessage::Terrain { changes }
        }
        S_POWERUP => ServerMessage::Powerup {
            spawned: r.read_bool()?,
            kind: r.read(3)? as u8,
            x: r.read(16)? as u16,
            y: r.read(16)? as u16,
        },
        S_FX => {
            let n = r.read(8)? as usize;
            let mut effects = Vec::with_capacity(n);
            for _ in 0..n {
                effects.push((r.read(2)? as u8, r.read(16)?, r.read(16)? as u16, r.read(16)? as u16));
            }
            let m = r.read(8)? as usize;
            let mut sounds = vec![0u8; m];
            r.read_bytes(&mut sounds)?;
            ServerMessage::Fx { effects, sounds }
        }
        S_EAGLE => ServerMessage::Eagle,
        S_STATS => ServerMessage::Stats(read_stats(&mut r)?),
        S_STAGE_CLEARED => {
            let stage_index = r.read(8)? as u8;
            let n = r.read(4)? as usize;
            let mut rows = Vec::with_capacity(n);
            for _ in 0..n {
                let slot = r.read(4)? as u8;
                let k = r.read(4)? as usize;
                let mut tally = Vec::with_capacity(k);
                for _ in 0..k {
                    tally.push(TallyRow {
                        kind: r.read(3)? as u8,
                        count: r.read(16)? as u16,
                        points: r.read(32)?,
                    });
                }
                rows.push((slot, tally, r.read(32)?));
            }
            ServerMessage::StageCleared { stage_index, rows }
        }
        S_GAME_OVER => ServerMessage::GameOver,
        S_PAUSE => ServerMessage::Pause { paused: r.read_bool()?, by_slot: r.read(7)? as u8 },
        S_ERROR => ServerMessage::Error { code: r.read(8)? as u8 },
        other => return Err(ProtoError::BadTag(other)),
    })
}
```

- [ ] **Step 5: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml proto::`
Expected: PASS (cały moduł `proto`).

- [ ] **Step 6: Sprawdź, że rdzeń jako całość jest zielony**

Run: `cargo test --manifest-path crates/tank-core/Cargo.toml`
Expected: PASS, w tym replaye.

- [ ] **Step 7: Commit**

```bash
git add crates/tank-core/src/proto/messages.rs
git commit -m "feat(proto): wiadomości strumienia niezawodnego i ramkowanie"
```

---

### Task 7: tank-server — szkielet, certyfikat i konfiguracja

Serwer, który się podnosi, generuje certyfikat self-signed, wypisuje jego hash i przyjmuje sesje WebTransport, ale jeszcze nic z nimi nie robi. Osobne zadanie, bo toolchain, certyfikaty i skrypty npm mają własną klasę awarii i warto je zamknąć, zanim dojdzie logika.

**Files:**
- Create: `crates/tank-server/Cargo.toml`
- Create: `crates/tank-server/src/main.rs`
- Create: `crates/tank-server/src/config.rs`
- Modify: `Cargo.toml` (root — nowy member workspace)
- Modify: `package.json` (skrypt `server`)
- Modify: `.gitignore` (`dev-cert-hash.json`)

**Interfaces:**
- Consumes: `tank_core::proto::PROTOCOL_VERSION`
- Produces:
  - `config::ServerOptions { bind: SocketAddr, cert_hash_path: PathBuf, room_ttl_ms: u64, reconnect_grace_ms: u64 }` z `ServerOptions::from_env() -> anyhow::Result<ServerOptions>`
  - binarka `tank-server`, uruchamiana przez `npm run server`
  - plik `dev-cert-hash.json` o kształcie `{"algorithm":"sha-256","value":[u8; 32],"hex":"…","url":"https://localhost:4433"}`

**Zmienne środowiskowe:** `TANK_BIND` (domyślnie `127.0.0.1:4433`), `TANK_CERT_HASH_PATH` (domyślnie `dev-cert-hash.json`), `TANK_ROOM_TTL_MS` (domyślnie `600000` — 10 minut z speca), `TANK_RECONNECT_GRACE_MS` (domyślnie `60000` — 60 s z speca).

- [ ] **Step 1: Utwórz crate i dopisz go do workspace**

`Cargo.toml` w katalogu głównym:

```toml
[workspace]
members = ["crates/tank-core", "crates/tank-server"]
resolver = "2"
```

`crates/tank-server/Cargo.toml`:

```toml
[package]
name = "tank-server"
version = "0.1.0"
edition = "2021"

[dependencies]
tank-core = { path = "../tank-core" }
tokio = { version = "1", features = ["rt-multi-thread", "macros", "time", "sync", "signal"] }
wtransport = "0.7"
anyhow = "1"
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter"] }

[dev-dependencies]
tokio = { version = "1", features = ["rt-multi-thread", "macros", "time", "sync", "test-util"] }
```

- [ ] **Step 2: Napisz failujący test konfiguracji**

`crates/tank-server/src/config.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domyslne_opcje_biora_wartosci_ze_speca() {
        let o = ServerOptions::from_map(|_| None).unwrap();
        assert_eq!(o.bind.to_string(), "127.0.0.1:4433");
        assert_eq!(o.room_ttl_ms, 600_000);
        assert_eq!(o.reconnect_grace_ms, 60_000);
        assert_eq!(o.cert_hash_path.to_str().unwrap(), "dev-cert-hash.json");
    }

    #[test]
    fn zmienne_srodowiskowe_nadpisuja_domyslne() {
        let o = ServerOptions::from_map(|k| match k {
            "TANK_BIND" => Some("0.0.0.0:5000".into()),
            "TANK_ROOM_TTL_MS" => Some("1234".into()),
            _ => None,
        })
        .unwrap();
        assert_eq!(o.bind.to_string(), "0.0.0.0:5000");
        assert_eq!(o.room_ttl_ms, 1234);
        assert_eq!(o.reconnect_grace_ms, 60_000);
    }

    #[test]
    fn zly_adres_daje_czytelny_blad() {
        let err = ServerOptions::from_map(|k| (k == "TANK_BIND").then(|| "nie-adres".into()))
            .unwrap_err()
            .to_string();
        assert!(err.contains("TANK_BIND"), "komunikat: {err}");
    }
}
```

- [ ] **Step 3: Uruchom test — musi failować**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml`
Expected: błąd kompilacji — brak `ServerOptions`.

- [ ] **Step 4: Implementacja `config.rs`**

```rust
//! Konfiguracja serwera. Czytana ze zmiennych środowiskowych, ale sparametryzowana
//! funkcją odczytu, żeby testy nie musiały dotykać globalnego środowiska procesu.

use anyhow::{anyhow, Context, Result};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct ServerOptions {
    pub bind: SocketAddr,
    pub cert_hash_path: PathBuf,
    /// Po tylu ms pokój, do którego nikt nie dołączył, jest sprzątany.
    pub room_ttl_ms: u64,
    /// Ile czasu ma rozłączony gracz na powrót z tokenem sesji.
    pub reconnect_grace_ms: u64,
}

impl ServerOptions {
    pub fn from_env() -> Result<Self> {
        Self::from_map(|key| std::env::var(key).ok())
    }

    pub fn from_map<F>(get: F) -> Result<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let bind_raw = get("TANK_BIND").unwrap_or_else(|| "127.0.0.1:4433".into());
        let bind: SocketAddr = bind_raw
            .parse()
            .with_context(|| format!("TANK_BIND=\"{bind_raw}\" nie jest adresem gniazda"))?;

        let num = |key: &str, default: u64| -> Result<u64> {
            match get(key) {
                None => Ok(default),
                Some(v) => v.parse().map_err(|_| anyhow!("{key}=\"{v}\" nie jest liczbą")),
            }
        };

        Ok(ServerOptions {
            bind,
            cert_hash_path: get("TANK_CERT_HASH_PATH")
                .unwrap_or_else(|| "dev-cert-hash.json".into())
                .into(),
            room_ttl_ms: num("TANK_ROOM_TTL_MS", 600_000)?,
            reconnect_grace_ms: num("TANK_RECONNECT_GRACE_MS", 60_000)?,
        })
    }
}
```

- [ ] **Step 5: Napisz `main.rs`**

```rust
//! Serwer co-opu Tank 1990: WebTransport (QUIC) + autorytatywna pętla pokoi.

mod config;

use anyhow::{Context, Result};
use config::ServerOptions;
use tank_core::proto::PROTOCOL_VERSION;
use wtransport::{Endpoint, Identity, ServerConfig};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "tank_server=info".into()),
        )
        .init();

    let opts = ServerOptions::from_env()?;

    // Certyfikat self-signed na potrzeby developmentu. Przeglądarka przyjmie go
    // tylko przez `serverCertificateHashes`, dlatego hash trafia do pliku, który
    // klient pobiera ze statycznego serwera plików.
    let identity = Identity::self_signed(["localhost", "127.0.0.1", "::1"])
        .context("nie udało się wygenerować certyfikatu self-signed")?;
    write_cert_hash(&identity, &opts).context("zapis hasha certyfikatu")?;

    let server_config = ServerConfig::builder()
        .with_bind_address(opts.bind)
        .with_identity(identity)
        .build();
    let endpoint = Endpoint::server(server_config).context("nasłuch QUIC")?;

    tracing::info!(
        bind = %opts.bind,
        version = PROTOCOL_VERSION,
        "tank-server nasłuchuje"
    );

    loop {
        let incoming = endpoint.accept().await;
        tokio::spawn(async move {
            match incoming.await {
                Ok(request) => match request.accept().await {
                    // Task 10 podepnie tu obsługę sesji.
                    Ok(connection) => {
                        tracing::info!(id = connection.stable_id(), "sesja przyjęta");
                    }
                    Err(e) => tracing::warn!(error = %e, "odrzucona sesja"),
                },
                Err(e) => tracing::warn!(error = %e, "błędne żądanie sesji"),
            }
        });
    }
}

fn write_cert_hash(identity: &Identity, opts: &ServerOptions) -> Result<()> {
    let chain = identity.certificate_chain();
    let cert = chain.as_slice().first().context("pusty łańcuch certyfikatów")?;
    let hash = cert.hash();
    let bytes: &[u8] = hash.as_ref();
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let values: Vec<String> = bytes.iter().map(|b| b.to_string()).collect();
    let json = format!(
        "{{\"algorithm\":\"sha-256\",\"value\":[{}],\"hex\":\"{hex}\",\"url\":\"https://{}\"}}\n",
        values.join(","),
        opts.bind,
    );
    std::fs::write(&opts.cert_hash_path, json)?;
    tracing::info!(path = %opts.cert_hash_path.display(), hex = %hex, "hash certyfikatu zapisany");
    Ok(())
}
```

- [ ] **Step 6: Zbuduj i uruchom serwer ręcznie**

```bash
cargo run --manifest-path crates/tank-server/Cargo.toml
```

Expected: log `tank-server nasłuchuje bind=127.0.0.1:4433` oraz `hash certyfikatu zapisany`. Sprawdź plik:

```bash
cat dev-cert-hash.json
```

Expected: JSON z 32 liczbami w `value` i 64-znakowym `hex`. Zatrzymaj serwer `Ctrl+C`.

Jeśli `Identity::self_signed` albo `certificate_chain()/hash()` nie zgadzają się sygnaturą z wersją wtransport zaciągniętą przez cargo, sprawdź `cargo doc --open -p wtransport` i dopasuj wywołanie — reszta zadania nie zależy od kształtu tego API.

- [ ] **Step 7: Dopisz skrypty i `.gitignore`**

`package.json` — sekcja `scripts`:

```json
"server": "cargo run --release --manifest-path crates/tank-server/Cargo.toml",
"test:rust": "cargo test --workspace"
```

`.gitignore` — dopisz linię:

```
dev-cert-hash.json
```

- [ ] **Step 8: Uruchom testy workspace**

Run: `cargo test --workspace`
Expected: PASS (rdzeń + 3 testy konfiguracji serwera).

- [ ] **Step 9: Commit**

```bash
git add Cargo.toml crates/tank-server package.json .gitignore
git commit -m "feat(server): szkielet tank-server z certyfikatem self-signed"
```

---

### Task 8: tank-server — kody pokoi i rejestr

Czysta logika kojarzenia graczy, bez jednej linijki sieci. Testuje się natychmiastowo, bo czas wchodzi parametrem, a nie z zegara systemowego.

**Files:**
- Create: `crates/tank-server/src/rooms.rs`
- Modify: `crates/tank-server/src/main.rs` (`mod rooms;`)

**Interfaces:**
- Consumes: `tank_core::rng::Mulberry32`, `tank_core::proto::messages::{RoomCodeBytes, SessionToken}`, `tank_core::proto::ErrorCode`
- Produces:
  - `rooms::CODE_ALPHABET: &[u8; 24]`
  - `rooms::RoomCode([u8; 4])` z `RoomCode::generate(&mut Mulberry32) -> RoomCode`, `RoomCode::parse(&[u8]) -> Option<RoomCode>` (normalizuje małe litery na wielkie, odrzuca znaki spoza alfabetu), `as_bytes(&self) -> RoomCodeBytes`, `to_string(&self) -> String` (przez `Display`)
  - `rooms::JoinOutcome { Created { code: RoomCode, slot: u8 }, Joined { code: RoomCode, slot: u8 }, Reconnected { code: RoomCode, slot: u8 }, Rejected(ErrorCode) }`
  - `rooms::RoomMeta { code, stage_index, created_at_ms, slots: [SlotMeta; MAX_SLOTS], ever_full }` z `occupied() -> usize`
  - `rooms::Registry` — `new(seed: u32)`, `create(now_ms: u64, stage_index: u8) -> RoomCode`, `join(code: RoomCode, now_ms: u64) -> JoinOutcome`, `reconnect(token: SessionToken) -> Option<(RoomCode, u8)>`, `bind_token(code, slot, token)`, `leave(code, slot)`, `sweep(now_ms: u64, ttl_ms: u64) -> Vec<RoomCode>`, `get_mut(code) -> Option<&mut RoomMeta>`, `len() -> usize`
  - `rooms::MAX_SLOTS: usize = 2`

**Alfabet kodu:** 24 znaki bez mylących par — `ABCDEFGHJKLMNPQRSTUVWXYZ` (bez `I` i `O`) i bez cyfr w ogóle. Cztery znaki z 24 to 331 776 kombinacji; przy kolizji `create` losuje ponownie (do 64 prób, potem panika z komunikatem — przy takiej przestrzeni oznaczałaby awarię RNG, nie natłok graczy).

Uwaga na nazwy: `rooms::RoomMeta` to **metadane** kojarzenia (kod, sloty, tokeny, czas utworzenia). Stan rozgrywki mieszka w `room::Room` z Task 9 i jest trzymany osobno, przez huba. Te dwa typy nigdy się nie mieszają.

- [ ] **Step 1: Napisz failujące testy**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn token(n: u8) -> SessionToken {
        let mut t = [0u8; 16];
        t[0] = n;
        t
    }

    #[test]
    fn kod_uzywa_tylko_bezpiecznego_alfabetu() {
        let mut rng = Mulberry32::new(7);
        for _ in 0..500 {
            let code = RoomCode::generate(&mut rng);
            for b in code.as_bytes() {
                assert!(CODE_ALPHABET.contains(&b), "znak {} spoza alfabetu", b as char);
                assert!(!b"IO01".contains(&b), "mylący znak {} w kodzie", b as char);
            }
        }
    }

    #[test]
    fn parse_normalizuje_male_litery_i_odrzuca_smieci() {
        assert_eq!(RoomCode::parse(b"k7xm"), None, "cyfry nie należą do alfabetu");
        assert_eq!(RoomCode::parse(b"kxym").map(|c| c.to_string()), Some("KXYM".to_string()));
        assert_eq!(RoomCode::parse(b"KXY"), None);
        assert_eq!(RoomCode::parse(b"KXYMM"), None);
        assert_eq!(RoomCode::parse(b"KXIM"), None, "I jest wykluczone jako mylące");
    }

    #[test]
    fn zalozenie_i_dolaczenie_daje_dwa_sloty() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        assert_eq!(reg.join(code, 10), JoinOutcome::Joined { code, slot: 1 });
        // Założyciel dostał slot 0 już przy `create`.
        assert_eq!(reg.get_mut(code).unwrap().occupied(), 2);
    }

    #[test]
    fn trzeci_gracz_dostaje_room_full() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.join(code, 1);
        assert_eq!(reg.join(code, 2), JoinOutcome::Rejected(ErrorCode::RoomFull));
    }

    #[test]
    fn nieistniejacy_kod_daje_room_not_found() {
        let mut reg = Registry::new(1);
        let code = RoomCode::parse(b"ZZZZ").unwrap();
        assert_eq!(reg.join(code, 0), JoinOutcome::Rejected(ErrorCode::RoomNotFound));
    }

    #[test]
    fn reconnect_po_tokenie_wraca_na_swoj_slot() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.bind_token(code, 0, token(9));
        reg.join(code, 1);
        reg.bind_token(code, 1, token(8));
        assert_eq!(reg.reconnect(token(8)), Some((code, 1)));
        assert_eq!(reg.reconnect(token(1)), None);
    }

    #[test]
    fn zwolniony_slot_wraca_do_puli() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.join(code, 1);
        reg.leave(code, 1);
        assert_eq!(reg.join(code, 2), JoinOutcome::Joined { code, slot: 1 });
    }

    #[test]
    fn sweep_usuwa_pokoj_bez_drugiego_gracza_po_ttl() {
        let mut reg = Registry::new(1);
        let osamotniony = reg.create(0, 0);
        let pelny = reg.create(0, 0);
        reg.join(pelny, 0);
        // TTL 10 minut ze speca.
        let usuniete = reg.sweep(600_001, 600_000);
        assert_eq!(usuniete, vec![osamotniony]);
        assert_eq!(reg.len(), 1);
        assert!(reg.get_mut(pelny).is_some());
    }

    #[test]
    fn sweep_nie_rusza_swiezego_pokoju() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        assert!(reg.sweep(599_999, 600_000).is_empty());
        assert!(reg.get_mut(code).is_some());
    }

    #[test]
    fn kody_sie_nie_powtarzaja_w_ramach_rejestru() {
        let mut reg = Registry::new(42);
        let mut seen = std::collections::HashSet::new();
        for _ in 0..2000 {
            assert!(seen.insert(reg.create(0, 0)), "rejestr wydał ten sam kod dwa razy");
        }
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml rooms::`
Expected: błąd kompilacji.

- [ ] **Step 3: Implementacja**

```rust
//! Kojarzenie graczy: kody pokoi i rejestr. Zero sieci i zero zegara —
//! czas wchodzi parametrem, więc testy są natychmiastowe i deterministyczne.

use std::collections::HashMap;
use tank_core::proto::messages::{RoomCodeBytes, SessionToken};
use tank_core::proto::ErrorCode;
use tank_core::rng::Mulberry32;

pub const MAX_SLOTS: usize = 2;

/// 24 znaki bez par mylących przy przepisywaniu kodu na głos albo z ekranu:
/// bez `I`/`O` (mylone z `1`/`0`) i bez cyfr.
pub const CODE_ALPHABET: &[u8; 24] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct RoomCode([u8; 4]);

impl RoomCode {
    pub fn generate(rng: &mut Mulberry32) -> RoomCode {
        let mut out = [0u8; 4];
        for slot in out.iter_mut() {
            let i = (rng.next() * CODE_ALPHABET.len() as f64).floor() as usize;
            *slot = CODE_ALPHABET[i.min(CODE_ALPHABET.len() - 1)];
        }
        RoomCode(out)
    }

    pub fn parse(raw: &[u8]) -> Option<RoomCode> {
        if raw.len() != 4 {
            return None;
        }
        let mut out = [0u8; 4];
        for (i, b) in raw.iter().enumerate() {
            let upper = b.to_ascii_uppercase();
            if !CODE_ALPHABET.contains(&upper) {
                return None;
            }
            out[i] = upper;
        }
        Some(RoomCode(out))
    }

    pub fn as_bytes(&self) -> RoomCodeBytes {
        self.0
    }
}

impl std::fmt::Display for RoomCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", String::from_utf8_lossy(&self.0))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JoinOutcome {
    Created { code: RoomCode, slot: u8 },
    Joined { code: RoomCode, slot: u8 },
    Reconnected { code: RoomCode, slot: u8 },
    Rejected(ErrorCode),
}

#[derive(Clone, Debug, Default)]
pub struct SlotMeta {
    pub taken: bool,
    pub token: Option<SessionToken>,
}

/// Metadane kojarzenia. Stan rozgrywki to osobny typ — `room::Room` z Task 9.
#[derive(Clone, Debug)]
pub struct RoomMeta {
    pub code: RoomCode,
    pub stage_index: u8,
    pub created_at_ms: u64,
    pub slots: [SlotMeta; MAX_SLOTS],
    /// Ustawiane przy pierwszym dołączeniu drugiego gracza — od tej chwili
    /// pokój nie podlega sprzątaniu po TTL.
    pub ever_full: bool,
}

impl RoomMeta {
    pub fn occupied(&self) -> usize {
        self.slots.iter().filter(|s| s.taken).count()
    }

    fn free_slot(&self) -> Option<u8> {
        self.slots.iter().position(|s| !s.taken).map(|i| i as u8)
    }
}

pub struct Registry {
    rooms: HashMap<RoomCode, RoomMeta>,
    tokens: HashMap<SessionToken, (RoomCode, u8)>,
    rng: Mulberry32,
}

impl Registry {
    pub fn new(seed: u32) -> Self {
        Self { rooms: HashMap::new(), tokens: HashMap::new(), rng: Mulberry32::new(seed) }
    }

    pub fn len(&self) -> usize {
        self.rooms.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rooms.is_empty()
    }

    /// Zakłada pokój i od razu sadza założyciela na slocie 0.
    pub fn create(&mut self, now_ms: u64, stage_index: u8) -> RoomCode {
        let mut code = RoomCode::generate(&mut self.rng);
        let mut attempts = 0;
        while self.rooms.contains_key(&code) {
            attempts += 1;
            assert!(attempts < 64, "64 kolizje kodu pokoju z rzędu — awaria RNG");
            code = RoomCode::generate(&mut self.rng);
        }
        let mut room = RoomMeta {
            code,
            stage_index,
            created_at_ms: now_ms,
            slots: Default::default(),
            ever_full: false,
        };
        room.slots[0].taken = true;
        self.rooms.insert(code, room);
        code
    }

    pub fn join(&mut self, code: RoomCode, _now_ms: u64) -> JoinOutcome {
        let Some(room) = self.rooms.get_mut(&code) else {
            return JoinOutcome::Rejected(ErrorCode::RoomNotFound);
        };
        match room.free_slot() {
            Some(slot) => {
                room.slots[slot as usize].taken = true;
                if room.occupied() == MAX_SLOTS {
                    room.ever_full = true;
                }
                JoinOutcome::Joined { code, slot }
            }
            None => JoinOutcome::Rejected(ErrorCode::RoomFull),
        }
    }

    pub fn bind_token(&mut self, code: RoomCode, slot: u8, token: SessionToken) {
        if let Some(room) = self.rooms.get_mut(&code) {
            room.slots[slot as usize].token = Some(token);
            self.tokens.insert(token, (code, slot));
        }
    }

    pub fn reconnect(&mut self, token: SessionToken) -> Option<(RoomCode, u8)> {
        let (code, slot) = *self.tokens.get(&token)?;
        self.rooms.contains_key(&code).then_some((code, slot))
    }

    pub fn leave(&mut self, code: RoomCode, slot: u8) {
        if let Some(room) = self.rooms.get_mut(&code) {
            if let Some(token) = room.slots[slot as usize].token.take() {
                self.tokens.remove(&token);
            }
            room.slots[slot as usize].taken = false;
        }
    }

    pub fn get_mut(&mut self, code: RoomCode) -> Option<&mut RoomMeta> {
        self.rooms.get_mut(&code)
    }

    /// Sprząta pokoje, do których nikt nie dołączył w `ttl_ms`, oraz pokoje
    /// całkiem opuszczone. Zwraca kody usuniętych — hub rozsyła po nich zamknięcie.
    pub fn sweep(&mut self, now_ms: u64, ttl_ms: u64) -> Vec<RoomCode> {
        let dead: Vec<RoomCode> = self
            .rooms
            .values()
            .filter(|r| {
                let przeterminowany = !r.ever_full && now_ms.saturating_sub(r.created_at_ms) > ttl_ms;
                przeterminowany || r.occupied() == 0
            })
            .map(|r| r.code)
            .collect();
        for code in &dead {
            if let Some(room) = self.rooms.remove(code) {
                for slot in room.slots.iter() {
                    if let Some(token) = slot.token {
                        self.tokens.remove(&token);
                    }
                }
            }
        }
        dead
    }
}
```

- [ ] **Step 4: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml rooms::`
Expected: PASS (10 testów).

- [ ] **Step 5: Commit**

```bash
git add crates/tank-server/src
git commit -m "feat(server): kody pokoi i rejestr bez zależności od sieci"
```

---

### Task 9: tank-server — pokój z autorytatywną pętlą

Serce serwera, napisane tak, żeby dało się je testować bez gniazd: `Room` jest **synchroniczny i czysty**. Dostaje wejścia i czas, oddaje listę pakietów do wysłania. Warstwa sieciowa (Task 10) tylko go pompuje.

**Files:**
- Create: `crates/tank-server/src/room.rs`
- Modify: `crates/tank-server/src/main.rs` (`mod room;`)

**Interfaces:**
- Consumes: `rooms::{RoomCode, MAX_SLOTS}`, `tank_core::game::*`, `tank_core::constants::{TICK_MS, CLEARED_HOLD_MS, STAGE_COUNT}`, `tank_core::proto::{input::*, snapshot::*, messages::*, ErrorCode}`
- Produces:
  - `room::Delivery { Datagram, Reliable }`
  - `room::Target { Slot(u8), All, Except(u8) }`
  - `room::Outbound { target: Target, delivery: Delivery, bytes: Vec<u8> }`
  - `room::RoomPhase { Lobby, Playing, Paused, GameOver }`
  - `room::SNAPSHOT_EVERY: u32 = 2`, `room::INPUT_RING: usize = 64`, `room::INPUT_LEAD: u32 = 8`
  - `room::Room` — `new(code: RoomCode, stage_index: u8, seed: u32, now_ms: u64) -> Room`, `attach(slot: u8, now_ms: u64) -> Vec<Outbound>`, `detach(slot: u8, now_ms: u64) -> Vec<Outbound>`, `on_client(slot: u8, msg: ClientMessage, now_ms: u64) -> Vec<Outbound>`, `on_input(slot: u8, dg: InputDatagram)`, `step(now_ms: u64) -> Vec<Outbound>`, `full_state_for(slot: u8) -> ServerMessage`, `phase() -> RoomPhase`, `occupied() -> usize`

**Reguły, które to zadanie zamraża:**
- Tick 60 Hz, migawka co drugi tick (30 Hz) — `SNAPSHOT_EVERY = 2`.
- Wejście z przyszłości dalszej niż `INPUT_LEAD = 8` ticków i wejście starsze niż bufor `INPUT_RING = 64` ticków są **odrzucane po cichu**.
- Ramka wejścia jest stosowana **dokładnie raz**: licznik `last_applied` na slot pilnuje, żeby redundancja nie wystrzeliła drugi raz z tego samego wciśnięcia.
- Brak ramki na dany tick → kontynuacja ostatniego kierunku z `shoot = false`. Czołg nie staje przy jednym zgubionym datagramie, ale nie strzela z powietrza.
- Start planszy może zlecić tylko slot 0 (założyciel) i tylko gdy oba sloty są zajęte.
- Pauzę może włączyć i wyłączyć każdy — spec: „każdy może wznowić".
- Po `Cleared` pokój czeka `CLEARED_HOLD_MS`, potem sam startuje kolejną planszę.
- Serwer nie wysyła nic, czego klient nie potrzebuje: `Terrain`, `Powerup`, `Fx`, `Stats` lecą wyłącznie przy faktycznej zmianie.

**Skąd biorą się zdarzenia.** Rdzeń nie ma systemu zdarzeń i celowo go nie dostaje — `Room` **różnicuje stan** po każdym ticku. Siatka 676 kafli, lista bonusów i statystyki graczy są na tyle małe, że porównanie z kopią z poprzedniego ticku kosztuje mniej niż utrzymywanie równoległej ścieżki zdarzeń w rdzeniu (i nie może się z nim rozjechać). Efekty i dźwięki rdzeń i tak wystawia gotowe: `sounds` jest czyszczone co tick, a nowe `effects` wyłuskuje różnica multizbiorów po kluczu `(kind, value, x, y)` — stary efekt zmienia tylko `ms_left`, więc nie wpada do różnicy.

- [ ] **Step 1: Napisz failujące testy**

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use tank_core::geom::Dir;

    fn pokoj_w_grze() -> Room {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 12345, 0);
        r.attach(0, 0);
        r.attach(1, 0);
        r.on_client(0, ClientMessage::Start, 0);
        r
    }

    fn input(tick: u32, dir: Option<Dir>, shoot: bool) -> InputDatagram {
        InputDatagram { tick, frames: [InputFrame { dir, shoot }, InputFrame::default(), InputFrame::default()] }
    }

    #[test]
    fn start_wymaga_dwoch_graczy_i_zalozyciela() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0);
        r.attach(0, 0);
        let out = r.on_client(0, ClientMessage::Start, 0);
        assert!(matches!(r.phase(), RoomPhase::Lobby), "start bez drugiego gracza");
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        r.attach(1, 0);
        let out = r.on_client(1, ClientMessage::Start, 0);
        assert!(matches!(r.phase(), RoomPhase::Lobby), "start zlecony nie przez założyciela");
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        r.on_client(0, ClientMessage::Start, 0);
        assert!(matches!(r.phase(), RoomPhase::Playing));
    }

    #[test]
    fn start_wysyla_stage_start_i_pelny_stan_obu_graczom() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 4, 1, 0);
        r.attach(0, 0);
        r.attach(1, 0);
        let out = r.on_client(0, ClientMessage::Start, 0);
        let tagi: Vec<u8> = out.iter().map(|o| o.bytes[0]).collect();
        assert!(tagi.contains(&tank_core::proto::S_STAGE_START));
        assert_eq!(
            out.iter().filter(|o| o.bytes[0] == tank_core::proto::S_FULL_STATE).count(),
            2,
            "pełny stan idzie osobno do każdego slotu"
        );
    }

    #[test]
    fn migawka_leci_co_drugi_tick() {
        let mut r = pokoj_w_grze();
        let mut migawki = 0;
        for _ in 0..10 {
            let out = r.step(0);
            migawki += out
                .iter()
                .filter(|o| o.delivery == Delivery::Datagram && o.bytes[0] == tank_core::proto::DG_SNAPSHOT)
                .count();
        }
        assert_eq!(migawki, 5);
    }

    #[test]
    fn wejscie_rusza_czolgiem_gracza() {
        let mut r = pokoj_w_grze();
        let start_x = r.state().unwrap().tanks[0].rect.x;
        for t in 0..60 {
            r.on_input(0, input(t, Some(Dir::Right), false));
            r.step(0);
        }
        assert!(r.state().unwrap().tanks[0].rect.x > start_x, "czołg gracza 0 nie ruszył");
        // Gracz 1 nie dostał wejścia — stoi.
        let p1 = tank_core::game::player_tank(r.state().unwrap(), 1).unwrap();
        assert_eq!(p1.rect.x, tank_core::constants::PLAYER_SPAWNS[1].0);
    }

    #[test]
    fn redundancja_nie_powiela_strzalu() {
        let mut r = pokoj_w_grze();
        // Ta sama ramka ze strzałem dla ticku 0 przychodzi trzy razy.
        for _ in 0..3 {
            r.on_input(0, input(0, None, true));
        }
        r.step(0);
        let bullets = r.state().unwrap().bullets.len();
        assert_eq!(bullets, 1, "redundancja wystrzeliła {bullets} razy");
    }

    #[test]
    fn zgubione_wejscie_kontynuuje_kierunek_bez_strzalu() {
        let mut r = pokoj_w_grze();
        r.on_input(0, input(0, Some(Dir::Right), true));
        r.step(0);
        let po_pierwszym = r.state().unwrap().bullets.len();
        // Ticki 1..30 bez ani jednego datagramu.
        for _ in 0..30 {
            r.step(0);
        }
        let st = r.state().unwrap();
        assert_eq!(st.bullets.len(), po_pierwszym, "brak wejścia wystrzelił pocisk");
        assert!(st.tanks[0].moving, "czołg stanął przy zgubionych datagramach");
    }

    #[test]
    fn wejscie_z_przyszlosci_i_przeszlosci_jest_odrzucane() {
        let mut r = pokoj_w_grze();
        for _ in 0..100 {
            r.step(0);
        }
        let przed = r.state().unwrap().tanks[0].rect.x;
        r.on_input(0, input(100 + INPUT_LEAD + 5, Some(Dir::Right), false));
        r.on_input(0, input(1, Some(Dir::Right), false));
        r.step(0);
        assert_eq!(r.state().unwrap().tanks[0].rect.x, przed);
    }

    #[test]
    fn zmiana_terenu_leci_strumieniem_niezawodnym() {
        let mut r = pokoj_w_grze();
        // Ręczne zburzenie cegły — różnicowanie musi to zauważyć.
        tank_core::level::set_tile(&mut r.state_mut().unwrap().level, 5, 5, 0);
        let out = r.step(0);
        let terrain: Vec<&Outbound> = out
            .iter()
            .filter(|o| o.bytes[0] == tank_core::proto::S_TERRAIN)
            .collect();
        assert_eq!(terrain.len(), 1);
        assert_eq!(terrain[0].delivery, Delivery::Reliable);
        assert_eq!(terrain[0].target, Target::All);
        // Drugi tick bez zmian nie wysyła nic.
        let out = r.step(0);
        assert!(!out.iter().any(|o| o.bytes[0] == tank_core::proto::S_TERRAIN));
    }

    #[test]
    fn statystyki_leca_tylko_przy_zmianie() {
        let mut r = pokoj_w_grze();
        r.step(0); // pierwszy tick rozsyła stan wyjściowy
        let cichy = r.step(0);
        assert!(!cichy.iter().any(|o| o.bytes[0] == tank_core::proto::S_STATS));
        r.state_mut().unwrap().players[1].score += 400;
        let glosny = r.step(0);
        assert!(glosny.iter().any(|o| o.bytes[0] == tank_core::proto::S_STATS));
    }

    #[test]
    fn efekty_i_dzwieki_nie_powtarzaja_sie_w_kolejnych_tickach() {
        let mut r = pokoj_w_grze();
        r.on_input(0, input(0, None, true));
        let pierwszy = r.step(0);
        let fx_pierwszy = pierwszy.iter().filter(|o| o.bytes[0] == tank_core::proto::S_FX).count();
        assert_eq!(fx_pierwszy, 1, "strzał musi dać jeden pakiet Fx");
        // Pocisk leci dalej, ale dźwięk strzału już był.
        let drugi = r.step(0);
        assert_eq!(drugi.iter().filter(|o| o.bytes[0] == tank_core::proto::S_FX).count(), 0);
    }

    #[test]
    fn pauza_zatrzymuje_tick_i_kazdy_moze_wznowic() {
        let mut r = pokoj_w_grze();
        for t in 0..30 {
            r.on_input(0, input(t, Some(Dir::Right), false));
            r.step(0);
        }
        let out = r.on_client(1, ClientMessage::TogglePause, 0);
        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));

        let zamrozony = r.state().unwrap().elapsed_ms;
        for _ in 0..30 {
            r.step(0);
        }
        assert_eq!(r.state().unwrap().elapsed_ms, zamrozony, "tick nie stanął na pauzie");

        r.on_client(0, ClientMessage::TogglePause, 0);
        assert!(matches!(r.phase(), RoomPhase::Playing));
        r.step(0);
        assert!(r.state().unwrap().elapsed_ms > zamrozony);
    }

    #[test]
    fn zniszczenie_orla_konczy_gre_jednym_komunikatem() {
        let mut r = pokoj_w_grze();
        r.state_mut().unwrap().eagle_alive = false;
        let out = r.step(0);
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_EAGLE));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_GAME_OVER));
        assert!(matches!(r.phase(), RoomPhase::GameOver));
        // Po końcu gry pokój milczy.
        assert!(r.step(0).is_empty());
    }

    #[test]
    fn wyczyszczona_plansza_startuje_kolejna_po_odczekaniu() {
        let mut r = pokoj_w_grze();
        // Kolejka spawnera pusta i brak wrogów na planszy → warunek zaliczenia.
        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }
        let out = r.step(0);
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_STAGE_CLEARED));

        let potrzebne = (tank_core::constants::CLEARED_HOLD_MS / tank_core::constants::TICK_MS).ceil() as u32;
        let mut wystartowala = false;
        for _ in 0..potrzebne + 2 {
            if r.step(0).iter().any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START) {
                wystartowala = true;
                break;
            }
        }
        assert!(wystartowala, "kolejna plansza nie wystartowała po CLEARED_HOLD_MS");
        assert_eq!(r.state().unwrap().stage_index, 1);
    }
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml room::`
Expected: błąd kompilacji.

- [ ] **Step 3: Implementacja — typy i bufor wejść**

```rust
//! Pokój: autorytatywna pętla jednej rozgrywki. Synchroniczny i czysty —
//! dostaje wejścia i czas, oddaje pakiety. Sieci tu nie ma i być nie może,
//! bo cała logika co-opu testuje się przez `step`.

use crate::rooms::{RoomCode, MAX_SLOTS};
use tank_core::constants::{CLEARED_HOLD_MS, TICK_MS};
use tank_core::game::{self, GameState, Phase};
use tank_core::proto::input::{InputDatagram, InputFrame, REDUNDANCY};
use tank_core::proto::messages::*;
use tank_core::proto::snapshot::{dynamic_from_state, encode_snapshot, quantize_pos, Dynamic, Snapshot};
use tank_core::proto::{ErrorCode, DG_SNAPSHOT};
use tank_core::tank::Kind;

pub const SNAPSHOT_EVERY: u32 = 2;
pub const INPUT_RING: usize = 64;
pub const INPUT_LEAD: u32 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Delivery { Datagram, Reliable }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target { Slot(u8), All, Except(u8) }

#[derive(Clone, Debug, PartialEq)]
pub struct Outbound {
    pub target: Target,
    pub delivery: Delivery,
    pub bytes: Vec<u8>,
}

impl Outbound {
    fn reliable(target: Target, msg: &ServerMessage) -> Outbound {
        Outbound { target, delivery: Delivery::Reliable, bytes: encode_server(msg) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomPhase { Lobby, Playing, Paused, GameOver }

/// Bufor wejść jednego gracza. Pierścień po numerze ticku — datagram spóźniony
/// o więcej niż `INPUT_RING` ticków i tak byłby bezużyteczny.
struct InputBuffer {
    ring: [Option<(u32, InputFrame)>; INPUT_RING],
    last_applied: Option<u32>,
    last_frame: InputFrame,
}

impl InputBuffer {
    fn new() -> Self {
        Self { ring: [None; INPUT_RING], last_applied: None, last_frame: InputFrame::default() }
    }

    fn accept(&mut self, dg: &InputDatagram, server_tick: u32) {
        for (i, frame) in dg.frames.iter().enumerate() {
            let Some(t) = dg.tick.checked_sub(i as u32) else { continue };
            let z_przyszlosci = t > server_tick + INPUT_LEAD;
            let za_stare = t + INPUT_RING as u32 <= server_tick;
            let juz_uzyte = self.last_applied.is_some_and(|last| t <= last);
            if z_przyszlosci || za_stare || juz_uzyte {
                continue;
            }
            self.ring[(t as usize) % INPUT_RING] = Some((t, *frame));
        }
    }

    /// Ramka na dany tick. Gdy jej nie ma, kontynuujemy ostatni kierunek, ale
    /// bez strzału — `shoot` jest zdarzeniem wciśnięcia, nie stanem trzymania.
    fn take(&mut self, tick: u32) -> InputFrame {
        let cell = &mut self.ring[(tick as usize) % INPUT_RING];
        let frame = match *cell {
            Some((t, f)) if t == tick => {
                *cell = None;
                self.last_frame = f;
                f
            }
            _ => InputFrame { dir: self.last_frame.dir, shoot: false },
        };
        self.last_applied = Some(tick);
        frame
    }
}
```

- [ ] **Step 4: Implementacja — struktura pokoju i obsługa komend**

```rust
pub struct Room {
    pub code: RoomCode,
    pub stage_index: u8,
    seed: u32,
    phase: RoomPhase,
    tick: u32,
    state: Option<GameState>,
    attached: [bool; MAX_SLOTS],
    inputs: [InputBuffer; MAX_SLOTS],
    created_at_ms: u64,
    cleared_sent: bool,
    // Kopie z poprzedniego ticku — źródło zdarzeń przez różnicowanie.
    shadow_cells: Vec<u8>,
    shadow_eagle: bool,
    shadow_powerups: Vec<(u8, u16, u16)>,
    shadow_fx: Vec<(u8, u32, u16, u16)>,
    sent_stats: [Option<PlayerStats>; MAX_SLOTS],
}

impl Room {
    pub fn new(code: RoomCode, stage_index: u8, seed: u32, now_ms: u64) -> Room {
        Room {
            code,
            stage_index,
            seed,
            phase: RoomPhase::Lobby,
            tick: 0,
            state: None,
            attached: [false; MAX_SLOTS],
            inputs: [InputBuffer::new(), InputBuffer::new()],
            created_at_ms: now_ms,
            cleared_sent: false,
            shadow_cells: Vec::new(),
            shadow_eagle: true,
            shadow_powerups: Vec::new(),
            shadow_fx: Vec::new(),
            sent_stats: [None; MAX_SLOTS],
        }
    }

    pub fn phase(&self) -> RoomPhase { self.phase }
    pub fn occupied(&self) -> usize { self.attached.iter().filter(|a| **a).count() }
    pub fn state(&self) -> Option<&GameState> { self.state.as_ref() }
    pub fn state_mut(&mut self) -> Option<&mut GameState> { self.state.as_mut() }
    pub fn created_at_ms(&self) -> u64 { self.created_at_ms }

    pub fn attach(&mut self, slot: u8, _now_ms: u64) -> Vec<Outbound> {
        self.attached[slot as usize] = true;
        let mut out = vec![Outbound::reliable(
            Target::All,
            &ServerMessage::Room {
                code: self.code.as_bytes(),
                stage_index: self.stage_index,
                slot,
                peers: self.occupied() as u8,
            },
        )];
        out.push(Outbound::reliable(Target::Except(slot), &ServerMessage::Peer {
            slot,
            event: PeerEvent::Joined,
        }));
        if self.state.is_some() {
            out.push(Outbound { target: Target::Slot(slot), delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)) });
        }
        out
    }

    pub fn detach(&mut self, slot: u8, _now_ms: u64) -> Vec<Outbound> {
        self.attached[slot as usize] = false;
        vec![Outbound::reliable(Target::Except(slot), &ServerMessage::Peer {
            slot,
            event: PeerEvent::Left,
        })]
    }

    pub fn on_client(&mut self, slot: u8, msg: ClientMessage, now_ms: u64) -> Vec<Outbound> {
        let blad = |code: ErrorCode| {
            vec![Outbound::reliable(Target::Slot(slot), &ServerMessage::Error { code: code.as_u8() })]
        };
        match msg {
            ClientMessage::SetStage { stage_index } => {
                if slot != 0 { return blad(ErrorCode::NotHost); }
                if self.phase != RoomPhase::Lobby { return blad(ErrorCode::BadRequest); }
                if usize::from(stage_index) >= tank_core::constants::STAGE_COUNT {
                    return blad(ErrorCode::BadRequest);
                }
                self.stage_index = stage_index;
                vec![Outbound::reliable(Target::All, &ServerMessage::Room {
                    code: self.code.as_bytes(),
                    stage_index,
                    slot,
                    peers: self.occupied() as u8,
                })]
            }
            ClientMessage::Start => {
                if slot != 0 { return blad(ErrorCode::NotHost); }
                if self.phase != RoomPhase::Lobby || self.occupied() < MAX_SLOTS {
                    return blad(ErrorCode::BadRequest);
                }
                self.start_stage_fresh(now_ms)
            }
            ClientMessage::TogglePause => match self.phase {
                RoomPhase::Playing => {
                    self.phase = RoomPhase::Paused;
                    vec![Outbound::reliable(Target::All, &ServerMessage::Pause { paused: true, by_slot: slot })]
                }
                RoomPhase::Paused => {
                    self.phase = RoomPhase::Playing;
                    vec![Outbound::reliable(Target::All, &ServerMessage::Pause { paused: false, by_slot: slot })]
                }
                _ => blad(ErrorCode::BadRequest),
            },
            // Hello, CreateRoom, JoinRoom i Leave obsługuje hub — do pokoju nie docierają.
            ClientMessage::Hello { .. }
            | ClientMessage::CreateRoom { .. }
            | ClientMessage::JoinRoom { .. }
            | ClientMessage::Leave => blad(ErrorCode::BadRequest),
            // ContinueSolo dokłada Task 11.
            ClientMessage::ContinueSolo => blad(ErrorCode::BadRequest),
        }
    }

    pub fn on_input(&mut self, slot: u8, dg: InputDatagram) {
        self.inputs[slot as usize].accept(&dg, self.tick);
    }

    fn start_stage_fresh(&mut self, _now_ms: u64) -> Vec<Outbound> {
        let mut state = game::create_coop_game_state(u32::from(self.stage_index), self.seed, MAX_SLOTS);
        // Migawki cieni ustawiamy na stan początkowy, żeby pierwszy tick nie
        // zgłosił całej planszy jako „zmiany terenu".
        self.shadow_cells = state.level.cells.clone();
        self.shadow_eagle = state.eagle_alive;
        self.shadow_powerups = powerup_keys(&state);
        self.shadow_fx = fx_keys(&state);
        self.sent_stats = [None; MAX_SLOTS];
        self.tick = 0;
        self.cleared_sent = false;
        self.phase = RoomPhase::Playing;
        state.sounds.clear();
        self.state = Some(state);

        let mut out = vec![Outbound::reliable(Target::All, &ServerMessage::StageStart {
            stage_index: self.stage_index,
            tick: 0,
        })];
        for slot in 0..MAX_SLOTS as u8 {
            out.push(Outbound { target: Target::Slot(slot), delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)) });
        }
        out
    }
}

fn powerup_keys(state: &GameState) -> Vec<(u8, u16, u16)> {
    dynamic_from_state(state)
        .powerups
        .iter()
        .map(|p| (p.kind, quantize_pos(p.x), quantize_pos(p.y)))
        .collect()
}

fn fx_keys(state: &GameState) -> Vec<(u8, u32, u16, u16)> {
    state
        .effects
        .iter()
        .map(|e| (e.kind as u8, e.value, quantize_pos(e.x), quantize_pos(e.y)))
        .collect()
}
```

- [ ] **Step 5: Implementacja — `step` i różnicowanie**

```rust
impl Room {
    pub fn step(&mut self, _now_ms: u64) -> Vec<Outbound> {
        if self.phase != RoomPhase::Playing {
            return Vec::new();
        }
        let Some(state) = self.state.as_mut() else { return Vec::new() };

        // Plansza zaliczona — odczekaj CLEARED_HOLD_MS i startuj następną.
        if state.phase == Phase::Cleared && state.phase_ms >= CLEARED_HOLD_MS {
            let next = (u32::from(self.stage_index) + 1) % tank_core::constants::STAGE_COUNT as u32;
            self.stage_index = next as u8;
            game::start_stage(state, next);
            let mut out = vec![Outbound::reliable(Target::All, &ServerMessage::StageStart {
                stage_index: self.stage_index,
                tick: self.tick,
            })];
            self.cleared_sent = false;
            out.extend(self.emit_diffs());
            for slot in 0..MAX_SLOTS as u8 {
                out.push(Outbound { target: Target::Slot(slot), delivery: Delivery::Reliable,
                    bytes: encode_server(&self.full_state_for(slot)) });
            }
            return out;
        }

        // Wejścia na ten tick, po slotach — kolejność decyduje o determinizmie.
        let tick = self.tick;
        for slot in 0..MAX_SLOTS {
            let frame = self.inputs[slot].take(tick);
            let players = &mut self.state.as_mut().expect("stan istnieje").players;
            players[slot].controls.dir = frame.dir;
            players[slot].controls.shoot = frame.shoot;
        }

        game::tick(self.state.as_mut().expect("stan istnieje"), TICK_MS);
        self.tick += 1;

        let mut out = self.emit_diffs();

        if self.tick % SNAPSHOT_EVERY == 0 {
            let snap = Snapshot {
                tick: self.tick,
                dynamic: dynamic_from_state(self.state.as_ref().expect("stan istnieje")),
            };
            out.push(Outbound { target: Target::All, delivery: Delivery::Datagram,
                bytes: encode_snapshot(&snap) });
        }
        out
    }

    /// Wszystko, co zmieniło się od poprzedniego ticku, w postaci wiadomości
    /// strumienia niezawodnego. Nic się nie zmieniło → pusta lista.
    fn emit_diffs(&mut self) -> Vec<Outbound> {
        let mut out = Vec::new();
        let state = self.state.as_ref().expect("stan istnieje");

        // Teren
        let mut changes = Vec::new();
        for (i, (nowy, stary)) in state.level.cells.iter().zip(self.shadow_cells.iter()).enumerate() {
            if nowy != stary {
                changes.push((i as u16, *nowy));
            }
        }
        if !changes.is_empty() {
            out.push(Outbound::reliable(Target::All, &ServerMessage::Terrain { changes }));
            self.shadow_cells.copy_from_slice(&state.level.cells);
        }

        // Orzeł
        if self.shadow_eagle && !state.eagle_alive {
            self.shadow_eagle = false;
            out.push(Outbound::reliable(Target::All, &ServerMessage::Eagle));
        }

        // Bonusy: pojawienie się i zniknięcie
        let biezace = powerup_keys(state);
        for k in &biezace {
            if !self.shadow_powerups.contains(k) {
                out.push(Outbound::reliable(Target::All, &ServerMessage::Powerup {
                    spawned: true, kind: k.0, x: k.1, y: k.2,
                }));
            }
        }
        for k in &self.shadow_powerups {
            if !biezace.contains(k) {
                out.push(Outbound::reliable(Target::All, &ServerMessage::Powerup {
                    spawned: false, kind: k.0, x: k.1, y: k.2,
                }));
            }
        }
        self.shadow_powerups = biezace;

        // Efekty (różnica multizbiorów) i dźwięki (rdzeń czyści je co tick)
        let biezace_fx = fx_keys(state);
        let mut pozostale = self.shadow_fx.clone();
        let mut nowe = Vec::new();
        for k in &biezace_fx {
            match pozostale.iter().position(|p| p == k) {
                Some(i) => { pozostale.remove(i); }
                None => nowe.push(*k),
            }
        }
        self.shadow_fx = biezace_fx;
        let sounds: Vec<u8> = state
            .sounds
            .iter()
            .filter_map(|name| tank_core::proto::sound_id(name))
            .collect();
        if !nowe.is_empty() || !sounds.is_empty() {
            out.push(Outbound::reliable(Target::All, &ServerMessage::Fx { effects: nowe, sounds }));
        }

        // Statystyki graczy
        let biezace_stats = self.stats_now();
        if biezace_stats.iter().enumerate().any(|(i, s)| self.sent_stats[i] != Some(*s)) {
            for (i, s) in biezace_stats.iter().enumerate() {
                self.sent_stats[i] = Some(*s);
            }
            out.push(Outbound::reliable(Target::All, &ServerMessage::Stats(biezace_stats)));
        }

        // Koniec planszy i koniec gry
        let state = self.state.as_ref().expect("stan istnieje");
        match state.phase {
            Phase::Cleared if !self.cleared_sent => {
                self.cleared_sent = true;
                out.push(Outbound::reliable(Target::All, &self.stage_cleared_msg()));
            }
            Phase::Gameover => {
                self.phase = RoomPhase::GameOver;
                out.push(Outbound::reliable(Target::All, &ServerMessage::GameOver));
            }
            _ => {}
        }
        out
    }

    fn stats_now(&self) -> Vec<PlayerStats> {
        let state = self.state.as_ref().expect("stan istnieje");
        (0..state.players.len())
            .map(|slot| PlayerStats {
                slot: slot as u8,
                score: state.players[slot].score,
                lives: state.players[slot].lives.clamp(-128, 127) as i8,
                tier: game::player_tank(state, slot).map_or(0, |t| t.tier.min(3)),
                connected: self.attached[slot],
            })
            .collect()
    }

    fn stage_cleared_msg(&self) -> ServerMessage {
        let state = self.state.as_ref().expect("stan istnieje");
        let kind_id = |k: Kind| match k {
            Kind::Player => 0, Kind::Basic => 1, Kind::Fast => 2, Kind::Power => 3, Kind::Armor => 4,
        };
        let rows = (0..state.players.len())
            .map(|slot| {
                let tally = game::stage_tally(state, slot)
                    .iter()
                    .map(|(kind, count, points)| TallyRow { kind: kind_id(*kind), count: *count as u16, points: *points })
                    .collect();
                (slot as u8, tally, game::total_points(state, slot))
            })
            .collect();
        ServerMessage::StageCleared { stage_index: self.stage_index, rows }
    }

    pub fn full_state_for(&self, _slot: u8) -> ServerMessage {
        let state = self.state.as_ref().expect("pełny stan bez rozpoczętej gry");
        let ms_u16 = |v: f64| v.max(0.0).min(f64::from(u16::MAX)) as u16;
        ServerMessage::Full(FullState {
            tick: self.tick,
            stage_index: self.stage_index,
            cells: state.level.cells.clone(),
            eagle_alive: state.eagle_alive,
            freeze_ms: ms_u16(state.freeze_ms),
            shovel_ms: ms_u16(state.shovel_ms),
            pending_powerup: state.pending_powerup,
            spawned_count: state.spawner.spawned_count.min(255) as u8,
            remaining_kinds: state.spawner.queue[state.spawner.spawned_count..]
                .iter()
                .map(|k| match k {
                    Kind::Player => 0, Kind::Basic => 1, Kind::Fast => 2, Kind::Power => 3, Kind::Armor => 4,
                })
                .collect(),
            stats: self.stats_now(),
            dynamic: dynamic_from_state(state),
        })
    }
}
```

- [ ] **Step 6: Uruchom testy**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml room::`
Expected: PASS (13 testów).

Jeśli `efekty_i_dzwieki_nie_powtarzaja_sie_w_kolejnych_tickach` failuje, sprawdź, czy `shadow_fx` jest aktualizowane **także** w tickach, w których nic nie wysyłasz — inaczej stary efekt wpadnie w różnicę przy pierwszej okazji.

- [ ] **Step 7: Commit**

```bash
git add crates/tank-server/src
git commit -m "feat(server): autorytatywna pętla pokoju z różnicowaniem zdarzeń"
```

---

### Task 10: tank-server — hub i warstwa sieciowa WebTransport

Spinamy protokół, rejestr i pokoje z prawdziwym transportem. Hub jest **jednym aktorem**: wszystkie pokoje i sesje żyją w jego zadaniu, komunikacja idzie kanałami. Dzięki temu nigdzie nie ma `Mutex` wokół stanu gry, a kolejność zdarzeń jest jednoznaczna.

**Files:**
- Create: `crates/tank-server/src/hub.rs`
- Create: `crates/tank-server/src/session.rs`
- Modify: `crates/tank-server/src/main.rs`
- Modify: `crates/tank-server/Cargo.toml` (`getrandom`)

**Interfaces:**
- Consumes: `room::{Room, Outbound, Target, Delivery}`, `rooms::{Registry, RoomCode, JoinOutcome, MAX_SLOTS}`, `config::ServerOptions`, `tank_core::proto::*`
- Produces:
  - `hub::Egress { Reliable(Vec<u8>), Datagram(Vec<u8>), Close }`
  - `hub::HubCommand { Connect { id: u64, egress: UnboundedSender<Egress> }, Reliable { id: u64, bytes: Vec<u8> }, Datagram { id: u64, bytes: Vec<u8> }, Disconnect { id: u64 } }`
  - `hub::Hub` — `new(opts: ServerOptions, seed: u32) -> Hub`, `handle(cmd: HubCommand, now_ms: u64)`, `step(now_ms: u64)`, `run(opts, rx: UnboundedReceiver<HubCommand>) -> impl Future`
  - `hub::DATAGRAM_RATE_LIMIT: u32 = 120` — maks. datagramów na sekundę na sesję
  - `session::run_session(id: u64, connection: Connection, hub: UnboundedSender<HubCommand>)`

**Kształt połączenia:** klient po nawiązaniu sesji otwiera **jeden strumień dwukierunkowy** — to kanał niezawodny w obie strony. Datagramy lecą poza strumieniem. Serwer nie otwiera własnych strumieni; wszystko, co niezawodne, wraca tym samym strumieniem, który otworzył klient.

- [ ] **Step 1: Dopisz zależność na losowość tokenów**

`crates/tank-server/Cargo.toml`, sekcja `[dependencies]`:

```toml
getrandom = "0.2"
```

Tokeny sesji muszą być nieodgadywalne — inaczej ktoś obcy przejmuje slot rozłączonego gracza samym zgadnięciem 16 bajtów. `Mulberry32` z rdzenia jest deterministycznym PRNG do symulacji i do tego się nie nadaje.

- [ ] **Step 2: Napisz failujące testy huba (bez sieci)**

`crates/tank-server/src/hub.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use tank_core::proto::messages::{encode_client, ClientMessage};
    use tokio::sync::mpsc;

    struct Klient {
        id: u64,
        rx: mpsc::UnboundedReceiver<Egress>,
    }

    fn podlacz(hub: &mut Hub, id: u64, now_ms: u64) -> Klient {
        let (tx, rx) = mpsc::unbounded_channel();
        hub.handle(HubCommand::Connect { id, egress: tx }, now_ms);
        hub.handle(HubCommand::Reliable {
            id,
            bytes: encode_client(&ClientMessage::Hello { version: PROTOCOL_VERSION, token: None }),
        }, now_ms);
        Klient { id, rx }
    }

    fn odbierz(k: &mut Klient) -> Vec<ServerMessage> {
        let mut out = Vec::new();
        while let Ok(e) = k.rx.try_recv() {
            if let Egress::Reliable(bytes) | Egress::Datagram(bytes) = e {
                if let Ok(msg) = decode_server(&bytes) { out.push(msg); }
            }
        }
        out
    }

    fn kod_z(msgs: &[ServerMessage]) -> RoomCodeBytes {
        msgs.iter()
            .find_map(|m| match m { ServerMessage::Room { code, .. } => Some(*code), _ => None })
            .expect("brak wiadomości Room")
    }

    #[test]
    fn handshake_daje_welcome_z_tokenem() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = podlacz(&mut hub, 1, 0);
        let msgs = odbierz(&mut a);
        assert!(matches!(msgs.first(), Some(ServerMessage::Welcome { version, .. }) if *version == PROTOCOL_VERSION));
    }

    #[test]
    fn zla_wersja_konczy_sesje_bledem() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, mut rx) = mpsc::unbounded_channel();
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        hub.handle(HubCommand::Reliable {
            id: 1,
            bytes: encode_client(&ClientMessage::Hello { version: PROTOCOL_VERSION + 1, token: None }),
        }, 0);
        let mut widziano_blad = false;
        let mut widziano_close = false;
        while let Ok(e) = rx.try_recv() {
            match e {
                Egress::Reliable(b) => {
                    if let Ok(ServerMessage::Error { code }) = decode_server(&b) {
                        widziano_blad = code == ErrorCode::VersionMismatch.as_u8();
                    }
                }
                Egress::Close => widziano_close = true,
                _ => {}
            }
        }
        assert!(widziano_blad && widziano_close);
    }

    #[test]
    fn dwoje_graczy_trafia_do_jednego_pokoju() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Reliable { id: 1, bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }) }, 0);
        let code = kod_z(&odbierz(&mut a));

        let mut b = podlacz(&mut hub, 2, 0);
        hub.handle(HubCommand::Reliable { id: 2, bytes: encode_client(&ClientMessage::JoinRoom { code }) }, 0);
        let msgs = odbierz(&mut b);
        assert!(msgs.iter().any(|m| matches!(m, ServerMessage::Room { peers: 2, .. })));
        // Założyciel dostaje informację o dołączeniu.
        assert!(odbierz(&mut a).iter().any(|m| matches!(m, ServerMessage::Peer { event: PeerEvent::Joined, .. })));
    }

    #[test]
    fn dolaczenie_do_nieistniejacego_pokoju_zwraca_blad() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Reliable {
            id: 1,
            bytes: encode_client(&ClientMessage::JoinRoom { code: *b"ZZZZ" }),
        }, 0);
        assert!(odbierz(&mut a).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomNotFound.as_u8())
        ));
    }

    #[test]
    fn trzeci_gracz_dostaje_room_full() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Reliable { id: 1, bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }) }, 0);
        let code = kod_z(&odbierz(&mut a));
        let mut b = podlacz(&mut hub, 2, 0);
        hub.handle(HubCommand::Reliable { id: 2, bytes: encode_client(&ClientMessage::JoinRoom { code }) }, 0);
        let _ = odbierz(&mut b);
        // Trzeci klient trafia na komplet.
        let mut c = podlacz(&mut hub, 3, 0);
        hub.handle(HubCommand::Reliable { id: 3, bytes: encode_client(&ClientMessage::JoinRoom { code }) }, 0);
        assert!(odbierz(&mut c).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomFull.as_u8())
        ));
    }

    #[test]
    fn step_rozsyla_migawki_obu_graczom() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Reliable { id: 1, bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }) }, 0);
        let code = kod_z(&odbierz(&mut a));
        let mut b = podlacz(&mut hub, 2, 0);
        hub.handle(HubCommand::Reliable { id: 2, bytes: encode_client(&ClientMessage::JoinRoom { code }) }, 0);
        hub.handle(HubCommand::Reliable { id: 1, bytes: encode_client(&ClientMessage::Start) }, 0);
        let _ = (odbierz(&mut a), odbierz(&mut b));

        for _ in 0..4 { hub.step(0); }
        let liczba = |k: &mut Klient| {
            let mut n = 0;
            while let Ok(e) = k.rx.try_recv() {
                if let Egress::Datagram(b) = e {
                    if b[0] == tank_core::proto::DG_SNAPSHOT { n += 1; }
                }
            }
            n
        };
        assert_eq!(liczba(&mut a), 2);
        assert_eq!(liczba(&mut b), 2);
    }

    #[test]
    fn limit_tempa_odrzuca_powodz_datagramow() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let _a = podlacz(&mut hub, 1, 0);
        let dg = tank_core::proto::input::encode_input(&tank_core::proto::input::InputDatagram {
            tick: 0,
            frames: [tank_core::proto::input::InputFrame::default(); tank_core::proto::input::REDUNDANCY],
        });
        for _ in 0..DATAGRAM_RATE_LIMIT + 50 {
            hub.handle(HubCommand::Datagram { id: 1, bytes: dg.clone() }, 500);
        }
        assert_eq!(hub.dropped_datagrams(), 50);
        // Nowa sekunda — licznik startuje od zera.
        hub.handle(HubCommand::Datagram { id: 1, bytes: dg }, 1600);
        assert_eq!(hub.dropped_datagrams(), 50);
    }

    #[test]
    fn zniekształcony_datagram_nie_wywraca_huba() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let _a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Datagram { id: 1, bytes: vec![0xFF, 0x00] }, 0);
        hub.handle(HubCommand::Datagram { id: 1, bytes: Vec::new() }, 0);
        // Brak paniki to cały test; hub dalej odpowiada.
        assert_eq!(hub.rooms_len(), 0);
    }

    #[test]
    fn sweep_zamyka_pokoj_po_ttl() {
        let opts = ServerOptions::from_map(|k| (k == "TANK_ROOM_TTL_MS").then(|| "1000".into())).unwrap();
        let mut hub = Hub::new(opts, 1);
        let mut a = podlacz(&mut hub, 1, 0);
        hub.handle(HubCommand::Reliable { id: 1, bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }) }, 0);
        let _ = odbierz(&mut a);
        assert_eq!(hub.rooms_len(), 1);
        hub.step(2000);
        assert_eq!(hub.rooms_len(), 0);
        assert!(odbierz(&mut a).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomClosed.as_u8())
        ));
    }
}
```

`Hub::dropped_datagrams` i `Hub::rooms_len` służą testom i diagnostyce — zostaw je publiczne z komentarzem. Każdy test trzyma własny odbiornik zwrócony przez `podlacz`, więc hub nie musi wystawiać żadnego wejścia „na kanał sesji".

- [ ] **Step 3: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml hub::`
Expected: błąd kompilacji.

- [ ] **Step 4: Implementacja `hub.rs`**

```rust
//! Hub: jeden aktor trzymający rejestr, pokoje i sesje. Cały stan gry żyje
//! w jednym zadaniu, więc nigdzie nie ma zamków wokół symulacji.

use crate::config::ServerOptions;
use crate::room::{Delivery, Outbound, Room, RoomPhase, Target};
use crate::rooms::{JoinOutcome, Registry, RoomCode, MAX_SLOTS};
use std::collections::HashMap;
use tank_core::proto::input::decode_input;
use tank_core::proto::messages::*;
use tank_core::proto::{ErrorCode, DG_INPUT, PROTOCOL_VERSION};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

pub const DATAGRAM_RATE_LIMIT: u32 = 120;
const TICK_INTERVAL_US: u64 = 16_667;

#[derive(Clone, Debug)]
pub enum Egress {
    Reliable(Vec<u8>),
    Datagram(Vec<u8>),
    Close,
}

#[derive(Debug)]
pub enum HubCommand {
    Connect { id: u64, egress: UnboundedSender<Egress> },
    Reliable { id: u64, bytes: Vec<u8> },
    Datagram { id: u64, bytes: Vec<u8> },
    Disconnect { id: u64 },
}

struct Session {
    egress: UnboundedSender<Egress>,
    token: SessionToken,
    place: Option<(RoomCode, u8)>,
    hello: bool,
    window_start_ms: u64,
    window_count: u32,
}

pub struct Hub {
    opts: ServerOptions,
    registry: Registry,
    rooms: HashMap<RoomCode, Room>,
    /// Kto siedzi na którym slocie — potrzebne do rozdzielania `Target`.
    seats: HashMap<RoomCode, [Option<u64>; MAX_SLOTS]>,
    sessions: HashMap<u64, Session>,
    seed: u32,
    dropped: u64,
}

fn new_token() -> SessionToken {
    let mut t = [0u8; 16];
    getrandom::getrandom(&mut t).expect("system nie dał losowości");
    t
}

impl Hub {
    pub fn new(opts: ServerOptions, seed: u32) -> Hub {
        Hub {
            opts,
            registry: Registry::new(seed),
            rooms: HashMap::new(),
            seats: HashMap::new(),
            sessions: HashMap::new(),
            seed,
            dropped: 0,
        }
    }

    pub fn rooms_len(&self) -> usize { self.rooms.len() }
    pub fn dropped_datagrams(&self) -> u64 { self.dropped }

    fn send(&self, id: u64, e: Egress) {
        if let Some(s) = self.sessions.get(&id) {
            let _ = s.egress.send(e);
        }
    }

    fn send_msg(&self, id: u64, msg: &ServerMessage) {
        self.send(id, Egress::Reliable(frame(&encode_server(msg))));
    }

    fn dispatch(&self, code: RoomCode, out: Vec<Outbound>) {
        let Some(seats) = self.seats.get(&code) else { return };
        for o in out {
            let payload = match o.delivery {
                Delivery::Reliable => Egress::Reliable(frame(&o.bytes)),
                Delivery::Datagram => Egress::Datagram(o.bytes),
            };
            for (slot, seat) in seats.iter().enumerate() {
                let Some(id) = seat else { continue };
                let pasuje = match o.target {
                    Target::All => true,
                    Target::Slot(s) => usize::from(s) == slot,
                    Target::Except(s) => usize::from(s) != slot,
                };
                if pasuje {
                    self.send(*id, payload.clone());
                }
            }
        }
    }

    pub fn handle(&mut self, cmd: HubCommand, now_ms: u64) {
        match cmd {
            HubCommand::Connect { id, egress } => {
                self.sessions.insert(id, Session {
                    egress,
                    token: new_token(),
                    place: None,
                    hello: false,
                    window_start_ms: now_ms,
                    window_count: 0,
                });
            }
            HubCommand::Reliable { id, bytes } => match decode_client(&bytes) {
                Ok(msg) => self.on_client_msg(id, msg, now_ms),
                Err(e) => {
                    tracing::debug!(id, error = %e, "zniekształcona ramka niezawodna");
                    self.send_msg(id, &ServerMessage::Error { code: ErrorCode::BadRequest.as_u8() });
                    self.send(id, Egress::Close);
                }
            },
            HubCommand::Datagram { id, bytes } => self.on_datagram(id, &bytes, now_ms),
            HubCommand::Disconnect { id } => self.on_disconnect(id, now_ms),
        }
    }

    fn on_client_msg(&mut self, id: u64, msg: ClientMessage, now_ms: u64) {
        // Handshake musi być pierwszy — bez niego nie znamy wersji protokołu.
        let Some(session) = self.sessions.get(&id) else { return };
        if !session.hello {
            let ClientMessage::Hello { version, token } = msg else {
                self.send_msg(id, &ServerMessage::Error { code: ErrorCode::BadRequest.as_u8() });
                self.send(id, Egress::Close);
                return;
            };
            if version != PROTOCOL_VERSION {
                self.send_msg(id, &ServerMessage::Error { code: ErrorCode::VersionMismatch.as_u8() });
                self.send(id, Egress::Close);
                return;
            }
            self.on_hello(id, token, now_ms);
            return;
        }

        let place = session.place;
        match (msg, place) {
            (ClientMessage::CreateRoom { stage_index }, None) => self.create_room(id, stage_index, now_ms),
            (ClientMessage::JoinRoom { code }, None) => {
                match RoomCode::parse(&code) {
                    Some(code) => self.join_room(id, code, now_ms),
                    None => self.send_msg(id, &ServerMessage::Error { code: ErrorCode::RoomNotFound.as_u8() }),
                }
            }
            (ClientMessage::Leave, Some((code, slot))) => {
                self.leave(id, code, slot, now_ms);
            }
            (msg, Some((code, slot))) => {
                if let Some(room) = self.rooms.get_mut(&code) {
                    let out = room.on_client(slot, msg, now_ms);
                    self.dispatch(code, out);
                }
            }
            (_, None) => self.send_msg(id, &ServerMessage::Error { code: ErrorCode::BadRequest.as_u8() }),
        }
    }

    fn on_hello(&mut self, id: u64, token: Option<SessionToken>, now_ms: u64) {
        // Reconnect z tokenem obsługuje Task 11 — tu tylko nowa sesja.
        let fresh = new_token();
        if let Some(s) = self.sessions.get_mut(&id) {
            s.hello = true;
            s.token = fresh;
        }
        let _ = token;
        let _ = now_ms;
        self.send_msg(id, &ServerMessage::Welcome { version: PROTOCOL_VERSION, token: fresh, slot: 0 });
    }

    fn create_room(&mut self, id: u64, stage_index: u8, now_ms: u64) {
        let code = self.registry.create(now_ms, stage_index);
        let token = self.sessions.get(&id).map(|s| s.token).unwrap_or_default();
        self.registry.bind_token(code, 0, token);
        self.rooms.insert(code, Room::new(code, stage_index, self.seed ^ code_seed(code), now_ms));
        self.seats.insert(code, [Some(id), None]);
        if let Some(s) = self.sessions.get_mut(&id) {
            s.place = Some((code, 0));
        }
        let out = self.rooms.get_mut(&code).expect("pokój utworzony").attach(0, now_ms);
        self.dispatch(code, out);
    }

    fn join_room(&mut self, id: u64, code: RoomCode, now_ms: u64) {
        match self.registry.join(code, now_ms) {
            JoinOutcome::Joined { slot, .. } => {
                let token = self.sessions.get(&id).map(|s| s.token).unwrap_or_default();
                self.registry.bind_token(code, slot, token);
                if let Some(seats) = self.seats.get_mut(&code) {
                    seats[slot as usize] = Some(id);
                }
                if let Some(s) = self.sessions.get_mut(&id) {
                    s.place = Some((code, slot));
                }
                if let Some(room) = self.rooms.get_mut(&code) {
                    let out = room.attach(slot, now_ms);
                    self.dispatch(code, out);
                }
            }
            JoinOutcome::Rejected(err) => {
                self.send_msg(id, &ServerMessage::Error { code: err.as_u8() });
            }
            other => tracing::warn!(?other, "nieoczekiwany wynik dołączenia"),
        }
    }

    fn leave(&mut self, id: u64, code: RoomCode, slot: u8, now_ms: u64) {
        self.registry.leave(code, slot);
        if let Some(seats) = self.seats.get_mut(&code) {
            seats[slot as usize] = None;
        }
        if let Some(s) = self.sessions.get_mut(&id) {
            s.place = None;
        }
        if let Some(room) = self.rooms.get_mut(&code) {
            let out = room.detach(slot, now_ms);
            self.dispatch(code, out);
        }
    }

    fn on_datagram(&mut self, id: u64, bytes: &[u8], now_ms: u64) {
        let Some(session) = self.sessions.get_mut(&id) else { return };
        // Okno sekundowe: nadmiar odrzucamy po cichu, nie zrywając sesji.
        if now_ms.saturating_sub(session.window_start_ms) >= 1000 {
            session.window_start_ms = now_ms;
            session.window_count = 0;
        }
        session.window_count += 1;
        if session.window_count > DATAGRAM_RATE_LIMIT {
            self.dropped += 1;
            return;
        }
        let Some((code, slot)) = session.place else { return };
        if bytes.first() != Some(&DG_INPUT) {
            return;
        }
        match decode_input(bytes) {
            Ok(dg) => {
                if let Some(room) = self.rooms.get_mut(&code) {
                    room.on_input(slot, dg);
                }
            }
            Err(e) => tracing::trace!(id, error = %e, "zniekształcony datagram wejścia"),
        }
    }

    fn on_disconnect(&mut self, id: u64, now_ms: u64) {
        let Some(session) = self.sessions.remove(&id) else { return };
        // Rozłączenie z okresem karencji dokłada Task 11 — tu zwykłe wyjście.
        if let Some((code, slot)) = session.place {
            self.registry.leave(code, slot);
            if let Some(seats) = self.seats.get_mut(&code) {
                seats[slot as usize] = None;
            }
            if let Some(room) = self.rooms.get_mut(&code) {
                let out = room.detach(slot, now_ms);
                self.dispatch(code, out);
            }
        }
    }

    pub fn step(&mut self, now_ms: u64) {
        let kody: Vec<RoomCode> = self.rooms.keys().copied().collect();
        for code in kody {
            if let Some(room) = self.rooms.get_mut(&code) {
                let out = room.step(now_ms);
                if !out.is_empty() {
                    self.dispatch(code, out);
                }
            }
        }
        for code in self.registry.sweep(now_ms, self.opts.room_ttl_ms) {
            self.close_room(code, ErrorCode::RoomClosed);
        }
    }

    fn close_room(&mut self, code: RoomCode, powod: ErrorCode) {
        if let Some(seats) = self.seats.remove(&code) {
            for seat in seats.into_iter().flatten() {
                self.send_msg(seat, &ServerMessage::Error { code: powod.as_u8() });
                if let Some(s) = self.sessions.get_mut(&seat) {
                    s.place = None;
                }
            }
        }
        self.rooms.remove(&code);
    }

    pub async fn run(opts: ServerOptions, mut rx: UnboundedReceiver<HubCommand>) {
        let start = tokio::time::Instant::now();
        let mut hub = Hub::new(opts, 0x5EED_1990);
        let mut ticker = tokio::time::interval(std::time::Duration::from_micros(TICK_INTERVAL_US));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Burst);
        loop {
            let now_ms = start.elapsed().as_millis() as u64;
            tokio::select! {
                cmd = rx.recv() => match cmd {
                    Some(cmd) => hub.handle(cmd, now_ms),
                    None => break,
                },
                _ = ticker.tick() => hub.step(now_ms),
            }
        }
    }
}

/// Ziarno symulacji zależne od kodu pokoju — dwa pokoje z tym samym kodem
/// serwera nie dostaną identycznego przebiegu spawnów.
fn code_seed(code: RoomCode) -> u32 {
    code.as_bytes().iter().fold(0x811C_9DC5u32, |acc, b| (acc ^ u32::from(*b)).wrapping_mul(0x0100_0193))
}
```

- [ ] **Step 5: Implementacja `session.rs`**

```rust
//! Jedna sesja WebTransport: pompa między połączeniem a hubem.
//! Nie zna reguł gry — tylko przekłada bajty na komendy i z powrotem.

use crate::hub::{Egress, HubCommand};
use tank_core::proto::messages::FrameReader;
use tokio::sync::mpsc;
use wtransport::Connection;

pub async fn run_session(id: u64, connection: Connection, hub: mpsc::UnboundedSender<HubCommand>) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Egress>();
    if hub.send(HubCommand::Connect { id, egress: tx }).is_err() {
        return;
    }

    // Klient otwiera jeden strumień dwukierunkowy — to nasz kanał niezawodny.
    let (mut send, mut recv) = match connection.accept_bi().await {
        Ok(pair) => pair,
        Err(e) => {
            tracing::warn!(id, error = %e, "brak strumienia sterującego");
            let _ = hub.send(HubCommand::Disconnect { id });
            return;
        }
    };

    let mut reader = FrameReader::new();
    let mut buf = vec![0u8; 4096];

    loop {
        tokio::select! {
            // Wyjście do klienta
            egress = rx.recv() => match egress {
                Some(Egress::Reliable(bytes)) => {
                    if send.write_all(&bytes).await.is_err() { break; }
                }
                Some(Egress::Datagram(bytes)) => {
                    // Zgubiony datagram jest normalnym stanem — nie logujemy go głośno.
                    if let Err(e) = connection.send_datagram(&bytes) {
                        tracing::trace!(id, error = %e, "datagram nie poszedł");
                    }
                }
                Some(Egress::Close) | None => break,
            },

            // Wejście niezawodne
            read = recv.read(&mut buf) => match read {
                Ok(Some(n)) => {
                    if reader.push(&buf[..n]).is_err() {
                        tracing::warn!(id, "ramka ponad limitem — zrywam sesję");
                        break;
                    }
                    while let Some(payload) = reader.next() {
                        if hub.send(HubCommand::Reliable { id, bytes: payload }).is_err() { break; }
                    }
                }
                Ok(None) | Err(_) => break,
            },

            // Wejście datagramowe
            dgram = connection.receive_datagram() => match dgram {
                Ok(d) => {
                    if hub.send(HubCommand::Datagram { id, bytes: d.payload().to_vec() }).is_err() { break; }
                }
                Err(_) => break,
            },
        }
    }

    let _ = send.finish().await;
    let _ = hub.send(HubCommand::Disconnect { id });
    tracing::info!(id, "sesja zamknięta");
}
```

- [ ] **Step 6: Spinamy w `main.rs`**

Zastąp pętlę `accept` z Task 7:

```rust
mod config;
mod hub;
mod room;
mod rooms;
mod session;

// … po zbudowaniu endpointu:
let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
tokio::spawn(hub::Hub::run(opts.clone(), rx));

let mut next_id: u64 = 1;
loop {
    let incoming = endpoint.accept().await;
    let hub_tx = tx.clone();
    let id = next_id;
    next_id += 1;
    tokio::spawn(async move {
        match incoming.await {
            Ok(request) => match request.accept().await {
                Ok(connection) => session::run_session(id, connection, hub_tx).await,
                Err(e) => tracing::warn!(id, error = %e, "odrzucona sesja"),
            },
            Err(e) => tracing::warn!(id, error = %e, "błędne żądanie sesji"),
        }
    });
}
```

- [ ] **Step 7: Uruchom testy**

Run: `cargo test --workspace`
Expected: PASS. Testy huba są synchroniczne (`Hub::handle`/`Hub::step` bez `await`), więc nie potrzebują `#[tokio::test]` — potrzebują jedynie kanałów tokio, dostępnych bez runtime'u.

- [ ] **Step 8: Uruchom serwer i sprawdź logi**

```bash
cargo run --manifest-path crates/tank-server/Cargo.toml
```

Expected: `tank-server nasłuchuje`. Serwer nie ma jeszcze klienta — prawdziwe połączenie sprawdzi Task 12.

- [ ] **Step 9: Commit**

```bash
git add crates/tank-server
git commit -m "feat(server): hub na kanałach tokio i sesje WebTransport"
```

---

### Task 11: tank-server — rozłączenie, powrót i dokończenie solo

Spec: cisza ~3 s albo zamknięcie sesji → gra pauzuje, pokój czeka 60 s, reconnect z tokenem przywraca miejsce i dostaje pełny stan. Po limicie drugi gracz wybiera menu albo dokończenie planszy solo — znika wtedy tylko czołg rozłączonego.

**Files:**
- Modify: `crates/tank-server/src/room.rs`
- Modify: `crates/tank-server/src/hub.rs`

**Interfaces:**
- Consumes: Task 9 i 10
- Produces:
  - `room::SILENCE_TIMEOUT_MS: u64 = 3000`
  - `room::Room::mark_input(slot: u8, now_ms: u64)` — odnotowuje żywy datagram
  - `room::Room::mark_disconnected(slot: u8, now_ms: u64) -> Vec<Outbound>` — auto-pauza + `Peer::Disconnected`
  - `room::Room::mark_reconnected(slot: u8, now_ms: u64) -> Vec<Outbound>` — `Peer::Reconnected` + pełny stan
  - `room::Room::abandon(slot: u8) -> Vec<Outbound>` — czołg znika, gra toczy się dalej
  - `Room::step` zwraca `Peer::Gone` po `reconnect_grace_ms`
  - `Hub`: `Hello` z tokenem wraca na swój slot; `Disconnect` uruchamia karencję zamiast natychmiastowego `leave`; `ContinueSolo` woła `abandon` na slocie nieobecnego

- [ ] **Step 1: Napisz failujące testy w `room.rs`**

```rust
#[test]
fn cisza_na_wejsciu_pauzuje_gre() {
    let mut r = pokoj_w_grze();
    for t in 0..60 {
        r.mark_input(0, u64::from(t) * 16);
        r.mark_input(1, u64::from(t) * 16);
        r.step(u64::from(t) * 16);
    }
    assert!(matches!(r.phase(), RoomPhase::Playing));
    // Gracz 1 milknie; gracz 0 dalej gada.
    let mut now = 1000;
    let mut spauzowano = false;
    for _ in 0..400 {
        r.mark_input(0, now);
        if r.step(now).iter().any(|o| o.bytes[0] == tank_core::proto::S_PAUSE) {
            spauzowano = true;
            break;
        }
        now += 16;
    }
    assert!(spauzowano, "cisza dłuższa niż SILENCE_TIMEOUT_MS nie spauzowała gry");
    assert!(matches!(r.phase(), RoomPhase::Paused));
}

#[test]
fn rozlaczenie_pauzuje_i_zglasza_peera() {
    let mut r = pokoj_w_grze();
    let out = r.mark_disconnected(1, 0);
    assert!(matches!(r.phase(), RoomPhase::Paused));
    assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PEER));
    assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));
}

#[test]
fn powrot_w_karencji_przywraca_stan() {
    let mut r = pokoj_w_grze();
    r.mark_disconnected(1, 0);
    let out = r.mark_reconnected(1, 30_000);
    assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_FULL_STATE));
    assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PEER));
    // Wznowienie jest decyzją graczy — serwer sam nie odpauzowuje.
    assert!(matches!(r.phase(), RoomPhase::Paused));
}

#[test]
fn po_karencji_leci_peer_gone() {
    let mut r = pokoj_w_grze();
    r.mark_disconnected(1, 0);
    assert!(r.step(30_000).is_empty(), "za wcześnie na Gone");
    let out = r.step(61_000);
    assert!(out.iter().any(|o| {
        matches!(decode_server(&o.bytes), Ok(ServerMessage::Peer { event: PeerEvent::Gone, slot: 1 }))
    }));
    // Zgłaszamy raz.
    assert!(r.step(62_000).is_empty());
}

#[test]
fn dokonczenie_solo_usuwa_czolg_nieobecnego() {
    let mut r = pokoj_w_grze();
    r.mark_disconnected(1, 0);
    r.step(61_000);
    let out = r.abandon(1);
    assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_STATS));
    let st = r.state().unwrap();
    assert_eq!(st.players[1].lives, 0);
    assert!(tank_core::game::player_tank(st, 1).map_or(true, |t| t.dead));
    // Gra toczy się dalej dla pozostałego gracza.
    assert!(!tank_core::game::is_game_over(st));
    r.on_client(0, ClientMessage::TogglePause, 61_000);
    assert!(matches!(r.phase(), RoomPhase::Playing));
    assert!(!r.step(61_016).is_empty());
}
```

- [ ] **Step 2: Uruchom testy — muszą failować**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml room::`
Expected: błąd kompilacji — brak `mark_disconnected`.

- [ ] **Step 3: Implementacja w `room.rs`**

Dopisz pola do `Room`: `last_input_ms: [u64; MAX_SLOTS]`, `disconnected_at: [Option<u64>; MAX_SLOTS]`, `gone_sent: [bool; MAX_SLOTS]`, `grace_ms: u64` (przekazywane z `ServerOptions` — dodaj parametr do `Room::new`).

```rust
pub const SILENCE_TIMEOUT_MS: u64 = 3000;

impl Room {
    pub fn mark_input(&mut self, slot: u8, now_ms: u64) {
        self.last_input_ms[slot as usize] = now_ms;
    }

    pub fn mark_disconnected(&mut self, slot: u8, now_ms: u64) -> Vec<Outbound> {
        if self.disconnected_at[slot as usize].is_some() {
            return Vec::new();
        }
        self.disconnected_at[slot as usize] = Some(now_ms);
        self.attached[slot as usize] = false;
        let mut out = vec![Outbound::reliable(Target::Except(slot), &ServerMessage::Peer {
            slot,
            event: PeerEvent::Disconnected,
        })];
        // Automatyczna pauza — nikt nie gra przeciw nieobecnemu.
        if self.phase == RoomPhase::Playing {
            self.phase = RoomPhase::Paused;
            out.push(Outbound::reliable(Target::All, &ServerMessage::Pause { paused: true, by_slot: slot }));
        }
        out
    }

    pub fn mark_reconnected(&mut self, slot: u8, now_ms: u64) -> Vec<Outbound> {
        self.disconnected_at[slot as usize] = None;
        self.gone_sent[slot as usize] = false;
        self.attached[slot as usize] = true;
        self.last_input_ms[slot as usize] = now_ms;
        // Bufor wejść nieobecnego jest bezwartościowy — startujemy od czysta.
        self.inputs[slot as usize] = InputBuffer::new();
        let mut out = vec![Outbound::reliable(Target::All, &ServerMessage::Peer {
            slot,
            event: PeerEvent::Reconnected,
        })];
        if self.state.is_some() {
            out.push(Outbound { target: Target::Slot(slot), delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)) });
        }
        out
    }

    /// Gracz nie wrócił i drugi wybrał dokończenie planszy solo. Znika tylko
    /// czołg nieobecnego — reszta stanu (teren, wrogowie, wynik) zostaje.
    pub fn abandon(&mut self, slot: u8) -> Vec<Outbound> {
        let Some(state) = self.state.as_mut() else { return Vec::new() };
        state.players[slot as usize].lives = 0;
        state.players[slot as usize].respawn_ms = 0.0;
        if let Some(idx) = game::player_tank_index(state, usize::from(slot)) {
            state.tanks[idx].dead = true;
        }
        self.attached[slot as usize] = false;
        self.disconnected_at[slot as usize] = None;
        let stats = self.stats_now();
        vec![Outbound::reliable(Target::All, &ServerMessage::Stats(stats))]
    }
}
```

Na początku `step` — zanim cokolwiek zostanie policzone — dołóż wykrywanie ciszy i karencji. Ta część działa również w fazie `Paused`, więc musi stać **przed** wczesnym `return`:

```rust
pub fn step(&mut self, now_ms: u64) -> Vec<Outbound> {
    let mut przed = Vec::new();

    // Cisza na wejściu traktowana jak rozłączenie (spec: ~3 s bez datagramów).
    if self.phase == RoomPhase::Playing {
        for slot in 0..MAX_SLOTS as u8 {
            let cichy = self.attached[slot as usize]
                && self.disconnected_at[slot as usize].is_none()
                && now_ms.saturating_sub(self.last_input_ms[slot as usize]) > SILENCE_TIMEOUT_MS;
            if cichy {
                przed.extend(self.mark_disconnected(slot, now_ms));
            }
        }
    }

    // Koniec karencji — drugi gracz dostaje wybór (menu albo solo).
    for slot in 0..MAX_SLOTS as u8 {
        if let Some(od) = self.disconnected_at[slot as usize] {
            if !self.gone_sent[slot as usize] && now_ms.saturating_sub(od) >= self.grace_ms {
                self.gone_sent[slot as usize] = true;
                przed.push(Outbound::reliable(Target::Except(slot), &ServerMessage::Peer {
                    slot,
                    event: PeerEvent::Gone,
                }));
            }
        }
    }

    if self.phase != RoomPhase::Playing {
        return przed;
    }
    // … dotychczasowa treść step, doklejona do `przed` …
}
```

Uwaga: `mark_input` musi być wołane także przy pierwszym `attach`, inaczej świeżo dołączony gracz zostanie uznany za cichego po 3 sekundach lobby. W `attach` ustaw `self.last_input_ms[slot] = now_ms`.

- [ ] **Step 4: Implementacja w `hub.rs`**

`on_hello` z tokenem szuka miejsca w rejestrze:

```rust
fn on_hello(&mut self, id: u64, token: Option<SessionToken>, now_ms: u64) {
    let miejsce = token.and_then(|t| self.registry.reconnect(t));
    let (token_out, slot_out) = match miejsce {
        Some((code, slot)) => {
            if let Some(seats) = self.seats.get_mut(&code) {
                seats[slot as usize] = Some(id);
            }
            if let Some(s) = self.sessions.get_mut(&id) {
                s.place = Some((code, slot));
            }
            let out = self.rooms.get_mut(&code).map(|r| r.mark_reconnected(slot, now_ms));
            if let Some(out) = out {
                self.dispatch(code, out);
            }
            (token.expect("token był"), slot)
        }
        None => (new_token(), 0),
    };
    if let Some(s) = self.sessions.get_mut(&id) {
        s.hello = true;
        s.token = token_out;
    }
    self.send_msg(id, &ServerMessage::Welcome {
        version: PROTOCOL_VERSION,
        token: token_out,
        slot: slot_out,
    });
}
```

`on_disconnect` nie oddaje slotu od razu — zaczyna karencję. Slot i token zostają w rejestrze, żeby powrót je odnalazł:

```rust
fn on_disconnect(&mut self, id: u64, now_ms: u64) {
    let Some(session) = self.sessions.remove(&id) else { return };
    let Some((code, slot)) = session.place else { return };
    if let Some(seats) = self.seats.get_mut(&code) {
        seats[slot as usize] = None;
    }
    if let Some(room) = self.rooms.get_mut(&code) {
        let out = room.mark_disconnected(slot, now_ms);
        self.dispatch(code, out);
    }
}
```

`ContinueSolo` trafia do pokoju przez zwykłą ścieżkę komend, więc w `Room::on_client` zamień gałąź błędu na wywołanie `abandon` nieobecnego slotu:

```rust
ClientMessage::ContinueSolo => {
    let nieobecny = (0..MAX_SLOTS as u8).find(|s| self.gone_sent[*s as usize]);
    match nieobecny {
        Some(s) => {
            let mut out = self.abandon(s);
            if self.phase == RoomPhase::Paused {
                self.phase = RoomPhase::Playing;
                out.push(Outbound::reliable(Target::All, &ServerMessage::Pause { paused: false, by_slot: slot }));
            }
            out
        }
        None => blad(ErrorCode::BadRequest),
    }
}
```

`Hub::on_datagram` po udanym dekodowaniu woła `room.mark_input(slot, now_ms)` — bez tego wykrywanie ciszy nie ma czego liczyć.

Sprzątanie pokoju, z którego wszyscy odeszli i nikt nie wrócił w karencji: w `Hub::step`, przed `registry.sweep`, zamknij pokoje, w których żaden slot nie jest zajęty przez sesję, a karencja minęła.

```rust
let osierocone: Vec<RoomCode> = self
    .seats
    .iter()
    .filter(|(_, seats)| seats.iter().all(|s| s.is_none()))
    .filter(|(code, _)| {
        self.rooms.get(code).is_some_and(|r| r.everyone_gone(now_ms, self.opts.reconnect_grace_ms))
    })
    .map(|(code, _)| *code)
    .collect();
for code in osierocone {
    self.close_room(code, ErrorCode::RoomClosed);
    self.registry.leave(code, 0);
    self.registry.leave(code, 1);
}
```

`Room::everyone_gone(now_ms, grace_ms) -> bool` zwraca `true`, gdy każdy slot ma `disconnected_at` starsze niż karencja albo nigdy nie był zajęty.

- [ ] **Step 5: Uruchom testy**

Run: `cargo test --workspace`
Expected: PASS. Jeśli `cisza_na_wejsciu_pauzuje_gre` nie kończy się w 400 iteracjach, sprawdź, czy `attach` ustawia `last_input_ms` — bez tego pauza wpada wcześniej, niż test się spodziewa.

- [ ] **Step 6: Commit**

```bash
git add crates/tank-server/src
git commit -m "feat(server): karencja na powrót gracza i dokończenie planszy solo"
```

---

### Task 12: Test integracyjny na localhost i dokumentacja

Domknięcie etapu: dwaj prawdziwi klienci WebTransport przechodzą pełną ścieżkę — połączenie, pokój, start, wejścia, migawki, pauza, rozłączenie i powrót. Do tego README, żeby ktoś obcy umiał to uruchomić.

**Files:**
- Create: `crates/tank-server/src/lib.rs`
- Create: `crates/tank-server/tests/e2e.rs`
- Modify: `crates/tank-server/src/main.rs` (chudnie do wywołania biblioteki)
- Modify: `crates/tank-server/Cargo.toml` (sekcja `[lib]` i `[[bin]]`)
- Modify: `README.md`

**Interfaces:**
- Consumes: całość etapu B
- Produces:
  - `tank_server::Running { addr: SocketAddr, cert_hash: Vec<u8> }`
  - `tank_server::serve(opts: ServerOptions) -> anyhow::Result<Running>` — podnosi endpoint i pętlę accept jako zadania tokio, wraca natychmiast
  - `tank_server::write_cert_hash(&Running, &Path) -> anyhow::Result<()>`

- [ ] **Step 1: Wydziel bibliotekę**

`crates/tank-server/Cargo.toml`:

```toml
[lib]
name = "tank_server"
path = "src/lib.rs"

[[bin]]
name = "tank-server"
path = "src/main.rs"
```

`crates/tank-server/src/lib.rs` — przenieś tu bootstrap z `main.rs`, zwracając adres i hash certyfikatu zamiast blokować:

```rust
//! Serwer co-opu Tank 1990. Biblioteka, żeby testy integracyjne mogły podnieść
//! prawdziwy endpoint w tym samym procesie co klient.

pub mod config;
pub mod hub;
pub mod room;
pub mod rooms;
pub mod session;

use anyhow::{Context, Result};
use config::ServerOptions;
use std::net::SocketAddr;
use std::path::Path;
use wtransport::{Endpoint, Identity, ServerConfig};

pub struct Running {
    pub addr: SocketAddr,
    /// SHA-256 certyfikatu — klient przekazuje go w `serverCertificateHashes`.
    pub cert_hash: Vec<u8>,
}

pub fn serve(opts: ServerOptions) -> Result<Running> {
    let identity = Identity::self_signed(["localhost", "127.0.0.1", "::1"])
        .context("nie udało się wygenerować certyfikatu self-signed")?;
    let cert_hash = identity
        .certificate_chain()
        .as_slice()
        .first()
        .context("pusty łańcuch certyfikatów")?
        .hash()
        .as_ref()
        .to_vec();

    let server_config = ServerConfig::builder()
        .with_bind_address(opts.bind)
        .with_identity(identity)
        .build();
    let endpoint = Endpoint::server(server_config).context("nasłuch QUIC")?;
    let addr = endpoint.local_addr().context("adres endpointu")?;

    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(hub::Hub::run(opts, rx));
    tokio::spawn(async move {
        let mut next_id: u64 = 1;
        loop {
            let incoming = endpoint.accept().await;
            let hub_tx = tx.clone();
            let id = next_id;
            next_id += 1;
            tokio::spawn(async move {
                match incoming.await {
                    Ok(request) => match request.accept().await {
                        Ok(connection) => session::run_session(id, connection, hub_tx).await,
                        Err(e) => tracing::warn!(id, error = %e, "odrzucona sesja"),
                    },
                    Err(e) => tracing::warn!(id, error = %e, "błędne żądanie sesji"),
                }
            });
        }
    });

    Ok(Running { addr, cert_hash })
}

pub fn write_cert_hash(running: &Running, path: &Path) -> Result<()> {
    let hex: String = running.cert_hash.iter().map(|b| format!("{b:02x}")).collect();
    let values: Vec<String> = running.cert_hash.iter().map(|b| b.to_string()).collect();
    let json = format!(
        "{{\"algorithm\":\"sha-256\",\"value\":[{}],\"hex\":\"{hex}\",\"url\":\"https://{}\"}}\n",
        values.join(","),
        running.addr,
    );
    std::fs::write(path, json)?;
    Ok(())
}
```

`crates/tank-server/src/main.rs` chudnie do:

```rust
use anyhow::Result;
use tank_server::config::ServerOptions;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "tank_server=info".into()),
        )
        .init();

    let opts = ServerOptions::from_env()?;
    let cert_path = opts.cert_hash_path.clone();
    let running = tank_server::serve(opts)?;
    tank_server::write_cert_hash(&running, &cert_path)?;
    tracing::info!(
        addr = %running.addr,
        path = %cert_path.display(),
        "tank-server nasłuchuje, hash certyfikatu zapisany"
    );
    tokio::signal::ctrl_c().await?;
    Ok(())
}
```

Uruchom `cargo test --workspace` — musi przejść bez zmian w testach jednostkowych (ścieżki modułów zmieniły się z `crate::` na `crate::` w bibliotece, więc importy zostają).

- [ ] **Step 2: Napisz failujący test end-to-end**

`crates/tank-server/tests/e2e.rs`:

```rust
//! Test integracyjny: dwaj prawdziwi klienci WebTransport na localhost.
//! Sprawdza całą ścieżkę etapu B — pokój, start, wejścia, migawki, pauzę,
//! rozłączenie i powrót z tokenem.

use std::time::Duration;
use tank_core::proto::input::{encode_input, InputDatagram, InputFrame};
use tank_core::proto::messages::*;
use tank_core::proto::{DG_SNAPSHOT, PROTOCOL_VERSION};
use tank_core::proto::snapshot::decode_snapshot;
use tank_core::geom::Dir;
use tank_server::config::ServerOptions;
use wtransport::{ClientConfig, Connection, Endpoint, RecvStream, SendStream};

struct Klient {
    conn: Connection,
    send: SendStream,
    recv: RecvStream,
    reader: FrameReader,
    buf: Vec<u8>,
    pub token: SessionToken,
    pub slot: u8,
}

impl Klient {
    async fn polacz(addr: std::net::SocketAddr, hash: &[u8], token: Option<SessionToken>) -> Klient {
        let config = ClientConfig::builder()
            .with_bind_default()
            .with_server_certificate_hashes(vec![hash.to_vec()])
            .build();
        let conn = Endpoint::client(config)
            .unwrap()
            .connect(format!("https://localhost:{}", addr.port()))
            .await
            .expect("połączenie z serwerem");
        let (send, recv) = conn.open_bi().await.unwrap().await.unwrap();
        let mut k = Klient {
            conn, send, recv,
            reader: FrameReader::new(),
            buf: vec![0u8; 4096],
            token: [0u8; 16],
            slot: 0,
        };
        k.wyslij(&ClientMessage::Hello { version: PROTOCOL_VERSION, token }).await;
        match k.czekaj_na(|m| matches!(m, ServerMessage::Welcome { .. })).await {
            ServerMessage::Welcome { token, slot, .. } => { k.token = token; k.slot = slot; }
            other => panic!("zamiast Welcome przyszło {other:?}"),
        }
        k
    }

    async fn wyslij(&mut self, msg: &ClientMessage) {
        self.send.write_all(&frame(&encode_client(msg))).await.unwrap();
    }

    async fn wejscie(&self, tick: u32, dir: Option<Dir>, shoot: bool) {
        let dg = InputDatagram {
            tick,
            frames: [InputFrame { dir, shoot }, InputFrame::default(), InputFrame::default()],
        };
        let _ = self.conn.send_datagram(encode_input(&dg));
    }

    /// Kolejna wiadomość ze strumienia niezawodnego.
    async fn nastepna(&mut self) -> ServerMessage {
        loop {
            if let Some(payload) = self.reader.next() {
                return decode_server(&payload).expect("dekodowanie wiadomości serwera");
            }
            let n = tokio::time::timeout(Duration::from_secs(5), self.recv.read(&mut self.buf))
                .await
                .expect("timeout na strumieniu niezawodnym")
                .unwrap()
                .expect("strumień zamknięty");
            self.reader.push(&self.buf[..n]).unwrap();
        }
    }

    async fn czekaj_na<F: Fn(&ServerMessage) -> bool>(&mut self, pred: F) -> ServerMessage {
        for _ in 0..200 {
            let m = self.nastepna().await;
            if pred(&m) { return m; }
        }
        panic!("nie doczekano się oczekiwanej wiadomości");
    }
}

async fn wstan() -> (std::net::SocketAddr, Vec<u8>) {
    // Port 0 → system przydziela wolny, więc testy nie kolidują ze sobą.
    let opts = ServerOptions::from_map(|k| (k == "TANK_BIND").then(|| "127.0.0.1:0".into())).unwrap();
    let running = tank_server::serve(opts).unwrap();
    (running.addr, running.cert_hash)
}

#[tokio::test]
async fn dwoje_graczy_gra_razem_przez_prawdziwy_webtransport() {
    let (addr, hash) = wstan().await;

    let mut a = Klient::polacz(addr, &hash, None).await;
    a.wyslij(&ClientMessage::CreateRoom { stage_index: 0 }).await;
    let code = match a.czekaj_na(|m| matches!(m, ServerMessage::Room { .. })).await {
        ServerMessage::Room { code, .. } => code,
        _ => unreachable!(),
    };

    let mut b = Klient::polacz(addr, &hash, None).await;
    b.wyslij(&ClientMessage::JoinRoom { code }).await;
    b.czekaj_na(|m| matches!(m, ServerMessage::Room { peers: 2, .. })).await;

    a.wyslij(&ClientMessage::Start).await;
    a.czekaj_na(|m| matches!(m, ServerMessage::StageStart { .. })).await;
    let pelny = b.czekaj_na(|m| matches!(m, ServerMessage::Full(_))).await;
    match pelny {
        ServerMessage::Full(f) => {
            assert_eq!(f.cells.len(), 676);
            assert_eq!(f.stats.len(), 2);
            assert_eq!(f.dynamic.tanks.len(), 2, "obaj gracze w pełnym stanie");
        }
        _ => unreachable!(),
    }

    // Obaj jadą przez sekundę; migawki muszą pokazać ruch.
    for t in 0..60u32 {
        a.wejscie(t, Some(Dir::Up), t == 10).await;
        b.wejscie(t, Some(Dir::Up), false).await;
        tokio::time::sleep(Duration::from_millis(16)).await;
    }

    let mut widziano_migawke = false;
    for _ in 0..40 {
        let d = tokio::time::timeout(Duration::from_secs(2), a.conn.receive_datagram())
            .await
            .expect("timeout na migawkę")
            .unwrap();
        let payload = d.payload();
        if payload[0] == DG_SNAPSHOT {
            let snap = decode_snapshot(payload).unwrap();
            assert!(payload.len() <= 120, "migawka {} B ponad budżet", payload.len());
            assert!(snap.dynamic.tanks.len() >= 2);
            // Czołgi ruszyły w górę ze spawnu y = 192.
            if snap.dynamic.tanks.iter().all(|t| t.y < 192.0) {
                widziano_migawke = true;
                break;
            }
        }
    }
    assert!(widziano_migawke, "żadna migawka nie pokazała ruchu obu czołgów");
}

#[tokio::test]
async fn pauza_dociera_do_obu_graczy() {
    let (addr, hash) = wstan().await;
    let mut a = Klient::polacz(addr, &hash, None).await;
    a.wyslij(&ClientMessage::CreateRoom { stage_index: 0 }).await;
    let code = match a.czekaj_na(|m| matches!(m, ServerMessage::Room { .. })).await {
        ServerMessage::Room { code, .. } => code,
        _ => unreachable!(),
    };
    let mut b = Klient::polacz(addr, &hash, None).await;
    b.wyslij(&ClientMessage::JoinRoom { code }).await;
    a.wyslij(&ClientMessage::Start).await;
    b.czekaj_na(|m| matches!(m, ServerMessage::StageStart { .. })).await;

    b.wyslij(&ClientMessage::TogglePause).await;
    let msg = a.czekaj_na(|m| matches!(m, ServerMessage::Pause { .. })).await;
    assert!(matches!(msg, ServerMessage::Pause { paused: true, by_slot: 1 }));
}

#[tokio::test]
async fn powrot_z_tokenem_przywraca_miejsce_i_stan() {
    let (addr, hash) = wstan().await;
    let mut a = Klient::polacz(addr, &hash, None).await;
    a.wyslij(&ClientMessage::CreateRoom { stage_index: 0 }).await;
    let code = match a.czekaj_na(|m| matches!(m, ServerMessage::Room { .. })).await {
        ServerMessage::Room { code, .. } => code,
        _ => unreachable!(),
    };
    let mut b = Klient::polacz(addr, &hash, None).await;
    b.wyslij(&ClientMessage::JoinRoom { code }).await;
    a.wyslij(&ClientMessage::Start).await;
    a.czekaj_na(|m| matches!(m, ServerMessage::StageStart { .. })).await;

    let token = b.token;
    drop(b); // zerwane połączenie
    let msg = a.czekaj_na(|m| matches!(m, ServerMessage::Peer { event: PeerEvent::Disconnected, .. })).await;
    assert!(matches!(msg, ServerMessage::Peer { slot: 1, .. }));

    let mut b2 = Klient::polacz(addr, &hash, Some(token)).await;
    assert_eq!(b2.slot, 1, "powrót nie trafił na swój slot");
    let pelny = b2.czekaj_na(|m| matches!(m, ServerMessage::Full(_))).await;
    match pelny {
        ServerMessage::Full(f) => assert_eq!(f.stats.len(), 2),
        _ => unreachable!(),
    }
    a.czekaj_na(|m| matches!(m, ServerMessage::Peer { event: PeerEvent::Reconnected, .. })).await;
}

#[tokio::test]
async fn niezgodna_wersja_protokolu_jest_odrzucana() {
    let (addr, hash) = wstan().await;
    let config = ClientConfig::builder()
        .with_bind_default()
        .with_server_certificate_hashes(vec![hash.clone()])
        .build();
    let conn = Endpoint::client(config)
        .unwrap()
        .connect(format!("https://localhost:{}", addr.port()))
        .await
        .unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap().await.unwrap();
    send.write_all(&frame(&encode_client(&ClientMessage::Hello {
        version: PROTOCOL_VERSION + 1,
        token: None,
    })))
    .await
    .unwrap();

    let mut reader = FrameReader::new();
    let mut buf = vec![0u8; 1024];
    let n = tokio::time::timeout(Duration::from_secs(5), recv.read(&mut buf))
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    reader.push(&buf[..n]).unwrap();
    let payload = reader.next().expect("brak ramki");
    assert!(matches!(
        decode_server(&payload).unwrap(),
        ServerMessage::Error { code } if code == tank_core::proto::ErrorCode::VersionMismatch.as_u8()
    ));
}
```

- [ ] **Step 3: Uruchom testy integracyjne**

Run: `cargo test --manifest-path crates/tank-server/Cargo.toml --test e2e -- --test-threads=1`
Expected: PASS (4 testy).

Typowe potknięcia i ich objawy:
- **Timeout na `Welcome`** — klient nie otworzył strumienia dwukierunkowego przed wysłaniem `Hello`, albo serwer czeka na `accept_bi`, a klient użył `open_uni`.
- **`connect` odrzucone przez TLS** — hash certyfikatu nie trafił do `with_server_certificate_hashes`, albo w URL jest `127.0.0.1` zamiast `localhost` (nazwa musi być w SAN certyfikatu).
- **Test wisi przy `receive_datagram`** — sesja nie ma jeszcze przypisanego slotu (`place`), więc hub odrzuca wejścia; sprawdź kolejność `Hello` → `CreateRoom`/`JoinRoom` → `Start`.

- [ ] **Step 4: Uruchom cały workspace**

Run: `cargo test --workspace`
Expected: PASS — rdzeń (w tym złote replaye), protokół, rejestr, pokój, hub, e2e.

Run: `npm test`
Expected: PASS — gra solo nietknięta.

- [ ] **Step 5: Zaktualizuj README**

W sekcji „Uruchomienie" dopisz podrozdział o serwerze multiplayer:

````markdown
### Serwer multiplayer (opcjonalny)

Gra solo działa z samego serwera plików statycznych. Tryb kooperacji wymaga dodatkowo
uruchomionego serwera gry:

```bash
npm run server
```

Serwer nasłuchuje na `127.0.0.1:4433` (QUIC/UDP), generuje certyfikat self-signed i zapisuje
jego odcisk SHA-256 do `dev-cert-hash.json` w katalogu projektu. Plik jest pobierany przez
klienta i przekazywany do `serverCertificateHashes` — bez niego przeglądarka odmówi połączenia
z certyfikatem bez zaufanego wystawcy. Certyfikat jest generowany przy każdym starcie, więc po
restarcie serwera trzeba odświeżyć stronę.

Konfiguracja przez zmienne środowiskowe: `TANK_BIND` (domyślnie `127.0.0.1:4433`),
`TANK_ROOM_TTL_MS` (sprzątanie pustych pokoi, domyślnie 10 minut), `TANK_RECONNECT_GRACE_MS`
(czas na powrót rozłączonego gracza, domyślnie 60 s), `TANK_CERT_HASH_PATH`.

Multiplayer wymaga przeglądarki z obsługą WebTransport — od marca 2026 mają ją wszystkie
główne przeglądarki. Starsze Safari zagra tylko solo.

Testy Rust: `npm run test:rust` (albo `cargo test --workspace`).
````

W sekcji o wymaganiach dopisz Rust toolchain jako wymóg również dla serwera (wcześniej README wspominał o nim tylko przy `wasm-pack`).

- [ ] **Step 6: Commit**

```bash
git add crates/tank-server README.md
git commit -m "test(server): end-to-end na prawdziwym WebTransport i dokumentacja"
```

---

## Self-review planu (wykonana)

**1. Pokrycie speca — zakres etapu B**

| Wymaganie speca | Zadanie |
|---|---|
| Serwer autorytatywny, Rust, tokio + wtransport | T7, T10 |
| Pokoje z 4-znakowym kodem, alfabet bez mylących znaków | T8 |
| Maks. 2 graczy, start zatwierdza założyciel, wybór planszy 1–35 | T8, T9 |
| Dwaj gracze, żółty/zielony, punkty startowe po obu stronach orła | T2 (pozycje), kolory to warstwa klienta — etap C |
| Osobne punkty i życia, power-up bierze pierwszy | T2 |
| Podsumowanie planszy z dwiema kolumnami | T9 (`StageCleared` z wierszami na slot) |
| Wersja protokołu w handshake, niezgodna odrzucana | T3, T10, T12 |
| Datagram wejścia ~12 B z redundancją 2–3 ramek | T4 (8 B, redundancja 3) |
| Migawka 30 Hz, pozycje kwantowane do u16, ≤ 120 B | T5 (84 B w najgorszym przypadku) |
| Zmiany terenu strumieniem niezawodnym | T9 (`Terrain` z różnicowania) |
| Strumień niezawodny: pokój, start planszy, teren, power-up, śmierć, koniec planszy, wyniki, pauza, pełny stan | T6, T9 |
| Pauza przez serwer, widać kto spauzował, każdy wznawia | T9 |
| Cisza ~3 s albo zamknięcie sesji → auto-pauza, 60 s karencji | T11 |
| Reconnect z tokenem + pełny stan | T11, T12 |
| Po limicie: menu albo dokończenie solo (znika czołg nieobecnego) | T11 |
| Błędy dołączania: zły kod, pełny pokój, niezgodna wersja | T8, T10 |
| Walidacja wejść: ticki z przyszłości/przeszłości, zniekształcone datagramy, limit tempa | T9, T10 |
| Pokoje bez drugiego gracza sprzątane po 10 min | T8, T10 |
| Testy: logika pokoi bez sieci + jeden integracyjny na localhost | T8, T9, T10, T12 |
| Testy: roundtrip serializacji migawek | T5 |
| Testy: determinizm rdzenia | T2 |
| Certyfikat self-signed w developmencie | T7, T12 |
| README o uruchomieniu serwera | T12 |

**Świadomie poza tym planem** (etap C, zgodnie z dekompozycją speca): predykcja i uzgadnianie po stronie klienta, bufor interpolacji ~100 ms, ekrany „Multiplayer / Załóż pokój / Dołącz", transport WebTransport w JS, HUD dwóch graczy, test predykcji przy RTT do 150 ms. Kryterium „dwaj gracze w dwóch przeglądarkach przechodzą planszę" domyka się dopiero po etapie C — etap B kończy się dwoma klientami w teście integracyjnym.

**2. Placeholdery** — przejrzane. Każdy krok kodu ma treść; jedyne miejsca opisane słowem zamiast kodem to `decode_server` w T6 (lustro w pełni pokazanego `encode_server`, z wypisanymi dwiema pułapkami — a i tak dopisany jest pełny kod) oraz „dotychczasowa treść step" w T11, gdzie kod z T9 jest wprost cytowany wyżej.

**3. Spójność typów** — sprawdzona przez zadania:
- `PlayerSlot`/`players` (T1) → używane w T2, T5 (`dynamic_from_state`), T9 (`stats_now`).
- `Dir::from_u8` (etap A) → T4; `Kind`/`PowerupKind` → T5 i T9 mapują na te same numery (0–4, 0–5).
- `BitWriter`/`BitReader` (T3) → identyczne wywołania w T4, T5, T6.
- `write_dynamic`/`read_dynamic` (T5) → `S_FULL_STATE` w T6 i `full_state_for` w T9.
- `RoomCode` (T8) → `Room::new` (T9), `Hub` (T10); metadane to `RoomMeta`, stan gry to `room::Room` — dwa różne typy, nigdzie nie mieszane.
- `Outbound`/`Target`/`Delivery` (T9) → `Hub::dispatch` (T10).
- `SessionToken` (T6) → `Registry::bind_token`/`reconnect` (T8) → `Hub::on_hello` (T11).
- `ServerOptions.reconnect_grace_ms` (T7) → `Room::grace_ms` (T11) — T11 dokłada parametr do `Room::new`, co jest tam odnotowane.

**4. Znane napięcia zostawione świadomie**
- `Room::new` zmienia sygnaturę w T11 (dochodzi `grace_ms`). Alternatywą byłoby przewidzieć parametr w T9, ale wtedy T9 miałby pole bez żadnego użycia i bez testu.
- Tryb solo w przeglądarce dalej chodzi na jednoosobowym `create_game_state` — etap B nie rusza klienta.

---

## Wykonanie

Plan zapisany w `docs/superpowers/plans/2026-07-31-multiplayer-protokol-serwer.md`.
