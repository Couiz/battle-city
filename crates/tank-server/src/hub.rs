//! Hub: jeden aktor trzymający rejestr, pokoje i sesje. Cały stan gry żyje
//! w jednym zadaniu, więc nigdzie nie ma zamków wokół symulacji.

use crate::config::ServerOptions;
use crate::room::{Delivery, Outbound, Room, RoomPhase, Target};
use crate::rooms::{JoinOutcome, Registry, RoomCode, MAX_SLOTS};
use std::collections::HashMap;
use tank_core::proto::input::decode_input;
use tank_core::proto::messages::*;
use tank_core::proto::{ErrorCode, DG_INPUT, PROTOCOL_VERSION};
use tokio::sync::mpsc::{Receiver, Sender};

pub const DATAGRAM_RATE_LIMIT: u32 = 120;
/// Maksymalna liczba pakietów czekających na zapis do jednej sesji.
pub const EGRESS_QUEUE_CAPACITY: usize = 32;
/// Maksymalna liczba komend sieciowych czekających na obsługę aktora.
pub const HUB_QUEUE_CAPACITY: usize = 128;
const TICK_INTERVAL_US: u64 = 16_667;

#[derive(Clone, Debug)]
pub enum Egress {
    Reliable(Vec<u8>),
    Datagram(Vec<u8>),
    Close,
}

#[derive(Debug)]
pub enum HubCommand {
    Connect { id: u64, egress: Sender<Egress> },
    Reliable { id: u64, bytes: Vec<u8> },
    Datagram { id: u64, bytes: Vec<u8> },
    Disconnect { id: u64 },
}

struct Session {
    egress: Sender<Egress>,
    token: SessionToken,
    place: Option<(RoomCode, u8)>,
    hello: bool,
    closing: bool,
    /// Od kiedy sesja jest po Hello i poza pokojem. `None` znaczy: albo przed
    /// handshakiem, albo siedzi na slocie w pokoju.
    roomless_since_ms: Option<u64>,
    /// Ostatni ruch aplikacyjny tej sesji. Keepalive QUIC tu nie dociera, więc
    /// stempel odróżnia klienta, który coś robi, od podtrzymywanej skorupy.
    last_activity_ms: u64,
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
    let mut token = [0u8; 16];
    getrandom::getrandom(&mut token).expect("system nie dał losowości");
    token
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

    /// Liczba aktywnych pokoi, dostępna do testów i diagnostyki.
    pub fn rooms_len(&self) -> usize {
        self.rooms.len()
    }

    /// Łączna liczba datagramów odrzuconych przez limit tempa.
    pub fn dropped_datagrams(&self) -> u64 {
        self.dropped
    }

    fn fresh_token(&mut self) -> SessionToken {
        loop {
            let token = new_token();
            let used_by_session = self.sessions.values().any(|session| session.token == token);
            if !used_by_session && self.registry.reconnect(token).is_none() {
                return token;
            }
        }
    }

    fn send(&mut self, id: u64, egress: Egress) {
        let should_close = {
            let Some(session) = self.sessions.get_mut(&id) else {
                return;
            };
            if session.closing {
                return;
            }

            match egress {
                Egress::Reliable(_) if session.egress.capacity() <= 1 => true,
                Egress::Reliable(_) => session.egress.try_send(egress).is_err(),
                Egress::Datagram(_) if session.egress.capacity() <= 1 => false,
                Egress::Datagram(_) => match session.egress.try_send(egress) {
                    Ok(()) | Err(tokio::sync::mpsc::error::TrySendError::Full(_)) => false,
                    Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => true,
                },
                Egress::Close => true,
            }
        };
        if should_close {
            self.close_session(id);
        }
    }

    fn send_msg(&mut self, id: u64, msg: &ServerMessage) {
        self.send(id, Egress::Reliable(frame(&encode_server(msg))));
    }

    fn dispatch(&mut self, code: RoomCode, out: Vec<Outbound>) {
        let Some(seats) = self.seats.get(&code).copied() else {
            return;
        };
        for outbound in out {
            let payload = match outbound.delivery {
                Delivery::Reliable => Egress::Reliable(frame(&outbound.bytes)),
                Delivery::Datagram => Egress::Datagram(outbound.bytes),
            };
            for (slot, seat) in seats.iter().enumerate() {
                let Some(id) = seat else {
                    continue;
                };
                let matches = match outbound.target {
                    Target::All => true,
                    Target::Slot(target) => usize::from(target) == slot,
                    Target::Except(excluded) => usize::from(excluded) != slot,
                };
                if matches {
                    self.send(*id, payload.clone());
                }
            }
        }
    }

    pub fn handle(&mut self, cmd: HubCommand, now_ms: u64) {
        match cmd {
            HubCommand::Connect { id, egress } => {
                self.sessions.insert(
                    id,
                    Session {
                        egress,
                        token: new_token(),
                        place: None,
                        hello: false,
                        closing: false,
                        roomless_since_ms: None,
                        last_activity_ms: now_ms,
                        window_start_ms: now_ms,
                        window_count: 0,
                    },
                );
            }
            HubCommand::Reliable { id, bytes } => {
                if self
                    .sessions
                    .get(&id)
                    .is_some_and(|session| session.closing)
                {
                    return;
                }
                if let Some(session) = self.sessions.get_mut(&id) {
                    session.last_activity_ms = now_ms;
                }
                match decode_client(&bytes) {
                    Ok(msg) => self.on_client_msg(id, msg, now_ms),
                    Err(error) => {
                        tracing::debug!(id, error = %error, "zniekształcona ramka niezawodna");
                        self.send_msg(
                            id,
                            &ServerMessage::Error {
                                code: ErrorCode::BadRequest.as_u8(),
                            },
                        );
                        self.close_session(id);
                    }
                }
            }
            HubCommand::Datagram { id, bytes } => {
                if !self
                    .sessions
                    .get(&id)
                    .is_some_and(|session| session.closing)
                {
                    self.on_datagram(id, &bytes, now_ms);
                }
            }
            HubCommand::Disconnect { id } => self.on_disconnect(id, now_ms),
        }
    }

    fn close_session(&mut self, id: u64) {
        let Some(session) = self.sessions.get_mut(&id) else {
            return;
        };
        if session.closing {
            return;
        }
        session.closing = true;
        let _ = session.egress.try_send(Egress::Close);
    }

    fn on_client_msg(&mut self, id: u64, msg: ClientMessage, now_ms: u64) {
        // Handshake musi być pierwszy — bez niego nie znamy wersji protokołu.
        let Some(session) = self.sessions.get(&id) else {
            return;
        };
        if !session.hello {
            let ClientMessage::Hello { version, token } = msg else {
                self.send_msg(
                    id,
                    &ServerMessage::Error {
                        code: ErrorCode::BadRequest.as_u8(),
                    },
                );
                self.close_session(id);
                return;
            };
            if version != PROTOCOL_VERSION {
                self.send_msg(
                    id,
                    &ServerMessage::Error {
                        code: ErrorCode::VersionMismatch.as_u8(),
                    },
                );
                self.close_session(id);
                return;
            }
            self.on_hello(id, token, now_ms);
            return;
        }

        let place = session.place;
        match (msg, place) {
            (ClientMessage::CreateRoom { stage_index }, None) => {
                self.create_room(id, stage_index, now_ms);
            }
            (ClientMessage::JoinRoom { code }, None) => match RoomCode::parse(&code) {
                Some(code) => self.join_room(id, code, now_ms),
                None => self.send_msg(
                    id,
                    &ServerMessage::Error {
                        code: ErrorCode::RoomNotFound.as_u8(),
                    },
                ),
            },
            (ClientMessage::Leave, Some((code, slot))) => {
                self.leave(id, code, slot, now_ms);
            }
            (msg, Some((code, slot))) => {
                if let Some(room) = self.rooms.get_mut(&code) {
                    let solo_slot = if matches!(msg, ClientMessage::ContinueSolo) {
                        room.gone_slot_for(slot)
                    } else {
                        None
                    };
                    let out = room.on_client(slot, msg, now_ms);
                    if let Some(absent) = solo_slot {
                        // Unieważnij bearer token nieobecnego gracza. Rezerwacji
                        // slotu nie odtwarzamy: trwającej rozgrywki pilnuje gate
                        // fazy w `join_room`, a podwójna ochrona rozjeżdżałaby
                        // tylko licznik zajętych miejsc w rejestrze.
                        self.registry.leave(code, absent);
                    }
                    self.dispatch(code, out);
                }
            }
            (_, None) => self.send_msg(
                id,
                &ServerMessage::Error {
                    code: ErrorCode::BadRequest.as_u8(),
                },
            ),
        }
    }

