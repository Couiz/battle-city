//! Serwer co-opu Tank 1990. Biblioteczny bootstrap pozwala testom podnieść
//! prawdziwy endpoint WebTransport w tym samym procesie co klienci.

pub mod config;
pub mod hub;
pub mod room;
pub mod rooms;
pub mod session;

use anyhow::{anyhow, Context, Result};
use config::ServerOptions;
use hub::HUB_QUEUE_CAPACITY;
use std::future::Future;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::{JoinHandle, JoinSet};
use wtransport::{Endpoint, Identity, ServerConfig};

/// Twardy limit wszystkich równocześnie obsługiwanych połączeń WebTransport.
pub const MAX_ACTIVE_CONNECTIONS: usize = 64;

fn session_limiter(limit: usize) -> Arc<Semaphore> {
    Arc::new(Semaphore::new(limit))
}

async fn acquire_session_permit(limiter: &Arc<Semaphore>) -> OwnedSemaphorePermit {
    limiter
        .clone()
        .acquire_owned()
        .await
        .expect("limiter sesji nie jest zamykany")
}

/// Górna granica czasu na dokończenie handshake'u QUIC/WebTransport. Permit
/// limitu sesji jest brany przed handshakiem, a `CONTROL_STREAM_TIMEOUT`
/// pilnuje dopiero zaakceptowanego połączenia — bez tego deadline'u
/// [`MAX_ACTIVE_CONNECTIONS`] wiszących handshake'ów zablokowałoby serwer.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Zwraca `None`, gdy operacja nie zmieściła się w [`HANDSHAKE_TIMEOUT`].
async fn accept_with_timeout<F: Future>(op: F) -> Option<F::Output> {
    tokio::time::timeout(HANDSHAKE_TIMEOUT, op).await.ok()
}

/// Górna granica bezczynności połączenia QUIC. Ustawiamy ją jawnie zamiast
/// polegać na domyślnej wartości quinn, bo jest to ostatnia linia obrony
/// przed sesją milczącą na wszystkich warstwach wyżej. Wartość przekracza
/// okresy warstwy aplikacyjnej: o losie grającego decyduje kontrola ciszy
/// pokoju, a o losie bezczynnego — przeglądy sesji w hubie.
const MAX_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Okres sond keepalive. Poza fazą Playing serwer nic nie wysyła, a
/// WebTransport w przeglądarce nie ma własnego keepalive — bez tych PING-ów
/// QUIC zrywałby hosta czekającego w lobby na kolegę z kodem pokoju.
const KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(10);

/// Składa konfigurację endpointu. Limit bezczynności i keepalive są
/// parametrami, żeby test mógł sprawdzić ich walidację i wzajemną relację.
fn build_server_config(
    bind: SocketAddr,
    identity: Identity,
    max_idle_timeout: Duration,
    keep_alive_interval: Option<Duration>,
) -> Result<ServerConfig> {
    // Jedna zgubiona sonda nie może kosztować połączenia, więc keepalive musi
    // zmieścić się w limicie bezczynności dwa razy.
    if let Some(interval) = keep_alive_interval {
        if interval * 2 > max_idle_timeout {
            return Err(anyhow!(
                "keepalive {interval:?} nie zdąży się powtórzyć przed limitem bezczynności {max_idle_timeout:?}"
            ));
        }
    }
    Ok(ServerConfig::builder()
        .with_bind_address(bind)
        .with_identity(identity)
        .max_idle_timeout(Some(max_idle_timeout))
        .map_err(|_| {
            anyhow!("limit bezczynności {max_idle_timeout:?} jest poza zakresem akceptowanym przez QUIC")
        })?
        .keep_alive_interval(keep_alive_interval)
        .build())
}

/// Działający serwer. Uchwyt utrzymuje endpoint oraz zadania huba i sesji;
/// jego upuszczenie kończy cały serwer uruchomiony przez [`serve`].
pub struct Running {
    pub addr: SocketAddr,
    /// SHA-256 certyfikatu przekazywane klientowi jako `serverCertificateHashes`.
    pub cert_hash: Vec<u8>,
    accept_task: JoinHandle<()>,
    hub_task: JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.accept_task.abort();
        self.hub_task.abort();
    }
}

