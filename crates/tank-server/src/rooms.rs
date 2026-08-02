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
        for slot in &mut out {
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
        self.slots.iter().filter(|slot| slot.taken).count()
    }

    fn free_slot(&self) -> Option<u8> {
        self.slots
            .iter()
            .position(|slot| !slot.taken)
            .map(|i| i as u8)
    }
}

pub struct Registry {
    rooms: HashMap<RoomCode, RoomMeta>,
    tokens: HashMap<SessionToken, (RoomCode, u8)>,
    rng: Mulberry32,
}

impl Registry {
    pub fn new(seed: u32) -> Self {
        Self {
            rooms: HashMap::new(),
            tokens: HashMap::new(),
            rng: Mulberry32::new(seed),
        }
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.rooms.len()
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

    pub fn reconnect(&mut self, token: SessionToken) -> Option<(RoomCode, u8)> {
        let (code, slot) = *self.tokens.get(&token)?;
        self.rooms.contains_key(&code).then_some((code, slot))
    }

    pub fn bind_token(&mut self, code: RoomCode, slot: u8, token: SessionToken) {
        if let Some(room) = self.rooms.get_mut(&code) {
            if let Some(previous_token) = room.slots[slot as usize].token.take() {
                self.tokens.remove(&previous_token);
            }
        } else {
            return;
        }

        if let Some((previous_code, previous_slot)) = self.tokens.remove(&token) {
            if let Some(room) = self.rooms.get_mut(&previous_code) {
                let previous = &mut room.slots[previous_slot as usize];
                if previous.token == Some(token) {
                    previous.token = None;
                }
            }
        }

        if let Some(room) = self.rooms.get_mut(&code) {
            room.slots[slot as usize].token = Some(token);
            self.tokens.insert(token, (code, slot));
        }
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
            .filter(|room| {
                let expired = !room.ever_full && now_ms.saturating_sub(room.created_at_ms) > ttl_ms;
                expired || room.occupied() == 0
            })
            .map(|room| room.code)
            .collect();
        for code in &dead {
            if let Some(room) = self.rooms.remove(code) {
                for slot in &room.slots {
                    if let Some(token) = slot.token {
                        self.tokens.remove(&token);
                    }
                }
            }
        }
        dead
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tank_core::proto::messages::SessionToken;
    use tank_core::rng::Mulberry32;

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
                assert!(
                    CODE_ALPHABET.contains(&b),
                    "znak {} spoza alfabetu",
                    b as char
                );
                assert!(!b"IO01".contains(&b), "mylący znak {} w kodzie", b as char);
            }
        }
    }

    #[test]
    fn parse_normalizuje_male_litery_i_odrzuca_smieci() {
        assert_eq!(
            RoomCode::parse(b"k7xm"),
            None,
            "cyfry nie należą do alfabetu"
        );
        assert_eq!(
            RoomCode::parse(b"kxym").map(|c| c.to_string()),
            Some("KXYM".to_string())
        );
        assert_eq!(RoomCode::parse(b"KXY"), None);
        assert_eq!(RoomCode::parse(b"KXYMM"), None);
        assert_eq!(
            RoomCode::parse(b"KXIM"),
            None,
            "I jest wykluczone jako mylące"
        );
    }

    #[test]
    fn zalozenie_i_dolaczenie_daje_dwa_sloty() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        assert_eq!(reg.join(code, 10), JoinOutcome::Joined { code, slot: 1 });
        assert_eq!(reg.get_mut(code).unwrap().occupied(), 2);
    }

    #[test]
    fn trzeci_gracz_dostaje_room_full() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.join(code, 1);
        assert_eq!(
            reg.join(code, 2),
            JoinOutcome::Rejected(ErrorCode::RoomFull)
        );
    }

    #[test]
    fn nieistniejacy_kod_daje_room_not_found() {
        let mut reg = Registry::new(1);
        let code = RoomCode::parse(b"ZZZZ").unwrap();
        assert_eq!(
            reg.join(code, 0),
            JoinOutcome::Rejected(ErrorCode::RoomNotFound)
        );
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
    fn ponowne_przypisanie_slotu_uniewaznia_stary_token() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.bind_token(code, 0, token(1));
        reg.bind_token(code, 0, token(2));

        assert_eq!(reg.reconnect(token(1)), None);
        assert_eq!(reg.reconnect(token(2)), Some((code, 0)));
        reg.leave(code, 0);
        assert_eq!(reg.reconnect(token(1)), None);
    }

    #[test]
    fn przeniesienie_tokenu_czysci_poprzedni_slot() {
        let mut reg = Registry::new(1);
        let code = reg.create(0, 0);
        reg.join(code, 1);
        reg.bind_token(code, 0, token(1));
        reg.bind_token(code, 1, token(1));

        assert_eq!(reg.get_mut(code).unwrap().slots[0].token, None);
        assert_eq!(reg.reconnect(token(1)), Some((code, 1)));
        reg.leave(code, 0);
        assert_eq!(reg.reconnect(token(1)), Some((code, 1)));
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
            assert!(
                seen.insert(reg.create(0, 0)),
                "rejestr wydał ten sam kod dwa razy"
            );
        }
    }
}
