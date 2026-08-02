//! Dwaj prawdziwi klienci WebTransport przechodzą ścieżki etapu B na localhost.

use std::future::Future;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;
use tank_core::geom::Dir;
use tank_core::proto::input::{encode_input, InputDatagram, InputFrame};
use tank_core::proto::messages::{
    decode_server, encode_client, frame, ClientMessage, FrameReader, PeerEvent, RoomCodeBytes,
    ServerMessage, SessionToken,
};
use tank_core::proto::snapshot::{decode_snapshot, Snapshot, MAX_SNAPSHOT_BYTES};
use tank_core::proto::{ErrorCode, DG_SNAPSHOT, PROTOCOL_VERSION};
use tank_server::config::ServerOptions;
use tank_server::{write_cert_hash, Running};
use wtransport::endpoint::endpoint_side::Client as ClientSide;
use wtransport::{ClientConfig, Connection, Endpoint, RecvStream, SendStream, VarInt};

const NETWORK_TIMEOUT: Duration = Duration::from_secs(5);
const TEST_TIMEOUT: Duration = Duration::from_secs(20);

async fn ogranicz<T>(opis: &str, future: impl Future<Output = T>) -> T {
    tokio::time::timeout(NETWORK_TIMEOUT, future)
        .await
        .unwrap_or_else(|_| panic!("timeout: {opis}"))
}

struct SerwerTestowy {
    running: Running,
    cert_path: PathBuf,
}

impl SerwerTestowy {
    fn wstan() -> Self {
        let opts =
            ServerOptions::from_map(|key| (key == "TANK_BIND").then(|| "127.0.0.1:0".to_owned()))
                .expect("opcje testowego serwera");
        let running = tank_server::serve(opts).expect("start testowego serwera");

        let cert_path = std::env::temp_dir().join(format!(
            "tank-server-e2e-{}-{}.json",
            std::process::id(),
            running.addr.port()
        ));
        write_cert_hash(&running, &cert_path).expect("zapis hasha certyfikatu");
        let json = std::fs::read_to_string(&cert_path).expect("odczyt hasha certyfikatu");
        let hex: String = running
            .cert_hash
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert!(json.contains("\"algorithm\":\"sha-256\""));
        assert!(json.contains(&format!("\"hex\":\"{hex}\"")));
        assert!(json.contains(&format!(
            "\"url\":\"https://localhost:{}\"",
            running.addr.port()
        )));

        Self { running, cert_path }
    }

    fn addr(&self) -> SocketAddr {
        self.running.addr
    }

    fn hash(&self) -> &[u8] {
        &self.running.cert_hash
    }
}

impl Drop for SerwerTestowy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.cert_path);
    }
}

struct Klient {
    // Endpoint musi żyć co najmniej tak długo jak utworzone przez niego połączenie.
    _endpoint: Endpoint<ClientSide>,
    conn: Connection,
    send: SendStream,
    recv: RecvStream,
    reader: FrameReader,
    buf: Vec<u8>,
    token: SessionToken,
    slot: u8,
}