/// Uruchamia endpoint, bounded ingress huba i pętlę przyjmującą sesje.
/// Funkcja wraca po zbindowaniu gniazda; [`Running`] kontroluje lifetime serwera.
pub fn serve(opts: ServerOptions) -> Result<Running> {
    let identity = Identity::self_signed(["localhost", "127.0.0.1", "::1"])
        .context("nie udało się wygenerować certyfikatu self-signed")?;
    let cert_hash = identity
        .certificate_chain()
        .as_slice()
        .first()
        .context("pusty łańcuch certyfikatów")?
        .hash()
        .as_ref()
        .to_vec();

    let server_config = build_server_config(
        opts.bind,
        identity,
        MAX_IDLE_TIMEOUT,
        Some(KEEP_ALIVE_INTERVAL),
    )?;
    let endpoint = Endpoint::server(server_config).context("nasłuch QUIC")?;
    let addr = endpoint.local_addr().context("adres endpointu")?;

    // Task 10 ustanowił bounded ingress. Datagramy mogą być tracone przy
    // przepełnieniu w `session`, a komendy reliable zachowują backpressure.
    let (hub_tx, hub_rx) = tokio::sync::mpsc::channel(HUB_QUEUE_CAPACITY);
    let hub_task = tokio::spawn(hub::Hub::run(opts, hub_rx));
    let accept_task = tokio::spawn(async move {
        let mut next_id: u64 = 1;
        let mut sessions = JoinSet::new();
        let limiter = session_limiter(MAX_ACTIVE_CONNECTIONS);
        loop {
            let permit = loop {
                tokio::select! {
                    permit = acquire_session_permit(&limiter) => break permit,
                    result = sessions.join_next(), if !sessions.is_empty() => {
                        if let Some(Err(error)) = result {
                            tracing::warn!(error = %error, "zadanie sesji zakończyło się błędem");
                        }
                    }
                }
            };
            let incoming = endpoint.accept().await;
            let hub_tx = hub_tx.clone();
            let id = next_id;
            next_id = next_id.wrapping_add(1);
            sessions.spawn(async move {
                let _permit = permit;
                let handshake = accept_with_timeout(async move {
                    match incoming.await {
                        Ok(request) => match request.accept().await {
                            Ok(connection) => Some(connection),
                            Err(error) => {
                                tracing::warn!(id, error = %error, "odrzucona sesja");
                                None
                            }
                        },
                        Err(error) => {
                            tracing::warn!(id, error = %error, "błędne żądanie sesji");
                            None
                        }
                    }
                })
                .await;
                match handshake {
                    Some(Some(connection)) => session::run_session(id, connection, hub_tx).await,
                    Some(None) => {}
                    None => tracing::warn!(id, "handshake przekroczył limit czasu"),
                }
            });
        }
    });

    Ok(Running {
        addr,
        cert_hash,
        accept_task,
        hub_task,
    })
}

/// Zapisuje konfigurację hasha akceptowaną przez klienta przeglądarkowego.
pub fn write_cert_hash(running: &Running, path: &Path) -> Result<()> {
    let hex: String = running
        .cert_hash
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let values: Vec<String> = running.cert_hash.iter().map(ToString::to_string).collect();
    let json = format!(
        "{{\"algorithm\":\"sha-256\",\"value\":[{}],\"hex\":\"{hex}\",\"url\":\"{}\"}}\n",
        values.join(","),
        cert_hash_url(running.addr),
    );
    std::fs::write(path, json)
        .with_context(|| format!("zapis hasha certyfikatu do {}", path.display()))?;
    Ok(())
}

