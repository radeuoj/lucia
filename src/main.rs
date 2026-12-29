use std::{net::SocketAddr, sync::Arc};

use anyhow::{Context, Result};
use axum::{
    body::Body,
    http::{Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use lucia::{AppState, router, upstream::UpstreamClient};
use rust_embed::RustEmbed;
use tokio::net::TcpListener;

/// The built web client (`web/dist`). Debug builds read from disk at runtime;
/// release builds embed the files in the binary.
#[derive(RustEmbed)]
#[folder = "web/dist"]
struct Assets;

fn asset_response(path: &str, bytes: Vec<u8>, include_body: bool) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    // Vite hashes filenames under assets/, so those never change; index.html
    // must be revalidated so a new build is picked up.
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let body = if include_body {
        Body::from(bytes)
    } else {
        Body::empty()
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, cache)
        .body(body)
        .expect("valid response")
}

async fn serve_web(method: Method, uri: Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let include_body = method == Method::GET;

    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };

    if let Some(file) = Assets::get(path) {
        return asset_response(path, file.data.into_owned(), include_body);
    }
    // Unknown paths under assets/ are real 404s; anything else falls back to
    // index.html for client-side routing.
    if path.starts_with("assets/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    match Assets::get("index.html") {
        Some(index) => asset_response("index.html", index.data.into_owned(), include_body),
        None => (StatusCode::NOT_FOUND, "web UI not built (run `bun run build` in web/)")
            .into_response(),
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv()?;

    let base_url = std::env::var("LUCIA_BASE_URL").context(
        "LUCIA_BASE_URL must be set to the provider's base URL (e.g. http://localhost:11434/v1)",
    )?;
    let port: u16 = std::env::var("LUCIA_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3000);

    let api_key = std::env::var("LUCIA_API_KEY")
        .ok()
        .filter(|key| !key.is_empty());

    let state = AppState {
        store: Default::default(),
        client: Arc::new(UpstreamClient::new(&base_url, api_key)),
        tools: Arc::new(lucia::tools::Tools::default()),
        pending: Default::default(),
    };

    let app = router(state).fallback(serve_web);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    eprintln!("lucia listening on http://{addr} (upstream: {base_url})");

    axum::serve(listener, app).await?;
    Ok(())
}
