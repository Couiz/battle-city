//! Serwer co-opu Tank 1990: WebTransport (QUIC) + autorytatywna pętla pokoi.

mod config;
mod hub;
mod room;
mod rooms;
mod session;

use anyhow::{Context, Result};
use config::ServerOptions;
use tank_core::proto::PROTOCOL_VERSION;
use wtransport::{Endpoint, Identity, ServerConfig};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "tank_server=info".into()),
        )
        .init();

    let opts = ServerOptions::from_env()?;

    // Certyfikat self-signed na potrzeby developmentu. Przeglądarka przyjmie go
    // tylko przez `serverCertificateHashes`, dlatego hash trafia do pliku, który
    // klient pobiera ze statycznego serwera plików.
    let identity = Identity::self_signed(["localhost", "127.0.0.1", "::1"])
        .context("nie udało się wygenerować certyfikatu self-signed")?;
    let (cert_hash_json, cert_hash_hex) = cert_hash_json(&identity, &opts)?;

    let server_config = ServerConfig::builder()
        .with_bind_address(opts.bind)
        .with_identity(identity)
        .build();
    let endpoint = Endpoint::server(server_config).context("nasłuch QUIC")?;
    write_cert_hash(&cert_hash_json, &cert_hash_hex, &opts).context("zapis hasha certyfikatu")?;

    tracing::info!(
        bind = %opts.bind,
        version = PROTOCOL_VERSION,
        "tank-server nasłuchuje"
    );

    let (hub_tx, hub_rx) = tokio::sync::mpsc::channel(hub::HUB_QUEUE_CAPACITY);
    tokio::spawn(hub::Hub::run(opts.clone(), hub_rx));

    let mut next_id: u64 = 1;
    loop {
        let incoming = endpoint.accept().await;
        let hub_tx = hub_tx.clone();
        let id = next_id;
        next_id += 1;
        tokio::spawn(async move {
            match incoming.await {
                Ok(request) => match request.accept().await {
                    Ok(connection) => session::run_session(id, connection, hub_tx).await,
                    Err(error) => tracing::warn!(id, error = %error, "odrzucona sesja"),
                },
                Err(error) => tracing::warn!(id, error = %error, "błędne żądanie sesji"),
            }
        });
    }
}

fn cert_hash_json(identity: &Identity, opts: &ServerOptions) -> Result<(String, String)> {
    let chain = identity.certificate_chain();
    let cert = chain
        .as_slice()
        .first()
        .context("pusty łańcuch certyfikatów")?;
    let hash = cert.hash();
    let bytes: &[u8] = hash.as_ref();
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let values: Vec<String> = bytes.iter().map(|byte| byte.to_string()).collect();
    let json = format!(
        "{{\"algorithm\":\"sha-256\",\"value\":[{}],\"hex\":\"{hex}\",\"url\":\"{}\"}}\n",
        values.join(","),
        cert_hash_url(opts.bind.port()),
    );
    Ok((json, hex))
}

fn write_cert_hash(json: &str, hex: &str, opts: &ServerOptions) -> Result<()> {
    std::fs::write(&opts.cert_hash_path, json)?;
    tracing::info!(path = %opts.cert_hash_path.display(), hex = %hex, "hash certyfikatu zapisany");
    Ok(())
}

fn cert_hash_url(port: u16) -> String {
    format!("https://localhost:{port}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adres_klienta_uzywa_localhost_i_portu_nasluchu() {
        assert_eq!(cert_hash_url(4433), "https://localhost:4433");
        assert_eq!(cert_hash_url(5000), "https://localhost:5000");
    }
}