impl Klient {
    async fn polacz(addr: SocketAddr, hash: &[u8], token: Option<SessionToken>) -> Klient {
        let digest = wtransport::tls::Sha256Digest::new(
            hash.try_into().expect("hash certyfikatu ma 32 bajty"),
        );
        let config = ClientConfig::builder()
            .with_bind_default()
            .with_server_certificate_hashes([digest])
            .build();
        let endpoint = Endpoint::client(config).expect("endpoint klienta");
        let conn = ogranicz(
            "połączenie WebTransport",
            endpoint.connect(format!("https://{addr}")),
        )
        .await
        .expect("połączenie z serwerem");
        let opening = ogranicz("otwarcie strumienia dwukierunkowego", conn.open_bi())
            .await
            .expect("utworzenie strumienia dwukierunkowego");
        let (send, recv) = ogranicz("inicjalizacja strumienia dwukierunkowego", opening)
            .await
            .expect("inicjalizacja strumienia dwukierunkowego");
        let mut klient = Klient {
            _endpoint: endpoint,
            conn,
            send,
            recv,
            reader: FrameReader::new(),
            buf: vec![0; 4096],
            token: [0; 16],
            slot: 0,
        };
        klient
            .wyslij(&ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token,
            })
            .await;
        match klient
            .czekaj_na("Welcome", |msg| {
                matches!(msg, ServerMessage::Welcome { .. })
            })
            .await
        {
            ServerMessage::Welcome { token, slot, .. } => {
                klient.token = token;
                klient.slot = slot;
            }
            _ => unreachable!(),
        }
        klient
    }

    async fn wyslij(&mut self, msg: &ClientMessage) {
        let bytes = frame(&encode_client(msg));
        ogranicz("zapis wiadomości reliable", self.send.write_all(&bytes))
            .await
            .expect("zapis wiadomości reliable");
    }

    fn wejscie(&self, tick: u32, dir: Option<Dir>, shoot: bool) {
        let frames = [
            InputFrame { dir, shoot },
            InputFrame { dir, shoot: false },
            InputFrame { dir, shoot: false },
        ];
        self.conn
            .send_datagram(encode_input(&InputDatagram { tick, frames }))
            .expect("wysłanie datagramu wejścia");
    }

    async fn nastepna_bez_timeoutu(&mut self) -> ServerMessage {
        loop {
            if let Some(payload) = self.reader.next() {
                return decode_server(&payload).expect("dekodowanie wiadomości serwera");
            }
            let n = self
                .recv
                .read(&mut self.buf)
                .await
                .expect("odczyt wiadomości reliable")
                .expect("serwer zamknął strumień przed wiadomością");
            self.reader
                .push(&self.buf[..n])
                .expect("ramka wiadomości serwera");
        }
    }

    async fn nastepna(&mut self, opis: &str) -> ServerMessage {
        ogranicz(opis, self.nastepna_bez_timeoutu()).await
    }

    async fn czekaj_na(
        &mut self,
        opis: &str,
        pred: impl Fn(&ServerMessage) -> bool,
    ) -> ServerMessage {
        ogranicz(opis, async {
            for _ in 0..256 {
                let msg = self.nastepna_bez_timeoutu().await;
                if pred(&msg) {
                    return msg;
                }
                if let ServerMessage::Error { code } = msg {
                    panic!("błąd serwera {code} podczas oczekiwania na {opis}");
                }
            }
            panic!("za dużo wiadomości pośrednich podczas oczekiwania na {opis}");
        })
        .await
    }

    async fn czekaj_na_migawke(&self, opis: &str, pred: impl Fn(&Snapshot) -> bool) -> Snapshot {
        ogranicz(opis, async {
            for _ in 0..256 {
                let datagram = self
                    .conn
                    .receive_datagram()
                    .await
                    .expect("odbiór datagramu serwera");
                let payload = datagram.payload();
                if payload.first() != Some(&DG_SNAPSHOT) {
                    continue;
                }
                assert!(
                    payload.len() <= MAX_SNAPSHOT_BYTES,
                    "migawka ma {} B, limit to {MAX_SNAPSHOT_BYTES} B",
                    payload.len()
                );
                let snapshot = decode_snapshot(&payload).expect("dekodowanie migawki");
                if pred(&snapshot) {
                    return snapshot;
                }
            }
            panic!("za dużo datagramów podczas oczekiwania na {opis}");
        })
        .await
    }

    fn rozlacz(self) {
        self.conn
            .close(VarInt::from_u32(0), b"test rozlaczenia klienta");
    }
}

