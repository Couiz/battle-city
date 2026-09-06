//! Pokój: autorytatywna pętla jednej rozgrywki. Synchroniczny i czysty —
//! dostaje wejścia i czas, oddaje pakiety. Sieci tu nie ma i być nie może,
//! bo cała logika co-opu testuje się przez `step`.

use crate::rooms::{RoomCode, MAX_SLOTS};
use tank_core::constants::{CLEARED_HOLD_MS, TICK_MS};
use tank_core::game::{self, GameState, Phase};
use tank_core::proto::input::{InputDatagram, InputFrame};
use tank_core::proto::messages::*;
use tank_core::proto::snapshot::{
    dynamic_from_state, encode_snapshot, powerup_id, quantize_pos, Snapshot, MAX_POWERUPS,
};
use tank_core::proto::ErrorCode;
use tank_core::tank::Kind;

pub const SNAPSHOT_EVERY: u32 = 2;
pub const INPUT_RING: usize = 64;
pub const INPUT_LEAD: u32 = 8;
pub const SILENCE_TIMEOUT_MS: u64 = 3000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Delivery {
    Datagram,
    Reliable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Slot(u8),
    All,
    Except(u8),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Outbound {
    pub target: Target,
    pub delivery: Delivery,
    pub bytes: Vec<u8>,
}

impl Outbound {
    fn reliable(target: Target, msg: &ServerMessage) -> Outbound {
        Outbound {
            target,
            delivery: Delivery::Reliable,
            bytes: encode_server(msg),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomPhase {
    Lobby,
    Playing,
    Paused,
    GameOver,
}

/// Bufor wejść jednego gracza. Pierścień po numerze ticku — datagram spóźniony
/// o więcej niż `INPUT_RING` ticków i tak byłby bezużyteczny.
#[derive(Clone, Copy)]
struct BufferedInput {
    tick: u32,
    rank: u8,
    frame: InputFrame,
}

struct InputBuffer {
    ring: [Option<BufferedInput>; INPUT_RING],
    last_applied: Option<u32>,
    last_frame: InputFrame,
}

impl InputBuffer {
    fn new() -> Self {
        Self {
            ring: [None; INPUT_RING],
            last_applied: None,
            last_frame: InputFrame::default(),
        }
    }

    fn accept(&mut self, dg: &InputDatagram, server_tick: u32) {
        for (i, frame) in dg.frames.iter().enumerate() {
            let tick = dg.tick.wrapping_sub(i as u32);
            // Numery ticków są numerami seryjnymi modulo 2^32. Rzutowanie
            // różnicy na i32 daje porządek w uzgodnionym półzakresie.
            let offset_from_server = tick.wrapping_sub(server_tick) as i32;
            let too_far_ahead = offset_from_server > INPUT_LEAD as i32;
            let too_old = offset_from_server <= -(INPUT_RING as i32);
            let already_applied = self
                .last_applied
                .is_some_and(|last| tick.wrapping_sub(last) as i32 <= 0);
            if too_far_ahead || too_old || already_applied {
                continue;
            }

            let candidate = BufferedInput {
                tick,
                rank: i as u8,
                frame: *frame,
            };
            let cell = &mut self.ring[(tick as usize) % INPUT_RING];
            let replace = match *cell {
                Some(current) if current.tick == tick => candidate.rank < current.rank,
                _ => true,
            };
            if replace {
                *cell = Some(candidate);
            }
        }
    }

    /// Ramka na dany tick. Gdy jej nie ma, kontynuujemy ostatni kierunek, ale
    /// bez strzału — `shoot` jest zdarzeniem wciśnięcia, nie stanem trzymania.
    fn take(&mut self, tick: u32) -> InputFrame {
        let cell = &mut self.ring[(tick as usize) % INPUT_RING];
        let frame = match *cell {
            Some(buffered) if buffered.tick == tick => {
                *cell = None;
                self.last_frame = buffered.frame;
                buffered.frame
            }
            _ => InputFrame {
                dir: self.last_frame.dir,
                shoot: false,
            },
        };
        self.last_applied = Some(tick);
        frame
    }
}

pub struct Room {
    pub code: RoomCode,
    pub stage_index: u8,
    seed: u32,
    phase: RoomPhase,
    tick: u32,
    state: Option<GameState>,
    attached: [bool; MAX_SLOTS],
    ever_attached: [bool; MAX_SLOTS],
    last_input_ms: [u64; MAX_SLOTS],
    disconnected_at: [Option<u64>; MAX_SLOTS],
    gone_sent: [bool; MAX_SLOTS],
    abandoned: [bool; MAX_SLOTS],
    grace_ms: u64,
    /// Kto wstrzymał grę — wracający w karencji musi zobaczyć autora pauzy,
    /// a nie siebie.
    pause_by: Option<u8>,
    /// Sloty, którym karencja właśnie wygasła. Pokój nie zna rejestru, więc
    /// zwolnienie miejsca w puli należy do huba.
    newly_gone: Vec<u8>,
    inputs: [InputBuffer; MAX_SLOTS],
    created_at_ms: u64,
    cleared_sent: bool,
    // Kopie z poprzedniego ticku — źródło zdarzeń przez różnicowanie.
    shadow_cells: Vec<u8>,
    shadow_eagle: bool,
    shadow_powerups: Vec<(u8, u16, u16)>,
    shadow_fx: Vec<FxKey>,
    sent_stats: [Option<PlayerStats>; MAX_SLOTS],
}

impl Room {
    pub fn new(code: RoomCode, stage_index: u8, seed: u32, now_ms: u64, grace_ms: u64) -> Room {
        Room {
            code,
            stage_index,
            seed,
            phase: RoomPhase::Lobby,
            tick: 0,
            state: None,
            attached: [false; MAX_SLOTS],
            ever_attached: [false; MAX_SLOTS],
            last_input_ms: [now_ms; MAX_SLOTS],
            disconnected_at: [None; MAX_SLOTS],
            gone_sent: [false; MAX_SLOTS],
            abandoned: [false; MAX_SLOTS],
            grace_ms,
            pause_by: None,
            newly_gone: Vec::new(),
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

    pub fn phase(&self) -> RoomPhase {
        self.phase
    }

    pub fn occupied(&self) -> usize {
        self.attached.iter().filter(|a| **a).count()
    }

    pub fn state(&self) -> Option<&GameState> {
        self.state.as_ref()
    }

    pub fn state_mut(&mut self) -> Option<&mut GameState> {
        self.state.as_mut()
    }

    pub fn created_at_ms(&self) -> u64 {
        self.created_at_ms
    }

    pub fn attach(&mut self, slot: u8, now_ms: u64) -> Vec<Outbound> {
        let index = usize::from(slot);
        self.attached[index] = true;
        self.ever_attached[index] = true;
        self.last_input_ms[index] = now_ms;
        self.disconnected_at[index] = None;
        self.gone_sent[index] = false;
        self.abandoned[index] = false;
        let mut out = self.room_updates();
        out.push(Outbound::reliable(
            Target::Except(slot),
            &ServerMessage::Peer {
                slot,
                event: PeerEvent::Joined,
            },
        ));
        if self.state.is_some() {
            out.push(Outbound {
                target: Target::Slot(slot),
                delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)),
            });
            if let Some(stats) = self.emit_stats_if_changed() {
                out.push(stats);
            }
        }
        out
    }

    pub fn detach(&mut self, slot: u8, _now_ms: u64) -> Vec<Outbound> {
        let index = usize::from(slot);
        self.attached[index] = false;
        self.disconnected_at[index] = None;
        self.gone_sent[index] = false;
        self.abandoned[index] = true;
        // Jawne wyjście jest nieodwracalne jak porzucenie: czołg zostawiony
        // w symulacji byłby duchem respawnującym się bez końca.
        self.remove_from_simulation(index);
        let mut out = vec![Outbound::reliable(
            Target::Except(slot),
            &ServerMessage::Peer {
                slot,
                event: PeerEvent::Left,
            },
        )];
        if self.phase == RoomPhase::Lobby {
            out.extend(self.room_updates());
        }
        if self.state.is_some() {
            if let Some(stats) = self.emit_stats_if_changed() {
                out.push(stats);
            }
        }
        out
    }

    pub fn on_client(&mut self, slot: u8, msg: ClientMessage, now_ms: u64) -> Vec<Outbound> {
        let error_reply = |code: ErrorCode| {
            vec![Outbound::reliable(
                Target::Slot(slot),
                &ServerMessage::Error { code: code.as_u8() },
            )]
        };
        match msg {
            ClientMessage::SetStage { stage_index } => {
                if slot != 0 {
                    return error_reply(ErrorCode::NotHost);
                }
                if self.phase != RoomPhase::Lobby {
                    return error_reply(ErrorCode::BadRequest);
                }
                if u32::from(stage_index) >= tank_core::constants::STAGE_COUNT {
                    return error_reply(ErrorCode::BadRequest);
                }
                self.stage_index = stage_index;
                self.room_updates()
            }
            ClientMessage::Start => {
                if slot != 0 {
                    return error_reply(ErrorCode::NotHost);
                }
                if self.phase != RoomPhase::Lobby || self.occupied() < MAX_SLOTS {
                    return error_reply(ErrorCode::BadRequest);
                }
                self.start_stage_fresh(now_ms)
            }
            ClientMessage::TogglePause
                if !self
                    .attached
                    .get(usize::from(slot))
                    .copied()
                    .unwrap_or(false) =>
            {
                error_reply(ErrorCode::BadRequest)
            }
            ClientMessage::TogglePause => match self.phase {
                RoomPhase::Playing => {
                    self.phase = RoomPhase::Paused;
                    self.pause_by = Some(slot);
                    vec![Outbound::reliable(
                        Target::All,
                        &ServerMessage::Pause {
                            paused: true,
                            by_slot: slot,
                        },
                    )]
                }
                RoomPhase::Paused => {
                    if self
                        .disconnected_at
                        .iter()
                        .enumerate()
                        .any(|(index, since)| since.is_some() && !self.abandoned[index])
                    {
                        return error_reply(ErrorCode::BadRequest);
                    }
                    self.phase = RoomPhase::Playing;
                    self.pause_by = None;
                    self.rearm_playing(now_ms);
                    vec![Outbound::reliable(
                        Target::All,
                        &ServerMessage::Pause {
                            paused: false,
                            by_slot: slot,
                        },
                    )]
                }
                _ => error_reply(ErrorCode::BadRequest),
            },
            // Hello, CreateRoom, JoinRoom, Leave i Ping obsługuje hub — do pokoju nie docierają.
            ClientMessage::Hello { .. }
            | ClientMessage::CreateRoom { .. }
            | ClientMessage::JoinRoom { .. }
            | ClientMessage::Leave
            | ClientMessage::Ping { .. } => error_reply(ErrorCode::BadRequest),
            ClientMessage::ContinueSolo => {
                if self.phase != RoomPhase::Paused
                    || self.state.is_none()
                    || !self
                        .attached
                        .get(usize::from(slot))
                        .copied()
                        .unwrap_or(false)
                {
                    return error_reply(ErrorCode::BadRequest);
                }
                let absent = (0..MAX_SLOTS as u8).find(|candidate| {
                    self.gone_sent[usize::from(*candidate)]
                        && !self.abandoned[usize::from(*candidate)]
                        && *candidate != slot
                });
                let Some(absent) = absent else {
                    return error_reply(ErrorCode::BadRequest);
                };
                let mut out = self.abandon(absent);
                if self.phase == RoomPhase::Paused {
                    self.phase = RoomPhase::Playing;
                    self.pause_by = None;
                    self.rearm_playing(now_ms);
                    out.push(Outbound::reliable(
                        Target::All,
                        &ServerMessage::Pause {
                            paused: false,
                            by_slot: slot,
                        },
                    ));
                }
                out
            }
        }
    }

    pub fn on_input(&mut self, slot: u8, dg: InputDatagram) {
        self.inputs[slot as usize].accept(&dg, self.tick);
    }

    pub fn mark_input(&mut self, slot: u8, now_ms: u64) {
        if let Some(last_input) = self.last_input_ms.get_mut(usize::from(slot)) {
            *last_input = now_ms;
        }
    }

    pub fn mark_disconnected(&mut self, slot: u8, now_ms: u64) -> Vec<Outbound> {
        let index = usize::from(slot);
        if index >= MAX_SLOTS
            || !self.ever_attached[index]
            || self.disconnected_at[index].is_some()
            || self.abandoned[index]
        {
            return Vec::new();
        }
        self.disconnected_at[index] = Some(now_ms);
        self.attached[index] = false;
        let mut out = vec![Outbound::reliable(
            Target::Except(slot),
            &ServerMessage::Peer {
                slot,
                event: PeerEvent::Disconnected,
            },
        )];
        if self.phase == RoomPhase::Lobby {
            out.extend(self.room_updates());
        }
        if self.phase == RoomPhase::Playing {
            self.phase = RoomPhase::Paused;
            self.pause_by = Some(slot);
            out.push(Outbound::reliable(
                Target::All,
                &ServerMessage::Pause {
                    paused: true,
                    by_slot: slot,
                },
            ));
        }
        if self.state.is_some() {
            if let Some(stats) = self.emit_stats_if_changed() {
                out.push(stats);
            }
        }
        out
    }

    pub fn can_reconnect(&self, slot: u8, now_ms: u64) -> bool {
        let index = usize::from(slot);
        index < MAX_SLOTS
            && !self.gone_sent[index]
            && !self.abandoned[index]
            && self.disconnected_at[index]
                .is_some_and(|since| now_ms.saturating_sub(since) < self.grace_ms)
    }

    pub fn mark_reconnected(&mut self, slot: u8, now_ms: u64) -> Vec<Outbound> {
        if !self.can_reconnect(slot, now_ms) {
            return Vec::new();
        }
        let index = usize::from(slot);
        self.disconnected_at[index] = None;
        self.gone_sent[index] = false;
        self.attached[index] = true;
        self.last_input_ms[index] = now_ms;
        self.inputs[index] = InputBuffer::new();
        let mut out = vec![Outbound::reliable(
            Target::All,
            &ServerMessage::Peer {
                slot,
                event: PeerEvent::Reconnected,
            },
        )];
        // Klient po reloadzie nie zna ani kodu pokoju, ani planszy, ani liczby
        // graczy, a w lobby nie ma pełnego stanu, który by mu to powiedział.
        // Wyłącznie tam: `Room` znaczy dla klienta „jesteś w lobby", a w
        // rozpoczętej grze te same dane niesie `Welcome` razem z `Full`.
        // Pozostający gracz też potrzebuje aktualnej liczby graczy, od której
        // klient uzależnia możliwość startu. Sam Peer::Reconnected jej nie niesie.
        if self.phase == RoomPhase::Lobby {
            out.extend(self.room_updates());
        }
        if self.state.is_some() {
            out.push(Outbound {
                target: Target::Slot(slot),
                delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)),
            });
            // `FullState` nie niesie fazy pokoju, a rozłączenie właśnie tego
            // gracza wstrzymało grę — bez tego wracający myśli, że gra trwa.
            if self.phase == RoomPhase::Paused {
                out.push(Outbound::reliable(
                    Target::Slot(slot),
                    &ServerMessage::Pause {
                        paused: true,
                        by_slot: self.pause_by.unwrap_or(slot),
                    },
                ));
            }
            // Fazy rdzenia też w nim nie ma. Bez podsumowania wracający przegapi
            // tally, a po przegranej utknąłby na zawsze — pokój już milczy.
            if self.in_cleared_hold() {
                out.push(Outbound::reliable(
                    Target::Slot(slot),
                    &self.stage_cleared_msg(),
                ));
            }
            if self.phase == RoomPhase::GameOver {
                out.push(Outbound::reliable(
                    Target::Slot(slot),
                    &ServerMessage::GameOver,
                ));
            }
            if let Some(stats) = self.emit_stats_if_changed() {
                out.push(stats);
            }
        }
        // Jednorazowy `Peer::Gone` mógł polecieć, gdy wracający sam był
        // offline — wtedy nie miał go kto odebrać. Bez powtórki wracający
        // utyka w trwałej pauzie: TogglePause odbija się o nieobecnego peera,
        // a ContinueSolo jest wg planu klienta osiągalne tylko z ekranu
        // peer-gone. Idzie na końcu, żeby klient miał już pełny stan.
        for absent in 0..MAX_SLOTS as u8 {
            let index = usize::from(absent);
            if absent != slot
                && self.gone_sent[index]
                && !self.abandoned[index]
                && self.gone_is_actionable(slot)
            {
                out.push(Outbound::reliable(
                    Target::Slot(slot),
                    &ServerMessage::Peer {
                        slot: absent,
                        event: PeerEvent::Gone,
                    },
                ));
            }
        }
        out
    }

    pub fn abandon(&mut self, slot: u8) -> Vec<Outbound> {
        let index = usize::from(slot);
        if index >= MAX_SLOTS || !self.gone_sent[index] || self.abandoned[index] {
            return Vec::new();
        }
        if self.state.is_none() {
            return Vec::new();
        }
        self.remove_from_simulation(index);
        self.attached[index] = false;
        self.abandoned[index] = true;
        let stats = self.stats_now();
        for (slot, stat) in stats.iter().copied().enumerate() {
            self.sent_stats[slot] = Some(stat);
        }
        vec![Outbound::reliable(
            Target::All,
            &ServerMessage::Stats(stats),
        )]
    }

    /// Wypisuje slot z trwającej rozgrywki: bez żyć i bez czołgu na planszy.
    fn remove_from_simulation(&mut self, index: usize) {
        let Some(state) = self.state.as_mut() else {
            return;
        };
        state.players[index].lives = 0;
        state.players[index].respawn_ms = 0.0;
        if let Some(tank_index) = game::player_tank_index(state, index) {
            state.tanks.remove(tank_index);
        }
    }

    /// Sloty, którym karencja wygasła od ostatniego wywołania. Każdy slot
    /// zgłaszany jest dokładnie raz.
    pub fn take_newly_gone(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.newly_gone)
    }

    /// Oddaje slot do puli — po wygaśnięciu karencji w lobby miejsce ma być
    /// znów wolne dla kogokolwiek, kto wpisze kod pokoju.
    ///
    /// Wyłącznie dla fazy [`RoomPhase::Lobby`]. Metoda nie rusza symulacji:
    /// zeruje `ever_attached`, więc poza Lobby slot z żywym czołgiem przestałby
    /// się liczyć w [`Room::everyone_gone`] i osierocony pokój zamknąłby się
    /// pod nogami grającego. Wypisanie z trwającej rozgrywki robi
    /// [`Room::abandon`].
    pub fn release_slot(&mut self, slot: u8) {
        // Twardy `assert!`, nie `debug_assert!`: zerowania poniżej są
        // destrukcyjne, a w profilu release złamany kontrakt przechodziłby
        // bez śladu — pokój traciłby grającego z `everyone_gone`.
        assert!(
            self.phase == RoomPhase::Lobby,
            "release_slot poza Lobby: faza {:?} wymaga abandon, nie zwolnienia slotu",
            self.phase
        );
        let index = usize::from(slot);
        if index >= MAX_SLOTS {
            return;
        }
        self.attached[index] = false;
        self.ever_attached[index] = false;
        self.disconnected_at[index] = None;
        self.gone_sent[index] = false;
        self.abandoned[index] = false;
        self.inputs[index] = InputBuffer::new();
    }

    pub fn everyone_gone(&self, now_ms: u64, grace_ms: u64) -> bool {
        (0..MAX_SLOTS).all(|slot| {
            !self.ever_attached[slot]
                || self.abandoned[slot]
                || self.disconnected_at[slot]
                    .is_some_and(|since| now_ms.saturating_sub(since) >= grace_ms)
        })
    }

    pub fn is_attached(&self, slot: u8) -> bool {
        self.attached
            .get(usize::from(slot))
            .copied()
            .unwrap_or(false)
    }

    /// Czy `Peer::Gone` niesie odbiorcy realną decyzję. Ekran peer-gone planu
    /// klienta prowadzi wyłącznie do ContinueSolo, a serwer przyjmuje je tylko
    /// w Paused z żywą symulacją — te same warunki co [`Room::gone_slot_for`].
    /// Poza nimi wiadomość zdejmowałaby gracza z właściwego ekranu (lobby,
    /// koniec gry) w zamian za przycisk zwracający BadRequest.
    fn gone_is_actionable(&self, recipient: u8) -> bool {
        self.phase == RoomPhase::Paused
            && self.state.is_some()
            && self
                .attached
                .get(usize::from(recipient))
                .copied()
                .unwrap_or(false)
    }

    pub fn gone_slot_for(&self, requester: u8) -> Option<u8> {
        if self.phase != RoomPhase::Paused
            || self.state.is_none()
            || !self
                .attached
                .get(usize::from(requester))
                .copied()
                .unwrap_or(false)
        {
            return None;
        }
        (0..MAX_SLOTS as u8).find(|slot| {
            *slot != requester
                && self.gone_sent[usize::from(*slot)]
                && !self.abandoned[usize::from(*slot)]
        })
    }

    /// Stan pokoju widziany oczami jednego slotu — każdy odbiorca musi poznać
    /// własny numer, więc wiadomości nie da się rozesłać jednym `Target::All`.
    fn room_update_for(&self, slot: u8) -> Outbound {
        Outbound::reliable(
            Target::Slot(slot),
            &ServerMessage::Room {
                code: self.code.as_bytes(),
                stage_index: self.stage_index,
                slot,
                peers: self.occupied() as u8,
            },
        )
    }

    pub fn room_updates(&self) -> Vec<Outbound> {
        self.attached
            .iter()
            .enumerate()
            .filter(|(_, attached)| **attached)
            .map(|(recipient, _)| self.room_update_for(recipient as u8))
            .collect()
    }

    /// Zrównuje kopie z poprzedniego ticku z bieżącym stanem. Po każdej wymianie
    /// planszy różnicowanie musi startować od zera — inaczej pierwszy
    /// `emit_diffs` zgłasza całą nową planszę jako zmianę terenu, choć zaraz
    /// potem i tak leci `Full` z pełną siatką.
    fn sync_shadows(&mut self) {
        let (cells, eagle, powerups, fx) = {
            let state = self.state.as_ref().expect("stan istnieje");
            (
                state.level.cells.clone(),
                state.eagle_alive,
                powerup_keys(state),
                fx_keys(state),
            )
        };
        self.shadow_cells = cells;
        self.shadow_eagle = eagle;
        self.shadow_powerups = powerups;
        self.shadow_fx = fx;
    }

    fn rearm_playing(&mut self, now_ms: u64) {
        for slot in 0..MAX_SLOTS {
            if self.attached[slot] && self.disconnected_at[slot].is_none() {
                self.last_input_ms[slot] = now_ms;
                self.inputs[slot] = InputBuffer::new();
            }
        }
    }

    fn start_stage_fresh(&mut self, now_ms: u64) -> Vec<Outbound> {
        let mut state =
            game::create_coop_game_state(u32::from(self.stage_index), self.seed, MAX_SLOTS);
        self.sent_stats = [None; MAX_SLOTS];
        self.tick = 0;
        self.cleared_sent = false;
        self.phase = RoomPhase::Playing;
        self.rearm_playing(now_ms);
        state.sounds.clear();
        self.state = Some(state);
        self.sync_shadows();

        let mut out = vec![Outbound::reliable(
            Target::All,
            &ServerMessage::StageStart {
                stage_index: self.stage_index,
                tick: 0,
            },
        )];
        for slot in 0..MAX_SLOTS as u8 {
            out.push(Outbound {
                target: Target::Slot(slot),
                delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)),
            });
        }
        // Kolejne plansze dostają ten dźwięk z rdzenia przez różnicowanie
        // (`start_stage` wstawia go do `sounds`). Pierwsza plansza nie ma
        // poprzedniego stanu, więc Fx składamy tu ręcznie — inaczej ten sam
        // moment gry brzmiałby inaczej na planszy pierwszej niż na drugiej.
        // Idzie ZA pełnym stanem: klient buduje stan dopiero przy `Full`, a to
        // jest pierwszy `Full` w życiu pokoju.
        if let Some(sound) = tank_core::proto::sound_id("stage-start") {
            out.push(Outbound::reliable(
                Target::All,
                &ServerMessage::Fx {
                    // Żadne wejście nowej planszy nie zostało jeszcze skonsumowane.
                    tick: self.tick.wrapping_sub(1),
                    shooter_ids: Vec::new(),
                    effects: Vec::new(),
                    sounds: vec![sound],
                },
            ));
        }
        out
    }

    pub fn step(&mut self, now_ms: u64) -> Vec<Outbound> {
        let mut out = Vec::new();
        // W holdzie po zaliczeniu planszy klient nie ma czego wysyłać, a hold
        // trwa dokładnie tyle co granica ciszy — kontrola milczy do StageStart.
        if self.phase == RoomPhase::Playing && !self.in_cleared_hold() {
            for slot in 0..MAX_SLOTS as u8 {
                let index = usize::from(slot);
                if self.attached[index]
                    && self.disconnected_at[index].is_none()
                    && now_ms.saturating_sub(self.last_input_ms[index]) > SILENCE_TIMEOUT_MS
                {
                    out.extend(self.mark_disconnected(slot, now_ms));
                }
            }
        }
        for slot in 0..MAX_SLOTS as u8 {
            let index = usize::from(slot);
            if !self.gone_sent[index]
                && self.disconnected_at[index]
                    .is_some_and(|since| now_ms.saturating_sub(since) >= self.grace_ms)
            {
                // Księgowanie jest bezwarunkowe — hub czeka na `newly_gone`,
                // żeby zwolnić miejsce w rejestrze. Warunkowa jest wyłącznie
                // wiadomość do gracza.
                self.gone_sent[index] = true;
                self.newly_gone.push(slot);
                for recipient in 0..MAX_SLOTS as u8 {
                    if recipient != slot && self.gone_is_actionable(recipient) {
                        out.push(Outbound::reliable(
                            Target::Slot(recipient),
                            &ServerMessage::Peer {
                                slot,
                                event: PeerEvent::Gone,
                            },
                        ));
                    }
                }
            }
        }
        if self.phase != RoomPhase::Playing {
            return out;
        }
        if self.state.is_none() {
            return out;
        }

        // Plansza zaliczona — odczekaj CLEARED_HOLD_MS i startuj następną.
        if self.cleared_hold_reached() {
            out.extend(self.start_next_stage(now_ms));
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

        // Rdzeń przeliczy logikę tylko w fazie Playing — poza nią `game::tick`
        // wraca zaraz po naliczeniu `phase_ms`, nie ruszając efektów.
        let core_ticked = self.state.as_ref().expect("stan istnieje").phase == Phase::Playing;
        game::tick(self.state.as_mut().expect("stan istnieje"), TICK_MS);
        self.tick = self.tick.wrapping_add(1);

        out.extend(self.emit_diffs(core_ticked, tick));

        // `game::tick` mógł właśnie doprowadzić licznik fazy do granicy.
        // Przejście wykonujemy w tym samym kroku pokoju, bez dodatkowego ticku.
        if self.cleared_hold_reached() {
            out.extend(self.start_next_stage(now_ms));
            return out;
        }

        if self.tick % SNAPSHOT_EVERY == 0 {
            let state = self.state.as_ref().expect("stan istnieje");
            let snap = Snapshot {
                tick: self.tick,
                remaining_enemies: tank_core::enemy_ai::remaining_enemies(
                    &state.spawner,
                    &state.tanks,
                )
                .min(31) as u8,
                dynamic: dynamic_from_state(state),
            };
            out.push(Outbound {
                target: Target::All,
                delivery: Delivery::Datagram,
                bytes: encode_snapshot(&snap),
            });
        }
        out
    }

    fn in_cleared_hold(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|state| state.phase == Phase::Cleared)
    }

    fn cleared_hold_reached(&self) -> bool {
        let state = self.state.as_ref().expect("stan istnieje");
        if state.phase != Phase::Cleared {
            return false;
        }
        // `phase_ms` rośnie wyłącznie o TICK_MS. Porównanie liczby kroków
        // usuwa błąd akumulacji f64 na dokładnej granicy 3000 ms.
        let elapsed_ticks = (state.phase_ms / TICK_MS).round() as u64;
        let required_ticks = (CLEARED_HOLD_MS / TICK_MS).ceil() as u64;
        elapsed_ticks >= required_ticks
    }

    fn start_next_stage(&mut self, now_ms: u64) -> Vec<Outbound> {
        let next = (u32::from(self.stage_index) + 1) % tank_core::constants::STAGE_COUNT;
        self.stage_index = next as u8;
        game::start_stage(self.state.as_mut().expect("stan istnieje"), next);
        self.sync_shadows();
        let mut out = vec![Outbound::reliable(
            Target::All,
            &ServerMessage::StageStart {
                stage_index: self.stage_index,
                tick: self.tick,
            },
        )];
        self.cleared_sent = false;
        self.rearm_playing(now_ms);
        for slot in 0..MAX_SLOTS as u8 {
            out.push(Outbound {
                target: Target::Slot(slot),
                delivery: Delivery::Reliable,
                bytes: encode_server(&self.full_state_for(slot)),
            });
        }
        // StageStart resetuje także istniejącego klienta. Fx musi przyjść po Full.
        // Od sync_shadows nie było kroku rdzenia, więc nic się nie postarzało.
        out.extend(self.emit_diffs(false, self.tick.wrapping_sub(1)));
        out
    }

    /// Wszystko, co zmieniło się od poprzedniego ticku, w postaci wiadomości
    /// strumienia niezawodnego. Nic się nie zmieniło → pusta lista.
    ///
    /// `core_ticked` mówi, czy `game::tick` naprawdę przeliczył logikę fazy
    /// Playing. Poza nią rdzeń wraca przed dekrementem `ms_left`, więc efekty
    /// stoją w miejscu i cienia nie wolno postarzać.
    fn emit_diffs(&mut self, core_ticked: bool, input_tick: u32) -> Vec<Outbound> {
        let mut out = Vec::new();
        let state = self.state.as_ref().expect("stan istnieje");

        // Teren
        let mut changes = Vec::new();
        for (i, (cell, shadow)) in state
            .level
            .cells
            .iter()
            .zip(self.shadow_cells.iter())
            .enumerate()
        {
            if cell != shadow {
                changes.push((i as u16, *cell));
            }
        }
        if !changes.is_empty() {
            out.push(Outbound::reliable(
                Target::All,
                &ServerMessage::Terrain { changes },
            ));
            self.shadow_cells.copy_from_slice(&state.level.cells);
        }

        // Orzeł
        if self.shadow_eagle && !state.eagle_alive {
            self.shadow_eagle = false;
            out.push(Outbound::reliable(Target::All, &ServerMessage::Eagle));
        }

        // Bonusy: pojawienie się i zniknięcie
        let current = powerup_keys(state);
        for k in &current {
            if !self.shadow_powerups.contains(k) {
                out.push(Outbound::reliable(
                    Target::All,
                    &ServerMessage::Powerup {
                        spawned: true,
                        kind: k.0,
                        x: k.1,
                        y: k.2,
                    },
                ));
            }
        }
        for k in &self.shadow_powerups {
            if !current.contains(k) {
                out.push(Outbound::reliable(
                    Target::All,
                    &ServerMessage::Powerup {
                        spawned: false,
                        kind: k.0,
                        x: k.1,
                        y: k.2,
                    },
                ));
            }
        }
        self.shadow_powerups = current;

        // Efekty (różnica multizbiorów) i dźwięki (rdzeń czyści je co tick).
        // Sam rodzaj i pozycja nie wystarczą za tożsamość: ostrzał tego samego
        // muru zapala wybuch dokładnie tam, gdzie gaśnie poprzedni, i licznik
        // się nie zmienia. Rdzeń skraca każdy efekt o TICK_MS na krok, więc
        // stan sprzed ticku przeliczamy na ten tick i dopiero wtedy parujemy.
        let current_fx = fx_keys(state);
        let aging = if core_ticked { TICK_MS } else { 0.0 };
        let mut remaining: Vec<FxKey> = self
            .shadow_fx
            .iter()
            .map(|key| FxKey {
                ms_left: key.ms_left - aging,
                ..*key
            })
            .filter(|key| key.ms_left > 0.0)
            .collect();
        let mut added = Vec::new();
        for k in &current_fx {
            match remaining.iter().position(|p| p == k) {
                Some(i) => {
                    remaining.remove(i);
                }
                None => added.push(k.effect),
            }
        }
        self.shadow_fx = current_fx;
        let sounds: Vec<u8> = state
            .sounds
            .iter()
            .filter(|name| **name != "shoot")
            .filter_map(|name| tank_core::proto::sound_id(name))
            .collect();
        // Shoot ma osobną tożsamość; sounds rdzenia pozostaje bez zmian dla solo.
        let shooter_ids: Vec<u16> = state.accepted_shots.iter().map(|id| *id as u16).collect();
        if !added.is_empty() || !sounds.is_empty() || !shooter_ids.is_empty() {
            out.push(Outbound::reliable(
                Target::All,
                &ServerMessage::Fx {
                    tick: input_tick,
                    shooter_ids,
                    effects: added,
                    sounds,
                },
            ));
        }

        // Statystyki graczy
        if let Some(stats) = self.emit_stats_if_changed() {
            out.push(stats);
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
                tank_id: state.players[slot].tank_id as u16,
                score: state.players[slot].score,
                lives: state.players[slot].lives.clamp(-128, 127) as i8,
                tier: game::player_tank(state, slot).map_or(0, |t| t.tier.min(3)),
                connected: self.attached[slot],
            })
            .collect()
    }

    fn emit_stats_if_changed(&mut self) -> Option<Outbound> {
        let current = self.stats_now();
        let changed = current
            .iter()
            .enumerate()
            .any(|(i, stats)| self.sent_stats[i] != Some(*stats));
        if !changed {
            return None;
        }
        for (i, stats) in current.iter().enumerate() {
            self.sent_stats[i] = Some(*stats);
        }
        Some(Outbound::reliable(
            Target::All,
            &ServerMessage::Stats(current),
        ))
    }

    fn stage_cleared_msg(&self) -> ServerMessage {
        let state = self.state.as_ref().expect("stan istnieje");
        let tally_kind = |kind: Kind| match kind {
            Kind::Basic => 0,
            Kind::Fast => 1,
            Kind::Power => 2,
            Kind::Armor => 3,
            Kind::Player => unreachable!("gracz nie występuje w podsumowaniu przeciwników"),
        };
        let rows = (0..state.players.len())
            .map(|slot| {
                let tally = game::stage_tally(state, slot)
                    .iter()
                    .map(|(kind, count, points)| TallyRow {
                        kind: tally_kind(*kind),
                        count: *count as u16,
                        points: *points,
                    })
                    .collect();
                (slot as u8, tally, game::total_points(state, slot))
            })
            .collect();
        ServerMessage::StageCleared {
            stage_index: self.stage_index,
            rows,
        }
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
                    Kind::Player => 0,
                    Kind::Basic => 1,
                    Kind::Fast => 2,
                    Kind::Power => 3,
                    Kind::Armor => 4,
                })
                .collect(),
            stats: self.stats_now(),
            dynamic: dynamic_from_state(state),
        })
    }
}

