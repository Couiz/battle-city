//! JavaScript bindings and render-facing snapshots for the deterministic core.

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use crate::client_prediction::{ClientPrediction, PredictionView};
use crate::enemy_ai;
use crate::game::{self, EffectKind, GameState};
use crate::geom::{Dir, Rect};
use crate::proto::input::{encode_input, InputDatagram, InputFrame, REDUNDANCY};
use crate::proto::messages::{
    decode_server, encode_client, frame, ClientMessage, FrameReader, FullState, PeerEvent,
    PlayerStats, ServerMessage, TallyRow,
};
use crate::proto::snapshot as proto_snapshot;
use crate::proto::{sound_name, ProtoError, PROTOCOL_VERSION};
use crate::tank::Side;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    stage_index: u32,
    stage_number: u32,
    score: u32,
    lives: i32,
    eagle_alive: bool,
    elapsed_ms: f64,
    phase: &'static str,
    remaining_enemies: usize,
    pending_powerup: bool,
    kills: SnapshotKills,
    level: SnapshotLevel,
    tanks: Vec<SnapshotTank>,
    bullets: Vec<SnapshotBullet>,
    powerups: Vec<SnapshotPowerup>,
    effects: Vec<SnapshotEffect>,
    sounds: Vec<&'static str>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotKills {
    basic: u32,
    fast: u32,
    power: u32,
    armor: u32,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotLevel {
    stage: u32,
    #[serde(with = "serde_bytes")]
    cells: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl From<Rect> for SnapshotRect {
    fn from(rect: Rect) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotTank {
    side: &'static str,
    kind: &'static str,
    rect: SnapshotRect,
    dir: u8,
    moving: bool,
    tread_phase: u8,
    tier: u8,
    shield_ms: f64,
    frozen_ms: f64,
    spawn_blink_ms: f64,
    flashing: bool,
    armor_hits: i32,
    dead: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotBullet {
    rect: SnapshotRect,
    dir: u8,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotPowerup {
    kind: &'static str,
    rect: SnapshotRect,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotEffect {
    kind: &'static str,
    value: u32,
    x: f64,
    y: f64,
    ms_left: f64,
}

fn side_name(side: Side) -> &'static str {
    match side {
        Side::Player => "player",
        Side::Enemy => "enemy",
    }
}

fn effect_kind_name(kind: EffectKind) -> &'static str {
    match kind {
        EffectKind::Boom => "boom",
        EffectKind::BigBoom => "bigboom",
        EffectKind::Score => "score",
    }
}

fn build_snapshot(state: &GameState) -> Snapshot {
    Snapshot {
        stage_index: state.stage_index,
        stage_number: game::stage_number(state),
        score: state.players[0].score,
        lives: state.players[0].lives,
        eagle_alive: state.eagle_alive,
        elapsed_ms: state.elapsed_ms,
        phase: state.phase.as_str(),
        remaining_enemies: enemy_ai::remaining_enemies(&state.spawner, &state.tanks),
        pending_powerup: state.pending_powerup,
        kills: {
            let kills = game::total_kills(state);
            SnapshotKills {
                basic: kills.basic,
                fast: kills.fast,
                power: kills.power,
                armor: kills.armor,
            }
        },
        level: SnapshotLevel {
            stage: state.level.stage,
            cells: state.level.cells.clone(),
        },
        tanks: state
            .tanks
            .iter()
            .map(|tank| SnapshotTank {
                side: side_name(tank.side),
                kind: tank.kind.as_str(),
                rect: tank.rect.into(),
                dir: tank.dir as u8,
                moving: tank.moving,
                tread_phase: tank.tread_phase,
                tier: tank.tier,
                shield_ms: tank.shield_ms,
                frozen_ms: tank.frozen_ms,
                spawn_blink_ms: tank.spawn_blink_ms,
                flashing: tank.flashing,
                armor_hits: tank.armor_hits,
                dead: tank.dead,
            })
            .collect(),
        bullets: state
            .bullets
            .iter()
            .map(|bullet| SnapshotBullet {
                rect: bullet.rect.into(),
                dir: bullet.dir as u8,
            })
            .collect(),
        powerups: state
            .powerups
            .iter()
            .map(|powerup| SnapshotPowerup {
                kind: powerup.kind.as_str(),
                rect: powerup.rect.into(),
            })
            .collect(),
        effects: state
            .effects
            .iter()
            .map(|effect| SnapshotEffect {
                kind: effect_kind_name(effect.kind),
                value: effect.value,
                x: effect.x,
                y: effect.y,
                ms_left: effect.ms_left,
            })
            .collect(),
        sounds: state.sounds.clone(),
    }
}

#[wasm_bindgen]
pub struct GameCore {
    state: GameState,
}

#[wasm_bindgen]
impl GameCore {
    #[wasm_bindgen(constructor)]
    pub fn new(stage_index: u32, seed: u32) -> GameCore {
        GameCore {
            state: game::create_game_state(stage_index, seed),
        }
    }

    pub fn set_controls(&mut self, dir: i32, shoot: bool) {
        self.state.players[0].controls.dir = if dir < 0 {
            None
        } else {
            Dir::from_u8(dir as u8)
        };
        self.state.players[0].controls.shoot = shoot;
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

// --- Kodek protokołu co-opu wystawiony do JavaScriptu -----------------------
//
// JS nie ma drugiego kodeka: `NetCodec` koduje komendy i datagramy, składa
// ramki strumienia niezawodnego i oddaje odkodowane wiadomości jako zwykłe
// obiekty z discriminantem `type`.

/// Nazwy efektów w kolejności wariantów `EffectKind` — po sieci lecą numery,
/// więc kolejność jest zamrożona tak samo jak tabela dźwięków.
const EFFECT_KIND_NAMES: [&str; 3] = ["boom", "bigboom", "score"];

/// Renderer rysuje wszystko, co nie jest `score` ani `bigboom`, jak `boom`.
/// Pole `kind` ma w protokole 2 bity, więc wartość 3 jest nieużywana — gdyby
/// przyszła, degradujemy ją tak samo, jak zrobiłby to renderer.
fn effect_kind_name_by_id(id: u8) -> &'static str {
    EFFECT_KIND_NAMES
        .get(usize::from(id))
        .copied()
        .unwrap_or("boom")
}

fn peer_event_name(event: PeerEvent) -> &'static str {
    match event {
        PeerEvent::Joined => "joined",
        PeerEvent::Left => "left",
        PeerEvent::Disconnected => "disconnected",
        PeerEvent::Reconnected => "reconnected",
        PeerEvent::Gone => "gone",
    }
}

fn proto_js_error(error: ProtoError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsSnapTank {
    id: u16,
    x: f64,
    y: f64,
    kind: u8,
    dir: u8,
    moving: bool,
    tier: u8,
    armor_hits: u8,
    shielded: bool,
    frozen: bool,
    blinking: bool,
    flashing: bool,
}

impl From<proto_snapshot::SnapTank> for JsSnapTank {
    fn from(t: proto_snapshot::SnapTank) -> Self {
        Self {
            id: t.id,
            x: t.x,
            y: t.y,
            kind: t.kind,
            dir: t.dir,
            moving: t.moving,
            tier: t.tier,
            armor_hits: t.armor_hits,
            shielded: t.shielded,
            frozen: t.frozen,
            blinking: t.blinking,
            flashing: t.flashing,
        }
    }
}

impl From<JsSnapTank> for proto_snapshot::SnapTank {
    fn from(t: JsSnapTank) -> Self {
        Self {
            id: t.id,
            x: t.x,
            y: t.y,
            kind: t.kind,
            dir: t.dir,
            moving: t.moving,
            tier: t.tier,
            armor_hits: t.armor_hits,
            shielded: t.shielded,
            frozen: t.frozen,
            blinking: t.blinking,
            flashing: t.flashing,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsSnapBullet {
    x: f64,
    y: f64,
    dir: u8,
    power: u8,
    enemy: bool,
    owner_id: u16,
}

impl From<proto_snapshot::SnapBullet> for JsSnapBullet {
    fn from(b: proto_snapshot::SnapBullet) -> Self {
        Self {
            x: b.x,
            y: b.y,
            dir: b.dir,
            power: b.power,
            enemy: b.enemy,
            owner_id: b.owner_id,
        }
    }
}

impl From<JsSnapBullet> for proto_snapshot::SnapBullet {
    fn from(b: JsSnapBullet) -> Self {
        Self {
            x: b.x,
            y: b.y,
            dir: b.dir,
            power: b.power,
            enemy: b.enemy,
            owner_id: b.owner_id,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsSnapPowerup {
    x: f64,
    y: f64,
    kind: u8,
}

impl From<proto_snapshot::SnapPowerup> for JsSnapPowerup {
    fn from(p: proto_snapshot::SnapPowerup) -> Self {
        Self {
            x: p.x,
            y: p.y,
            kind: p.kind,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsDynamic {
    tanks: Vec<JsSnapTank>,
    bullets: Vec<JsSnapBullet>,
    powerups: Vec<JsSnapPowerup>,
}

impl From<proto_snapshot::Dynamic> for JsDynamic {
    fn from(d: proto_snapshot::Dynamic) -> Self {
        Self {
            tanks: d.tanks.into_iter().map(JsSnapTank::from).collect(),
            bullets: d.bullets.into_iter().map(JsSnapBullet::from).collect(),
            powerups: d.powerups.into_iter().map(JsSnapPowerup::from).collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsSnapshot {
    tick: u32,
    remaining_enemies: u8,
    dynamic: JsDynamic,
}

impl From<proto_snapshot::Snapshot> for JsSnapshot {
    fn from(s: proto_snapshot::Snapshot) -> Self {
        Self {
            tick: s.tick,
            remaining_enemies: s.remaining_enemies,
            dynamic: s.dynamic.into(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsPlayerStats {
    slot: u8,
    tank_id: u16,
    score: u32,
    lives: i8,
    tier: u8,
    connected: bool,
}

impl From<PlayerStats> for JsPlayerStats {
    fn from(s: PlayerStats) -> Self {
        Self {
            slot: s.slot,
            tank_id: s.tank_id,
            score: s.score,
            lives: s.lives,
            tier: s.tier,
            connected: s.connected,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsTerrainChange {
    index: u16,
    tile: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsFxEffect {
    kind: &'static str,
    value: u32,
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsTallyRow {
    kind: u8,
    count: u16,
    points: u32,
}

impl From<TallyRow> for JsTallyRow {
    fn from(row: TallyRow) -> Self {
        Self {
            kind: row.kind,
            count: row.count,
            points: row.points,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsClearedRow {
    slot: u8,
    tally: Vec<JsTallyRow>,
    total: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsFullState {
    tick: u32,
    stage_index: u8,
    #[serde(with = "serde_bytes")]
    cells: Vec<u8>,
    eagle_alive: bool,
    freeze_ms: u16,
    shovel_ms: u16,
    pending_powerup: bool,
    spawned_count: u8,
    remaining_kinds: Vec<u8>,
    stats: Vec<JsPlayerStats>,
    dynamic: JsDynamic,
}

impl From<FullState> for JsFullState {
    fn from(f: FullState) -> Self {
        Self {
            tick: f.tick,
            stage_index: f.stage_index,
            cells: f.cells,
            eagle_alive: f.eagle_alive,
            freeze_ms: f.freeze_ms,
            shovel_ms: f.shovel_ms,
            pending_powerup: f.pending_powerup,
            spawned_count: f.spawned_count,
            remaining_kinds: f.remaining_kinds,
            stats: f.stats.into_iter().map(JsPlayerStats::from).collect(),
            dynamic: f.dynamic.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum JsServerMessage {
    Welcome {
        version: u8,
        #[serde(with = "serde_bytes")]
        token: Vec<u8>,
        slot: u8,
    },
    Room {
        code: String,
        stage_index: u8,
        slot: u8,
        peers: u8,
    },
    Peer {
        slot: u8,
        event: &'static str,
    },
    StageStart {
        stage_index: u8,
        tick: u32,
    },
    Full {
        state: JsFullState,
    },
    Terrain {
        changes: Vec<JsTerrainChange>,
    },
    Powerup {
        spawned: bool,
        kind: u8,
        x: f64,
        y: f64,
    },
    Fx {
        effects: Vec<JsFxEffect>,
        sounds: Vec<&'static str>,
    },
    Eagle,
    Stats {
        stats: Vec<JsPlayerStats>,
    },
    StageCleared {
        stage_index: u8,
        rows: Vec<JsClearedRow>,
    },
    GameOver,
    Pause {
        paused: bool,
        by_slot: u8,
    },
    Error {
        code: u8,
    },
}

impl From<ServerMessage> for JsServerMessage {
    fn from(msg: ServerMessage) -> Self {
        match msg {
            ServerMessage::Welcome {
                version,
                token,
                slot,
            } => JsServerMessage::Welcome {
                version,
                token: token.to_vec(),
                slot,
            },
            ServerMessage::Room {
                code,
                stage_index,
                slot,
                peers,
            } => JsServerMessage::Room {
                code: String::from_utf8_lossy(&code).into_owned(),
                stage_index,
                slot,
                peers,
            },
            ServerMessage::Peer { slot, event } => JsServerMessage::Peer {
                slot,
                event: peer_event_name(event),
            },
            ServerMessage::StageStart { stage_index, tick } => {
                JsServerMessage::StageStart { stage_index, tick }
            }
            ServerMessage::Full(state) => JsServerMessage::Full {
                state: state.into(),
            },
            ServerMessage::Terrain { changes } => JsServerMessage::Terrain {
                changes: changes
                    .into_iter()
                    .map(|(index, tile)| JsTerrainChange { index, tile })
                    .collect(),
            },
            ServerMessage::Powerup {
                spawned,
                kind,
                x,
                y,
            } => JsServerMessage::Powerup {
                spawned,
                kind,
                x: proto_snapshot::dequantize_pos(x),
                y: proto_snapshot::dequantize_pos(y),
            },
            ServerMessage::Fx { effects, sounds } => JsServerMessage::Fx {
                effects: effects
                    .into_iter()
                    .map(|(kind, value, x, y)| JsFxEffect {
                        kind: effect_kind_name_by_id(kind),
                        value,
                        // Efekty jadą tą samą siatką kwantyzacji co bonusy —
                        // renderer chce pikseli, nie kratek.
                        x: proto_snapshot::dequantize_pos(x),
                        y: proto_snapshot::dequantize_pos(y),
                    })
                    .collect(),
                // Numer spoza tabeli pomijamy: `audio.js` rzuca na nieznanej
                // nazwie, a brakujący dźwięk jest tańszy niż wywrócony klient.
                sounds: sounds.into_iter().filter_map(sound_name).collect(),
            },
            ServerMessage::Eagle => JsServerMessage::Eagle,
            ServerMessage::Stats(stats) => JsServerMessage::Stats {
                stats: stats.into_iter().map(JsPlayerStats::from).collect(),
            },
            ServerMessage::StageCleared { stage_index, rows } => JsServerMessage::StageCleared {
                stage_index,
                rows: rows
                    .into_iter()
                    .map(|(slot, tally, total)| JsClearedRow {
                        slot,
                        tally: tally.into_iter().map(JsTallyRow::from).collect(),
                        total,
                    })
                    .collect(),
            },
            ServerMessage::GameOver => JsServerMessage::GameOver,
            ServerMessage::Pause { paused, by_slot } => JsServerMessage::Pause { paused, by_slot },
            ServerMessage::Error { code } => JsServerMessage::Error { code },
        }
    }
}

#[wasm_bindgen]
pub struct NetCodec {
    reader: FrameReader,
}

impl Default for NetCodec {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl NetCodec {
    #[wasm_bindgen(constructor)]
    pub fn new() -> NetCodec {
        NetCodec {
            reader: FrameReader::new(),
        }
    }

    #[wasm_bindgen(getter, js_name = protocolVersion)]
    pub fn protocol_version(&self) -> u8 {
        PROTOCOL_VERSION
    }

    pub fn hello(&self, token: Option<Vec<u8>>) -> Result<Vec<u8>, JsValue> {
        let token = match token {
            Some(v) => Some(
                v.try_into()
                    .map_err(|_| JsValue::from_str("token ma mieć 16 bajtów"))?,
            ),
            None => None,
        };
        Ok(frame(&encode_client(&ClientMessage::Hello {
            version: PROTOCOL_VERSION,
            token,
        })))
    }

    #[wasm_bindgen(js_name = createRoom)]
    pub fn create_room(&self, stage_index: u8) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::CreateRoom { stage_index }))
    }

    #[wasm_bindgen(js_name = joinRoom)]
    pub fn join_room(&self, code: &str) -> Result<Vec<u8>, JsValue> {
        let raw: [u8; 4] = code
            .as_bytes()
            .try_into()
            .map_err(|_| JsValue::from_str("kod pokoju ma mieć 4 znaki"))?;
        Ok(frame(&encode_client(&ClientMessage::JoinRoom {
            code: raw,
        })))
    }

    #[wasm_bindgen(js_name = setStage)]
    pub fn set_stage(&self, stage_index: u8) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::SetStage { stage_index }))
    }

    pub fn start(&self) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::Start))
    }

    #[wasm_bindgen(js_name = togglePause)]
    pub fn toggle_pause(&self) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::TogglePause))
    }

    #[wasm_bindgen(js_name = continueSolo)]
    pub fn continue_solo(&self) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::ContinueSolo))
    }

    pub fn leave(&self) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::Leave))
    }

    pub fn input(&self, tick: u32, dirs: Vec<i8>, shoots: Vec<u8>) -> Result<Vec<u8>, JsValue> {
        if dirs.len() != REDUNDANCY || shoots.len() != REDUNDANCY {
            return Err(JsValue::from_str("wejście wymaga trzech ramek"));
        }
        let mut frames = [InputFrame::default(); REDUNDANCY];
        for (i, input_frame) in frames.iter_mut().enumerate() {
            // Ujemny kierunek to „nic nie trzymam”. Wartość dodatnia spoza
            // 0..3 to błąd wywołania, nie brak kierunku — cicha zamiana na
            // `None` gubiłaby ruch gracza bez śladu.
            let dir = match dirs[i] {
                d if d < 0 => None,
                d => Some(
                    Dir::from_u8(d as u8)
                        .ok_or_else(|| JsValue::from_str("kierunek spoza zakresu 0..3"))?,
                ),
            };
            *input_frame = InputFrame {
                dir,
                shoot: shoots[i] != 0,
            };
        }
        Ok(encode_input(&InputDatagram { tick, frames }))
    }

    #[wasm_bindgen(js_name = pushReliable)]
    pub fn push_reliable(&mut self, chunk: &[u8]) -> Result<JsValue, JsValue> {
        self.reader.push(chunk).map_err(proto_js_error)?;
        let mut out = Vec::new();
        while let Some(payload) = self.reader.next() {
            out.push(JsServerMessage::from(
                decode_server(&payload).map_err(proto_js_error)?,
            ));
        }
        serde_wasm_bindgen::to_value(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen(js_name = decodeSnapshot)]
    pub fn decode_snapshot(&self, bytes: &[u8]) -> Result<JsValue, JsValue> {
        let value =
            JsSnapshot::from(proto_snapshot::decode_snapshot(bytes).map_err(proto_js_error)?);
        serde_wasm_bindgen::to_value(&value).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

// --- Predykcja klienta wystawiona do JavaScriptu ---------------------------
//
// Cała fizyka predykcji siedzi w `client_prediction`; tutaj tylko przekład
// migawek między JS a rdzeniem.

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsPredictionView {
    tick: u32,
    tank: Option<JsSnapTank>,
    bullets: Vec<JsSnapBullet>,
}

impl From<PredictionView> for JsPredictionView {
    fn from(view: PredictionView) -> Self {
        Self {
            tick: view.tick,
            tank: view.tank.map(JsSnapTank::from),
            bullets: view.bullets.into_iter().map(JsSnapBullet::from).collect(),
        }
    }
}

fn serde_js_error(error: serde_wasm_bindgen::Error) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[wasm_bindgen]
pub struct PredictionCore {
    inner: ClientPrediction,
}

#[wasm_bindgen]
impl PredictionCore {
    #[wasm_bindgen(constructor)]
    pub fn new(cells: Vec<u8>, tank_id: u16) -> PredictionCore {
        PredictionCore {
            inner: ClientPrediction::new(cells, tank_id),
        }
    }

    pub fn reset(&mut self, tick: u32, tank: JsValue, keep_bullets: bool) -> Result<(), JsValue> {
        let snap: JsSnapTank = serde_wasm_bindgen::from_value(tank).map_err(serde_js_error)?;
        self.inner.reset(tick, &snap.into(), keep_bullets);
        Ok(())
    }

    #[wasm_bindgen(js_name = refreshFlags)]
    pub fn refresh_flags(&mut self, tank: JsValue) -> Result<(), JsValue> {
        let snap: JsSnapTank = serde_wasm_bindgen::from_value(tank).map_err(serde_js_error)?;
        self.inner.refresh_flags(&snap.into());
        Ok(())
    }

    #[wasm_bindgen(js_name = clearPlayer)]
    pub fn clear_player(&mut self, tick: u32, keep_bullets: bool) {
        self.inner.clear_player(tick, keep_bullets);
    }

    pub fn step(&mut self, dir: i32, shoot: bool, remote: JsValue) -> Result<(), JsValue> {
        // Ta sama dziedzina co w `NetCodec::input`: ujemny kierunek to „nic
        // nie trzymam”, dodatni spoza 0..3 to błąd wywołania, nie brak ruchu.
        let dir = match dir {
            d if d < 0 => None,
            d => Some(
                u8::try_from(d)
                    .ok()
                    .and_then(Dir::from_u8)
                    .ok_or_else(|| JsValue::from_str("kierunek spoza zakresu 0..3"))?,
            ),
        };
        let remote: Vec<JsSnapTank> =
            serde_wasm_bindgen::from_value(remote).map_err(serde_js_error)?;
        let remote: Vec<proto_snapshot::SnapTank> = remote.into_iter().map(Into::into).collect();
        self.inner.step(dir, shoot, &remote);
        Ok(())
    }

    #[wasm_bindgen(js_name = setCells)]
    pub fn set_cells(&mut self, cells: Vec<u8>) {
        self.inner.set_cells(cells);
    }

    #[wasm_bindgen(js_name = confirmBullets)]
    pub fn confirm_bullets(&mut self, bullets: JsValue) -> Result<(), JsValue> {
        let bullets: Vec<JsSnapBullet> =
            serde_wasm_bindgen::from_value(bullets).map_err(serde_js_error)?;
        let bullets: Vec<proto_snapshot::SnapBullet> =
            bullets.into_iter().map(Into::into).collect();
        self.inner.confirm_bullets(&bullets);
        Ok(())
    }

    pub fn view(&self) -> Result<JsValue, JsValue> {
        serde_wasm_bindgen::to_value(&JsPredictionView::from(self.inner.view()))
            .map_err(serde_js_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bullet::Bullet;
    use crate::game::{self, Effect, EffectKind, Kills, Phase};
    use crate::geom::{Dir, Rect};
    use crate::powerup::{Powerup, PowerupKind};
    use crate::tank::{create_tank, Kind, Side};

    #[test]
    fn snapshot_maps_every_render_visible_field() {
        let mut state = game::create_game_state(35, 42);
        state.players[0].score = 1_700;
        state.players[0].lives = 2;
        state.eagle_alive = false;
        state.elapsed_ms = 123.25;
        state.phase = Phase::Cleared;
        state.pending_powerup = true;
        state.players[0].kills = Kills {
            basic: 1,
            fast: 2,
            power: 3,
            armor: 4,
        };
        state.level.cells[0] = 5;
        state.spawner.spawned_count = state.spawner.queue.len();
        state.tanks[0].moving = true;
        state.tanks[0].tread_phase = 1;
        state.tanks[0].tier = 3;
        state.tanks[0].shield_ms = 250.5;
        state.tanks[0].frozen_ms = 125.25;
        state.tanks[0].spawn_blink_ms = 62.5;
        state.tanks[0].flashing = true;
        state.tanks[0].armor_hits = 2;

        let mut enemy = create_tank(2, Side::Enemy, Kind::Armor, 16.0, 24.0, Dir::Left);
        enemy.dead = true;
        state.tanks.push(enemy);
        state.bullets.push(Bullet {
            owner_id: 1,
            side: Side::Player,
            rect: Rect {
                x: 1.0,
                y: 2.0,
                w: 3.0,
                h: 4.0,
            },
            dir: Dir::Right,
            power: 0,
            speed: 0.0,
            dead: false,
        });
        state.powerups.push(Powerup {
            kind: PowerupKind::TankUp,
            rect: Rect {
                x: 5.0,
                y: 6.0,
                w: 16.0,
                h: 16.0,
            },
            taken: false,
        });
        state.effects.push(Effect {
            kind: EffectKind::Score,
            value: 500,
            x: 7.0,
            y: 8.0,
            ms_left: 9.0,
        });
        state.sounds = vec!["shoot", "hit-steel"];

        let snapshot = build_snapshot(&state);

        assert_eq!(snapshot.stage_index, 35);
        assert_eq!(snapshot.stage_number, 1);
        assert_eq!(snapshot.score, 1_700);
        assert_eq!(snapshot.lives, 2);
        assert!(!snapshot.eagle_alive);
        assert_eq!(snapshot.elapsed_ms, 123.25);
        assert_eq!(snapshot.phase, "cleared");
        assert_eq!(snapshot.remaining_enemies, 0);
        assert!(snapshot.pending_powerup);
        assert_eq!(snapshot.kills.basic, 1);
        assert_eq!(snapshot.kills.fast, 2);
        assert_eq!(snapshot.kills.power, 3);
        assert_eq!(snapshot.kills.armor, 4);
        assert_eq!(snapshot.level.stage, 1);
        assert_eq!(snapshot.level.cells.len(), 676);
        assert_eq!(snapshot.level.cells[0], 5);

        let player = &snapshot.tanks[0];
        assert_eq!(player.side, "player");
        assert_eq!(player.kind, "player");
        assert_eq!(player.rect, SnapshotRect::from(state.tanks[0].rect));
        assert_eq!(player.dir, 0);
        assert!(player.moving);
        assert_eq!(player.tread_phase, 1);
        assert_eq!(player.tier, 3);
        assert_eq!(player.shield_ms, 250.5);
        assert_eq!(player.frozen_ms, 125.25);
        assert_eq!(player.spawn_blink_ms, 62.5);
        assert!(player.flashing);
        assert_eq!(player.armor_hits, 2);
        assert!(!player.dead);
        assert_eq!(snapshot.tanks[1].side, "enemy");
        assert_eq!(snapshot.tanks[1].kind, "armor");
        assert!(snapshot.tanks[1].dead);

        assert_eq!(
            snapshot.bullets[0].rect,
            SnapshotRect::from(state.bullets[0].rect)
        );
        assert_eq!(snapshot.bullets[0].dir, 1);
        assert_eq!(snapshot.powerups[0].kind, "tank");
        assert_eq!(
            snapshot.powerups[0].rect,
            SnapshotRect::from(state.powerups[0].rect)
        );
        assert_eq!(snapshot.effects[0].kind, "score");
        assert_eq!(snapshot.effects[0].value, 500);
        assert_eq!(snapshot.effects[0].x, 7.0);
        assert_eq!(snapshot.effects[0].y, 8.0);
        assert_eq!(snapshot.effects[0].ms_left, 9.0);
        assert_eq!(snapshot.sounds, ["shoot", "hit-steel"]);
    }
}

#[cfg(test)]
mod net_tests {
    use super::*;
    use crate::proto::messages::encode_server;
    use crate::proto::snapshot::{quantize_pos, Dynamic, SnapBullet, SnapPowerup, SnapTank};

    fn convert(msg: ServerMessage) -> JsServerMessage {
        JsServerMessage::from(decode_server(&encode_server(&msg)).expect("dekoder"))
    }

    #[test]
    fn bonus_i_efekty_wracaja_w_pikselach() {
        let converted = convert(ServerMessage::Powerup {
            spawned: true,
            kind: 5,
            x: quantize_pos(64.0),
            y: quantize_pos(80.0),
        });
        assert_eq!(
            converted,
            JsServerMessage::Powerup {
                spawned: true,
                kind: 5,
                x: 64.0,
                y: 80.0,
            }
        );

        let converted = convert(ServerMessage::Fx {
            effects: vec![(2, 500, quantize_pos(100.0), quantize_pos(200.0))],
            sounds: vec![1, 4],
        });
        assert_eq!(
            converted,
            JsServerMessage::Fx {
                effects: vec![JsFxEffect {
                    kind: "score",
                    value: 500,
                    x: 100.0,
                    y: 200.0,
                }],
                sounds: vec!["shoot", "explode-enemy"],
            }
        );
    }

    #[test]
    fn nazwy_efektow_ida_po_kolejnosci_wariantow_rdzenia() {
        for (kind, name) in [
            (EffectKind::Boom, "boom"),
            (EffectKind::BigBoom, "bigboom"),
            (EffectKind::Score, "score"),
        ] {
            assert_eq!(effect_kind_name_by_id(kind as u8), name);
            assert_eq!(effect_kind_name(kind), name);
        }
    }

    #[test]
    fn statystyki_niosa_czolg_slotu_i_ujemne_zycia() {
        let converted = convert(ServerMessage::Stats(vec![
            PlayerStats {
                slot: 0,
                tank_id: 3,
                score: 1200,
                lives: 2,
                tier: 1,
                connected: true,
            },
            PlayerStats {
                slot: 1,
                tank_id: 0,
                score: 0,
                lives: -1,
                tier: 0,
                connected: false,
            },
        ]));
        let JsServerMessage::Stats { stats } = converted else {
            panic!("oczekiwano stats");
        };
        assert_eq!(stats[0].tank_id, 3);
        assert_eq!(stats[1].lives, -1);
        assert!(!stats[1].connected);
    }

    #[test]
    fn kazde_zdarzenie_gracza_ma_nazwe() {
        for (event, name) in [
            (PeerEvent::Joined, "joined"),
            (PeerEvent::Left, "left"),
            (PeerEvent::Disconnected, "disconnected"),
            (PeerEvent::Reconnected, "reconnected"),
            (PeerEvent::Gone, "gone"),
        ] {
            assert_eq!(
                convert(ServerMessage::Peer { slot: 1, event }),
                JsServerMessage::Peer {
                    slot: 1,
                    event: name
                }
            );
        }
    }

    #[test]
    fn pelny_stan_niesie_wszystkie_pola() {
        let full = FullState {
            tick: 9001,
            stage_index: 12,
            cells: (0..676).map(|i| (i % 7) as u8).collect(),
            eagle_alive: true,
            freeze_ms: 5000,
            shovel_ms: 250,
            pending_powerup: true,
            spawned_count: 9,
            remaining_kinds: vec![1, 1, 2, 4, 3],
            stats: vec![PlayerStats {
                slot: 0,
                tank_id: 1,
                score: 500,
                lives: 3,
                tier: 1,
                connected: true,
            }],
            dynamic: Dynamic {
                tanks: vec![SnapTank {
                    id: 1,
                    x: 64.0,
                    y: 192.0,
                    kind: 0,
                    dir: 0,
                    moving: false,
                    tier: 1,
                    armor_hits: 2,
                    shielded: true,
                    frozen: false,
                    blinking: false,
                    flashing: false,
                }],
                bullets: vec![SnapBullet {
                    x: 70.0,
                    y: 180.0,
                    dir: 0,
                    power: 1,
                    enemy: false,
                    owner_id: 1,
                }],
                powerups: vec![SnapPowerup {
                    x: 32.0,
                    y: 32.0,
                    kind: 3,
                }],
            },
        };
        let JsServerMessage::Full { state } = convert(ServerMessage::Full(full)) else {
            panic!("oczekiwano full");
        };
        assert_eq!(state.tick, 9001);
        assert_eq!(state.stage_index, 12);
        assert_eq!(state.cells.len(), 676);
        assert!(state.eagle_alive);
        assert_eq!((state.freeze_ms, state.shovel_ms), (5000, 250));
        assert!(state.pending_powerup);
        assert_eq!(state.spawned_count, 9);
        assert_eq!(state.remaining_kinds, vec![1, 1, 2, 4, 3]);
        assert_eq!(state.stats[0].tank_id, 1);
        assert_eq!(state.dynamic.tanks[0].armor_hits, 2);
        assert_eq!(state.dynamic.bullets[0].owner_id, 1);
        assert_eq!(state.dynamic.powerups[0].kind, 3);
    }

    #[test]
    fn kod_pokoju_wraca_jako_tekst() {
        assert_eq!(
            convert(ServerMessage::Room {
                code: *b"K7XM",
                stage_index: 5,
                slot: 0,
                peers: 2,
            }),
            JsServerMessage::Room {
                code: "K7XM".to_string(),
                stage_index: 5,
                slot: 0,
                peers: 2,
            }
        );
    }

    #[test]
    fn migawka_zachowuje_pancerz_wlasciciela_i_licznik_wrogow() {
        let snapshot = proto_snapshot::Snapshot {
            tick: 4242,
            remaining_enemies: 13,
            dynamic: Dynamic {
                tanks: vec![SnapTank {
                    id: 7,
                    x: 96.5,
                    y: 8.25,
                    kind: 4,
                    dir: 2,
                    moving: true,
                    tier: 0,
                    armor_hits: 3,
                    shielded: false,
                    frozen: true,
                    blinking: true,
                    flashing: true,
                }],
                bullets: vec![SnapBullet {
                    x: 70.0,
                    y: 180.0,
                    dir: 0,
                    power: 1,
                    enemy: false,
                    owner_id: 7,
                }],
                powerups: vec![SnapPowerup {
                    x: 32.0,
                    y: 32.0,
                    kind: 3,
                }],
            },
        };
        let bytes = proto_snapshot::encode_snapshot(&snapshot);
        let js = JsSnapshot::from(proto_snapshot::decode_snapshot(&bytes).expect("dekoder"));
        assert_eq!(js.tick, 4242);
        assert_eq!(js.remaining_enemies, 13);
        assert_eq!(js.dynamic.tanks[0].armor_hits, 3);
        assert_eq!((js.dynamic.tanks[0].x, js.dynamic.tanks[0].y), (96.5, 8.25));
        assert_eq!(js.dynamic.bullets[0].owner_id, 7);
        assert_eq!(js.dynamic.powerups[0].kind, 3);
    }

    #[test]
    fn wiadomosci_bez_pol_maja_sam_discriminant() {
        assert_eq!(convert(ServerMessage::Eagle), JsServerMessage::Eagle);
        assert_eq!(convert(ServerMessage::GameOver), JsServerMessage::GameOver);
    }

    #[test]
    fn blad_protokolu_niesie_komunikat_rdzenia() {
        let error = proto_snapshot::decode_snapshot(&[0x02]).expect_err("urwana migawka");
        assert_eq!(error.to_string(), "ramka urwana");
    }
}
