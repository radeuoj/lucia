pub mod api;
pub mod session;
pub mod tools;
pub mod upstream;

use std::{collections::HashMap, sync::Arc};

use axum::{
    Router,
    routing::{get, post, put},
};
use tokio::sync::{Mutex, oneshot};

use crate::{session::Store, tools::Tools, upstream::UpstreamClient};

/// Accept/deny decisions waiting for the user, keyed by session + tool call id.
pub type PendingMap = Arc<Mutex<HashMap<String, oneshot::Sender<bool>>>>;

pub fn pending_key(session_id: &str, call_id: &str) -> String {
    format!("{session_id}\0{call_id}")
}

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub client: Arc<UpstreamClient>,
    pub tools: Arc<Tools>,
    pub pending: PendingMap,
}

pub async fn finish_turn(state: &AppState, id: &str) {
    if let Some(session) = state.store.write().await.get_mut(id) {
        session.busy = false;
        session.cancel = None;
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(api::health))
        .route("/models", get(api::list_models))
        .route("/fs", get(api::list_dirs))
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
        .route("/sessions/{id}/stop", post(api::stop_session))
        .route(
            "/sessions/{id}/tool-calls/{call_id}",
            post(api::decide_tool_call),
        )
        .with_state(state)
}