fn cert_hash_url(mut addr: SocketAddr) -> String {
    // Lokalny klient musi trafić w tę samą rodzinę IP co gniazdo QUIC.
    // Adres wildcard służy do bind, więc publikujemy odpowiadający mu loopback.
    if addr.ip().is_unspecified() {
        addr.set_ip(if addr.is_ipv4() {
            std::net::Ipv4Addr::LOCALHOST.into()
        } else {
            std::net::Ipv6Addr::LOCALHOST.into()
        });
    }
    format!("https://{addr}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cert_hash_url_zachowuje_adres_i_port_nasluchu() {
        for (bound, expected) in [
            ("127.0.0.1:4433", "https://127.0.0.1:4433"),
            ("192.0.2.4:49152", "https://192.0.2.4:49152"),
            ("[::1]:4434", "https://[::1]:4434"),
            ("[2001:db8::1]:49153", "https://[2001:db8::1]:49153"),
            ("0.0.0.0:8001", "https://127.0.0.1:8001"),
            ("[::]:8002", "https://[::1]:8002"),
        ] {
            let addr: SocketAddr = bound.parse().unwrap();
            assert_eq!(cert_hash_url(addr), expected, "bind={bound}");
        }
    }

    /// `max_idle_timeout` ustawiamy jawnie, więc konfiguracja musi przechodzić
    /// przez fallible builder wtransportu. Odrzucenie wartości spoza zakresu
    /// QUIC może pochodzić wyłącznie z tego wywołania — to dowód, że opcja
    /// naprawdę trafia do `ServerConfig`, którego pól nie da się odczytać
    /// z zewnątrz (są `pub(crate)`).
    #[test]
    fn config_serwera_przepuszcza_limit_bezczynnosci_przez_walidacje() {
        let bind: SocketAddr = "127.0.0.1:0".parse().unwrap();
        let identity = || Identity::self_signed(["localhost"]).unwrap();

        assert!(
            build_server_config(bind, identity(), MAX_IDLE_TIMEOUT, None).is_ok(),
            "domyślny limit bezczynności musi być akceptowany przez QUIC"
        );

        let error =
            build_server_config(bind, identity(), Duration::from_secs(u64::MAX / 1000), None)
                .expect_err("limit spoza zakresu QUIC musi zostać odrzucony")
                .to_string();
        assert!(
            error.contains("bezczynności"),
            "komunikat nie wskazuje limitu bezczynności: {error}"
        );
    }

    /// Poza fazą Playing serwer nic nie wysyła, a WebTransport w przeglądarce
    /// nie ma własnego keepalive. Bez PING-ów QUIC zrywa hosta czekającego w
    /// lobby dłużej niż [`MAX_IDLE_TIMEOUT`]. Keepalive musi zdążyć się
    /// powtórzyć, zanim ten limit upłynie — inaczej jedna zgubiona sonda kończy
    /// zdrowe połączenie.
    #[test]
    fn keepalive_musi_zdazyc_sie_powtorzyc_przed_limitem_bezczynnosci() {
        let bind: SocketAddr = "127.0.0.1:0".parse().unwrap();
        let identity = || Identity::self_signed(["localhost"]).unwrap();

        assert!(
            build_server_config(
                bind,
                identity(),
                MAX_IDLE_TIMEOUT,
                Some(KEEP_ALIVE_INTERVAL)
            )
            .is_ok(),
            "domyślna para keepalive/limit bezczynności musi być akceptowana"
        );

        let too_rare = MAX_IDLE_TIMEOUT / 2 + Duration::from_millis(1);
        let error = build_server_config(bind, identity(), MAX_IDLE_TIMEOUT, Some(too_rare))
            .expect_err("keepalive bez zapasu na powtórkę musi zostać odrzucony")
            .to_string();
        assert!(
            error.contains("keepalive"),
            "komunikat nie wskazuje keepalive: {error}"
        );
    }

    /// Limit transportu musi być dłuższy niż okresy warstwy aplikacyjnej —
    /// o rozłączeniu grającego decyduje kontrola ciszy pokoju, nie QUIC.
    #[test]
    fn limit_bezczynnosci_transportu_przekracza_okresy_aplikacji() {
        assert!(
            MAX_IDLE_TIMEOUT > Duration::from_millis(crate::room::SILENCE_TIMEOUT_MS),
            "QUIC zrywałby połączenie przed kontrolą ciszy pokoju"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn limit_aktywnych_polaczen_blokuje_przyjecie_ponad_cap() {
        let limiter = session_limiter(2);
        let first = acquire_session_permit(&limiter).await;
        let second = acquire_session_permit(&limiter).await;
        let waiting_limiter = limiter.clone();
        let waiting = tokio::spawn(async move { acquire_session_permit(&waiting_limiter).await });

        tokio::task::yield_now().await;
        assert!(!waiting.is_finished(), "trzecia sesja ominęła cap");
        drop(first);
        tokio::task::yield_now().await;
        assert!(
            waiting.is_finished(),
            "zwolniony permit nie obudził acceptu"
        );

        let third = waiting.await.unwrap();
        drop((second, third));
    }

    #[tokio::test(start_paused = true)]
    async fn wiszacy_handshake_zwalnia_permit_po_timeoucie() {
        let limiter = session_limiter(1);
        let permit = acquire_session_permit(&limiter).await;
        let hanging = tokio::spawn(async move {
            let _permit = permit;
            accept_with_timeout(std::future::pending::<()>()).await
        });

        let waiting_limiter = limiter.clone();
        let waiting = tokio::spawn(async move { acquire_session_permit(&waiting_limiter).await });
        tokio::task::yield_now().await;
        assert!(
            !waiting.is_finished(),
            "wiszący handshake oddał permit przed czasem"
        );

        let recovered = tokio::time::timeout(HANDSHAKE_TIMEOUT * 2, waiting).await;
        assert!(
            recovered.is_ok(),
            "permit nie wrócił po timeoucie handshake'u"
        );
        assert!(
            hanging.await.unwrap().is_none(),
            "wiszący handshake powinien zgłosić przekroczenie czasu"
        );
    }
}
