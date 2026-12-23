pub mod api;
pub mod session;
pub mod upstream;

use std::sync::Arc;

use async_openai::{Client, config::OpenAIConfig};
use axum::{
    Router,
    routing::{get, put},
};
use tokio::sync::RwLock;

use crate::session::Store;

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub client: Arc<Client<OpenAIConfig>>,
    /// Model used for new replies; can be changed at runtime via `PUT /model`.
    pub model: Arc<RwLock<String>>,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(api::health))
        .route("/models", get(api::list_models))
        .route("/model", put(api::select_model))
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