async fn zaloz_pokoj(server: &SerwerTestowy) -> (Klient, Klient, RoomCodeBytes) {
    let mut a = Klient::polacz(server.addr(), server.hash(), None).await;
    a.wyslij(&ClientMessage::CreateRoom { stage_index: 0 })
        .await;
    let code = match a
        .czekaj_na("utworzenie pokoju", |msg| {
            matches!(msg, ServerMessage::Room { peers: 1, .. })
        })
        .await
    {
        ServerMessage::Room { code, slot: 0, .. } => code,
        other => panic!("niepoprawna odpowiedź CreateRoom: {other:?}"),
    };

    let mut b = Klient::polacz(server.addr(), server.hash(), None).await;
    b.wyslij(&ClientMessage::JoinRoom { code }).await;
    let room_b = b
        .czekaj_na("dołączenie drugiego gracza", |msg| {
            matches!(msg, ServerMessage::Room { peers: 2, .. })
        })
        .await;
    assert!(matches!(
        room_b,
        ServerMessage::Room {
            code: joined,
            slot: 1,
            peers: 2,
            ..
        } if joined == code
    ));
    let room_a = a.nastepna("aktualizacja pokoju założyciela").await;
    assert!(matches!(
        room_a,
        ServerMessage::Room {
            code: joined,
            slot: 0,
            peers: 2,
            ..
        } if joined == code
    ));
    let joined_a = a.nastepna("powiadomienie założyciela o peerze").await;
    assert!(matches!(
        joined_a,
        ServerMessage::Peer {
            slot: 1,
            event: PeerEvent::Joined
        }
    ));

    a.wyslij(&ClientMessage::SetStage { stage_index: 0 }).await;
    for (client, expected_slot) in [(&mut a, 0), (&mut b, 1)] {
        let room = client.nastepna("Room po SetStage").await;
        assert!(matches!(
            room,
            ServerMessage::Room {
                code: updated,
                stage_index: 0,
                slot,
                peers: 2,
            } if updated == code && slot == expected_slot
        ));
    }
    (a, b, code)
}

async fn wystartuj(a: &mut Klient, b: &mut Klient) {
    a.wyslij(&ClientMessage::Start).await;
    for klient in [a, b] {
        let start = klient
            .czekaj_na("StageStart", |msg| {
                matches!(msg, ServerMessage::StageStart { .. })
            })
            .await;
        assert!(matches!(
            start,
            ServerMessage::StageStart {
                stage_index: 0,
                tick: 0
            }
        ));
        let full = klient
            .czekaj_na("pełny stan po starcie", |msg| {
                matches!(msg, ServerMessage::Full(_))
            })
            .await;
        match full {
            ServerMessage::Full(state) => {
                assert_eq!(state.cells.len(), 676);
                assert_eq!(state.stats.len(), 2);
                assert_eq!(
                    state
                        .dynamic
                        .tanks
                        .iter()
                        .filter(|tank| tank.kind == 0)
                        .count(),
                    2,
                    "pełny stan ma zawierać oba czołgi graczy"
                );
            }
            _ => unreachable!(),
        }
    }
}

async fn w_ramach_testu(future: impl Future<Output = ()>) {
    tokio::time::timeout(TEST_TIMEOUT, future)
        .await
        .expect("test e2e przekroczył 20 s");
}

#[tokio::test]
async fn dwoje_graczy_gra_razem_przez_prawdziwy_webtransport() {
    w_ramach_testu(async {
        let server = SerwerTestowy::wstan();
        let (mut a, mut b, _) = zaloz_pokoj(&server).await;
        wystartuj(&mut a, &mut b).await;

        for tick in 0..60 {
            a.wejscie(tick, Some(Dir::Up), tick == 10);
            b.wejscie(tick, Some(Dir::Up), false);
            ogranicz(
                "krok wejścia",
                tokio::time::sleep(Duration::from_millis(16)),
            )
            .await;
        }

        let snapshot = a
            .czekaj_na_migawke("ruch obu graczy w migawce", |snapshot| {
                let players: Vec<_> = snapshot
                    .dynamic
                    .tanks
                    .iter()
                    .filter(|tank| tank.kind == 0)
                    .collect();
                players.len() == 2 && players.iter().all(|tank| tank.y < 192.0)
            })
            .await;
        assert_eq!(
            snapshot
                .dynamic
                .tanks
                .iter()
                .filter(|tank| tank.kind == 0)
                .count(),
            2
        );
    })
    .await;
}

