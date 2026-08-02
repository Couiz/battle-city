//! Jedna sesja WebTransport: pompa między połączeniem a hubem.
//! Nie zna reguł gry — tylko przekłada bajty na komendy i z powrotem.

use crate::hub::{Egress, HubCommand, EGRESS_QUEUE_CAPACITY};
use tank_core::proto::messages::FrameReader;
use tokio::sync::mpsc;
use wtransport::Connection;

fn try_forward_datagram(hub: &mpsc::Sender<HubCommand>, id: u64, bytes: Vec<u8>) -> bool {
    match hub.try_send(HubCommand::Datagram { id, bytes }) {
        Ok(()) | Err(mpsc::error::TrySendError::Full(_)) => true,
        Err(mpsc::error::TrySendError::Closed(_)) => false,
    }
}

pub async fn run_session(id: u64, connection: Connection, hub: mpsc::Sender<HubCommand>) {
    let (tx, mut rx) = mpsc::channel::<Egress>(EGRESS_QUEUE_CAPACITY);
    if hub
        .send(HubCommand::Connect { id, egress: tx })
        .await
        .is_err()
    {
        return;
    }

    // Klient otwiera jeden strumień dwukierunkowy — to nasz kanał niezawodny.
    let (mut send, mut recv) = match connection.accept_bi().await {
        Ok(pair) => pair,
        Err(error) => {
            tracing::warn!(id, error = %error, "brak strumienia sterującego");
            let _ = hub.send(HubCommand::Disconnect { id }).await;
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
                        if hub
                            .send(HubCommand::Reliable { id, bytes: payload })
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
                Ok(None) | Err(_) => break,
            },

            // Wejście datagramowe.
            datagram = connection.receive_datagram() => match datagram {
                Ok(datagram) => {
                    if !try_forward_datagram(&hub, id, datagram.payload().to_vec()) {
                        break;
                    }
                }
                Err(_) => break,
            },
        }
    }

    let _ = send.finish().await;
    let _ = hub.send(HubCommand::Disconnect { id }).await;
    tracing::info!(id, "sesja zamknięta");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pelny_ingress_dropuje_datagram_bez_blokowania() {
        let (hub, mut rx) = mpsc::channel(1);
        hub.try_send(HubCommand::Disconnect { id: 7 }).unwrap();

        assert!(try_forward_datagram(&hub, 1, vec![1, 2, 3]));
        assert!(matches!(
            rx.try_recv(),
            Ok(HubCommand::Disconnect { id: 7 })
        ));
        assert!(matches!(
            rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
    }
}
