//! Jedna sesja WebTransport: pompa między połączeniem a hubem.
//! Nie zna reguł gry — tylko przekłada bajty na komendy i z powrotem.

use crate::hub::{Egress, HubCommand, DATAGRAM_RATE_LIMIT, EGRESS_QUEUE_CAPACITY};
use std::future::Future;
use std::time::Duration;
use tank_core::proto::messages::FrameReader;
use tokio::sync::mpsc;
use tokio::time::Instant;
use wtransport::{Connection, VarInt};

/// Maksymalny czas jednego zapisu reliable lub graceful finish.
pub const SESSION_IO_TIMEOUT: Duration = Duration::from_secs(5);
/// Maksymalny czas oczekiwania na otwarcie strumienia sterującego.
pub const CONTROL_STREAM_TIMEOUT: Duration = Duration::from_secs(5);
/// Całkowity czas na dostarczenie pierwszej pełnej ramki (oczekiwanego Hello).
pub const FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(5);
/// Maksymalny lifetime niekompletnej kolejnej ramki, niezależny od postępu.
pub const INCOMPLETE_FRAME_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReliableTimeout {
    FirstFrame,
    IncompleteFrame,
}

struct ReliableWatchdog {
    first_frame_deadline: Option<Instant>,
    incomplete_frame_deadline: Option<Instant>,
}

impl ReliableWatchdog {
    fn new(now: Instant) -> Self {
        Self {
            first_frame_deadline: Some(now + FIRST_FRAME_TIMEOUT),
            incomplete_frame_deadline: None,
        }
    }

    fn observe(&mut self, completed_frame: bool, has_pending: bool, now: Instant) {
        if completed_frame {
            self.first_frame_deadline = None;
            self.incomplete_frame_deadline = has_pending.then_some(now + INCOMPLETE_FRAME_TIMEOUT);
        } else if has_pending && self.incomplete_frame_deadline.is_none() {
            self.incomplete_frame_deadline = Some(now + INCOMPLETE_FRAME_TIMEOUT);
        } else if !has_pending {
            self.incomplete_frame_deadline = None;
        }
    }

    fn next_timeout(&self) -> Option<(Instant, ReliableTimeout)> {
        match (self.first_frame_deadline, self.incomplete_frame_deadline) {
            (Some(first), Some(incomplete)) if incomplete < first => {
                Some((incomplete, ReliableTimeout::IncompleteFrame))
            }
            (Some(first), _) => Some((first, ReliableTimeout::FirstFrame)),
            (None, Some(incomplete)) => Some((incomplete, ReliableTimeout::IncompleteFrame)),
            (None, None) => None,
        }
    }
}

async fn wait_for_reliable_timeout(
    deadline: Option<(Instant, ReliableTimeout)>,
) -> ReliableTimeout {
    match deadline {
        Some((at, reason)) => {
            tokio::time::sleep_until(at).await;
            reason
        }
        None => std::future::pending().await,
    }
}

async fn control_stream_with_timeout<F: Future>(operation: F) -> Option<F::Output> {
    tokio::time::timeout(CONTROL_STREAM_TIMEOUT, operation)
        .await
        .ok()
}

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

/// Budżet datagramów jednej sesji. Limit tempa huba jest sprawdzany dopiero
/// PO wstawieniu komendy do globalnej kolejki, więc jej nie chroni: powódź z
/// jednej sesji wypycha stamtąd komendy wszystkich pozostałych. Wiadro odcina
/// nadmiar, zanim datagram w ogóle dotknie kolejki, a odrzucenia liczy —
/// dotąd znikały bez śladu.
struct DatagramBudget {
    tokens: f64,
    last_refill: Instant,
    dropped_over_rate: u64,
    dropped_queue_full: u64,
}

impl DatagramBudget {
    fn new(now: Instant) -> Self {
        Self {
            tokens: f64::from(DATAGRAM_RATE_LIMIT),
            last_refill: now,
            dropped_over_rate: 0,
            dropped_queue_full: 0,
        }
    }

