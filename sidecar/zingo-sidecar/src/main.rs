//! zingo-sidecar — see README.md for setup. All configuration is environment.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, bail};
use tracing_subscriber::EnvFilter;
use zingo_sidecar::api::{AppState, router};
use zingo_sidecar::backend::Backend;
use zingo_sidecar::fake::FakeBackend;
use zingo_sidecar::journal::Journal;

fn env(key: &str, default: &str) -> String {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.to_string())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
    tracing::info!("shutting down");
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();

    let token = env("ZINGO_SIDECAR_TOKEN", "");
    if token.len() < 32 {
        bail!("ZINGO_SIDECAR_TOKEN must be set to 32+ characters (e.g. `openssl rand -hex 32`)");
    }

    let listen: SocketAddr = env("ZINGO_LISTEN", "127.0.0.1:8787").parse().context("ZINGO_LISTEN")?;
    if !listen.ip().is_loopback() && env("ZINGO_ALLOW_NON_LOCAL", "") != "1" {
        bail!(
            "refusing to listen on {listen}: this process holds a hot wallet. Keep it on loopback, or on a \
             private network with ZINGO_ALLOW_NON_LOCAL=1 (never expose it to the internet)"
        );
    }

    let data_dir = PathBuf::from(env("ZINGO_DATA_DIR", "./zingo-data"));
    std::fs::create_dir_all(&data_dir).context("creating ZINGO_DATA_DIR")?;
    let grace: u64 = env("ZINGO_BUILDING_GRACE_SECS", "300").parse().context("ZINGO_BUILDING_GRACE_SECS")?;

    let backend: Arc<dyn Backend> = match env("ZINGO_BACKEND", "zingo").as_str() {
        "fake" => {
            tracing::warn!("ZINGO_BACKEND=fake — in-memory wallet, no chain, never use with real funds");
            Arc::new(FakeBackend::default())
        }
        "zingo" => open_zingo(&data_dir).await?,
        other => bail!("ZINGO_BACKEND={other} (expected zingo or fake)"),
    };

    let journal = Journal::open(data_dir.join("send-journal.jsonl"))?;
    let state = Arc::new(AppState::new(backend, journal, data_dir.join("pool-accounts.json"), token, grace)?);
    let app = router(state);

    let listener = tokio::net::TcpListener::bind(listen).await.with_context(|| format!("binding {listen}"))?;
    tracing::info!("zingo-sidecar listening on {listen}");
    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

#[cfg(feature = "zingo")]
async fn open_zingo(data_dir: &std::path::Path) -> anyhow::Result<Arc<dyn Backend>> {
    use zingo_sidecar::zingo::{ZingoBackend, ZingoConfig};
    let cfg = ZingoConfig {
        chain: env("ZINGO_CHAIN", "test"),
        server: env("ZINGO_SERVER", ""),
        data_dir: data_dir.join("wallet"),
        params_dir: PathBuf::from(env("ZINGO_PARAMS_DIR", "./zcash-params")),
        seed: std::env::var("ZINGO_SEED").ok(),
        birthday: env("ZINGO_BIRTHDAY", "0").parse().context("ZINGO_BIRTHDAY")?,
        min_confirmations: env("ZINGO_MIN_CONF", "3").parse().context("ZINGO_MIN_CONF")?,
        transmit: env("ZINGO_TRANSMIT", "nakednet"),
        sync_every: std::time::Duration::from_secs(env("ZINGO_SYNC_EVERY_SECS", "20").parse().context("ZINGO_SYNC_EVERY_SECS")?),
    };
    if cfg.server.is_empty() {
        bail!("ZINGO_SERVER is required (a light server, e.g. https://testnet.zec.rocks:443)");
    }
    tracing::info!(chain = %cfg.chain, server = %cfg.server, transmit = %cfg.transmit, "opening zingolib wallet");
    Ok(Arc::new(ZingoBackend::open(cfg).await?))
}

#[cfg(not(feature = "zingo"))]
async fn open_zingo(_data_dir: &std::path::Path) -> anyhow::Result<Arc<dyn Backend>> {
    bail!("this binary was built without the `zingo` feature; use ZINGO_BACKEND=fake or rebuild with default features")
}
