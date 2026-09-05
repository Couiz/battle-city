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

async fn with_timeout<T>(label: &str, future: impl Future<Output = T>) -> T {
    tokio::time::timeout(NETWORK_TIMEOUT, future)
        .await
        .unwrap_or_else(|_| panic!("timeout: {label}"))
}

struct TestServer {
    running: Running,
    cert_path: PathBuf,
}

impl TestServer {
    fn start() -> Self {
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

impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.cert_path);
    }
}

struct Client {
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

impl Client {
    async fn connect(addr: SocketAddr, hash: &[u8], token: Option<SessionToken>) -> Client {
        let digest = wtransport::tls::Sha256Digest::new(
            hash.try_into().expect("hash certyfikatu ma 32 bajty"),
        );
        let config = ClientConfig::builder()
            .with_bind_default()
            .with_server_certificate_hashes([digest])
            .build();
        let endpoint = Endpoint::client(config).expect("endpoint klienta");
        let conn = with_timeout(
            "połączenie WebTransport",
            endpoint.connect(format!("https://{addr}")),
        )
        .await
        .expect("połączenie z serwerem");
        let opening = with_timeout("otwarcie strumienia dwukierunkowego", conn.open_bi())
            .await
            .expect("utworzenie strumienia dwukierunkowego");
        let (send, recv) = with_timeout("inicjalizacja strumienia dwukierunkowego", opening)
            .await
            .expect("inicjalizacja strumienia dwukierunkowego");
        let mut client = Client {
            _endpoint: endpoint,
            conn,
            send,
            recv,
            reader: FrameReader::new(),
            buf: vec![0; 4096],
            token: [0; 16],
            slot: 0,
        };
        client
            .send_message(&ClientMessage::Hello {
                version: PROTOCOL_VERSION,
                token,
            })
            .await;
        match client
            .wait_for("Welcome", |msg| {
                matches!(msg, ServerMessage::Welcome { .. })
            })
            .await
        {
            ServerMessage::Welcome { token, slot, .. } => {
                client.token = token;
                client.slot = slot;
            }
            _ => unreachable!(),
        }
        client
    }

    async fn send_message(&mut self, msg: &ClientMessage) {
        let bytes = frame(&encode_client(msg));
        with_timeout("zapis wiadomości reliable", self.send.write_all(&bytes))
            .await
            .expect("zapis wiadomości reliable");
    }

    fn send_input(&self, tick: u32, dir: Option<Dir>, shoot: bool) {
        let frames = [
            InputFrame { dir, shoot },
            InputFrame { dir, shoot: false },
            InputFrame { dir, shoot: false },
        ];
        self.conn
            .send_datagram(encode_input(&InputDatagram { tick, frames }))
            .expect("wysłanie datagramu wejścia");
    }