    fn on_hello(&mut self, id: u64, token: Option<SessionToken>, now_ms: u64) {
        let reconnect = token.and_then(|candidate| {
            let (code, slot) = self.registry.reconnect(candidate)?;
            let active = self
                .seats
                .get(&code)
                .and_then(|seats| seats[usize::from(slot)]);

            if let Some(old_id) = active.filter(|old_id| *old_id != id) {
                if let Some(old) = self.sessions.get_mut(&old_id) {
                    old.place = None;
                }
                self.close_session(old_id);
                if let Some(room) = self.rooms.get_mut(&code) {
                    let out = room.mark_disconnected(slot, now_ms);
                    self.dispatch(code, out);
                }
                if let Some(seats) = self.seats.get_mut(&code) {
                    seats[usize::from(slot)] = None;
                }
            }

            self.rooms
                .get(&code)
                .is_some_and(|room| room.can_reconnect(slot, now_ms))
                .then_some((candidate, code, slot))
        });

        let (token_out, slot_out, place) = reconnect.map_or_else(
            || (self.fresh_token(), 0, None),
            |(token, code, slot)| (token, slot, Some((code, slot))),
        );
        if let Some(session) = self.sessions.get_mut(&id) {
            session.hello = true;
            session.token = token_out;
            session.place = place;
            // Handshake bez powrotu na slot zaczyna odliczanie bezczynności.
            session.roomless_since_ms = place.is_none().then_some(now_ms);
        }
        self.send_msg(
            id,
            &ServerMessage::Welcome {
                version: PROTOCOL_VERSION,
                token: token_out,
                slot: slot_out,
            },
        );
        if let Some((code, slot)) = place {
            if let Some(seats) = self.seats.get_mut(&code) {
                seats[usize::from(slot)] = Some(id);
            }
            if let Some(room) = self.rooms.get_mut(&code) {
                let out = room.mark_reconnected(slot, now_ms);
                self.dispatch(code, out);
            }
        }
    }

    fn create_room(&mut self, id: u64, stage_index: u8, now_ms: u64) {
        if u32::from(stage_index) >= tank_core::constants::STAGE_COUNT {
            self.send_msg(
                id,
                &ServerMessage::Error {
                    code: ErrorCode::BadRequest.as_u8(),
                },
            );
            return;
        }
        let code = self.registry.create(now_ms, stage_index);
        let token = self
            .sessions
            .get(&id)
            .map(|session| session.token)
            .unwrap_or_default();
        self.registry.bind_token(code, 0, token);
        self.rooms.insert(
            code,
            Room::new(
                code,
                stage_index,
                self.seed ^ code_seed(code),
                now_ms,
                self.opts.reconnect_grace_ms,
            ),
        );
        self.seats.insert(code, [Some(id), None]);
        if let Some(session) = self.sessions.get_mut(&id) {
            session.place = Some((code, 0));
            session.roomless_since_ms = None;
        }
        let out = self
            .rooms
            .get_mut(&code)
            .expect("pokój utworzony")
            .attach(0, now_ms);
        self.dispatch(code, out);
    }

    fn join_room(&mut self, id: u64, code: RoomCode, now_ms: u64) {
        // Registry pilnuje tylko rezerwacji slotów, więc po `Leave` w trakcie
        // gry ma wolne miejsce, na które pokój dawno nie czeka — nowy gracz
        // dostałby slot bez czołgu i bez żyć. Fazę sprawdzamy przed
        // `registry.join`, żeby odrzucenie nie musiało cofać rezerwacji.
        // Analogicznie do ContinueSolo: trwająca rozgrywka nie przyjmuje
        // nowego gracza.
        if self
            .rooms
            .get(&code)
            .is_some_and(|room| room.phase() != RoomPhase::Lobby)
        {
            self.send_msg(
                id,
                &ServerMessage::Error {
                    code: ErrorCode::GameInProgress.as_u8(),
                },
            );
            return;
        }
        match self.registry.join(code, now_ms) {
            JoinOutcome::Joined { slot, .. } => {
                let token = self
                    .sessions
                    .get(&id)
                    .map(|session| session.token)
                    .unwrap_or_default();
                self.registry.bind_token(code, slot, token);
                if let Some(seats) = self.seats.get_mut(&code) {
                    seats[slot as usize] = Some(id);
                }
                if let Some(session) = self.sessions.get_mut(&id) {
                    session.place = Some((code, slot));
                    session.roomless_since_ms = None;
                }
                if let Some(room) = self.rooms.get_mut(&code) {
                    let out = room.attach(slot, now_ms);
                    self.dispatch(code, out);
                }
            }
            JoinOutcome::Rejected(error) => {
                self.send_msg(
                    id,
                    &ServerMessage::Error {
                        code: error.as_u8(),
                    },
                );
            }
            other => tracing::warn!(?other, "nieoczekiwany wynik dołączenia"),
        }
    }

    fn leave(&mut self, id: u64, code: RoomCode, slot: u8, now_ms: u64) {
        self.registry.leave(code, slot);
        if let Some(seats) = self.seats.get_mut(&code) {
            seats[slot as usize] = None;
        }
        if let Some(session) = self.sessions.get_mut(&id) {
            session.place = None;
            session.roomless_since_ms = Some(now_ms);
        }
        if let Some(room) = self.rooms.get_mut(&code) {
            let out = room.detach(slot, now_ms);
            self.dispatch(code, out);
        }
    }

    fn on_datagram(&mut self, id: u64, bytes: &[u8], now_ms: u64) {
        let Some(session) = self.sessions.get_mut(&id) else {
            return;
        };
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
        // Datagramy odrzucone przez limit tempa nie liczą się jako ruch —
        // powódź nie może kupować sobie prawa do trzymania permitu.
        session.last_activity_ms = now_ms;
        let Some((code, slot)) = session.place else {
            return;
        };
        if bytes.first() != Some(&DG_INPUT) {
            return;
        }
        match decode_input(bytes) {
            Ok(datagram) => {
                if let Some(room) = self.rooms.get_mut(&code) {
                    if room.is_attached(slot) {
                        room.on_input(slot, datagram);
                        room.mark_input(slot, now_ms);
                    }
                }
            }
            Err(error) => tracing::trace!(id, error = %error, "zniekształcony datagram wejścia"),
        }
    }

    fn on_disconnect(&mut self, id: u64, now_ms: u64) {
        let Some(session) = self.sessions.remove(&id) else {
            return;
        };
        if let Some((code, slot)) = session.place {
            if let Some(seats) = self.seats.get_mut(&code) {
                seats[slot as usize] = None;
            }
            if let Some(room) = self.rooms.get_mut(&code) {
                let out = room.mark_disconnected(slot, now_ms);
                self.dispatch(code, out);
            }
        }
    }

