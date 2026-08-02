use anyhow::Result;
use tank_core::proto::PROTOCOL_VERSION;
use tank_server::config::ServerOptions;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "tank_server=info".into()),
        )
        .init();

    let opts = ServerOptions::from_env()?;
    let cert_path = opts.cert_hash_path.clone();
    let running = tank_server::serve(opts)?;
    tank_server::write_cert_hash(&running, &cert_path)?;
    tracing::info!(
        addr = %running.addr,
        path = %cert_path.display(),
        version = PROTOCOL_VERSION,
        "tank-server nasłuchuje, hash certyfikatu zapisany"
    );
    tokio::signal::ctrl_c().await?;
    Ok(())
}