    async fn next_message_untimed(&mut self) -> ServerMessage {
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

    async fn next_message(&mut self, label: &str) -> ServerMessage {
        with_timeout(label, self.next_message_untimed()).await
    }

    async fn wait_for(
        &mut self,
        label: &str,
        pred: impl Fn(&ServerMessage) -> bool,
    ) -> ServerMessage {
        with_timeout(label, async {
            for _ in 0..256 {
                let msg = self.next_message_untimed().await;
                if pred(&msg) {
                    return msg;
                }
                if let ServerMessage::Error { code } = msg {
                    panic!("błąd serwera {code} podczas oczekiwania na {label}");
                }
            }
            panic!("za dużo wiadomości pośrednich podczas oczekiwania na {label}");
        })
        .await
    }

    async fn wait_for_snapshot(&self, label: &str, pred: impl Fn(&Snapshot) -> bool) -> Snapshot {
        with_timeout(label, async {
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
            panic!("za dużo datagramów podczas oczekiwania na {label}");
        })
        .await
    }

    fn disconnect(self) {
        self.conn
            .close(VarInt::from_u32(0), b"test rozlaczenia klienta");
    }
}

async fn open_room(server: &TestServer) -> (Client, Client, RoomCodeBytes) {
    let mut a = Client::connect(server.addr(), server.hash(), None).await;
    a.send_message(&ClientMessage::CreateRoom { stage_index: 0 })
        .await;
    let code = match a
        .wait_for("utworzenie pokoju", |msg| {
            matches!(msg, ServerMessage::Room { peers: 1, .. })
        })
        .await
    {
        ServerMessage::Room { code, slot: 0, .. } => code,
        other => panic!("niepoprawna odpowiedź CreateRoom: {other:?}"),
    };

    let mut b = Client::connect(server.addr(), server.hash(), None).await;
    b.send_message(&ClientMessage::JoinRoom { code }).await;
    let room_b = b
        .wait_for("dołączenie drugiego gracza", |msg| {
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
    let room_a = a.next_message("aktualizacja pokoju założyciela").await;
    assert!(matches!(
        room_a,
        ServerMessage::Room {
            code: joined,
            slot: 0,
            peers: 2,
            ..
        } if joined == code
    ));
    let joined_a = a.next_message("powiadomienie założyciela o peerze").await;
    assert!(matches!(
        joined_a,
        ServerMessage::Peer {
            slot: 1,
            event: PeerEvent::Joined
        }
    ));

    a.send_message(&ClientMessage::SetStage { stage_index: 0 })
        .await;
    for (client, expected_slot) in [(&mut a, 0), (&mut b, 1)] {
        let room = client.next_message("Room po SetStage").await;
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

async fn start_stage(a: &mut Client, b: &mut Client) {
    a.send_message(&ClientMessage::Start).await;
    for client in [a, b] {
        let start = client
            .wait_for("StageStart", |msg| {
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
        let full = client
            .wait_for("pełny stan po starcie", |msg| {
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

async fn within_test_timeout(future: impl Future<Output = ()>) {
    tokio::time::timeout(TEST_TIMEOUT, future)
        .await
        .expect("test e2e przekroczył 20 s");
}

#[tokio::test]
async fn dwoje_graczy_gra_razem_przez_prawdziwy_webtransport() {
    within_test_timeout(async {
        let server = TestServer::start();
        let (mut a, mut b, _) = open_room(&server).await;
        start_stage(&mut a, &mut b).await;

        for tick in 0..60 {
            a.send_input(tick, Some(Dir::Up), tick == 10);
            b.send_input(tick, Some(Dir::Up), false);
            with_timeout(
                "krok wejścia",
                tokio::time::sleep(Duration::from_millis(16)),
            )
            .await;
        }

        let snapshot = a
            .wait_for_snapshot("ruch obu graczy w migawce", |snapshot| {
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
async fn lobby_odswieza_obsadzenie_po_rozlaczeniu_powrocie_i_wyjsciu() {
    within_test_timeout(async {
        let server = TestServer::start();
        let (mut host, guest, code) = open_room(&server).await;
        let token = guest.token;
        guest.disconnect();
        host.wait_for("jeden gracz po rozłączeniu", |msg| {
            matches!(
                msg,
                ServerMessage::Room {
                    slot: 0,
                    peers: 1,
                    ..
                }
            )
        })
        .await;

        host.send_message(&ClientMessage::SetStage { stage_index: 3 })
            .await;
        host.wait_for("zmiana planszy podczas nieobecności gościa", |msg| {
            matches!(
                msg,
                ServerMessage::Room {
                    stage_index: 3,
                    peers: 1,
                    ..
                }
            )
        })
        .await;

        let mut back = Client::connect(server.addr(), server.hash(), Some(token)).await;
        assert_eq!(back.token, token);
        assert_eq!(back.slot, 1);
        for (client, slot) in [(&mut host, 0), (&mut back, 1)] {
            let update = client
                .wait_for("dwoje graczy po powrocie", |msg| {
                    matches!(msg, ServerMessage::Room { peers: 2, .. })
                })
                .await;
            assert_eq!(
                update,
                ServerMessage::Room {
                    code,
                    stage_index: 3,
                    slot,
                    peers: 2,
                }
            );
        }

        back.send_message(&ClientMessage::Leave).await;
        host.wait_for("jeden gracz po jawnym wyjściu", |msg| {
            matches!(
                msg,
                ServerMessage::Room {
                    slot: 0,
                    peers: 1,
                    ..
                }
            )
        })
        .await;

        // Zwolnione miejsce może zająć nowy gracz i host może zacząć grę.
        let mut replacement = Client::connect(server.addr(), server.hash(), None).await;
        replacement
            .send_message(&ClientMessage::JoinRoom { code })
            .await;
        host.wait_for("dwoje graczy po ponownym dołączeniu", |msg| {
            matches!(
                msg,
                ServerMessage::Room {
                    slot: 0,
                    peers: 2,
                    ..
                }
            )
        })
        .await;
        host.send_message(&ClientMessage::Start).await;
        for client in [&mut host, &mut replacement] {
            let full = client
                .wait_for("pełny stan po starcie lobby", |msg| {
                    matches!(msg, ServerMessage::Full(_))
                })
                .await;
            assert!(matches!(full, ServerMessage::Full(state) if state.stage_index == 3));
        }
    })
    .await;
}

#[tokio::test]
async fn pauza_dociera_do_obu_graczy() {
    within_test_timeout(async {
        let server = TestServer::start();
        let (mut a, mut b, _) = open_room(&server).await;
        start_stage(&mut a, &mut b).await;

        b.send_message(&ClientMessage::TogglePause).await;
        for client in [&mut a, &mut b] {
            let pause = client
                .wait_for("pauza gracza 2", |msg| {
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
    within_test_timeout(async {
        let server = TestServer::start();
        let (mut a, mut b, _) = open_room(&server).await;
        start_stage(&mut a, &mut b).await;

        let token = b.token;
        b.disconnect();
        let disconnected = a
            .wait_for("rozłączenie gracza 2", |msg| {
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

        let mut b2 = Client::connect(server.addr(), server.hash(), Some(token)).await;
        assert_eq!(b2.slot, 1);
        assert_eq!(b2.token, token);
        let full = b2
            .wait_for("pełny stan po reconnect", |msg| {
                matches!(msg, ServerMessage::Full(_))
            })
            .await;
        assert!(matches!(
            full,
            ServerMessage::Full(ref state)
                if state.stats.len() == 2 && state.stats.iter().all(|stats| stats.connected)
        ));
        let reconnected = a
            .wait_for("powiadomienie o reconnect", |msg| {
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
    within_test_timeout(async {
        let server = TestServer::start();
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
        let conn = with_timeout(
            "połączenie klienta ze złą wersją",
            endpoint.connect(format!("https://{}", server.addr())),
        )
        .await
        .expect("połączenie klienta ze złą wersją");
        let opening = with_timeout("otwarcie strumienia", conn.open_bi())
            .await
            .expect("utworzenie strumienia");
        let (mut send, recv) = with_timeout("inicjalizacja strumienia", opening)
            .await
            .expect("inicjalizacja strumienia");
        with_timeout(
            "wysłanie Hello ze złą wersją",
            send.write_all(&frame(&encode_client(&ClientMessage::Hello {
                version: PROTOCOL_VERSION + 1,
                token: None,
            }))),
        )
        .await
        .expect("wysłanie Hello ze złą wersją");

        let mut client = Client {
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
            client.next_message("VersionMismatch").await,
            ServerMessage::Error { code } if code == ErrorCode::VersionMismatch.as_u8()
        ));
    })
    .await;
}