#[tokio::test]
async fn pauza_dociera_do_obu_graczy() {
    w_ramach_testu(async {
        let server = SerwerTestowy::wstan();
        let (mut a, mut b, _) = zaloz_pokoj(&server).await;
        wystartuj(&mut a, &mut b).await;

        b.wyslij(&ClientMessage::TogglePause).await;
        for klient in [&mut a, &mut b] {
            let pause = klient
                .czekaj_na("pauza gracza 2", |msg| {
                    matches!(
                        msg,
                        ServerMessage::Pause {
                            paused: true,
                            by_slot: 1
                        }
                    )
                })
                .await;
            assert!(matches!(
                pause,
                ServerMessage::Pause {
                    paused: true,
                    by_slot: 1
                }
            ));
        }
    })
    .await;
}

#[tokio::test]
async fn powrot_z_tokenem_przywraca_miejsce_i_pelny_stan() {
    w_ramach_testu(async {
        let server = SerwerTestowy::wstan();
        let (mut a, mut b, _) = zaloz_pokoj(&server).await;
        wystartuj(&mut a, &mut b).await;

        let token = b.token;
        b.rozlacz();
        let disconnected = a
            .czekaj_na("rozłączenie gracza 2", |msg| {
                matches!(
                    msg,
                    ServerMessage::Peer {
                        slot: 1,
                        event: PeerEvent::Disconnected
                    }
                )
            })
            .await;
        assert!(matches!(
            disconnected,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Disconnected
            }
        ));

        let mut b2 = Klient::polacz(server.addr(), server.hash(), Some(token)).await;
        assert_eq!(b2.slot, 1);
        assert_eq!(b2.token, token);
        let full = b2
            .czekaj_na("pełny stan po reconnect", |msg| {
                matches!(msg, ServerMessage::Full(_))
            })
            .await;
        assert!(matches!(
            full,
            ServerMessage::Full(ref state)
                if state.stats.len() == 2 && state.stats.iter().all(|stats| stats.connected)
        ));
        let reconnected = a
            .czekaj_na("powiadomienie o reconnect", |msg| {
                matches!(
                    msg,
                    ServerMessage::Peer {
                        slot: 1,
                        event: PeerEvent::Reconnected
                    }
                )
            })
            .await;
        assert!(matches!(
            reconnected,
            ServerMessage::Peer {
                slot: 1,
                event: PeerEvent::Reconnected
            }
        ));
    })
    .await;
}

#[tokio::test]
async fn niezgodna_wersja_protokolu_jest_odrzucana() {
    w_ramach_testu(async {
        let server = SerwerTestowy::wstan();
        let digest = wtransport::tls::Sha256Digest::new(
            server
                .hash()
                .try_into()
                .expect("hash certyfikatu ma 32 bajty"),
        );
        let config = ClientConfig::builder()
            .with_bind_default()
            .with_server_certificate_hashes([digest])
            .build();
        let endpoint = Endpoint::client(config).expect("endpoint klienta");
        let conn = ogranicz(
            "połączenie klienta ze złą wersją",
            endpoint.connect(format!("https://{}", server.addr())),
        )
        .await
        .expect("połączenie klienta ze złą wersją");
        let opening = ogranicz("otwarcie strumienia", conn.open_bi())
            .await
            .expect("utworzenie strumienia");
        let (mut send, recv) = ogranicz("inicjalizacja strumienia", opening)
            .await
            .expect("inicjalizacja strumienia");
        ogranicz(
            "wysłanie Hello ze złą wersją",
            send.write_all(&frame(&encode_client(&ClientMessage::Hello {
                version: PROTOCOL_VERSION + 1,
                token: None,
            }))),
        )
        .await
        .expect("wysłanie Hello ze złą wersją");

        let mut klient = Klient {
            _endpoint: endpoint,
            conn,
            send,
            recv,
            reader: FrameReader::new(),
            buf: vec![0; 1024],
            token: [0; 16],
            slot: 0,
        };
        assert!(matches!(
            klient.nastepna("VersionMismatch").await,
            ServerMessage::Error { code } if code == ErrorCode::VersionMismatch.as_u8()
        ));
    })
    .await;
}
