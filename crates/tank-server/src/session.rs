//! Jedna sesja WebTransport: pompa między połączeniem a hubem.
//! Nie zna reguł gry — tylko przekłada bajty na komendy i z powrotem.

use crate::hub::{Egress, HubCommand, EGRESS_QUEUE_CAPACITY};
use std::future::Future;
use std::time::Duration;
use tank_core::proto::messages::FrameReader;
use tokio::sync::mpsc;
use wtransport::{Connection, VarInt};

/// Maksymalny czas jednego zapisu reliable lub graceful finish.
pub const SESSION_IO_TIMEOUT: Duration = Duration::from_secs(5);

async fn io_with_timeout<F: Future>(operation: F) -> Option<F::Output> {
    tokio::time::timeout(SESSION_IO_TIMEOUT, operation)
        .await
        .ok()
}

async fn cleanup_session<F: Future>(
    id: u64,
    hub: &mpsc::Sender<HubCommand>,
    emergency: bool,
    finish: F,
) -> bool {
    // Slot zwalniamy przed graceful finish, bo peer może nigdy go nie potwierdzić.
    let _ = hub.send(HubCommand::Disconnect { id }).await;
    if emergency {
        return false;
    }
    io_with_timeout(finish).await.is_some()
}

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
    let mut emergency = false;

    'session: loop {
        tokio::select! {
            // Wyjście do klienta.
            egress = rx.recv() => match egress {
                Some(Egress::Reliable(bytes)) => {
                    match io_with_timeout(send.write_all(&bytes)).await {
                        Some(Ok(())) => {}
                        Some(Err(_)) | None => {
                            emergency = true;
                            break;
                        }
                    }
                }
                Some(Egress::Datagram(bytes)) => {
                    // Zgubiony datagram jest normalnym stanem — nie logujemy go głośno.
                    if let Err(error) = connection.send_datagram(&bytes) {
                        tracing::trace!(id, error = %error, "datagram nie poszedł");
                    }
                }
                Some(Egress::Close) => break,
                None => {
                    emergency = true;
                    break;
                }
            },

            // Wejście niezawodne.
            read = recv.read(&mut buf) => match read {
                Ok(Some(n)) => {
                    if reader.push(&buf[..n]).is_err() {
                        tracing::warn!(id, "ramka ponad limitem — zrywam sesję");
                        emergency = true;
                        break;
                    }
                    while let Some(payload) = reader.next() {
                        if hub
                            .send(HubCommand::Reliable { id, bytes: payload })
                            .await
                            .is_err()
                        {
                            emergency = true;
                            break 'session;
                        }
                    }
                }
                Ok(None) | Err(_) => break,
            },

            // Wejście datagramowe.
            datagram = connection.receive_datagram() => match datagram {
                Ok(datagram) => {
                    if !try_forward_datagram(&hub, id, datagram.payload().to_vec()) {
                        emergency = true;
                        break;
                    }
                }
                Err(_) => break,
            },
        }
    }

    let finished = cleanup_session(id, &hub, emergency, send.finish()).await;
    if !finished {
        connection.close(VarInt::from_u32(0), b"session I/O timeout");
    }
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

    #[tokio::test(start_paused = true)]
    async fn zablokowany_writer_konczy_sie_i_wysyla_disconnect() {
        let (hub, mut rx) = mpsc::channel(2);
        let task = tokio::spawn(async move {
            let emergency = io_with_timeout(std::future::pending::<()>())
                .await
                .is_none();
            cleanup_session(9, &hub, emergency, std::future::pending::<()>()).await
        });

        tokio::task::yield_now().await;
        tokio::time::advance(SESSION_IO_TIMEOUT).await;
        tokio::task::yield_now().await;

        assert!(matches!(
            rx.try_recv(),
            Ok(HubCommand::Disconnect { id: 9 })
        ));
        assert!(
            task.is_finished(),
            "cleanup po write timeout musi być skończony"
        );
        assert!(!task.await.unwrap());
    }

    #[tokio::test(start_paused = true)]
    async fn disconnect_jest_przed_ograniczonym_timeoutem_finish() {
        let (hub, mut rx) = mpsc::channel(2);
        let task = tokio::spawn(async move {
            cleanup_session(11, &hub, false, std::future::pending::<()>()).await
        });

        tokio::task::yield_now().await;
        assert!(matches!(
            rx.try_recv(),
            Ok(HubCommand::Disconnect { id: 11 })
        ));
        assert!(!task.is_finished(), "finish nadal czeka przed limitem");

        tokio::time::advance(SESSION_IO_TIMEOUT).await;
        tokio::task::yield_now().await;
        assert!(task.is_finished(), "finish musi skończyć się po limicie");
        assert!(!task.await.unwrap());
    }
}