    /// Pobiera jeden token. `false` znaczy: datagram poza budżetem.
    fn take(&mut self, now: Instant) -> bool {
        let elapsed = now
            .saturating_duration_since(self.last_refill)
            .as_secs_f64();
        self.last_refill = now;
        // Zapas jest skończony: cisza nie kumuluje prawa do dowolnie długiej
        // powodzi, bo pojemność wiadra równa się porcji na sekundę.
        self.tokens = (self.tokens + elapsed * f64::from(DATAGRAM_RATE_LIMIT))
            .min(f64::from(DATAGRAM_RATE_LIMIT));
        if self.tokens < 1.0 {
            self.dropped_over_rate += 1;
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

fn try_forward_datagram(
    hub: &mpsc::Sender<HubCommand>,
    id: u64,
    bytes: Vec<u8>,
    budget: &mut DatagramBudget,
    now: Instant,
) -> bool {
    if !budget.take(now) {
        // Nadmiar odrzucamy po cichu, tak jak robi to hub — zrywanie sesji
        // karałoby klienta za skok tempa, którego mógł nie zawinić.
        return true;
    }
    match hub.try_send(HubCommand::Datagram { id, bytes }) {
        Ok(()) => true,
        Err(mpsc::error::TrySendError::Full(_)) => {
            budget.dropped_queue_full += 1;
            true
        }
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
    let (mut send, mut recv) = match control_stream_with_timeout(connection.accept_bi()).await {
        Some(Ok(pair)) => pair,
        Some(Err(error)) => {
            tracing::warn!(id, error = %error, "brak strumienia sterującego");
            let _ = hub.send(HubCommand::Disconnect { id }).await;
            connection.close(VarInt::from_u32(0), b"control stream unavailable");
            return;
        }
        None => {
            tracing::warn!(id, "timeout strumienia sterującego");
            let _ = hub.send(HubCommand::Disconnect { id }).await;
            connection.close(VarInt::from_u32(0), b"control stream timeout");
            return;
        }
    };

    let mut reader = FrameReader::new();
    let mut buf = vec![0u8; 4096];
    let mut emergency = false;
    let mut watchdog = ReliableWatchdog::new(Instant::now());
    let mut budget = DatagramBudget::new(Instant::now());

    'session: loop {
        let reliable_deadline = watchdog.next_timeout();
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
                    let mut completed_frame = false;
                    while let Some(payload) = reader.next() {
                        completed_frame = true;
                        if hub
                            .send(HubCommand::Reliable { id, bytes: payload })
                            .await
                            .is_err()
                        {
                            emergency = true;
                            break 'session;
                        }
                    }
                    watchdog.observe(completed_frame, reader.has_pending(), Instant::now());
                }
                Ok(None) | Err(_) => break,
            },

            reason = wait_for_reliable_timeout(reliable_deadline) => {
                tracing::warn!(id, ?reason, "timeout ramki niezawodnej");
                emergency = true;
                break;
            },

            // Wejście datagramowe.
            datagram = connection.receive_datagram() => match datagram {
                Ok(datagram) => {
                    let payload = datagram.payload().to_vec();
                    if !try_forward_datagram(&hub, id, payload, &mut budget, Instant::now()) {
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
    tracing::info!(
        id,
        dropped_over_rate = budget.dropped_over_rate,
        dropped_queue_full = budget.dropped_queue_full,
        "sesja zamknięta"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn brak_strumienia_sterujacego_ma_skonczony_deadline() {
        let task =
            tokio::spawn(async { control_stream_with_timeout(std::future::pending::<()>()).await });

        tokio::task::yield_now().await;
        assert!(!task.is_finished());
        tokio::time::advance(CONTROL_STREAM_TIMEOUT).await;
        tokio::task::yield_now().await;

        assert!(task.is_finished());
        assert!(task.await.unwrap().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn brak_pelnej_pierwszej_ramki_nie_daje_sie_przedluzac_drip_feedem() {
        let start = tokio::time::Instant::now();
        let mut watchdog = ReliableWatchdog::new(start);
        tokio::time::advance(FIRST_FRAME_TIMEOUT / 2).await;
        watchdog.observe(false, true, tokio::time::Instant::now());

        let (deadline, reason) = watchdog.next_timeout().expect("deadline pierwszej ramki");
        assert_eq!(deadline, start + FIRST_FRAME_TIMEOUT);
        assert_eq!(reason, ReliableTimeout::FirstFrame);

        tokio::time::advance(FIRST_FRAME_TIMEOUT / 2).await;
        assert_eq!(
            wait_for_reliable_timeout(Some((deadline, reason))).await,
            reason
        );
    }

    #[tokio::test(start_paused = true)]
    async fn niekompletna_kolejna_ramka_ma_deadline_od_pierwszego_bajtu() {
        let start = tokio::time::Instant::now();
        let mut watchdog = ReliableWatchdog::new(start);
        watchdog.observe(true, false, start);
        tokio::time::advance(Duration::from_secs(1)).await;
        let partial_started = tokio::time::Instant::now();
        watchdog.observe(false, true, partial_started);
        let first_deadline = watchdog.next_timeout().expect("deadline częściowej ramki");

        tokio::time::advance(INCOMPLETE_FRAME_TIMEOUT / 2).await;
        watchdog.observe(false, true, tokio::time::Instant::now());

        assert_eq!(watchdog.next_timeout(), Some(first_deadline));
        assert_eq!(first_deadline.0, partial_started + INCOMPLETE_FRAME_TIMEOUT);
        assert_eq!(first_deadline.1, ReliableTimeout::IncompleteFrame);
        tokio::time::advance(INCOMPLETE_FRAME_TIMEOUT / 2).await;
        assert_eq!(
            wait_for_reliable_timeout(Some(first_deadline)).await,
            first_deadline.1
        );
    }

    #[tokio::test(start_paused = true)]
    async fn pelny_ingress_dropuje_datagram_bez_blokowania() {
        let (hub, mut rx) = mpsc::channel(1);
        hub.try_send(HubCommand::Disconnect { id: 7 }).unwrap();
        let now = Instant::now();
        let mut budget = DatagramBudget::new(now);

        assert!(try_forward_datagram(
            &hub,
            1,
            vec![1, 2, 3],
            &mut budget,
            now
        ));

        assert!(matches!(
            rx.try_recv(),
            Ok(HubCommand::Disconnect { id: 7 })
        ));
        assert!(matches!(
            rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        assert_eq!(
            budget.dropped_queue_full, 1,
            "drop przy pełnej kolejce musi być policzony"
        );
    }

    /// Limit tempa huba działa dopiero PO globalnej kolejce, więc jej nie
    /// chroni: powódź z jednej sesji wypycha stamtąd komendy wszystkich
    /// pozostałych. Wiadro odcina nadmiar, zanim datagram dotknie kolejki.
    #[tokio::test(start_paused = true)]
    async fn wiadro_tokenow_odcina_nadmiar_i_odnawia_sie_w_czasie() {
        let start = Instant::now();
        let mut budget = DatagramBudget::new(start);

        for i in 0..DATAGRAM_RATE_LIMIT {
            assert!(
                budget.take(start),
                "datagram {i} odrzucony wewnątrz budżetu"
            );
        }
        assert!(!budget.take(start), "nadmiar przeszedł przez wiadro");
        assert_eq!(budget.dropped_over_rate, 1);

        // Wiadro napełnia się w tempie limitu, więc pół sekundy to pół porcji.
        let later = start + Duration::from_millis(500);
        for i in 0..DATAGRAM_RATE_LIMIT / 2 {
            assert!(budget.take(later), "datagram {i} po odnowie odrzucony");
        }
        assert!(!budget.take(later), "odnowa dała więcej niż upłynęło czasu");
    }

    /// Wiadro ma zapas na skok, ale skończony — cisza nie kumuluje prawa do
    /// dowolnie długiej powodzi.
    #[tokio::test(start_paused = true)]
    async fn dluga_cisza_nie_kumuluje_nieograniczonego_zapasu() {
        let start = Instant::now();
        let mut budget = DatagramBudget::new(start);
        for _ in 0..DATAGRAM_RATE_LIMIT {
            budget.take(start);
        }

        let much_later = start + Duration::from_secs(3_600);
        for _ in 0..DATAGRAM_RATE_LIMIT {
            assert!(budget.take(much_later));
        }

        assert!(
            !budget.take(much_later),
            "godzina ciszy dała zapas ponad jedną porcję"
        );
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