    pub fn step(&mut self, now_ms: u64) {
        let codes: Vec<RoomCode> = self.rooms.keys().copied().collect();
        for code in codes {
            let (out, silent, freed) = if let Some(room) = self.rooms.get_mut(&code) {
                let mut out = room.step(now_ms);
                // Rejestr liczy rezerwacje osobno od pokoju. W lobby nikt nie
                // czeka na spóźnialskiego, więc miejsce wraca do puli — inaczej
                // pokój widzi jednego gracza, a rejestr dwóch i nikt nie wejdzie.
                let freed: Vec<u8> = room.take_newly_gone();
                let freed = if room.phase() == RoomPhase::Lobby {
                    for slot in &freed {
                        room.release_slot(*slot);
                    }
                    // Zwolnienie slotu zmienia obsadzenie pokoju. Bez tego
                    // odświeżenia host zostaje na ekranie peer-gone, z którego
                    // w lobby nie ma wyjścia: ContinueSolo daje BadRequest.
                    if !freed.is_empty() {
                        out.extend(room.room_updates());
                    }
                    freed
                } else {
                    Vec::new()
                };
                let silent = self
                    .seats
                    .get(&code)
                    .map(|seats| {
                        seats
                            .iter()
                            .enumerate()
                            .filter_map(|(slot, id)| id.filter(|_| !room.is_attached(slot as u8)))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                (out, silent, freed)
            } else {
                (Vec::new(), Vec::new(), Vec::new())
            };
            if !out.is_empty() {
                self.dispatch(code, out);
            }
            for slot in freed {
                self.registry.leave(code, slot);
            }
            for id in silent {
                if let Some(session) = self.sessions.get_mut(&id) {
                    session.place = None;
                }
                if let Some(seats) = self.seats.get_mut(&code) {
                    for seat in seats.iter_mut() {
                        if *seat == Some(id) {
                            *seat = None;
                        }
                    }
                }
                self.close_session(id);
            }
        }
        let orphaned: Vec<RoomCode> = self
            .seats
            .iter()
            .filter(|(_, seats)| seats.iter().all(Option::is_none))
            .filter(|(code, _)| {
                self.rooms
                    .get(code)
                    .is_some_and(|room| room.everyone_gone(now_ms, self.opts.reconnect_grace_ms))
            })
            .map(|(code, _)| *code)
            .collect();
        for code in orphaned {
            self.close_room(code, ErrorCode::RoomClosed);
            for slot in 0..MAX_SLOTS as u8 {
                self.registry.leave(code, slot);
            }
        }
        for code in self.registry.sweep(now_ms, self.opts.room_ttl_ms) {
            self.close_room(code, ErrorCode::RoomClosed);
        }
        self.sweep_roomless_sessions(now_ms);
        self.sweep_seated_sessions(now_ms);
    }

    /// Zamyka sesje siedzące na slocie, ale bezczynne poza fazą Playing.
    /// Kontrola ciszy pokoju obejmuje wyłącznie trwającą rozgrywkę, sweep
    /// sesji bez pokoju pomija posadzonych, a pokój, który raz był pełny, nie
    /// podlega TTL. Bez tego przeglądu keepalive QUIC pozwalałby parze
    /// siedzącej w lobby albo po przegranej trzymać permity bezterminowo.
    fn sweep_seated_sessions(&mut self, now_ms: u64) {
        let ttl_ms = self.opts.seated_idle_ttl_ms;
        let expired: Vec<(u64, RoomCode, u8)> = self
            .sessions
            .iter()
            .filter(|(_, session)| !session.closing)
            .filter(|(_, session)| now_ms.saturating_sub(session.last_activity_ms) >= ttl_ms)
            .filter_map(|(id, session)| session.place.map(|(code, slot)| (*id, code, slot)))
            .filter(|(_, code, _)| {
                self.rooms
                    .get(code)
                    .is_none_or(|room| room.phase() != RoomPhase::Playing)
            })
            .collect();
        for (id, code, slot) in expired {
            tracing::info!(
                id,
                "posadzona sesja przekroczyła limit bezczynności poza grą"
            );
            // Wyjście musi być tak samo nieodwracalne jak `Leave`. Samo
            // zamknięcie transportu zostawiłoby token i rezerwację, a klient
            // wraca automatycznie po ćwierć sekundy i odnawia stempel — limit
            // byłby martwy, a permit zajęty bezterminowo.
            self.leave(id, code, slot, now_ms);
            // `detach` niesie tylko `Peer::Left`, a zwolnienie miejsca zmienia
            // obsadzenie. Drugi gracz w lobby ma dostać ten sam sygnał co przy
            // wygaśnięciu karencji.
            let refresh = self
                .rooms
                .get(&code)
                .filter(|room| room.phase() == RoomPhase::Lobby)
                .map(|room| room.room_updates())
                .unwrap_or_default();
            self.dispatch(code, refresh);
            self.close_session(id);
        }
    }

    /// Zamyka sesje, które przeszły handshake, ale nie siedzą w żadnym pokoju.
    /// Kontrola ciszy huba iteruje wyłącznie po miejscach w pokojach, a
    /// watchdog ramek w `session` po pierwszej pełnej ramce nie ma już żadnego
    /// deadline'u — bez tego przeglądu klient z keepalive trzymałby permit
    /// z `MAX_ACTIVE_CONNECTIONS` bezterminowo.
    fn sweep_roomless_sessions(&mut self, now_ms: u64) {
        let ttl_ms = self.opts.roomless_ttl_ms;
        let mut expired = Vec::new();
        for (id, session) in &mut self.sessions {
            if session.closing || !session.hello || session.place.is_some() {
                continue;
            }
            // `place` bywa zerowane także poza `leave` — na przykład przy
            // zamknięciu pokoju, gdzie nie ma pod ręką zegara. Wtedy
            // odliczanie startuje od najbliższego kroku.
            let since = *session.roomless_since_ms.get_or_insert(now_ms);
            if now_ms.saturating_sub(since) >= ttl_ms {
                expired.push(*id);
            }
        }
        for id in expired {
            tracing::info!(id, "sesja bez pokoju przekroczyła limit bezczynności");
            self.close_session(id);
        }
    }

    fn close_room(&mut self, code: RoomCode, reason: ErrorCode) {
        if let Some(seats) = self.seats.remove(&code) {
            for seat in seats.into_iter().flatten() {
                self.send_msg(
                    seat,
                    &ServerMessage::Error {
                        code: reason.as_u8(),
                    },
                );
                if let Some(session) = self.sessions.get_mut(&seat) {
                    session.place = None;
                }
            }
        }
        self.rooms.remove(&code);
    }

    pub async fn run(opts: ServerOptions, rx: Receiver<HubCommand>) {
        let start = tokio::time::Instant::now();
        Hub::run_with(opts, rx, simulation_ticker(), move || {
            start.elapsed().as_millis() as u64
        })
        .await
    }

    /// Pętla aktora ze wstrzykniętym zegarem i tickerem. Rozdzielenie istnieje
    /// dla testu: bez kontroli nad obydwoma nie da się odtworzyć stallu pętli.
    async fn run_with<C: Fn() -> u64>(
        opts: ServerOptions,
        mut rx: Receiver<HubCommand>,
        mut ticker: tokio::time::Interval,
        clock: C,
    ) {
        let mut hub = Hub::new(opts, 0x5EED_1990);
        loop {
            tokio::select! {
                cmd = rx.recv() => match cmd {
                    // Stempel czytamy dopiero po rozstrzygnięciu `select!`.
                    // Odczyt sprzed oczekiwania postarza wejście o cały czas
                    // spędzony w pętli, a kontrola ciszy mierzy właśnie ten
                    // stempel wobec świeżego `now` z kroku.
                    Some(cmd) => hub.handle(cmd, clock()),
                    None => break,
                },
                _ = ticker.tick() => {
                    // Po stallu w kolejce leżą wejścia wysłane w trakcie
                    // przerwy. Krok pilnuje ciszy, więc musi je najpierw
                    // zobaczyć — inaczej świeży `now` spotyka stemple sprzed
                    // przerwy i rozłącza wszystkich naraz. Drenaż jest
                    // ograniczony pojemnością kolejki, żeby powódź komend nie
                    // zagłodziła samego kroku.
                    for _ in 0..HUB_QUEUE_CAPACITY {
                        match rx.try_recv() {
                            Ok(cmd) => hub.handle(cmd, clock()),
                            Err(_) => break,
                        }
                    }
                    hub.step(clock());
                }
            }
        }
    }
}

/// Ticker kroków symulacji.
fn simulation_ticker() -> tokio::time::Interval {
    let mut ticker = tokio::time::interval(std::time::Duration::from_micros(TICK_INTERVAL_US));
    // `Burst` odtworzyłby po stallu wszystkie zaległe ticki jeden po drugim —
    // dwie sekundy przerwy to około 119 kroków bez oddechu dla sesji. Zmierzony
    // szczyt to 30 wiadomości reliable na okno, a [`EGRESS_QUEUE_CAPACITY`]
    // wynosi 32 i `Hub::send` zamyka sesję już przy `capacity() <= 1`, czyli
    // przy 31 wiadomościach. Zapas jednej wiadomości jest za cienki, więc
    // wybieramy `Skip`: po stallu symulacja płynie dalej od bieżącej chwili,
    // świadomie nie nadrabiając zaległego czasu gry.
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ticker
}

/// Ziarno symulacji zależne od kodu pokoju — dwa pokoje z tym samym kodem
/// serwera nie dostaną identycznego przebiegu spawnów.
fn code_seed(code: RoomCode) -> u32 {
    code.as_bytes().iter().fold(0x811C_9DC5u32, |acc, byte| {
        (acc ^ u32::from(*byte)).wrapping_mul(0x0100_0193)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ServerOptions;
    use tank_core::proto::messages::{
        decode_server, encode_client, PeerEvent, RoomCodeBytes, ServerMessage,
    };
    use tank_core::proto::{ErrorCode, PROTOCOL_VERSION};
    use tokio::sync::mpsc;

    struct Client {
        rx: mpsc::Receiver<Egress>,
    }

    fn connect(hub: &mut Hub, id: u64, now_ms: u64) -> Client {
        let (tx, rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id, egress: tx }, now_ms);
        hub.handle(
            HubCommand::Reliable {
                id,
                bytes: encode_client(&ClientMessage::Hello {
                    version: PROTOCOL_VERSION,
                    token: None,
                }),
            },
            now_ms,
        );
        Client { rx }
    }

    fn connect_with_token(hub: &mut Hub, id: u64, token: SessionToken, now_ms: u64) -> Client {
        let (tx, rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id, egress: tx }, now_ms);
        hub.handle(
            HubCommand::Reliable {
                id,
                bytes: encode_client(&ClientMessage::Hello {
                    version: PROTOCOL_VERSION,
                    token: Some(token),
                }),
            },
            now_ms,
        );
        Client { rx }
    }

    // `Egress::Reliable` zawiera pełną ramkę strumienia; fixture zdejmuje
    // prefiks długości, zanim przekaże ładunek do dekodera wiadomości.
    fn decode_reliable(bytes: &[u8]) -> Option<ServerMessage> {
        let [hi, lo, payload @ ..] = bytes else {
            return None;
        };
        let len = u16::from_be_bytes([*hi, *lo]) as usize;
        (payload.len() == len)
            .then(|| decode_server(payload).ok())
            .flatten()
    }

    fn receive(k: &mut Client) -> Vec<ServerMessage> {
        let mut out = Vec::new();
        while let Ok(e) = k.rx.try_recv() {
            match e {
                Egress::Reliable(bytes) => {
                    if let Some(msg) = decode_reliable(&bytes) {
                        out.push(msg);
                    }
                }
                Egress::Datagram(bytes) => {
                    if let Ok(msg) = decode_server(&bytes) {
                        out.push(msg);
                    }
                }
                Egress::Close => {}
            }
        }
        out
    }

    /// Opróżnia kolejkę i mówi, czy trafił się w niej terminalny `Close`.
    fn saw_close(k: &mut Client) -> bool {
        let mut closed = false;
        while let Ok(egress) = k.rx.try_recv() {
            closed |= matches!(egress, Egress::Close);
        }
        closed
    }

    fn room_code_from(msgs: &[ServerMessage]) -> RoomCodeBytes {
        msgs.iter()
            .find_map(|m| match m {
                ServerMessage::Room { code, .. } => Some(*code),
                _ => None,
            })
            .expect("brak wiadomości Room")
    }

    fn welcome_from(msgs: &[ServerMessage]) -> (SessionToken, u8) {
        msgs.iter()
            .find_map(|m| match m {
                ServerMessage::Welcome { token, slot, .. } => Some((*token, *slot)),
                _ => None,
            })
            .expect("brak wiadomości Welcome")
    }

    fn start_room(hub: &mut Hub) -> (Client, Client, RoomCode, SessionToken) {
        let mut a = connect(hub, 1, 0);
        let _ = receive(&mut a);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut a));
        let code = RoomCode::parse(&code_bytes).unwrap();
        let mut b = connect(hub, 2, 0);
        let (token_b, _) = welcome_from(&receive(&mut b));
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Start),
            },
            0,
        );
        let _ = (receive(&mut a), receive(&mut b));
        (a, b, code, token_b)
    }

    /// Jak `start_room`, ale oddaje tokeny obu graczy — testy powrotu muszą
    /// móc wskrzesić dowolny slot, nie tylko gościa.
    fn start_room_with_tokens(
        hub: &mut Hub,
    ) -> (Client, Client, RoomCode, [SessionToken; MAX_SLOTS]) {
        let mut a = connect(hub, 1, 0);
        let (token_a, _) = welcome_from(&receive(&mut a));
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut a));
        let code = RoomCode::parse(&code_bytes).unwrap();
        let mut b = connect(hub, 2, 0);
        let (token_b, _) = welcome_from(&receive(&mut b));
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Start),
            },
            0,
        );
        let _ = (receive(&mut a), receive(&mut b));
        (a, b, code, [token_a, token_b])
    }

    /// `Room` znaczy dla klienta „jesteś w lobby". W trwającej grze nie może
    /// dostać go nikt: aktywnemu zabrałby rozgrywkę z ekranu, a wracającemu
    /// dane pokoju niesie już `Welcome` razem z `Full`.
    #[test]
    fn reconnect_w_trakcie_gry_nie_przerzuca_aktywnego_gracza_do_lobby() {
        for returning in 0..MAX_SLOTS as u8 {
            let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
            let (mut a, mut b, _code, tokens) = start_room_with_tokens(&mut hub);
            let (returning_id, active) = if returning == 0 {
                (1u64, &mut b)
            } else {
                (2u64, &mut a)
            };
            hub.handle(HubCommand::Disconnect { id: returning_id }, 10);
            let _ = receive(active);

            let mut back = connect_with_token(
                &mut hub,
                100 + returning_id,
                tokens[usize::from(returning)],
                1_000,
            );

            let returned = receive(&mut back);
            assert!(
                returned.iter().any(|m| matches!(m, ServerMessage::Full(_))),
                "wracający na slot {returning} nie dostał pełnego stanu"
            );
            assert!(
                !returned
                    .iter()
                    .any(|m| matches!(m, ServerMessage::Room { .. })),
                "wracający na slot {returning} zjechał do lobby przed pełnym stanem"
            );
            assert!(
                !receive(active)
                    .iter()
                    .any(|m| matches!(m, ServerMessage::Room { .. })),
                "aktywny gracz dostał Room w trakcie gry, gdy wracał slot {returning}"
            );
        }
    }

    /// Zegar sterowany z testu. Wirtualny czas tokio napędza ticker, a ten
    /// licznik gra rolę zegara ściennego huba — dzięki temu test może rozjechać
    /// jedno z drugim tak, jak robi to stall pętli na prawdziwej maszynie.
    fn test_clock() -> (
        std::sync::Arc<std::sync::atomic::AtomicU64>,
        impl Fn() -> u64,
    ) {
        let cell = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let reader = cell.clone();
        (cell, move || {
            reader.load(std::sync::atomic::Ordering::SeqCst)
        })
    }

    async fn settle() {
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
    }

    fn drain(rx: &mut mpsc::Receiver<Egress>) -> Vec<ServerMessage> {
        let mut out = Vec::new();
        while let Ok(egress) = rx.try_recv() {
            if let Egress::Reliable(bytes) = egress {
                if let Some(msg) = decode_reliable(&bytes) {
                    out.push(msg);
                }
            }
        }
        out
    }

    /// Stall pętli rozjeżdżał stempel wejścia z chwilą kroku: `now_ms` czytany
    /// przed `select!` postarzał komendę o cały czas przerwy, a krok mierzył
    /// ten stempel świeżym zegarem. Efektem była fala rozłączeń wszystkich
    /// grających naraz — mimo że klienci przez całą przerwę wysyłali wejścia.
    #[tokio::test(start_paused = true)]
    async fn stall_petli_nie_rozlacza_grajacych() {
        let (clock, reader) = test_clock();
        let (tx, rx) = mpsc::channel(HUB_QUEUE_CAPACITY);
        let (egress_a, mut rx_a) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        let (egress_b, mut rx_b) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        // Ticker odzywa się wyłącznie na jawne `advance` — krok huba ma paść
        // dokładnie tam, gdzie chce test.
        let ticker = tokio::time::interval(std::time::Duration::from_secs(3600));
        let hub = tokio::spawn(Hub::run_with(
            ServerOptions::from_map(|_| None).unwrap(),
            rx,
            ticker,
            reader,
        ));

        let hello = |id: u64| HubCommand::Reliable {
            id,
            bytes: encode_client(&ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: None,
            }),
        };
        tx.send(HubCommand::Connect {
            id: 1,
            egress: egress_a,
        })
        .await
        .unwrap();
        tx.send(hello(1)).await.unwrap();
        tx.send(HubCommand::Reliable {
            id: 1,
            bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
        })
        .await
        .unwrap();
        settle().await;
        let code = room_code_from(&drain(&mut rx_a));

        tx.send(HubCommand::Connect {
            id: 2,
            egress: egress_b,
        })
        .await
        .unwrap();
        tx.send(hello(2)).await.unwrap();
        tx.send(HubCommand::Reliable {
            id: 2,
            bytes: encode_client(&ClientMessage::JoinRoom { code }),
        })
        .await
        .unwrap();
        tx.send(HubCommand::Reliable {
            id: 1,
            bytes: encode_client(&ClientMessage::Start),
        })
        .await
        .unwrap();
        settle().await;
        let _ = (drain(&mut rx_a), drain(&mut rx_b));

        // Pętla stoi 3,5 s. Obaj klienci przez ten czas wysyłają wejścia —
        // komendy czekają w kolejce, a nie w przeszłości.
        clock.store(3_500, std::sync::atomic::Ordering::SeqCst);
        let input =
            tank_core::proto::input::encode_input(&tank_core::proto::input::InputDatagram {
                tick: 0,
                frames: [tank_core::proto::input::InputFrame::default();
                    tank_core::proto::input::REDUNDANCY],
            });
        for id in [1, 2] {
            tx.send(HubCommand::Datagram {
                id,
                bytes: input.clone(),
            })
            .await
            .unwrap();
        }
        settle().await;

        tokio::time::advance(std::time::Duration::from_secs(3_601)).await;
        settle().await;

        for (label, egress) in [("host", &mut rx_a), ("gość", &mut rx_b)] {
            let disconnects = drain(egress)
                .iter()
                .filter(|m| {
                    matches!(
                        m,
                        ServerMessage::Peer {
                            event: PeerEvent::Disconnected,
                            ..
                        }
                    )
                })
                .count();
            assert_eq!(
                disconnects, 0,
                "stall pętli rozłączył grających — zobaczył to {label}"
            );
        }
        hub.abort();
    }

    /// Po stallu ticker nie może odtwarzać zaległych kroków: seria ticków
    /// back-to-back zalewa kolejkę egress i zamyka sesje. Jeden natychmiastowy
    /// tick jest w porządku, drugi musi już poczekać na kolejny okres.
    #[tokio::test(start_paused = true)]
    async fn ticker_po_stallu_nie_odtwarza_zaleglych_tickow() {
        let interval = std::time::Duration::from_micros(TICK_INTERVAL_US);
        let start = tokio::time::Instant::now();
        let mut ticker = simulation_ticker();
        // Tick startowy jest natychmiastowy — od niego liczy się reszta.
        ticker.tick().await;

        // Stall wart 120 okresów, czyli około dwóch sekund.
        tokio::time::advance(interval * 120).await;
        ticker.tick().await;
        assert_eq!(
            tokio::time::Instant::now(),
            start + interval * 120,
            "pierwszy tick po stallu ma być natychmiastowy"
        );

        ticker.tick().await;
        assert!(
            tokio::time::Instant::now() > start + interval * 120,
            "drugi tick po stallu poszedł natychmiast — ticker odtwarza zaległości zamiast je pomijać"
        );
    }

    #[test]
    fn handshake_daje_welcome_z_tokenem() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = connect(&mut hub, 1, 0);
        let msgs = receive(&mut a);
        assert!(
            matches!(msgs.first(), Some(ServerMessage::Welcome { version, .. }) if *version == PROTOCOL_VERSION)
        );
    }

    #[test]
    fn zla_wersja_konczy_sesje_bledem() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, mut rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Hello {
                    version: PROTOCOL_VERSION + 1,
                    token: None,
                }),
            },
            0,
        );
        let mut saw_error = false;
        let mut saw_close = false;
        while let Ok(e) = rx.try_recv() {
            match e {
                Egress::Reliable(b) => {
                    if let Some(ServerMessage::Error { code }) = decode_reliable(&b) {
                        saw_error = code == ErrorCode::VersionMismatch.as_u8();
                    }
                }
                Egress::Close => saw_close = true,
                _ => {}
            }
        }
        assert!(saw_error && saw_close);
    }

    /// Gałąź co-opu zmieniła format migawki niekompatybilnie (pancerz, właściciel
    /// pocisku, licznik wrogów). Klient sprzed tej zmiany deklaruje wersję 1 i
    /// musi dostać `VersionMismatch` — inaczej handshake przechodzi, a gracz
    /// ogląda planszę bez migawek, bo każdy datagram cicho ląduje w koszu.
    #[test]
    fn klient_starego_protokolu_dostaje_version_mismatch() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, mut rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Hello {
                    version: 1,
                    token: None,
                }),
            },
            0,
        );
        let mut saw_error = false;
        while let Ok(e) = rx.try_recv() {
            if let Egress::Reliable(b) = e {
                if let Some(ServerMessage::Error { code }) = decode_reliable(&b) {
                    saw_error = code == ErrorCode::VersionMismatch.as_u8();
                }
            }
        }
        assert!(
            saw_error,
            "serwer przyjął klienta protokołu 1 zamiast odesłać VersionMismatch"
        );
    }

    #[test]
    fn version_mismatch_ignoruje_pozniejsze_komendy_z_fifo() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        for msg in [
            ClientMessage::Hello {
                version: PROTOCOL_VERSION + 1,
                token: None,
            },
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: None,
            },
            ClientMessage::CreateRoom { stage_index: 0 },
            ClientMessage::JoinRoom { code: *b"ZZZZ" },
        ] {
            hub.handle(
                HubCommand::Reliable {
                    id: 1,
                    bytes: encode_client(&msg),
                },
                0,
            );
        }

        assert_eq!(hub.rooms_len(), 0);
        let mut client = Client { rx };
        let msgs = receive(&mut client);
        assert!(!msgs.iter().any(|msg| matches!(
            msg,
            ServerMessage::Welcome { .. } | ServerMessage::Room { .. }
        )));
    }

    #[test]
    fn bad_request_przed_hello_ignoruje_pozniejsze_komendy_z_fifo() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        for msg in [
            ClientMessage::CreateRoom { stage_index: 0 },
            ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token: None,
            },
            ClientMessage::CreateRoom { stage_index: 0 },
            ClientMessage::JoinRoom { code: *b"ZZZZ" },
        ] {
            hub.handle(
                HubCommand::Reliable {
                    id: 1,
                    bytes: encode_client(&msg),
                },
                0,
            );
        }

        assert_eq!(hub.rooms_len(), 0);
        let mut client = Client { rx };
        let msgs = receive(&mut client);
        assert!(!msgs.iter().any(|msg| matches!(
            msg,
            ServerMessage::Welcome { .. } | ServerMessage::Room { .. }
        )));
    }

    #[test]
    fn create_room_waliduje_gorna_granice_stage_index() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut client = connect(&mut hub, 1, 0);
        let _ = receive(&mut client);

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom {
                    stage_index: tank_core::constants::STAGE_COUNT as u8,
                }),
            },
            0,
        );
        assert_eq!(hub.rooms_len(), 0);
        assert!(receive(&mut client).iter().any(
            |msg| matches!(msg, ServerMessage::Error { code } if *code == ErrorCode::BadRequest.as_u8())
        ));

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom {
                    stage_index: tank_core::constants::STAGE_COUNT as u8 - 1,
                }),
            },
            0,
        );
        assert_eq!(hub.rooms_len(), 1);
    }

    #[test]
    fn set_stage_z_nadmiarowym_bajtem_jest_terminalny_i_bez_skutkow() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut client = connect(&mut hub, 1, 0);
        let _ = receive(&mut client);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code = RoomCode::parse(&room_code_from(&receive(&mut client))).unwrap();
        let mut malformed = encode_client(&ClientMessage::SetStage { stage_index: 7 });
        malformed.push(0);

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: malformed,
            },
            1,
        );

        assert_eq!(hub.rooms.get(&code).unwrap().stage_index, 0);
        let mut saw_bad_request = false;
        let mut saw_close = false;
        while let Ok(egress) = client.rx.try_recv() {
            match egress {
                Egress::Reliable(bytes) => {
                    saw_bad_request |= matches!(
                        decode_reliable(&bytes),
                        Some(ServerMessage::Error { code })
                            if code == ErrorCode::BadRequest.as_u8()
                    );
                }
                Egress::Close => saw_close = true,
                Egress::Datagram(_) => {}
            }
        }
        assert!(saw_bad_request);
        assert!(saw_close);
        assert!(hub.sessions.get(&1).is_some_and(|session| session.closing));
    }

    #[test]
    fn pelna_kolejka_egress_zamyka_wolna_sesje() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (tx, mut rx) = mpsc::channel(EGRESS_QUEUE_CAPACITY);
        hub.handle(HubCommand::Connect { id: 1, egress: tx }, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Hello {
                    version: PROTOCOL_VERSION,
                    token: None,
                }),
            },
            0,
        );

        // Welcome zajmuje jeden slot; błędy wypełniają kolejkę do miejsca
        // zarezerwowanego na terminalny Close.
        for _ in 0..EGRESS_QUEUE_CAPACITY - 2 {
            hub.handle(
                HubCommand::Reliable {
                    id: 1,
                    bytes: encode_client(&ClientMessage::SetStage { stage_index: 0 }),
                },
                0,
            );
        }
        // Ruch stratny nie może zużyć rezerwy sterującej.
        hub.send(1, Egress::Datagram(vec![tank_core::proto::DG_SNAPSHOT]));
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::SetStage { stage_index: 0 }),
            },
            0,
        );

        let mut saw_close = false;
        while let Ok(egress) = rx.try_recv() {
            saw_close |= matches!(egress, Egress::Close);
        }
        assert!(saw_close, "kolejka musi zachować miejsce na Close");

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        assert_eq!(hub.rooms_len(), 0);
    }

    #[test]
    fn dwoje_graczy_trafia_do_jednego_pokoju() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code = room_code_from(&receive(&mut a));

        let mut b = connect(&mut hub, 2, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code }),
            },
            0,
        );
        let msgs = receive(&mut b);
        assert!(msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::Room { peers: 2, .. })));
        // Założyciel dostaje informację o dołączeniu.
        assert!(receive(&mut a).iter().any(|m| matches!(
            m,
            ServerMessage::Peer {
                event: PeerEvent::Joined,
                ..
            }
        )));
    }

    #[test]
    fn room_po_joinie_i_set_stage_zawsze_niesie_slot_odbiorcy() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let created = receive(&mut host);
        let code = room_code_from(&created);
        assert!(created.iter().any(|msg| matches!(
            msg,
            ServerMessage::Room {
                slot: 0,
                peers: 1,
                ..
            }
        )));

        let mut guest = connect(&mut hub, 2, 0);
        let _ = receive(&mut guest);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code }),
            },
            0,
        );
        let host_after_join = receive(&mut host);
        let guest_after_join = receive(&mut guest);
        assert!(host_after_join.iter().any(|msg| matches!(
            msg,
            ServerMessage::Room {
                slot: 0,
                peers: 2,
                ..
            }
        )));
        assert!(guest_after_join.iter().any(|msg| matches!(
            msg,
            ServerMessage::Room {
                slot: 1,
                peers: 2,
                ..
            }
        )));

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::SetStage { stage_index: 7 }),
            },
            1,
        );
        for (recipient, expected_slot) in [(&mut host, 0), (&mut guest, 1)] {
            let messages = receive(recipient);
            assert!(messages.iter().any(|msg| matches!(
                msg,
                ServerMessage::Room {
                    stage_index: 7,
                    slot,
                    peers: 2,
                    ..
                } if *slot == expected_slot
            )));
        }
    }

    #[test]
    fn dolaczenie_do_nieistniejacego_pokoju_zwraca_blad() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::JoinRoom { code: *b"ZZZZ" }),
            },
            0,
        );
        assert!(receive(&mut a).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomNotFound.as_u8())
        ));
    }

    #[test]
    fn trzeci_gracz_dostaje_room_full() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code = room_code_from(&receive(&mut a));
        let mut b = connect(&mut hub, 2, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code }),
            },
            0,
        );
        let _ = receive(&mut b);
        // Trzeci klient trafia na komplet.
        let mut c = connect(&mut hub, 3, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 3,
                bytes: encode_client(&ClientMessage::JoinRoom { code }),
            },
            0,
        );
        assert!(receive(&mut c).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomFull.as_u8())
        ));
    }

    /// Po `Leave` w trakcie gry Registry zwalnia slot, ale pokój dawno wyszedł
    /// z Lobby. Wpuszczony tam gracz dostawał miejsce bez czołgu i bez żyć.
    #[test]
    fn join_do_pokoju_poza_lobby_jest_odrzucany_i_nie_zjada_slotu() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, _b, code, _) = start_room(&mut hub);
        let code_bytes = code.as_bytes();
        assert!(
            matches!(
                hub.rooms.get(&code).unwrap().phase(),
                crate::room::RoomPhase::Playing
            ),
            "fixture ma zostawić pokój w trakcie gry"
        );

        // Gracz ze slotu 1 wychodzi w trakcie gry — rezerwacja w Registry znika.
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::Leave),
            },
            10,
        );

        let mut c = connect(&mut hub, 3, 20);
        let _ = receive(&mut c);
        hub.handle(
            HubCommand::Reliable {
                id: 3,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            20,
        );

        assert!(
            receive(&mut c).iter().any(
                |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::GameInProgress.as_u8())
            ),
            "pokój poza Lobby musi odrzucić nowego gracza kodem trwającej gry"
        );
        assert_eq!(
            hub.seats.get(&code).unwrap(),
            &[Some(1), None],
            "odrzucony join nie może nikogo posadzić"
        );
        assert!(
            hub.sessions.get(&3).unwrap().place.is_none(),
            "odrzucony gracz nie może wyjść z komendy z miejscem w pokoju"
        );

        // Kolejna próba też ma dostać błąd — rezerwacja nie mogła zostać zżarta.
        let mut d = connect(&mut hub, 4, 30);
        let _ = receive(&mut d);
        hub.handle(
            HubCommand::Reliable {
                id: 4,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            30,
        );
        assert!(
            receive(&mut d).iter().any(
                |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::GameInProgress.as_u8())
            ),
            "druga próba dołączenia też musi zostać odrzucona"
        );
        assert!(
            !hub.registry.get_mut(code).unwrap().slots[1].taken,
            "odrzucony join zawiesił slot w rejestrze"
        );
    }

    #[test]
    fn step_rozsyla_migawki_obu_graczom() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code = room_code_from(&receive(&mut a));
        let mut b = connect(&mut hub, 2, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code }),
            },
            0,
        );
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Start),
            },
            0,
        );
        let _ = (receive(&mut a), receive(&mut b));

        for _ in 0..4 {
            hub.step(0);
        }
        let count_snapshots = |k: &mut Client| {
            let mut n = 0;
            while let Ok(e) = k.rx.try_recv() {
                if let Egress::Datagram(b) = e {
                    if b[0] == tank_core::proto::DG_SNAPSHOT {
                        n += 1;
                    }
                }
            }
            n
        };
        assert_eq!(count_snapshots(&mut a), 2);
        assert_eq!(count_snapshots(&mut b), 2);
    }

    #[test]
    fn limit_tempa_odrzuca_powodz_datagramow() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let _a = connect(&mut hub, 1, 0);
        let dg = tank_core::proto::input::encode_input(&tank_core::proto::input::InputDatagram {
            tick: 0,
            frames: [tank_core::proto::input::InputFrame::default();
                tank_core::proto::input::REDUNDANCY],
        });
        for _ in 0..DATAGRAM_RATE_LIMIT + 50 {
            hub.handle(
                HubCommand::Datagram {
                    id: 1,
                    bytes: dg.clone(),
                },
                500,
            );
        }
        assert_eq!(hub.dropped_datagrams(), 50);
        // Nowa sekunda — licznik startuje od zera.
        hub.handle(HubCommand::Datagram { id: 1, bytes: dg }, 1600);
        assert_eq!(hub.dropped_datagrams(), 50);
    }

    #[test]
    fn znieksztalcony_datagram_nie_wywraca_huba() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let _a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Datagram {
                id: 1,
                bytes: vec![0xFF, 0x00],
            },
            0,
        );
        hub.handle(
            HubCommand::Datagram {
                id: 1,
                bytes: Vec::new(),
            },
            0,
        );
        // Brak paniki to cały test; hub dalej odpowiada.
        assert_eq!(hub.rooms_len(), 0);
    }

    fn opts_z_krotkim_limitem_bez_pokoju() -> ServerOptions {
        ServerOptions::from_map(|k| (k == "TANK_ROOMLESS_TTL_MS").then(|| "1000".into())).unwrap()
    }

    /// Sesja po Hello, która nie weszła do żadnego pokoju, nie podlega
    /// kontroli ciszy huba — ta iteruje wyłącznie po miejscach w pokojach.
    #[test]
    fn sesja_po_hello_bez_pokoju_jest_zamykana_po_limicie() {
        let mut hub = Hub::new(opts_z_krotkim_limitem_bez_pokoju(), 1);
        let (mut player, _b, _code, _) = start_room(&mut hub);
        let mut idle = connect(&mut hub, 3, 0);
        let _ = saw_close(&mut idle);

        hub.step(999);
        assert!(
            !saw_close(&mut idle),
            "sesja bez pokoju została zamknięta przed limitem"
        );

        hub.step(1000);
        assert!(
            saw_close(&mut idle),
            "sesja po Hello bez pokoju przeżyła limit bezczynności"
        );
        assert!(
            !saw_close(&mut player),
            "gracz siedzący w pokoju nie podlega limitowi sesji bez pokoju"
        );
    }

    /// Po `Leave` sesja wraca do stanu bez pokoju i odliczanie startuje od nowa.
    #[test]
    fn sesja_po_leave_tez_podlega_limitowi_bez_pokoju() {
        let mut hub = Hub::new(opts_z_krotkim_limitem_bez_pokoju(), 1);
        let (_a, mut leaver, _code, _) = start_room(&mut hub);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::Leave),
            },
            100,
        );
        let _ = saw_close(&mut leaver);

        hub.step(1099);
        assert!(
            !saw_close(&mut leaver),
            "odliczanie po Leave musi startować od chwili wyjścia"
        );

        hub.step(1100);
        assert!(
            saw_close(&mut leaver),
            "sesja po Leave przeżyła limit bezczynności"
        );
    }

    /// Kontrola ciszy pokoju działa tylko w Playing, sweep bez pokoju pomija
    /// posadzonych, a pokój `ever_full` nie podlega TTL. Z keepalive QUIC para
    /// siedząca w lobby albo po przegranej trzymałaby permity bezterminowo.
    #[test]
    fn posadzona_sesja_bezczynna_poza_gra_jest_zamykana() {
        let opts =
            ServerOptions::from_map(|k| (k == "TANK_SEATED_IDLE_TTL_MS").then(|| "1000".into()))
                .unwrap();
        let mut hub = Hub::new(opts, 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut host));
        let mut guest = connect(&mut hub, 2, 0);
        let _ = receive(&mut guest);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        let _ = (saw_close(&mut host), saw_close(&mut guest));

        hub.step(999);
        assert!(
            !saw_close(&mut host),
            "posadzona sesja została zamknięta przed limitem"
        );

        hub.step(1_000);
        assert!(
            saw_close(&mut host),
            "bezczynna sesja w lobby przeżyła limit bezczynności"
        );
    }

    fn opts_z_krotkim_limitem_posadzonych() -> ServerOptions {
        ServerOptions::from_map(|k| (k == "TANK_SEATED_IDLE_TTL_MS").then(|| "1000".into()))
            .unwrap()
    }

    /// Samo zamknięcie transportu nie wystarczy: token i rezerwacja przeżywają,
    /// a klient planu C wraca automatycznie po ćwierć sekundy i odnawia stempel
    /// bezczynności. Uczciwy klient AFK z zapauzowaną grą i otwartą kartą
    /// trzymałby tak permit w nieskończoność, a limit byłby martwy.
    #[test]
    fn sweep_posadzonej_sesji_jest_terminalny() {
        let mut hub = Hub::new(opts_z_krotkim_limitem_posadzonych(), 1);
        let (mut a, mut b, code, tokens) = start_room_with_tokens(&mut hub);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::TogglePause),
            },
            0,
        );
        let _ = (saw_close(&mut a), saw_close(&mut b));

        hub.step(1_000);

        assert!(
            hub.registry.reconnect(tokens[0]).is_none(),
            "token wyrzuconej sesji dalej otwiera slot"
        );
        let mut returning = connect_with_token(&mut hub, 11, tokens[0], 1_250);
        let _ = receive(&mut returning);
        assert!(
            hub.sessions
                .get(&11)
                .is_some_and(|session| session.place.is_none()),
            "wyrzucona sesja wróciła na slot starym tokenem"
        );
        assert_eq!(
            hub.seats.get(&code).map(|seats| seats[0]),
            Some(None),
            "miejsce po wyrzuconej sesji zostało zajęte"
        );
    }

    /// Drugi gracz musi dostać spójny sygnał. W lobby jest nim `Peer::Left`
    /// plus odświeżone obsadzenie — tak samo jak przy wygaśnięciu karencji.
    #[test]
    fn sweep_posadzonej_sesji_melduje_odejscie_drugiemu_graczowi() {
        let mut hub = Hub::new(opts_z_krotkim_limitem_posadzonych(), 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut host));
        let mut guest = connect(&mut hub, 2, 0);
        let _ = receive(&mut guest);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        // Host żyje, gość milczy — limit dosięga wyłącznie gościa.
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::SetStage { stage_index: 3 }),
            },
            900,
        );
        let _ = receive(&mut host);

        hub.step(1_000);

        let msgs = receive(&mut host);
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::Peer {
                    slot: 1,
                    event: PeerEvent::Left
                }
            )),
            "host nie poznał odejścia bezczynnego gościa"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::Room {
                    slot: 0,
                    peers: 1,
                    ..
                }
            )),
            "host nie dostał odświeżonego obsadzenia pokoju"
        );
        assert!(
            !saw_close(&mut host),
            "limit zabrał aktywnego hosta razem z gościem"
        );
    }

    /// W trakcie gry o rozłączeniu decyduje kontrola ciszy pokoju. Limit
    /// bezczynności sesji nie może jej wyprzedzić i zabrać grającemu połączenia.
    #[test]
    fn limit_bezczynnosci_nie_dotyka_sesji_w_trakcie_gry() {
        let opts =
            ServerOptions::from_map(|k| (k == "TANK_SEATED_IDLE_TTL_MS").then(|| "1000".into()))
                .unwrap();
        let mut hub = Hub::new(opts, 1);
        let (mut a, mut b, _code, _) = start_room(&mut hub);
        let _ = (saw_close(&mut a), saw_close(&mut b));

        hub.step(1_500);

        assert!(
            !saw_close(&mut a) && !saw_close(&mut b),
            "limit bezczynności zabrał sesję w trakcie gry"
        );
    }

    /// Ruch aplikacyjny odsuwa limit. Sam keepalive QUIC nie dociera do huba,
    /// więc nie może przedłużać życia sesji w nieskończoność.
    #[test]
    fn ruch_klienta_odswieza_limit_bezczynnosci_posadzonej_sesji() {
        let opts =
            ServerOptions::from_map(|k| (k == "TANK_SEATED_IDLE_TTL_MS").then(|| "1000".into()))
                .unwrap();
        let mut hub = Hub::new(opts, 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let _ = saw_close(&mut host);

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::SetStage { stage_index: 2 }),
            },
            900,
        );
        hub.step(1_000);

        assert!(
            !saw_close(&mut host),
            "ruch aplikacyjny nie odsunął limitu bezczynności"
        );
    }

    #[test]
    fn sweep_zamyka_pokoj_po_ttl() {
        let opts =
            ServerOptions::from_map(|k| (k == "TANK_ROOM_TTL_MS").then(|| "1000".into())).unwrap();
        let mut hub = Hub::new(opts, 1);
        let mut a = connect(&mut hub, 1, 0);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let _ = receive(&mut a);
        assert_eq!(hub.rooms_len(), 1);
        hub.step(2000);
        assert_eq!(hub.rooms_len(), 0);
        assert!(receive(&mut a).iter().any(
            |m| matches!(m, ServerMessage::Error { code } if *code == ErrorCode::RoomClosed.as_u8())
        ));
    }

    #[test]
    fn disconnect_zachowuje_token_a_reconnect_wraca_na_dokladny_slot() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (mut a, _b, code, token_b) = start_room(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 2 }, 10);
        assert_eq!(hub.registry.reconnect(token_b), Some((code, 1)));
        let disconnected = receive(&mut a);
        assert!(disconnected.iter().any(|m| matches!(
            m,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Disconnected
            }
        )));

        let mut returned = connect_with_token(&mut hub, 22, token_b, 59_999);
        let msgs = receive(&mut returned);
        assert!(msgs.iter().any(|m| matches!(
            m,
            ServerMessage::Welcome { token, slot: 1, .. } if *token == token_b
        )));
        assert!(msgs.iter().any(|m| matches!(m, ServerMessage::Full(_))));
        assert!(msgs.iter().any(|m| matches!(
            m,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Reconnected
            }
        )));
        assert!(matches!(
            hub.rooms.get(&code).unwrap().phase(),
            crate::room::RoomPhase::Paused
        ));
    }

    #[test]
    fn ten_sam_token_terminalnie_zastepuje_aktywna_sesje() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, mut old, code, token_b) = start_room(&mut hub);
        let mut replacement = connect_with_token(&mut hub, 22, token_b, 100);
        let mut old_closed = false;
        while let Ok(egress) = old.rx.try_recv() {
            old_closed |= matches!(egress, Egress::Close);
        }
        assert!(old_closed);
        let msgs = receive(&mut replacement);
        assert_eq!(welcome_from(&msgs), (token_b, 1));
        assert_eq!(hub.seats.get(&code).unwrap()[1], Some(22));
        assert!(hub
            .sessions
            .get(&2)
            .is_some_and(|s| s.closing && s.place.is_none()));

        hub.handle(HubCommand::Disconnect { id: 2 }, 101);
        assert_eq!(hub.seats.get(&code).unwrap()[1], Some(22));
        assert!(hub.rooms.get(&code).unwrap().is_attached(1));
    }

    #[test]
    fn gone_na_granicy_blokuje_pozny_reconnect() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (mut a, _b, code, token_b) = start_room(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        let _ = receive(&mut a);
        hub.step(60_000);
        assert!(receive(&mut a).iter().any(|m| matches!(
            m,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Gone
            }
        )));

        let mut late = connect_with_token(&mut hub, 22, token_b, 60_000);
        let (_, slot) = welcome_from(&receive(&mut late));
        assert_eq!(slot, 0, "późny token nie może odzyskać slotu 1");
        assert_eq!(hub.seats.get(&code).unwrap()[1], None);
    }

    #[test]
    fn tylko_poprawny_zaakceptowany_datagram_odswieza_liveness() {
        let opts = ServerOptions::from_map(|_| None).unwrap();
        let valid =
            tank_core::proto::input::encode_input(&tank_core::proto::input::InputDatagram {
                tick: 0,
                frames: [tank_core::proto::input::InputFrame::default();
                    tank_core::proto::input::REDUNDANCY],
            });

        let mut hub = Hub::new(opts.clone(), 1);
        let (mut a, _b, _code, _) = start_room(&mut hub);
        hub.handle(
            HubCommand::Datagram {
                id: 1,
                bytes: valid.clone(),
            },
            3_001,
        );
        hub.handle(
            HubCommand::Datagram {
                id: 2,
                bytes: vec![DG_INPUT],
            },
            3_001,
        );
        hub.step(3_001);
        assert!(receive(&mut a).iter().any(|m| matches!(
            m,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Disconnected
            }
        )));

        let mut hub = Hub::new(opts, 2);
        let (_a, _b, code, _) = start_room(&mut hub);
        hub.handle(
            HubCommand::Datagram {
                id: 1,
                bytes: valid.clone(),
            },
            3_001,
        );
        hub.handle(
            HubCommand::Datagram {
                id: 2,
                bytes: valid,
            },
            3_001,
        );
        hub.step(3_001);
        assert!(matches!(
            hub.rooms.get(&code).unwrap().phase(),
            crate::room::RoomPhase::Playing
        ));
    }

    /// W lobby rejestr trzymał rezerwację slotu w nieskończoność: pokój widział
    /// jednego gracza (więc Start dawał BadRequest), a rejestr dwóch (więc każdy
    /// nowy dostawał RoomFull). Pokój zakleszczał się do wyjścia założyciela.
    #[test]
    fn wygasla_karencja_w_lobby_oddaje_slot_nowemu_graczowi() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut host));
        let code = RoomCode::parse(&code_bytes).unwrap();
        let mut guest = connect(&mut hub, 2, 0);
        let _ = receive(&mut guest);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        let _ = (receive(&mut host), receive(&mut guest));

        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        hub.step(60_000);

        let mut newcomer = connect(&mut hub, 3, 60_000);
        let _ = receive(&mut newcomer);
        hub.handle(
            HubCommand::Reliable {
                id: 3,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            60_000,
        );
        assert!(
            receive(&mut newcomer)
                .iter()
                .any(|m| matches!(m, ServerMessage::Room { peers: 2, .. })),
            "zwolniony slot nie wrócił do puli"
        );

        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::Start),
            },
            60_000,
        );
        assert!(matches!(
            hub.rooms.get(&code).unwrap().phase(),
            crate::room::RoomPhase::Playing
        ));
    }

    /// Po wygaśnięciu karencji w lobby slot wraca do puli, ale host widział
    /// dalej ekran peer-gone. ContinueSolo dawało tam BadRequest (pokój jest w
    /// Lobby), więc host zostawał bez wyjścia poza opuszczeniem pokoju.
    #[test]
    fn wygasla_karencja_w_lobby_melduje_hostowi_pojedyncze_obsadzenie() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let mut host = connect(&mut hub, 1, 0);
        let _ = receive(&mut host);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::CreateRoom { stage_index: 0 }),
            },
            0,
        );
        let code_bytes = room_code_from(&receive(&mut host));
        let mut guest = connect(&mut hub, 2, 0);
        let _ = receive(&mut guest);
        hub.handle(
            HubCommand::Reliable {
                id: 2,
                bytes: encode_client(&ClientMessage::JoinRoom { code: code_bytes }),
            },
            0,
        );
        let _ = receive(&mut host);
        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        let _ = receive(&mut host);

        hub.step(60_000);

        let msgs = receive(&mut host);
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::Room {
                    slot: 0,
                    peers: 1,
                    ..
                }
            )),
            "host nie dostał odświeżonego stanu pokoju po zwolnieniu slotu"
        );
        // W lobby `Gone` byłby ślepą uliczką: ekran peer-gone prowadzi tylko do
        // ContinueSolo, a to poza Paused zwraca BadRequest. Odświeżone `Room`
        // niesie hostowi całą potrzebną informację.
        assert!(
            !msgs.iter().any(|m| matches!(
                m,
                ServerMessage::Peer {
                    event: PeerEvent::Gone,
                    ..
                }
            )),
            "Gone w lobby prowadzi na ekran bez wyjścia"
        );
    }

    /// Oba sloty odpadają, a karencja peera wygasa, gdy nie ma jej komu
    /// zgłosić. Wracający dostawał pauzę bez informacji o peerze: TogglePause
    /// odbijał się o nieobecnego, a ContinueSolo jest wg planu klienta
    /// osiągalne wyłącznie z ekranu peer-gone.
    #[test]
    fn powrot_po_cichym_wygasnieciu_karencji_nie_zostawia_trwalej_pauzy() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, _b, code, tokens) = start_room_with_tokens(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        hub.handle(HubCommand::Disconnect { id: 1 }, 10);
        hub.step(60_000);

        let mut back = connect_with_token(&mut hub, 11, tokens[0], 60_000);

        assert!(
            receive(&mut back).iter().any(|m| matches!(
                m,
                ServerMessage::Peer {
                    slot: 1,
                    event: PeerEvent::Gone
                }
            )),
            "wracający nie poznał wygasłej karencji peera"
        );
        hub.handle(
            HubCommand::Reliable {
                id: 11,
                bytes: encode_client(&ClientMessage::ContinueSolo),
            },
            60_001,
        );
        assert!(
            matches!(
                hub.rooms.get(&code).unwrap().phase(),
                crate::room::RoomPhase::Playing
            ),
            "ekran peer-gone nie odblokował gry solo"
        );
    }

    #[test]
    fn osierocony_pokoj_jest_sprzatany_dokladnie_po_grace() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, _b, _code, _) = start_room(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 1 }, 10);
        hub.handle(HubCommand::Disconnect { id: 2 }, 20);
        hub.step(60_019);
        assert_eq!(hub.rooms_len(), 1);
        hub.step(60_020);
        assert_eq!(hub.rooms_len(), 0);
        assert_eq!(hub.registry.len(), 0);
    }

    #[test]
    fn continue_solo_uniewaznia_token_nieobecnego_i_wznawia_pokoj() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, _b, code, token_b) = start_room(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        hub.step(60_000);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::ContinueSolo),
            },
            60_000,
        );

        assert!(matches!(
            hub.rooms.get(&code).unwrap().phase(),
            crate::room::RoomPhase::Playing
        ));
        assert!(hub.registry.reconnect(token_b).is_none());
        assert_eq!(hub.seats.get(&code).unwrap(), &[Some(1), None]);
        let state = hub.rooms.get(&code).unwrap().state().unwrap();
        assert!(tank_core::game::player_tank(state, 0).is_some());
        assert!(tank_core::game::player_tank(state, 1).is_none());
    }

    /// Slotu nieobecnego gracza pilnuje gate fazy w `join_room`, a nie
    /// rezerwacja w rejestrze. Podtrzymywanie rezerwacji po ContinueSolo tylko
    /// dublowało tę ochronę i myliło rejestr co do liczby zajętych miejsc.
    #[test]
    fn continue_solo_oddaje_rezerwacje_nieobecnego_slotu() {
        let mut hub = Hub::new(ServerOptions::from_map(|_| None).unwrap(), 1);
        let (_a, _b, code, _) = start_room(&mut hub);
        hub.handle(HubCommand::Disconnect { id: 2 }, 0);
        hub.step(60_000);
        hub.handle(
            HubCommand::Reliable {
                id: 1,
                bytes: encode_client(&ClientMessage::ContinueSolo),
            },
            60_000,
        );

        assert!(
            !hub.registry.get_mut(code).unwrap().slots[1].taken,
            "ContinueSolo zostawił rezerwację slotu nieobecnego gracza"
        );

        // Ochrona trwającej rozgrywki należy do gate'u fazy — bez rezerwacji
        // nowy gracz dalej nie może wejść do gry solo.
        let mut newcomer = connect(&mut hub, 3, 60_001);
        let _ = receive(&mut newcomer);
        hub.handle(
            HubCommand::Reliable {
                id: 3,
                bytes: encode_client(&ClientMessage::JoinRoom {
                    code: code.as_bytes(),
                }),
            },
            60_001,
        );
        assert!(
            receive(&mut newcomer)
                .iter()
                .any(|m| matches!(m, ServerMessage::Error { .. })),
            "gate fazy wpuścił gracza do trwającej rozgrywki solo"
        );
        assert_eq!(
            hub.seats.get(&code).unwrap(),
            &[Some(1), None],
            "odrzucony gracz został posadzony"
        );
    }
}
