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
        Err(error) => {
            tracing::warn!(id, error = %error, "brak strumienia sterującego");
            let _ = hub.send(HubCommand::Disconnect { id });
            return;
        }
    };

    let mut reader = FrameReader::new();
    let mut buf = vec![0u8; 4096];

    loop {
        tokio::select! {
            // Wyjście do klienta.
            egress = rx.recv() => match egress {
                Some(Egress::Reliable(bytes)) => {
                    if send.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                Some(Egress::Datagram(bytes)) => {
                    // Zgubiony datagram jest normalnym stanem — nie logujemy go głośno.
                    if let Err(error) = connection.send_datagram(&bytes) {
                        tracing::trace!(id, error = %error, "datagram nie poszedł");
                    }
                }
                Some(Egress::Close) | None => break,
            },

            // Wejście niezawodne.
            read = recv.read(&mut buf) => match read {
                Ok(Some(n)) => {
                    if reader.push(&buf[..n]).is_err() {
                        tracing::warn!(id, "ramka ponad limitem — zrywam sesję");
                        break;
                    }
                    while let Some(payload) = reader.next() {
                        if hub.send(HubCommand::Reliable { id, bytes: payload }).is_err() {
                            break;
                        }
                    }
                }
                Ok(None) | Err(_) => break,
            },

            // Wejście datagramowe.
            datagram = connection.receive_datagram() => match datagram {
                Ok(datagram) => {
                    if hub.send(HubCommand::Datagram {
                        id,
                        bytes: datagram.payload().to_vec(),
                    }).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            },
        }
    }

    let _ = send.finish().await;
    let _ = hub.send(HubCommand::Disconnect { id });
    tracing::info!(id, "sesja zamknięta");
}
