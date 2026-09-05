//! Granica WASM dla ręcznie pakowanego protokołu multiplayer.

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use crate::geom::Dir;
use crate::proto::input::{encode_input, InputDatagram, InputFrame, REDUNDANCY};
use crate::proto::messages::{
    decode_server, encode_client, frame, ClientMessage, FrameReader, FullState, PeerEvent,
    PlayerStats, ServerMessage, TallyRow,
};
use crate::proto::snapshot::{
    decode_snapshot, dequantize_pos, Dynamic, SnapBullet, SnapPowerup, SnapTank, Snapshot,
};
use crate::proto::{ProtoError, PROTOCOL_VERSION};

const EFFECT_NAMES: [&str; 3] = ["boom", "bigboom", "score"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsSnapTank {
    pub id: u16,
    pub x: f64,
    pub y: f64,
    pub kind: u8,
    pub dir: u8,
    pub moving: bool,
    pub tier: u8,
    pub armor_hits: u8,
    pub slide_dir: u8,
    pub slide_ticks: u8,
    pub shielded: bool,
    pub frozen: bool,
    pub blinking: bool,
    pub flashing: bool,
}

impl From<SnapTank> for JsSnapTank {
    fn from(tank: SnapTank) -> Self {
        Self {
            id: tank.id,
            x: tank.x,
            y: tank.y,
            kind: tank.kind,
            dir: tank.dir,
            moving: tank.moving,
            tier: tank.tier,
            armor_hits: tank.armor_hits,
            slide_dir: tank.slide_dir,
            slide_ticks: tank.slide_ticks,
            shielded: tank.shielded,
            frozen: tank.frozen,
            blinking: tank.blinking,
            flashing: tank.flashing,
        }
    }
}

impl From<JsSnapTank> for SnapTank {
    fn from(tank: JsSnapTank) -> Self {
        Self {
            id: tank.id,
            x: tank.x,
            y: tank.y,
            kind: tank.kind,
            dir: tank.dir,
            moving: tank.moving,
            tier: tank.tier,
            armor_hits: tank.armor_hits,
            slide_dir: tank.slide_dir,
            slide_ticks: tank.slide_ticks,
            shielded: tank.shielded,
            frozen: tank.frozen,
            blinking: tank.blinking,
            flashing: tank.flashing,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JsSnapBullet {
    x: f64,
    y: f64,
    dir: u8,
    power: u8,
    enemy: bool,
    owner_id: u16,
}

impl From<SnapBullet> for JsSnapBullet {
    fn from(bullet: SnapBullet) -> Self {
        Self {
            x: bullet.x,
            y: bullet.y,
            dir: bullet.dir,
            power: bullet.power,
            enemy: bullet.enemy,
            owner_id: bullet.owner_id,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JsSnapPowerup {
    x: f64,
    y: f64,
    kind: u8,
}

impl From<SnapPowerup> for JsSnapPowerup {
    fn from(powerup: SnapPowerup) -> Self {
        Self {
            x: powerup.x,
            y: powerup.y,
            kind: powerup.kind,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JsDynamic {
    tanks: Vec<JsSnapTank>,
    bullets: Vec<JsSnapBullet>,
    powerups: Vec<JsSnapPowerup>,
}

impl From<Dynamic> for JsDynamic {
    fn from(dynamic: Dynamic) -> Self {
        Self {
            tanks: dynamic.tanks.into_iter().map(Into::into).collect(),
            bullets: dynamic.bullets.into_iter().map(Into::into).collect(),
            powerups: dynamic.powerups.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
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
    fn from(stats: PlayerStats) -> Self {
        Self {
            slot: stats.slot,
            tank_id: stats.tank_id,
            score: stats.score,
            lives: stats.lives,
            tier: stats.tier,
            connected: stats.connected,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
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
    fn from(state: FullState) -> Self {
        Self {
            tick: state.tick,
            stage_index: state.stage_index,
            cells: state.cells,
            eagle_alive: state.eagle_alive,
            freeze_ms: state.freeze_ms,
            shovel_ms: state.shovel_ms,
            pending_powerup: state.pending_powerup,
            spawned_count: state.spawned_count,
            remaining_kinds: state.remaining_kinds,
            stats: state.stats.into_iter().map(Into::into).collect(),
            dynamic: state.dynamic.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsTerrainChange {
    index: u16,
    tile: u8,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsEffect {
    kind: &'static str,
    value: u32,
    x: f64,
    y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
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

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsStageRow {
    slot: u8,
    tally: Vec<JsTallyRow>,
    total: u32,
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
        tick: u32,
        shooter_ids: Vec<u16>,
        effects: Vec<JsEffect>,
        sounds: Vec<&'static str>,
    },
    Eagle,
    Stats {
        stats: Vec<JsPlayerStats>,
    },
    StageCleared {
        stage_index: u8,
        rows: Vec<JsStageRow>,
    },
    GameOver,
    Pause {
        paused: bool,
        by_slot: u8,
    },
    Error {
        code: u8,
    },
    Pong {
        nonce: u32,
    },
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

fn effect_name(kind: u8) -> &'static str {
    EFFECT_NAMES
        .get(kind as usize)
        .copied()
        .unwrap_or("unknown")
}

fn sound_name(id: u8) -> &'static str {
    crate::proto::sound_name(id).unwrap_or("unknown")
}

impl From<ServerMessage> for JsServerMessage {
    fn from(message: ServerMessage) -> Self {
        match message {
            ServerMessage::Welcome {
                version,
                token,
                slot,
            } => Self::Welcome {
                version,
                token: token.to_vec(),
                slot,
            },
            ServerMessage::Room {
                code,
                stage_index,
                slot,
                peers,
            } => Self::Room {
                code: String::from_utf8_lossy(&code).into_owned(),
                stage_index,
                slot,
                peers,
            },
            ServerMessage::Peer { slot, event } => Self::Peer {
                slot,
                event: peer_event_name(event),
            },
            ServerMessage::StageStart { stage_index, tick } => {
                Self::StageStart { stage_index, tick }
            }
            ServerMessage::Full(state) => {
                let state = JsFullState::from(state);
                Self::Full {
                    tick: state.tick,
                    stage_index: state.stage_index,
                    cells: state.cells,
                    eagle_alive: state.eagle_alive,
                    freeze_ms: state.freeze_ms,
                    shovel_ms: state.shovel_ms,
                    pending_powerup: state.pending_powerup,
                    spawned_count: state.spawned_count,
                    remaining_kinds: state.remaining_kinds,
                    stats: state.stats,
                    dynamic: state.dynamic,
                }
            }
            ServerMessage::Terrain { changes } => Self::Terrain {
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
            } => Self::Powerup {
                spawned,
                kind,
                x: dequantize_pos(x),
                y: dequantize_pos(y),
            },
            ServerMessage::Fx {
                tick,
                shooter_ids,
                effects,
                sounds,
            } => Self::Fx {
                tick,
                shooter_ids,
                effects: effects
                    .into_iter()
                    .map(|(kind, value, x, y)| JsEffect {
                        kind: effect_name(kind),
                        value,
                        x: dequantize_pos(x),
                        y: dequantize_pos(y),
                    })
                    .collect(),
                sounds: sounds.into_iter().map(sound_name).collect(),
            },
            ServerMessage::Eagle => Self::Eagle,
            ServerMessage::Stats(stats) => Self::Stats {
                stats: stats.into_iter().map(Into::into).collect(),
            },
            ServerMessage::StageCleared { stage_index, rows } => Self::StageCleared {
                stage_index,
                rows: rows
                    .into_iter()
                    .map(|(slot, tally, total)| JsStageRow {
                        slot,
                        tally: tally.into_iter().map(Into::into).collect(),
                        total,
                    })
                    .collect(),
            },
            ServerMessage::GameOver => Self::GameOver,
            ServerMessage::Pause { paused, by_slot } => Self::Pause { paused, by_slot },
            ServerMessage::Error { code } => Self::Error { code },
            ServerMessage::Pong { nonce } => Self::Pong { nonce },
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct JsSnapshot {
    tick: u32,
    remaining_enemies: u8,
    dynamic: JsDynamic,
}

impl From<Snapshot> for JsSnapshot {
    fn from(snapshot: Snapshot) -> Self {
        Self {
            tick: snapshot.tick,
            remaining_enemies: snapshot.remaining_enemies,
            dynamic: snapshot.dynamic.into(),
        }
    }
}

fn proto_js_error(error: ProtoError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[wasm_bindgen]
pub struct NetCodec {
    reader: FrameReader,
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
            Some(value) => Some(
                value
                    .try_into()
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
            .map_err(|_| JsValue::from_str("kod pokoju ma mieć 4 znaki ASCII"))?;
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

    pub fn ping(&self, nonce: u32) -> Vec<u8> {
        frame(&encode_client(&ClientMessage::Ping { nonce }))
    }

    pub fn input(&self, tick: u32, dirs: Vec<i8>, shoots: Vec<u8>) -> Result<Vec<u8>, JsValue> {
        if dirs.len() != REDUNDANCY || shoots.len() != REDUNDANCY {
            return Err(JsValue::from_str("wejście wymaga trzech ramek"));
        }
        let mut frames = [InputFrame::default(); REDUNDANCY];
        for index in 0..REDUNDANCY {
            frames[index] = InputFrame {
                dir: if dirs[index] < 0 {
                    None
                } else {
                    Dir::from_u8(dirs[index] as u8)
                },
                shoot: shoots[index] != 0,
            };
        }
        Ok(encode_input(&InputDatagram { tick, frames }))
    }

    #[wasm_bindgen(js_name = pushReliable)]
    pub fn push_reliable(&mut self, chunk: &[u8]) -> Result<JsValue, JsValue> {
        self.reader.push(chunk).map_err(proto_js_error)?;
        let mut messages = Vec::new();
        while let Some(payload) = self.reader.next() {
            messages.push(JsServerMessage::from(
                decode_server(&payload).map_err(proto_js_error)?,
            ));
        }
        serde_wasm_bindgen::to_value(&messages)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = decodeSnapshot)]
    pub fn decode_snapshot_js(&self, bytes: &[u8]) -> Result<JsValue, JsValue> {
        let snapshot = JsSnapshot::from(decode_snapshot(bytes).map_err(proto_js_error)?);
        serde_wasm_bindgen::to_value(&snapshot)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }
}

impl Default for NetCodec {
    fn default() -> Self {
        Self::new()
    }
}
