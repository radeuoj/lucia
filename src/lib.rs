pub mod api;
pub mod session;
pub mod upstream;

use std::sync::Arc;

use async_openai::{Client, config::OpenAIConfig};
use axum::{Router, routing::get};

use crate::session::Store;

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub client: Arc<Client<OpenAIConfig>>,
    pub model: Arc<str>,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(api::health))
        .route(
            "/sessions",
            get(api::list_sessions).post(api::create_session),
        )
        .route(
            "/sessions/{id}",
            get(api::get_session)
                .post(api::post_message)
                .delete(api::delete_session),
        )
        .with_state(state)
}
