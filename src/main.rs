use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use anyhow::{Context, Result};
use async_openai::{Client, config::OpenAIConfig};
use lucia::{AppState, router};
use tokio::net::TcpListener;
use tower_http::services::{ServeDir, ServeFile};

#[tokio::main]
async fn main() -> Result<()> {
    let base_url = std::env::var("LUCIA_BASE_URL")
        .unwrap_or_else(|_| "http://172.25.144.1:11434/v1".to_string());
    let model = std::env::var("LUCIA_MODEL").unwrap_or_else(|_| "gemma4".to_string());
    let port: u16 = std::env::var("LUCIA_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3000);

    let mut config = OpenAIConfig::new().with_api_base(&base_url);
    if let Ok(key) = std::env::var("LUCIA_API_KEY")
        && !key.is_empty()
    {
        config = config.with_api_key(key);
    }

    let state = AppState {
        store: Default::default(),
        client: Arc::new(Client::with_config(config)),
        model: Arc::new(tokio::sync::RwLock::new(model.clone())),
    };

    // Serve the built web UI (web/dist) alongside the API when it exists.
    // `bun run build` in web/ produces it; in dev, use Vite on :5173 instead.
    let web_dir =
        PathBuf::from(std::env::var("LUCIA_WEB_DIR").unwrap_or_else(|_| "web/dist".into()));
    let index = web_dir.join("index.html");
    let app = if index.is_file() {
        eprintln!("serving web UI from {}", web_dir.display());
        router(state).fallback_service(ServeDir::new(&web_dir).fallback(ServeFile::new(index)))
    } else {
        eprintln!(
            "no web build at {}; serving API only (run `bun run build` in web/)",
            web_dir.display()
        );
        router(state)
    };

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    eprintln!("lucia listening on http://{addr} (model: {model}, upstream: {base_url})");

    axum::serve(listener, app).await?;
    Ok(())
}
