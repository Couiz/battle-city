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
    pub tank_id: u16,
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
    Hello {
        version: u8,
        token: Option<SessionToken>,
    },
    CreateRoom {
        stage_index: u8,
    },
    JoinRoom {
        code: RoomCodeBytes,
    },
    SetStage {
        stage_index: u8,
    },
    Start,
    TogglePause,
    ContinueSolo,
    Leave,
    Ping {
        nonce: u32,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum ServerMessage {
    Welcome {
        version: u8,
        token: SessionToken,
        slot: u8,
    },
    Room {
        code: RoomCodeBytes,
        stage_index: u8,
        slot: u8,
        peers: u8,
    },
    Peer {
        slot: u8,
        event: PeerEvent,
    },
    StageStart {
        stage_index: u8,
        tick: u32,
    },
    Full(FullState),
    Terrain {
        changes: Vec<(u16, u8)>,
    },
    Powerup {
        spawned: bool,
        kind: u8,
        x: u16,
        y: u16,
    },
    Fx {
        tick: u32,
        shooter_ids: Vec<u16>,
        effects: Vec<(u8, u32, u16, u16)>,
        sounds: Vec<u8>,
    },
    Eagle,
    Stats(Vec<PlayerStats>),
    StageCleared {
        stage_index: u8,
        rows: Vec<(u8, Vec<TallyRow>, u32)>,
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

pub fn frame(payload: &[u8]) -> Vec<u8> {
    assert!(
        payload.len() <= MAX_FRAME_BYTES,
        "ładunek ramki przekracza limit {MAX_FRAME_BYTES} bajtów"
    );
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
        let mut offset = 0;
        while self.buf.len() >= offset + 2 {
            let len = u16::from_be_bytes([self.buf[offset], self.buf[offset + 1]]) as usize;
            if len > MAX_FRAME_BYTES {
                return Err(ProtoError::BadValue("długość ramki"));
            }
            let frame_end = offset + 2 + len;
            if self.buf.len() < frame_end {
                break;
            }
            offset = frame_end;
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

    pub fn has_pending(&self) -> bool {
        !self.buf.is_empty()
    }
}

impl Default for FrameReader {
    fn default() -> Self {
        Self::new()
    }
}

fn write_stats(w: &mut BitWriter, stats: &[PlayerStats]) {
    w.write(stats.len() as u32, 4);
    for s in stats {
        w.write(u32::from(s.slot), 4);
        w.write(u32::from(s.tank_id), 16);
        w.write(s.score, 32);
        // `i8` przesyłamy w ośmiobitowym uzupełnieniu do dwóch.
        w.write((s.lives as i32 as u32) & 0xFF, 8);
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
            tank_id: r.read(16)? as u16,
            score: r.read(32)?,
            lives: r.read(8)? as u8 as i8,
            tier: r.read(2)? as u8,
            connected: r.read_bool()?,
        });
    }
    Ok(out)
}

pub fn encode_client(msg: &ClientMessage) -> Vec<u8> {
    let mut w = BitWriter::new();
    match msg {
        ClientMessage::Hello { version, token } => {
            w.write(u32::from(C_HELLO), 8);
            w.write(u32::from(*version), 8);
            match token {
                Some(t) => {
                    w.write(1, 8);
                    w.write_bytes(t);
                }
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
        ClientMessage::Ping { nonce } => {
            w.write(u32::from(C_PING), 8);
            w.write(*nonce, 32);
        }
    }
    w.finish()
}

pub fn decode_client(bytes: &[u8]) -> Result<ClientMessage, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    let message = match tag {
        C_HELLO => {
            let version = r.read(8)? as u8;
            let has = r.read(8)? as u8;
            let token = match has {
                0 => None,
                1 => {
                    let mut token = [0u8; 16];
                    r.read_bytes(&mut token)?;
                    Some(token)
                }
                _ => return Err(ProtoError::BadValue("obecność tokenu")),
            };
            ClientMessage::Hello { version, token }
        }
        C_CREATE_ROOM => ClientMessage::CreateRoom {
            stage_index: r.read(8)? as u8,
        },
        C_JOIN_ROOM => {
            let mut code = [0u8; 4];
            r.read_bytes(&mut code)?;
            ClientMessage::JoinRoom { code }
        }
        C_SET_STAGE => ClientMessage::SetStage {
            stage_index: r.read(8)? as u8,
        },
        C_START => ClientMessage::Start,
        C_TOGGLE_PAUSE => ClientMessage::TogglePause,
        C_CONTINUE_SOLO => ClientMessage::ContinueSolo,
        C_LEAVE => ClientMessage::Leave,
        C_PING => ClientMessage::Ping { nonce: r.read(32)? },
        other => return Err(ProtoError::BadTag(other)),
    };
    if r.remaining_bits() != 0 {
        return Err(ProtoError::BadValue("nadmiarowe dane wiadomości"));
    }
    Ok(message)
}

pub fn encode_server(msg: &ServerMessage) -> Vec<u8> {
    let mut w = BitWriter::new();
    match msg {
        ServerMessage::Welcome {
            version,
            token,
            slot,
        } => {
            w.write(u32::from(S_WELCOME), 8);
            w.write(u32::from(*version), 8);
            w.write_bytes(token);
            w.write(u32::from(*slot), 8);
        }
        ServerMessage::Room {
            code,
            stage_index,
            slot,
            peers,
        } => {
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
            assert!(
                f.cells.len() == CELL_COUNT,
                "pełny stan musi zawierać dokładnie {CELL_COUNT} komórek, otrzymano {}",
                f.cells.len()
            );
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
        ServerMessage::Powerup {
            spawned,
            kind,
            x,
            y,
        } => {
            w.write(u32::from(S_POWERUP), 8);
            w.write_bool(*spawned);
            w.write(u32::from(*kind), 3);
            w.write(u32::from(*x), 16);
            w.write(u32::from(*y), 16);
        }
        ServerMessage::Fx {
            tick,
            shooter_ids,
            effects,
            sounds,
        } => {
            w.write(u32::from(S_FX), 8);
            w.write(*tick, 32);
            w.write(shooter_ids.len() as u32, 8);
            for id in shooter_ids {
                w.write(u32::from(*id), 16);
            }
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
        ServerMessage::Pong { nonce } => {
            w.write(u32::from(S_PONG), 8);
            w.write(*nonce, 32);
        }
    }
    w.finish()
}

pub fn decode_server(bytes: &[u8]) -> Result<ServerMessage, ProtoError> {
    let mut r = BitReader::new(bytes);
    let tag = r.read(8)? as u8;
    let message = match tag {
        S_WELCOME => {
            let version = r.read(8)? as u8;
            let mut token = [0u8; 16];
            r.read_bytes(&mut token)?;
            ServerMessage::Welcome {
                version,
                token,
                slot: r.read(8)? as u8,
            }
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
                tick,
                stage_index,
                cells,
                eagle_alive,
                freeze_ms,
                shovel_ms,
                pending_powerup,
                spawned_count,
                remaining_kinds,
                stats,
                dynamic,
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
            let tick = r.read(32)?;
            let count = r.read(8)? as usize;
            let mut shooter_ids = Vec::with_capacity(count);
            for _ in 0..count {
                shooter_ids.push(r.read(16)? as u16);
            }
            let n = r.read(8)? as usize;
            let mut effects = Vec::with_capacity(n);
            for _ in 0..n {
                effects.push((
                    r.read(2)? as u8,
                    r.read(16)?,
                    r.read(16)? as u16,
                    r.read(16)? as u16,
                ));
            }
            let m = r.read(8)? as usize;
            let mut sounds = vec![0u8; m];
            r.read_bytes(&mut sounds)?;
            ServerMessage::Fx {
                tick,
                shooter_ids,
                effects,
                sounds,
            }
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
        S_PAUSE => ServerMessage::Pause {
            paused: r.read_bool()?,
            by_slot: r.read(7)? as u8,
        },
        S_ERROR => ServerMessage::Error {
            code: r.read(8)? as u8,
        },
        S_PONG => ServerMessage::Pong { nonce: r.read(32)? },
        other => return Err(ProtoError::BadTag(other)),
    };
    let remaining = r.remaining_bits();
    if remaining >= 8 || (remaining > 0 && r.read(remaining as u32)? != 0) {
        return Err(ProtoError::BadValue("nadmiarowe dane wiadomości"));
    }
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::snapshot::{Dynamic, SnapTank};

    fn token() -> SessionToken {
        let mut t = [0u8; 16];
        for (i, b) in t.iter_mut().enumerate() {
            *b = i as u8 * 7;
        }
        t
    }

    fn full_state_with_cell_count(cell_count: usize) -> ServerMessage {
        ServerMessage::Full(FullState {
            tick: 0,
            stage_index: 0,
            cells: vec![0; cell_count],
            eagle_alive: true,
            freeze_ms: 0,
            shovel_ms: 0,
            pending_powerup: false,
            spawned_count: 0,
            remaining_kinds: Vec::new(),
            stats: Vec::new(),
            dynamic: Dynamic {
                tanks: Vec::new(),
                bullets: Vec::new(),
                powerups: Vec::new(),
            },
        })
    }

    #[test]
    fn roundtrip_wszystkich_wiadomosci_klienta() {
        let msgs = vec![
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: None,
            },
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: Some(token()),
            },
            ClientMessage::CreateRoom { stage_index: 34 },
            ClientMessage::JoinRoom { code: *b"K7XM" },
            ClientMessage::SetStage { stage_index: 0 },
            ClientMessage::Start,
            ClientMessage::TogglePause,
            ClientMessage::ContinueSolo,
            ClientMessage::Leave,
            ClientMessage::Ping { nonce: 0xDEAD_BEEF },
        ];
        for m in msgs {
            assert_eq!(
                decode_client(&encode_client(&m)).unwrap(),
                m,
                "rozjazd dla {m:?}"
            );
        }
    }

    #[test]
    fn roundtrip_wszystkich_wiadomosci_serwera() {
        let stats = vec![
            PlayerStats {
                slot: 0,
                tank_id: 0x1234,
                score: 12_300,
                lives: 2,
                tier: 3,
                connected: true,
            },
            PlayerStats {
                slot: 1,
                tank_id: 0xBEEF,
                score: 0,
                lives: -1,
                tier: 0,
                connected: false,
            },
        ];
        let msgs = vec![
            ServerMessage::Welcome {
                version: PROTOCOL_VERSION,
                token: token(),
                slot: 1,
            },
            ServerMessage::Room {
                code: *b"K7XM",
                stage_index: 5,
                slot: 0,
                peers: 2,
            },
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Disconnected,
            },
            ServerMessage::StageStart {
                stage_index: 5,
                tick: 0,
            },
            ServerMessage::Terrain {
                changes: vec![(0, 0), (675, 2), (300, 1)],
            },
            ServerMessage::Powerup {
                spawned: true,
                kind: 4,
                x: 512,
                y: 640,
            },
            ServerMessage::Fx {
                tick: 0xffff_fffe,
                shooter_ids: vec![1, 0xbeef],
                effects: vec![(2, 500, 100, 200), (0, 0, 10, 20)],
                sounds: vec![2, 3],
            },
            ServerMessage::Eagle,
            ServerMessage::Stats(stats.clone()),
            ServerMessage::StageCleared {
                stage_index: 5,
                rows: vec![(
                    0,
                    vec![TallyRow {
                        kind: 1,
                        count: 7,
                        points: 700,
                    }],
                    700,
                )],
            },
            ServerMessage::GameOver,
            ServerMessage::Pause {
                paused: true,
                by_slot: 1,
            },
            ServerMessage::Error {
                code: ErrorCode::RoomFull.as_u8(),
            },
            ServerMessage::Pong { nonce: 0xDEAD_BEEF },
        ];
        for m in msgs {
            assert_eq!(
                decode_server(&encode_server(&m)).unwrap(),
                m,
                "rozjazd dla {m:?}"
            );
        }
    }

    #[test]
    fn fx_golden_niesie_tick_i_tozsamosci_strzalow() {
        let message = ServerMessage::Fx {
            tick: 0xffff_fffe,
            shooter_ids: vec![1, 0xbeef],
            effects: vec![],
            sounds: vec![3],
        };
        let bytes = [0x87, 0xff, 0xff, 0xff, 0xfe, 2, 0, 1, 0xbe, 0xef, 0, 1, 3];
        assert_eq!(encode_server(&message), bytes);
        assert_eq!(decode_server(&bytes).unwrap(), message);
        for end in 0..bytes.len() {
            assert!(
                decode_server(&bytes[..end]).is_err(),
                "zaakceptowano urwany Fx: {end}"
            );
        }
        let empty = ServerMessage::Fx {
            tick: 0,
            shooter_ids: vec![],
            effects: vec![],
            sounds: vec![],
        };
        assert_eq!(decode_server(&encode_server(&empty)).unwrap(), empty);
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
                    armor_hits: 1,
                    slide_dir: 0,
                    slide_ticks: 0,
                    shielded: true,
                    frozen: false,
                    blinking: false,
                    flashing: false,
                }],
                bullets: Vec::new(),
                powerups: Vec::new(),
            },
        };
        let msg = ServerMessage::Full(full.clone());
        let bytes = encode_server(&msg);
        assert!(
            bytes.len() < MAX_FRAME_BYTES,
            "pełny stan {} B",
            bytes.len()
        );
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
    #[should_panic(expected = "pełny stan musi zawierać dokładnie 676 komórek")]
    fn pelny_stan_z_675_komorkami_jest_odrzucany_przez_koder() {
        encode_server(&full_state_with_cell_count(CELL_COUNT - 1));
    }

    #[test]
    #[should_panic(expected = "pełny stan musi zawierać dokładnie 676 komórek")]
    fn pelny_stan_z_677_komorkami_jest_odrzucany_przez_koder() {
        encode_server(&full_state_with_cell_count(CELL_COUNT + 1));
    }

    #[test]
    fn nieznany_tag_jest_odrzucany() {
        assert_eq!(decode_client(&[0x99]), Err(ProtoError::BadTag(0x99)));
        assert_eq!(decode_server(&[0x00]), Err(ProtoError::BadTag(0x00)));
        assert_eq!(decode_client(&[]), Err(ProtoError::Truncated));
    }

    #[test]
    fn statystyki_najpierw_mapuja_slot_na_biezacy_czolg() {
        let msg = ServerMessage::Stats(vec![PlayerStats {
            slot: 1,
            tank_id: 0xBEEF,
            score: 1200,
            lives: 2,
            tier: 1,
            connected: true,
        }]);
        assert_eq!(decode_server(&encode_server(&msg)).unwrap(), msg);
    }

    #[test]
    fn ping_i_pong_zachowuja_nonce_i_stale_tagi() {
        let ping = ClientMessage::Ping { nonce: 0x1020_3040 };
        let pong = ServerMessage::Pong { nonce: 0xA0B0_C0D0 };

        let ping_bytes = encode_client(&ping);
        let pong_bytes = encode_server(&pong);

        assert_eq!(ping_bytes, [0x18, 0x10, 0x20, 0x30, 0x40]);
        assert_eq!(pong_bytes, [0x8E, 0xA0, 0xB0, 0xC0, 0xD0]);
        assert_eq!(decode_client(&ping_bytes).unwrap(), ping);
        assert_eq!(decode_server(&pong_bytes).unwrap(), pong);
    }

    #[test]
    fn kazda_wiadomosc_klienta_odrzuca_nadmiarowy_bajt() {
        let messages = [
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: None,
            },
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: Some(token()),
            },
            ClientMessage::CreateRoom { stage_index: 3 },
            ClientMessage::JoinRoom { code: *b"ABCD" },
            ClientMessage::SetStage { stage_index: 4 },
            ClientMessage::Start,
            ClientMessage::TogglePause,
            ClientMessage::ContinueSolo,
            ClientMessage::Leave,
            ClientMessage::Ping { nonce: 7 },
        ];
        for message in messages {
            let mut bytes = encode_client(&message);
            bytes.push(0);
            assert_eq!(
                decode_client(&bytes),
                Err(ProtoError::BadValue("nadmiarowe dane wiadomości")),
                "zaakceptowano nadmiar dla {message:?}"
            );
        }
    }

    #[test]
    fn hello_odrzuca_inny_dyskryminator_tokenu_niz_zero_lub_jeden() {
        assert_eq!(
            decode_client(&[C_HELLO, PROTOCOL_VERSION, 2]),
            Err(ProtoError::BadValue("obecność tokenu"))
        );
    }

    #[test]
    fn wiadomosci_serwera_odrzucaja_nadmiar_po_polach_i_po_dopelnieniu() {
        for message in [
            ServerMessage::Error { code: 4 },
            ServerMessage::Pause {
                paused: true,
                by_slot: 1,
            },
            ServerMessage::Terrain {
                changes: vec![(3, 2)],
            },
        ] {
            let mut bytes = encode_server(&message);
            bytes.push(0);
            assert_eq!(
                decode_server(&bytes),
                Err(ProtoError::BadValue("nadmiarowe dane wiadomości")),
                "zaakceptowano nadmiar dla {message:?}"
            );
        }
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
            while let Some(f) = fr.next() {
                got.push(f);
            }
        }
        assert_eq!(got.len(), 2);
        assert_eq!(decode_client(&got[0]).unwrap(), ClientMessage::Start);
        assert_eq!(
            decode_client(&got[1]).unwrap(),
            ClientMessage::JoinRoom { code: *b"AB2X" }
        );
    }

    #[test]
    fn ramka_ponad_limitem_jest_bledem() {
        let mut fr = FrameReader::new();
        let too_big = (MAX_FRAME_BYTES + 1) as u16;
        assert_eq!(
            fr.push(&too_big.to_be_bytes()),
            Err(ProtoError::BadValue("długość ramki"))
        );
    }

    #[test]
    fn druga_ramka_ponad_limitem_jest_bledem() {
        let mut chunk = frame(&encode_client(&ClientMessage::Start));
        let too_big = (MAX_FRAME_BYTES + 1) as u16;
        chunk.extend_from_slice(&too_big.to_be_bytes());

        let mut fr = FrameReader::new();
        assert_eq!(fr.push(&chunk), Err(ProtoError::BadValue("długość ramki")));
    }

    #[test]
    #[should_panic(expected = "ładunek ramki przekracza limit 2048 bajtów")]
    fn ramkowanie_2049_bajtow_jest_odrzucane() {
        frame(&vec![0; MAX_FRAME_BYTES + 1]);
    }

    #[test]
    #[should_panic(expected = "ładunek ramki przekracza limit 2048 bajtów")]
    fn ramkowanie_65536_bajtow_nie_zawija_prefiksu() {
        frame(&vec![0; usize::from(u16::MAX) + 1]);
    }
}
