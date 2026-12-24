pub mod api;
pub mod session;
pub mod upstream;

use std::sync::Arc;

use async_openai::{Client, config::OpenAIConfig};
use axum::{
    Router,
    routing::{get, put},
};

use crate::session::Store;

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub client: Arc<Client<OpenAIConfig>>,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(api::health))
        .route("/models", get(api::list_models))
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
        .route("/sessions/{id}/model", put(api::select_model))
        .with_state(state)
}
