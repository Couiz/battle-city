//! Binarny protokół co-opu. Czyste funkcje na bajtach — bez I/O, bez sieci,
//! żeby ten sam kod działał na serwerze natywnie i w kliencie po kompilacji
//! do WASM.

pub mod bits;
pub mod input;
pub mod messages;
pub mod snapshot;

/// Wersja 2: co-op zmienił format migawki niekompatybilnie wobec wersji 1
/// (pancerz czołgu, właściciel pocisku, licznik pozostałych wrogów). Klient i
/// serwer sprzed tej zmiany muszą dostać `VersionMismatch`, a nie grę bez
/// migawek — dlatego numer idzie w górę razem z formatem.
pub const PROTOCOL_VERSION: u8 = 2;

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
            ProtoError::BadVersion(v) => {
                write!(f, "wersja protokołu {v}, oczekiwano {PROTOCOL_VERSION}")
            }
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
    /// Pokój istnieje i ma wolne miejsce w rejestrze, ale wyszedł już z lobby.
    /// Odrębny od `RoomFull`, bo klient pokazuje inny komunikat.
    GameInProgress = 7,
}

impl ErrorCode {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn from_u8(v: u8) -> Option<ErrorCode> {
        match v {
            1 => Some(ErrorCode::RoomNotFound),
            2 => Some(ErrorCode::RoomFull),
            3 => Some(ErrorCode::VersionMismatch),
            4 => Some(ErrorCode::BadRequest),
            5 => Some(ErrorCode::NotHost),
            6 => Some(ErrorCode::RoomClosed),
            7 => Some(ErrorCode::GameInProgress),
            _ => None,
        }
    }
}

/// Tabela dźwięków — kolejność zamrożona, bo po sieci lecą numery, nie nazwy.
/// Zgodna z kluczami `SOUNDS` w `js/audio.js`.
pub const SOUND_NAMES: [&str; 12] = [
    "stage-start",
    "shoot",
    "hit-brick",
    "hit-steel",
    "explode-enemy",
    "explode-player",
    "powerup-appear",
    "powerup-take",
    "extra-life",
    "base-destroyed",
    "pause",
    "game-over",
];

pub fn sound_id(name: &str) -> Option<u8> {
    SOUND_NAMES.iter().position(|n| *n == name).map(|i| i as u8)
}

pub fn sound_name(id: u8) -> Option<&'static str> {
    SOUND_NAMES.get(id as usize).copied()
}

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
        for name in [
            "stage-start",
            "shoot",
            "hit-brick",
            "hit-steel",
            "explode-enemy",
            "explode-player",
            "powerup-appear",
            "powerup-take",
            "extra-life",
            "base-destroyed",
            "pause",
            "game-over",
        ] {
            assert!(sound_id(name).is_some(), "brak numeru dla dźwięku {name}");
        }
    }

    #[test]
    fn kody_bledow_sa_odwracalne() {
        for code in [
            ErrorCode::RoomNotFound,
            ErrorCode::RoomFull,
            ErrorCode::VersionMismatch,
            ErrorCode::BadRequest,
            ErrorCode::NotHost,
            ErrorCode::RoomClosed,
            ErrorCode::GameInProgress,
        ] {
            assert_eq!(ErrorCode::from_u8(code.as_u8()), Some(code));
        }
        assert_eq!(ErrorCode::from_u8(0), None);
    }

    /// Odmowa wejścia do trwającej rozgrywki ma własny kod. `RoomFull` kłamał:
    /// klient widział komplet graczy tam, gdzie po `Leave` bywa wolne miejsce.
    #[test]
    fn trwajaca_rozgrywka_ma_wlasny_kod_bledu() {
        assert_eq!(ErrorCode::from_u8(7), Some(ErrorCode::GameInProgress));
        assert_eq!(ErrorCode::GameInProgress.as_u8(), 7);
    }
}