/// Klucze bonusów tak, jak widzi je migawka — ten sam filtr i ten sam limit,
/// ale bez budowania całego `Dynamic` co tick.
fn powerup_keys(state: &GameState) -> Vec<(u8, u16, u16)> {
    state
        .powerups
        .iter()
        .filter(|powerup| !powerup.taken)
        .take(MAX_POWERUPS)
        .map(|powerup| {
            (
                powerup_id(powerup.kind),
                quantize_pos(powerup.rect.x),
                quantize_pos(powerup.rect.y),
            )
        })
        .collect()
}

/// Efekt widziany przez różnicowanie. `effect` jedzie na drut, `ms_left`
/// odróżnia dwie identycznie wyglądające instancje w tym samym miejscu.
#[derive(Clone, Copy, PartialEq)]
struct FxKey {
    effect: (u8, u32, u16, u16),
    ms_left: f64,
}

fn fx_keys(state: &GameState) -> Vec<FxKey> {
    state
        .effects
        .iter()
        .map(|e| FxKey {
            effect: (e.kind as u8, e.value, quantize_pos(e.x), quantize_pos(e.y)),
            ms_left: e.ms_left,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tank_core::geom::Dir;

    fn lobby_occupancy(out: &[Outbound]) -> Vec<(u8, u8)> {
        out.iter()
            .filter_map(|o| match decode_server(&o.bytes).unwrap() {
                ServerMessage::Room { slot, peers, .. } => {
                    assert_eq!(o.target, Target::Slot(slot));
                    assert_eq!(o.delivery, Delivery::Reliable);
                    Some((slot, peers))
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn disconnect_w_lobby_odswieza_obsadzenie_pozostajacemu_graczowi() {
        for departing in 0..2 {
            let mut r = Room::new(RoomCode::parse(b"ABCD").unwrap(), 0, 1, 0, 60_000);
            r.attach(0, 0);
            r.attach(1, 0);

            let out = r.mark_disconnected(departing, 10);

            assert_eq!(lobby_occupancy(&out), [(1 - departing, 1)]);
        }
    }

    #[test]
    fn wyjscie_z_lobby_odswieza_obsadzenie_pozostajacemu_graczowi() {
        for departing in 0..2 {
            let mut r = Room::new(RoomCode::parse(b"ABCD").unwrap(), 0, 1, 0, 60_000);
            r.attach(0, 0);
            r.attach(1, 0);

            let out = r.detach(departing, 10);

            assert_eq!(lobby_occupancy(&out), [(1 - departing, 1)]);
        }
    }

    #[test]
    fn reconnect_w_lobby_odswieza_obsadzenie_obu_graczom() {
        for returning in 0..2 {
            let mut r = Room::new(RoomCode::parse(b"ABCD").unwrap(), 0, 1, 0, 60_000);
            r.attach(0, 0);
            r.attach(1, 0);
            r.mark_disconnected(returning, 10);
            if returning == 1 {
                let changed = r.on_client(0, ClientMessage::SetStage { stage_index: 3 }, 20);
                assert_eq!(lobby_occupancy(&changed), [(0, 1)]);
            }

            let out = r.mark_reconnected(returning, 30);

            assert_eq!(lobby_occupancy(&out), [(0, 2), (1, 2)]);
            let started = r.on_client(0, ClientMessage::Start, 40);
            assert_eq!(r.phase(), RoomPhase::Playing);
            assert!(lobby_occupancy(&started).is_empty());
        }
    }

    fn room_in_play() -> Room {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 12345, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        r.on_client(0, ClientMessage::Start, 0);
        r
    }

    fn hex_fixture(value: &str) -> Vec<u8> {
        value
            .trim()
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let pair = std::str::from_utf8(pair).expect("fixture ASCII");
                u8::from_str_radix(pair, 16).expect("fixture szesnastkowy")
            })
            .collect()
    }

    #[test]
    fn stage_cleared_uzywa_indeksow_tally_zero_based_i_zgodnej_ramki() {
        let mut r = room_in_play();
        let state = r.state.as_mut().expect("rozgrywka rozpoczęta");
        state.players[0].kills = game::Kills {
            basic: 1,
            fast: 2,
            power: 3,
            armor: 4,
        };
        state.players[1].kills = game::Kills {
            basic: 5,
            fast: 6,
            power: 7,
            armor: 8,
        };
        let expected = ServerMessage::StageCleared {
            stage_index: 0,
            rows: vec![
                (
                    0,
                    vec![
                        TallyRow {
                            kind: 0,
                            count: 1,
                            points: 100,
                        },
                        TallyRow {
                            kind: 1,
                            count: 2,
                            points: 400,
                        },
                        TallyRow {
                            kind: 2,
                            count: 3,
                            points: 900,
                        },
                        TallyRow {
                            kind: 3,
                            count: 4,
                            points: 1_600,
                        },
                    ],
                    3_000,
                ),
                (
                    1,
                    vec![
                        TallyRow {
                            kind: 0,
                            count: 5,
                            points: 500,
                        },
                        TallyRow {
                            kind: 1,
                            count: 6,
                            points: 1_200,
                        },
                        TallyRow {
                            kind: 2,
                            count: 7,
                            points: 2_100,
                        },
                        TallyRow {
                            kind: 3,
                            count: 8,
                            points: 3_200,
                        },
                    ],
                    7_000,
                ),
            ],
        };

        let produced = r.stage_cleared_msg();
        assert_eq!(produced, expected, "producent pokoju ma kontrakt kind 0..3");

        let payload = encode_server(&produced);
        assert_eq!(
            decode_server(&payload).unwrap(),
            expected,
            "round-trip kodeka Rust"
        );
        assert_eq!(
            frame(&payload),
            hex_fixture(include_str!(
                "../../../tests/fixtures/net/stage-cleared-all-kinds.hex"
            )),
            "wspólna fixture pochodzi z rzeczywistego producenta pokoju",
        );
    }

    fn input(tick: u32, dir: Option<Dir>, shoot: bool) -> InputDatagram {
        InputDatagram {
            tick,
            frames: [
                InputFrame { dir, shoot },
                InputFrame::default(),
                InputFrame::default(),
            ],
        }
    }

    fn input_with_rank(tick: u32, rank: usize, frame: InputFrame) -> InputDatagram {
        let mut frames = [InputFrame::default(); tank_core::proto::input::REDUNDANCY];
        frames[rank] = frame;
        InputDatagram {
            tick: tick.wrapping_add(rank as u32),
            frames,
        }
    }

    fn connected_in_stats(out: &[Outbound], slot: u8) -> Option<bool> {
        out.iter().find_map(|outbound| {
            let ServerMessage::Stats(stats) = decode_server(&outbound.bytes).ok()? else {
                return None;
            };
            stats
                .iter()
                .find(|stats| stats.slot == slot)
                .map(|stats| stats.connected)
        })
    }

    #[test]
    fn statystyki_reaguja_na_zmiane_biezacego_czolgu_slotu() {
        let mut r = room_in_play();
        let old_id = r.stats_now()[0].tank_id;
        let new_id = u32::from(old_id) + 100;
        r.sent_stats[0] = Some(r.stats_now()[0]);
        r.state.as_mut().unwrap().players[0].tank_id = new_id;

        let outbound = r
            .emit_stats_if_changed()
            .expect("zmiana czołgu slotu nie wyprodukowała S_STATS");
        let ServerMessage::Stats(stats) = decode_server(&outbound.bytes).unwrap() else {
            panic!("wysłano inną wiadomość niż S_STATS");
        };
        assert_eq!(stats[0].tank_id, new_id as u16);
    }

    #[test]
    fn redundancja_mapuje_ticki_przez_zero() {
        let mut buffer = InputBuffer::new();
        let frames = [
            InputFrame {
                dir: Some(Dir::Right),
                shoot: true,
            },
            InputFrame {
                dir: Some(Dir::Down),
                shoot: false,
            },
            InputFrame {
                dir: Some(Dir::Left),
                shoot: false,
            },
        ];

        buffer.accept(&InputDatagram { tick: 0, frames }, u32::MAX - 1);

        assert_eq!(buffer.take(u32::MAX - 1), frames[2]);
        assert_eq!(buffer.take(u32::MAX), frames[1]);
        assert_eq!(buffer.take(0), frames[0]);
    }

    #[test]
    fn okno_wejsc_i_last_applied_dzialaja_przez_wrap() {
        let mut wrapped = InputBuffer::new();
        wrapped.take(u32::MAX);
        let after_max = InputFrame {
            dir: Some(Dir::Right),
            shoot: true,
        };
        wrapped.accept(&input_with_rank(0, 0, after_max), 0);
        assert_eq!(wrapped.take(0), after_max, "MAX zablokował tick 0");

        let server_tick = u32::MAX - 3;
        let mut too_old = InputBuffer::new();
        let old_tick = server_tick.wrapping_sub(INPUT_RING as u32);
        too_old.accept(
            &input_with_rank(
                old_tick,
                0,
                InputFrame {
                    dir: Some(Dir::Left),
                    shoot: true,
                },
            ),
            server_tick,
        );
        assert_eq!(too_old.take(old_tick), InputFrame::default());

        let mut too_far = InputBuffer::new();
        let future_tick = server_tick.wrapping_add(INPUT_LEAD + 1);
        too_far.accept(
            &input_with_rank(
                future_tick,
                0,
                InputFrame {
                    dir: Some(Dir::Down),
                    shoot: true,
                },
            ),
            server_tick,
        );
        assert_eq!(too_far.take(future_tick), InputFrame::default());
    }

    #[test]
    fn tick_pokoju_i_wejscie_przechodza_przez_u32_max() {
        let mut r = room_in_play();
        r.tick = u32::MAX;
        r.on_input(0, input(u32::MAX, Some(Dir::Right), false));
        r.step(0);
        assert_eq!(r.tick, 0);
        assert_eq!(r.state().unwrap().players[0].controls.dir, Some(Dir::Right));

        r.on_input(0, input(0, Some(Dir::Up), false));
        r.step(0);
        assert_eq!(r.tick, 1);
        assert_eq!(r.state().unwrap().players[0].controls.dir, Some(Dir::Up));
    }

    #[test]
    fn wyzsza_ranga_redundancji_wygrywa_niezaleznie_od_kolejnosci() {
        let rank_0 = InputFrame {
            dir: Some(Dir::Up),
            shoot: true,
        };
        let rank_1 = InputFrame {
            dir: Some(Dir::Right),
            shoot: false,
        };
        let rank_2 = InputFrame {
            dir: Some(Dir::Down),
            shoot: false,
        };

        for reversed in [false, true] {
            let mut buffer = InputBuffer::new();
            let mut packets = [
                input_with_rank(0, 2, rank_2),
                input_with_rank(0, 1, rank_1),
                input_with_rank(0, 0, rank_0),
            ];
            if reversed {
                packets.reverse();
            }
            for packet in &packets {
                buffer.accept(packet, 0);
            }
            assert_eq!(buffer.take(0), rank_0);
        }

        for reversed in [false, true] {
            let mut buffer = InputBuffer::new();
            let mut packets = [input_with_rank(0, 2, rank_2), input_with_rank(0, 1, rank_1)];
            if reversed {
                packets.reverse();
            }
            for packet in &packets {
                buffer.accept(packet, 0);
            }
            assert_eq!(buffer.take(0), rank_1);
        }
    }

    #[test]
    fn start_wymaga_dwoch_graczy_i_zalozyciela() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        let out = r.on_client(0, ClientMessage::Start, 0);
        assert!(
            matches!(r.phase(), RoomPhase::Lobby),
            "start bez drugiego gracza"
        );
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        r.attach(1, 0);
        let out = r.on_client(1, ClientMessage::Start, 0);
        assert!(
            matches!(r.phase(), RoomPhase::Lobby),
            "start zlecony nie przez założyciela"
        );
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        r.on_client(0, ClientMessage::Start, 0);
        assert!(matches!(r.phase(), RoomPhase::Playing));
    }

    #[test]
    fn start_wysyla_stage_start_i_pelny_stan_obu_graczom() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 4, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        let out = r.on_client(0, ClientMessage::Start, 0);
        let tags: Vec<u8> = out.iter().map(|o| o.bytes[0]).collect();
        assert!(tags.contains(&tank_core::proto::S_STAGE_START));
        assert_eq!(
            out.iter()
                .filter(|o| o.bytes[0] == tank_core::proto::S_FULL_STATE)
                .count(),
            2,
            "pełny stan idzie osobno do każdego slotu"
        );
    }

    /// Liczy zgłoszenia jednego dźwięku we wszystkich pakietach Fx.
    fn sound_hits(out: &[Outbound], wanted: u8) -> usize {
        out.iter()
            .filter_map(|o| match decode_server(&o.bytes) {
                Ok(ServerMessage::Fx { sounds, .. }) => Some(sounds),
                _ => None,
            })
            .flatten()
            .filter(|id| *id == wanted)
            .count()
    }

    /// Kolejne plansze grają `stage-start` przez Fx, bo rdzeń wstawia ten
    /// dźwięk w `start_stage`. Pierwsza plansza szła w ciszy — ten sam moment
    /// gry brzmiał inaczej zależnie od tego, którą planszę z rzędu widać.
    #[test]
    fn pierwsza_plansza_gra_dzwiek_startu_dokladnie_raz() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        let stage_start = tank_core::proto::sound_id("stage-start").expect("dźwięk w tabeli");

        let out = r.on_client(0, ClientMessage::Start, 0);

        assert_eq!(
            sound_hits(&out, stage_start),
            1,
            "start pierwszej planszy nie zagrał dźwięku"
        );
        assert_eq!(
            sound_hits(&r.step(0), stage_start),
            0,
            "dźwięk startu powtórzył się w pierwszym ticku"
        );
    }

    /// Klient tworzy stan dopiero przy `Full`. `Fx` przed pierwszym `Full` w
    /// życiu pokoju trafiłby na pusty stan i wywrócił pierwszy dźwięk gry.
    /// Taka sama kolejność obowiązuje po StageStart kolejnych plansz, który resetuje klienta.
    #[test]
    fn dzwiek_startu_pierwszej_planszy_idzie_po_pelnym_stanie() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);

        let out = r.on_client(0, ClientMessage::Start, 0);

        let last_full = out
            .iter()
            .rposition(|o| o.bytes[0] == tank_core::proto::S_FULL_STATE)
            .expect("start bez pełnego stanu");
        let fx = out
            .iter()
            .position(|o| o.bytes[0] == tank_core::proto::S_FX)
            .expect("start bez dźwięku planszy");
        assert!(
            fx > last_full,
            "Fx wyprzedził pełny stan (Fx na {fx}, ostatni Full na {last_full})"
        );
        let ServerMessage::Fx {
            tick, shooter_ids, ..
        } = decode_server(&out[fx].bytes).unwrap()
        else {
            panic!("brak Fx")
        };
        assert_eq!(
            tick,
            u32::MAX,
            "przed wejściem zero rozliczona granica to -1"
        );
        assert!(shooter_ids.is_empty());
    }

    #[test]
    fn migawka_leci_co_drugi_tick() {
        let mut r = room_in_play();
        let mut snapshots = 0;
        for _ in 0..10 {
            let out = r.step(0);
            for outbound in out.iter().filter(|o| {
                o.delivery == Delivery::Datagram && o.bytes[0] == tank_core::proto::DG_SNAPSHOT
            }) {
                snapshots += 1;
                let snapshot = tank_core::proto::snapshot::decode_snapshot(&outbound.bytes)
                    .expect("poprawna migawka pokoju");
                let state = r.state().unwrap();
                assert_eq!(
                    snapshot.remaining_enemies,
                    tank_core::enemy_ai::remaining_enemies(&state.spawner, &state.tanks) as u8
                );
            }
        }
        assert_eq!(snapshots, 5);
    }

    #[test]
    fn wejscie_rusza_czolgiem_gracza() {
        let mut r = room_in_play();
        let start_x = r.state().unwrap().tanks[0].rect.x;
        for t in 0..60 {
            r.on_input(0, input(t, Some(Dir::Right), false));
            r.step(0);
        }
        assert!(
            r.state().unwrap().tanks[0].rect.x > start_x,
            "czołg gracza 0 nie ruszył"
        );
        // Gracz 1 nie dostał wejścia — stoi.
        let p1 = tank_core::game::player_tank(r.state().unwrap(), 1).unwrap();
        assert_eq!(p1.rect.x, tank_core::constants::PLAYER_SPAWNS[1].0);
    }

    #[test]
    fn fx_strzalow_niesie_wlascicieli_i_tick_skonsumowanego_wejscia_takze_po_zawinieciu() {
        for input_tick in [0, u32::MAX] {
            let mut r = room_in_play();
            r.tick = input_tick;
            let state = r.state_mut().unwrap();
            state.level.cells.fill(0);
            state.spawner.cooldown_ms = f64::MAX;
            r.on_input(0, input(input_tick, None, true));
            r.on_input(1, input(input_tick, None, true));
            let out = r.step(0);
            let shots: Vec<_> = out
                .iter()
                .filter_map(|item| {
                    let ServerMessage::Fx {
                        tick,
                        shooter_ids,
                        sounds,
                        ..
                    } = decode_server(&item.bytes).ok()?
                    else {
                        return None;
                    };
                    assert!(!sounds.contains(&tank_core::proto::sound_id("shoot").unwrap()));
                    (!shooter_ids.is_empty()).then_some((tick, shooter_ids))
                })
                .collect();
            assert_eq!(shots, [(input_tick, vec![1, 2])]);
            assert_eq!(r.tick, input_tick.wrapping_add(1));
            assert_eq!(r.state().unwrap().sounds, ["shoot", "shoot"]);
            r.on_input(0, input(r.tick, None, true));
            r.on_input(1, input(r.tick, None, true));
            let next = r.step(0);
            assert!(next.iter().all(|item| match decode_server(&item.bytes) {
                Ok(ServerMessage::Fx { shooter_ids, .. }) => shooter_ids.is_empty(),
                _ => true,
            }));
        }
    }

    #[test]
    fn redundancja_nie_powiela_strzalu() {
        let mut r = room_in_play();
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
        let mut r = room_in_play();
        r.on_input(0, input(0, Some(Dir::Right), true));
        r.step(0);
        // Ticki 1..30 bez ani jednego datagramu.
        let mut extra_shots = 0;
        for _ in 0..30 {
            r.step(0);
            extra_shots += r
                .state()
                .unwrap()
                .sounds
                .iter()
                .filter(|sound| **sound == "shoot")
                .count();
        }
        let st = r.state().unwrap();
        assert_eq!(extra_shots, 0, "brak wejścia wystrzelił pocisk");
        assert_eq!(
            st.players[0].controls.dir,
            Some(Dir::Right),
            "czołg zgubił kierunek przy braku datagramów"
        );
    }

    #[test]
    fn wejscie_z_przyszlosci_i_przeszlosci_jest_odrzucane() {
        let mut r = room_in_play();
        for _ in 0..100 {
            r.step(0);
        }
        let before = r.state().unwrap().tanks[0].rect.x;
        r.on_input(0, input(100 + INPUT_LEAD + 5, Some(Dir::Right), false));
        r.on_input(0, input(1, Some(Dir::Right), false));
        r.step(0);
        assert_eq!(r.state().unwrap().tanks[0].rect.x, before);
    }

    #[test]
    fn zmiana_terenu_leci_strumieniem_niezawodnym() {
        let mut r = room_in_play();
        // Ręczne zburzenie cegły — różnicowanie musi to zauważyć.
        tank_core::level::set_tile(&mut r.state_mut().unwrap().level, 2, 2, 0);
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
        assert!(!out
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_TERRAIN));
    }

    #[test]
    fn statystyki_leca_tylko_przy_zmianie() {
        let mut r = room_in_play();
        r.step(0); // pierwszy tick rozsyła stan wyjściowy
        let silent = r.step(0);
        assert!(!silent
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_STATS));
        r.state_mut().unwrap().players[1].score += 400;
        let noisy = r.step(0);
        assert!(noisy
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_STATS));
    }

    #[test]
    fn bonus_zglasza_pojawienie_i_zniknicie_z_rodzajem_i_pozycja() {
        use tank_core::geom::Rect;
        use tank_core::powerup::{Powerup, PowerupKind};

        let mut r = room_in_play();
        r.step(0);
        // Daleko od obu spawnów, żeby nikt go nie podniósł w tym samym ticku.
        let (x, y) = (40.0, 72.0);
        r.state_mut().unwrap().powerups.push(Powerup {
            kind: PowerupKind::Grenade,
            rect: Rect {
                x,
                y,
                w: tank_core::constants::TANK_PX,
                h: tank_core::constants::TANK_PX,
            },
            taken: false,
        });

        let spawned = r.step(0);
        assert!(spawned.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Powerup {
                spawned: true,
                kind: 1,
                x: qx,
                y: qy,
            }) if qx == quantize_pos(x) && qy == quantize_pos(y)
        )));

        r.state_mut().unwrap().powerups.clear();
        let despawned = r.step(0);
        assert!(despawned.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Powerup {
                spawned: false,
                kind: 1,
                ..
            })
        )));
    }

    /// Liczy zgłoszenia jednego efektu we wszystkich pakietach Fx.
    fn fx_hits(out: &[Outbound], wanted: (u8, u32, u16, u16)) -> usize {
        out.iter()
            .filter_map(|o| match decode_server(&o.bytes) {
                Ok(ServerMessage::Fx { effects, .. }) => Some(effects),
                _ => None,
            })
            .flatten()
            .filter(|e| *e == wanted)
            .count()
    }

    #[test]
    fn kolejne_wybuchy_w_tym_samym_miejscu_zglaszane_sa_kazdy_z_osobna() {
        let mut r = room_in_play();
        r.step(0);
        let (x, y) = (40.0, 40.0);
        let wanted = (0u8, 0u32, quantize_pos(x), quantize_pos(y));

        // Kolejny wybuch zapala się w tym samym kroku, w którym gaśnie
        // poprzedni: licznik efektów w stanie ani drgnie, a klucz jest ten sam.
        let rounds = 10;
        let hold = 8;
        let mut hits = 0;
        for _ in 0..rounds {
            r.state_mut().unwrap().effects.push(game::Effect {
                kind: game::EffectKind::Boom,
                value: 0,
                x,
                y,
                ms_left: 150.0,
            });
            for _ in 0..hold {
                hits += fx_hits(&r.step(0), wanted);
            }
        }

        assert_eq!(hits, rounds, "różnicowanie zgubiło świeże wybuchy");
    }

    /// Poza fazą Playing `game::tick` wraca przed dekrementem `ms_left`, więc
    /// efekty stoją w miejscu. Postarzanie cienia o TICK_MS rozjeżdżało go z
    /// nieruchomym stanem i ten sam wybuch leciał co tick przez cały hold.
    #[test]
    fn hold_po_zaliczeniu_planszy_nie_powtarza_efektow() {
        let mut r = room_in_play();
        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }
        r.step(0);
        assert_eq!(
            r.state().unwrap().phase,
            Phase::Cleared,
            "fixture nie wszedł w hold"
        );

        let (x, y) = (40.0, 40.0);
        let wanted = (0u8, 0u32, quantize_pos(x), quantize_pos(y));
        r.state_mut().unwrap().effects.push(game::Effect {
            kind: game::EffectKind::Boom,
            value: 0,
            x,
            y,
            ms_left: 150.0,
        });

        let mut hits = 0;
        for _ in 0..60 {
            hits += fx_hits(&r.step(0), wanted);
        }

        assert_eq!(hits, 1, "hold zgłosił ten sam wybuch {hits} razy");
    }

    #[test]
    fn efekty_i_dzwieki_nie_powtarzaja_sie_w_kolejnych_tickach() {
        let mut r = room_in_play();
        r.on_input(0, input(0, None, true));
        let first = r.step(0);
        let fx_first = first
            .iter()
            .filter(|o| o.bytes[0] == tank_core::proto::S_FX)
            .count();
        assert_eq!(fx_first, 1, "strzał musi dać jeden pakiet Fx");
        // Pocisk leci dalej, ale dźwięk strzału już był.
        let second = r.step(0);
        assert_eq!(
            second
                .iter()
                .filter(|o| o.bytes[0] == tank_core::proto::S_FX)
                .count(),
            0
        );
    }

    #[test]
    fn pauza_zatrzymuje_tick_i_kazdy_moze_wznowic() {
        let mut r = room_in_play();
        for t in 0..30 {
            r.on_input(0, input(t, Some(Dir::Right), false));
            r.step(0);
        }
        let out = r.on_client(1, ClientMessage::TogglePause, 0);
        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));

        let frozen_ms = r.state().unwrap().elapsed_ms;
        for _ in 0..30 {
            r.step(0);
        }
        assert_eq!(
            r.state().unwrap().elapsed_ms,
            frozen_ms,
            "tick nie stanął na pauzie"
        );

        r.on_client(0, ClientMessage::TogglePause, 0);
        assert!(matches!(r.phase(), RoomPhase::Playing));
        r.step(0);
        assert!(r.state().unwrap().elapsed_ms > frozen_ms);
    }

    #[test]
    fn zmiana_polaczenia_na_pauzie_od_razu_wysyla_statystyki() {
        let mut r = room_in_play();
        r.step(0);
        r.on_client(0, ClientMessage::TogglePause, 0);

        let detached = r.detach(1, 0);
        assert_eq!(connected_in_stats(&detached, 1), Some(false));

        let reattached = r.attach(1, 0);
        assert_eq!(connected_in_stats(&reattached, 1), Some(true));
    }

    #[test]
    fn jawne_wyjscie_w_trakcie_gry_usuwa_czolg_i_zycia() {
        let mut r = room_in_play();
        r.step(0);

        let out = r.detach(1, 0);

        assert_eq!(connected_in_stats(&out, 1), Some(false));
        let state = r.state().unwrap();
        assert_eq!(state.players[1].lives, 0);
        assert!(
            game::player_tank(state, 1).is_none(),
            "czołg został w symulacji po wyjściu"
        );

        // Duch nie może wrócić przez respawn.
        for _ in 0..200 {
            r.step(0);
        }
        assert!(game::player_tank(r.state().unwrap(), 1).is_none());
        assert!(!game::is_game_over(r.state().unwrap()));
    }

    #[test]
    fn zniszczenie_orla_konczy_gre_jednym_komunikatem() {
        let mut r = room_in_play();
        r.state_mut().unwrap().eagle_alive = false;
        let out = r.step(0);
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_EAGLE));
        assert!(out
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_GAME_OVER));
        assert!(matches!(r.phase(), RoomPhase::GameOver));
        // Po końcu gry pokój milczy.
        assert!(r.step(0).is_empty());
    }

    #[test]
    fn zmiana_polaczenia_po_game_over_od_razu_wysyla_statystyki() {
        let mut r = room_in_play();
        r.state_mut().unwrap().eagle_alive = false;
        r.step(0);

        let detached = r.detach(1, 0);
        assert_eq!(connected_in_stats(&detached, 1), Some(false));

        let reattached = r.attach(1, 0);
        assert_eq!(connected_in_stats(&reattached, 1), Some(true));
    }

    #[test]
    fn wyczyszczona_plansza_startuje_kolejna_po_odczekaniu() {
        let mut r = room_in_play();
        // Kolejka spawnera pusta i brak wrogów na planszy → warunek zaliczenia.
        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }
        let out = r.step(0);
        assert!(out
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_CLEARED));
        let mut cleared_messages = out
            .iter()
            .filter(|o| o.bytes[0] == tank_core::proto::S_STAGE_CLEARED)
            .count();

        let required_ticks =
            (tank_core::constants::CLEARED_HOLD_MS / tank_core::constants::TICK_MS).ceil() as u32;
        for _ in 0..required_ticks - 1 {
            let out = r.step(0);
            cleared_messages += out
                .iter()
                .filter(|o| o.bytes[0] == tank_core::proto::S_STAGE_CLEARED)
                .count();
            assert!(
                !out.iter()
                    .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START),
                "kolejna plansza wystartowała za wcześnie"
            );
        }
        let boundary = r.step(0);
        cleared_messages += boundary
            .iter()
            .filter(|o| o.bytes[0] == tank_core::proto::S_STAGE_CLEARED)
            .count();
        assert!(boundary
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START));
        assert_eq!(
            boundary
                .iter()
                .filter(|o| o.bytes[0] == tank_core::proto::S_FULL_STATE)
                .count(),
            2
        );
        assert_eq!(cleared_messages, 1, "StageCleared wysłane więcej niż raz");
        assert_eq!(r.state().unwrap().stage_index, 1);
    }

    /// Przy przejściu planszy klient i tak dostaje `Full` z całą siatką.
    /// Różnica terenu policzona ze starej, ostrzelanej planszy wobec nowej to
    /// setki zmian wysłanych strumieniem niezawodnym tuż przed nadpisaniem.
    #[test]
    fn kolejna_plansza_wysyla_full_przed_fx_dla_obu_slotow() {
        let mut r = room_in_play();
        r.tick = 500;
        r.state_mut().unwrap().phase = Phase::Cleared;
        r.state_mut().unwrap().phase_ms = CLEARED_HOLD_MS;
        let out = r.step(0);
        let start_sound = tank_core::proto::sound_id("stage-start").unwrap();
        for slot in 0..MAX_SLOTS as u8 {
            let messages: Vec<_> = out
                .iter()
                .filter(|item| item.target == Target::All || item.target == Target::Slot(slot))
                .filter_map(|item| decode_server(&item.bytes).ok())
                .collect();
            let full = messages
                .iter()
                .position(|message| matches!(message, ServerMessage::Full(_)))
                .unwrap();
            let fx = messages
                .iter()
                .position(|message| {
                    matches!(message,
                ServerMessage::Fx { sounds, .. } if sounds.contains(&start_sound))
                })
                .unwrap();
            assert!(full < fx, "slot {slot}: Fx startu musi przyjść po Full");
            let ServerMessage::Full(full) = &messages[full] else {
                panic!("brak Full")
            };
            let ServerMessage::Fx {
                tick, shooter_ids, ..
            } = &messages[fx]
            else {
                panic!("brak Fx")
            };
            assert_eq!(*tick, full.tick.wrapping_sub(1));
            assert!(shooter_ids.is_empty());
        }
        assert_eq!(sound_hits(&out, start_sound), 1);
    }

    #[test]
    fn start_kolejnej_planszy_nie_wysyla_roznicy_terenu() {
        let mut r = room_in_play();
        tank_core::level::set_tile(&mut r.state_mut().unwrap().level, 2, 2, 0);
        r.step(0);

        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }
        r.step(0);
        r.state_mut().unwrap().phase_ms = CLEARED_HOLD_MS;

        let out = r.step(0);

        assert!(
            out.iter()
                .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START),
            "fixture nie doprowadził do przejścia planszy"
        );
        assert!(
            !out.iter()
                .any(|o| o.bytes[0] == tank_core::proto::S_TERRAIN),
            "przejście planszy wysłało różnicę terenu przed pełnym stanem"
        );
    }

    #[test]
    fn cisza_ma_otwarta_granice_trzech_sekund() {
        let mut r = room_in_play();
        r.mark_input(0, 0);
        r.mark_input(1, 0);

        assert!(!r
            .step(SILENCE_TIMEOUT_MS)
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));
        r.mark_input(0, SILENCE_TIMEOUT_MS + 1);
        let out = r.step(SILENCE_TIMEOUT_MS + 1);

        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(out.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Disconnected
            })
        )));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));
    }

    #[test]
    fn cisza_w_holdzie_po_zaliczeniu_planszy_nikogo_nie_rozlacza() {
        let mut r = room_in_play();
        r.mark_input(0, 0);
        r.mark_input(1, 0);
        // Plansza zaliczona — w holdzie klienci nie mają czego wysyłać.
        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }

        let required_ticks = (CLEARED_HOLD_MS / TICK_MS).ceil() as u32;
        let mut started = false;
        for step in 0..=required_ticks {
            // Zegar ścienny przekracza granicę ciszy w połowie holdu.
            let out = r.step(u64::from(step) * 20);
            started |= out
                .iter()
                .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START);
        }

        assert!(started, "kolejna plansza nie wystartowała po holdzie");
        assert_eq!(r.phase(), RoomPhase::Playing);
        assert!(
            r.is_attached(0) && r.is_attached(1),
            "hold rozłączył gracza"
        );
    }

    #[test]
    fn start_po_dlugim_lobby_odswieza_liveness_i_czysci_wejscia() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        r.on_input(0, input(0, Some(Dir::Right), true));

        r.on_client(0, ClientMessage::Start, SILENCE_TIMEOUT_MS + 1_000);
        r.step(SILENCE_TIMEOUT_MS + 1_001);

        assert_eq!(r.phase(), RoomPhase::Playing);
        assert_eq!(r.state().unwrap().players[0].controls.dir, None);
        assert!(r.state().unwrap().bullets.is_empty());
    }

    #[test]
    fn wznowienie_po_dlugiej_pauzie_odswieza_liveness_i_czysci_wejscia() {
        let mut r = room_in_play();
        r.on_client(0, ClientMessage::TogglePause, 100);
        r.on_input(0, input(0, Some(Dir::Right), true));

        r.on_client(1, ClientMessage::TogglePause, 10_000);
        r.step(10_001);

        assert_eq!(r.phase(), RoomPhase::Playing);
        assert_eq!(r.state().unwrap().players[0].controls.dir, None);
        assert!(r.state().unwrap().bullets.is_empty());
    }

    #[test]
    fn continue_solo_po_dlugiej_pauzie_odswieza_liveness_obecnego_gracza() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        r.step(60_000);
        r.on_input(0, input(0, Some(Dir::Right), true));

        r.on_client(0, ClientMessage::ContinueSolo, 70_000);
        r.step(70_001);

        assert_eq!(r.phase(), RoomPhase::Playing);
        assert_eq!(r.state().unwrap().players[0].controls.dir, None);
        assert!(r.state().unwrap().bullets.is_empty());
    }

    #[test]
    fn automatyczna_nastepna_plansza_odswieza_liveness_na_otwartej_granicy() {
        let mut r = room_in_play();
        r.mark_input(0, 1_000);
        r.mark_input(1, 1_000);
        {
            let state = r.state_mut().unwrap();
            state.phase = Phase::Cleared;
            state.phase_ms = CLEARED_HOLD_MS;
        }

        let transition = r.step(1_000 + SILENCE_TIMEOUT_MS);
        assert!(transition
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_STAGE_START));
        r.step(1_000 + SILENCE_TIMEOUT_MS + 1);

        assert_eq!(r.phase(), RoomPhase::Playing);
    }

    #[test]
    fn disconnect_jest_idempotentny_a_gone_leci_raz_na_granicy() {
        let mut r = room_in_play();
        let first = r.mark_disconnected(1, 10);
        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(first
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_PAUSE));
        assert!(r.mark_disconnected(1, 20).is_empty());
        assert!(!r.step(60_009).iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Peer {
                event: PeerEvent::Gone,
                ..
            })
        )));
        let boundary = r.step(60_010);
        assert!(boundary.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Gone
            })
        )));
        assert!(r.step(60_011).is_empty());
    }

    #[test]
    fn reconnect_w_karencji_przywraca_slot_i_pelny_stan_bez_wznowienia() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        assert!(r.can_reconnect(1, 59_999));

        let out = r.mark_reconnected(1, 59_999);

        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(out.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Reconnected
            })
        )));
        assert!(out.iter().any(|o| {
            o.target == Target::Slot(1)
                && matches!(decode_server(&o.bytes), Ok(ServerMessage::Full(_)))
        }));
    }

    #[test]
    fn reconnect_odtwarza_pauze_wracajacemu_graczowi() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);

        let out = r.mark_reconnected(1, 1_000);

        let full_state = out
            .iter()
            .position(|o| matches!(decode_server(&o.bytes), Ok(ServerMessage::Full(_))))
            .expect("brak pełnego stanu");
        let pause = out
            .iter()
            .position(|o| {
                o.target == Target::Slot(1)
                    && matches!(
                        decode_server(&o.bytes),
                        Ok(ServerMessage::Pause { paused: true, .. })
                    )
            })
            .expect("wracający gracz nie dostał pauzy");
        assert!(pause > full_state, "pauza musi iść po pełnym stanie");
    }

    #[test]
    fn wygasla_karencja_raportowana_jest_raz() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        r.mark_disconnected(1, 0);

        r.step(59_999);
        assert!(
            r.take_newly_gone().is_empty(),
            "slot zgłoszony przed końcem karencji"
        );
        r.step(60_000);
        assert_eq!(r.take_newly_gone(), vec![1]);
        assert!(
            r.take_newly_gone().is_empty(),
            "ten sam slot zgłoszony dwa razy"
        );
    }

    #[test]
    fn reconnect_w_holdzie_powtarza_podsumowanie_planszy() {
        let mut r = room_in_play();
        {
            let st = r.state_mut().unwrap();
            st.spawner.spawned_count = st.spawner.queue.len();
            st.tanks.retain(|t| t.side == tank_core::tank::Side::Player);
        }
        r.step(0);
        r.mark_disconnected(1, 10);

        let out = r.mark_reconnected(1, 1_000);

        assert!(
            out.iter().any(|o| o.target == Target::Slot(1)
                && matches!(
                    decode_server(&o.bytes),
                    Ok(ServerMessage::StageCleared { rows, .. }) if !rows.is_empty()
                )),
            "wracający w holdzie nie zobaczył podsumowania planszy"
        );
    }

    #[test]
    fn reconnect_po_przegranej_powtarza_koniec_gry() {
        let mut r = room_in_play();
        r.state_mut().unwrap().eagle_alive = false;
        r.step(0);
        assert_eq!(r.phase(), RoomPhase::GameOver);
        r.mark_disconnected(1, 10);

        let out = r.mark_reconnected(1, 1_000);

        assert!(
            out.iter().any(|o| o.target == Target::Slot(1)
                && matches!(decode_server(&o.bytes), Ok(ServerMessage::GameOver))),
            "wracający po przegranej utknie w Playing — pokój już milczy"
        );
    }

    #[test]
    fn reconnect_w_lobby_ponawia_stan_pokoju() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 3, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        r.mark_disconnected(1, 0);

        let out = r.mark_reconnected(1, 1_000);

        assert!(
            out.iter().any(|o| o.target == Target::Slot(1)
                && matches!(
                    decode_server(&o.bytes),
                    Ok(ServerMessage::Room {
                        stage_index: 3,
                        slot: 1,
                        peers: 2,
                        ..
                    })
                )),
            "wracający w lobby nie poznał kodu, planszy ani liczby graczy"
        );
    }

    /// `Room` jest dla klienta sygnałem lobby. W trwającej grze dane pokoju
    /// niesie już `Welcome` razem z `Full`, a `Room` przed `Full` czyniłby
    /// gałąź powrotu do gry martwym kodem: ekran zawsze najpierw zjeżdżałby
    /// do lobby.
    #[test]
    fn reconnect_w_trwajacej_grze_nie_wysyla_stanu_pokoju() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);

        let out = r.mark_reconnected(1, 1_000);

        let room_targets: Vec<Target> = out
            .iter()
            .filter(|o| matches!(decode_server(&o.bytes), Ok(ServerMessage::Room { .. })))
            .map(|o| o.target)
            .collect();
        assert!(
            room_targets.is_empty(),
            "rozpoczęta gra wysłała stan pokoju do {room_targets:?}"
        );
        assert!(
            out.iter()
                .any(|o| matches!(decode_server(&o.bytes), Ok(ServerMessage::Full(_)))),
            "wracający nie dostał pełnego stanu"
        );
    }

    #[test]
    fn odtworzona_pauza_niesie_slot_jej_autora() {
        let mut r = room_in_play();
        // Pauzę wywołał gracz 0, dopiero potem odpadł gracz 1.
        r.on_client(0, ClientMessage::TogglePause, 0);
        r.mark_disconnected(1, 10);

        let out = r.mark_reconnected(1, 1_000);

        assert!(out.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Pause {
                paused: true,
                by_slot: 0
            })
        )));
    }

    /// `Peer::Gone` leci dokładnie raz, do wszystkich poza znikającym. Gdy
    /// jedyny odbiorca był wtedy offline, wiadomość przepada. Wracający widzi
    /// pauzę, ale TogglePause odbija się o nieobecnego peera, a ekran z
    /// ContinueSolo jest wg planu klienta osiągalny wyłącznie z peer-gone.
    #[test]
    fn reconnect_odtwarza_wygasla_karencje_drugiego_gracza() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        r.mark_disconnected(0, 10);
        // Karencja slotu 1 wygasa, gdy nikt jej nie słucha.
        r.step(60_000);
        assert!(
            r.can_reconnect(0, 60_000),
            "fixture zabrał powrót slotowi 0"
        );

        let out = r.mark_reconnected(0, 60_000);

        assert!(
            out.iter().any(|o| o.target == Target::Slot(0)
                && matches!(
                    decode_server(&o.bytes),
                    Ok(ServerMessage::Peer {
                        slot: 1,
                        event: PeerEvent::Gone
                    })
                )),
            "wracający nie poznał wygasłej karencji peera i utknie w pauzie"
        );
    }

    /// Ekran peer-gone planu klienta prowadzi wyłącznie do ContinueSolo, a
    /// serwer przyjmuje je tylko w Paused z żywą symulacją. Po przegranej
    /// `Gone` zdejmowałby gracza z ekranu końca gry w zamian za przycisk
    /// zwracający BadRequest.
    #[test]
    fn reconnect_po_przegranej_nie_odtwarza_wygaslej_karencji() {
        let mut r = room_in_play();
        r.state_mut().unwrap().eagle_alive = false;
        r.step(0);
        assert_eq!(
            r.phase(),
            RoomPhase::GameOver,
            "fixture nie dotarł do końca gry"
        );
        r.mark_disconnected(1, 10);
        r.mark_disconnected(0, 20);
        r.step(60_010);

        let out = r.mark_reconnected(0, 60_010);

        assert!(
            out.iter()
                .any(|o| matches!(decode_server(&o.bytes), Ok(ServerMessage::GameOver))),
            "fixture nie powtórzył końca gry"
        );
        assert!(
            !out.iter().any(|o| matches!(
                decode_server(&o.bytes),
                Ok(ServerMessage::Peer {
                    event: PeerEvent::Gone,
                    ..
                })
            )),
            "po przegranej Gone prowadzi na ekran, z którego ContinueSolo daje BadRequest"
        );
    }

    /// Ta sama klasa na żywo: pozostający gracz nie może zjechać z ekranu
    /// końca gry na peer-gone. Księgowanie wygasłej karencji musi jednak
    /// zadziałać — hub potrzebuje jej do zwolnienia miejsca w rejestrze.
    #[test]
    fn wygasla_karencja_po_przegranej_nie_zdejmuje_ekranu_konca_gry() {
        let mut r = room_in_play();
        r.state_mut().unwrap().eagle_alive = false;
        r.step(0);
        r.mark_disconnected(1, 10);

        let out = r.step(60_010);

        assert!(
            !out.iter().any(|o| matches!(
                decode_server(&o.bytes),
                Ok(ServerMessage::Peer {
                    event: PeerEvent::Gone,
                    ..
                })
            )),
            "Gone po przegranej zdjął gracza z ekranu końca gry"
        );
        assert_eq!(
            r.take_newly_gone(),
            vec![1],
            "wygasła karencja musi trafić do huba mimo wstrzymanej wiadomości"
        );
    }

    #[test]
    fn reconnect_po_gone_jest_zabroniony() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        r.step(60_000);
        assert!(!r.can_reconnect(1, 60_000));
        assert!(r.mark_reconnected(1, 60_000).is_empty());
    }

    #[test]
    fn nie_mozna_wznowic_toggle_pause_dopoki_peer_jest_nieobecny() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        let out = r.on_client(0, ClientMessage::TogglePause, 1);
        assert!(matches!(r.phase(), RoomPhase::Paused));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        r.mark_reconnected(1, 2);
        r.on_client(0, ClientMessage::TogglePause, 3);
        assert!(matches!(r.phase(), RoomPhase::Playing));
    }

    #[test]
    fn continue_solo_dziala_tylko_dla_obecnego_gracza_po_gone() {
        let mut r = room_in_play();
        let player0_lives = r.state().unwrap().players[0].lives;
        let player0_tank_id = r.state().unwrap().players[0].tank_id;
        r.mark_disconnected(1, 0);

        let too_early = r.on_client(0, ClientMessage::ContinueSolo, 59_999);
        assert!(too_early
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_ERROR));
        r.step(60_000);
        let absent = r.on_client(1, ClientMessage::ContinueSolo, 60_000);
        assert!(absent
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_ERROR));

        let out = r.on_client(0, ClientMessage::ContinueSolo, 60_000);
        assert!(matches!(r.phase(), RoomPhase::Playing));
        assert!(out.iter().any(|o| matches!(
            decode_server(&o.bytes),
            Ok(ServerMessage::Pause {
                paused: false,
                by_slot: 0
            })
        )));
        let state = r.state().unwrap();
        assert_eq!(state.players[0].lives, player0_lives);
        assert_eq!(state.players[0].tank_id, player0_tank_id);
        assert_eq!(state.players[1].lives, 0);
        assert!(game::player_tank(state, 1).is_none_or(|tank| tank.dead));
        assert!(!game::is_game_over(state));
        assert!(r
            .on_client(0, ClientMessage::ContinueSolo, 60_001)
            .iter()
            .any(|o| o.bytes[0] == tank_core::proto::S_ERROR));
    }

    #[test]
    fn everyone_gone_uwzglednia_slot_ktory_nigdy_nie_byl_zajety() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.mark_disconnected(0, 0);
        assert!(!r.everyone_gone(59_999, 60_000));
        assert!(r.everyone_gone(60_000, 60_000));
    }

    #[test]
    #[should_panic(expected = "release_slot")]
    fn release_slot_poza_lobby_lamie_kontrakt() {
        let mut r = room_in_play();
        r.mark_disconnected(1, 0);
        r.step(60_000);
        r.release_slot(1);
    }

    #[test]
    fn continue_solo_nie_dziala_w_lobby() {
        let code = crate::rooms::RoomCode::parse(b"ABCD").unwrap();
        let mut r = Room::new(code, 0, 1, 0, 60_000);
        r.attach(0, 0);
        r.attach(1, 0);
        r.mark_disconnected(1, 0);
        r.step(60_000);
        let out = r.on_client(0, ClientMessage::ContinueSolo, 60_000);
        assert!(matches!(r.phase(), RoomPhase::Lobby));
        assert!(out.iter().any(|o| o.bytes[0] == tank_core::proto::S_ERROR));
    }
}
