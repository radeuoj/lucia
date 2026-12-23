use std::convert::Infallible;

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{
        Sse,
        sse::{Event, KeepAlive},
    },
};
use futures::Stream;
use serde::{Deserialize, Serialize};

use crate::{
    AppState,
    session::{Message, Role, Session, id_number, new_id, unix_now},
    upstream,
};

// ---------- errors & DTOs ----------

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub error: String,
}

pub type ApiError = (StatusCode, Json<ErrorBody>);

fn error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (
        status,
        Json(ErrorBody {
            error: message.into(),
        }),
    )
}

#[derive(Debug, Deserialize)]
pub struct CreateSessionBody {
    #[serde(default)]
    pub system: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PostMessageBody {
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct SessionView {
    pub id: String,
    pub system: Option<String>,
    pub messages: Vec<Message>,
    pub created_at: u64,
}

impl From<&Session> for SessionView {
    fn from(s: &Session) -> Self {
        Self {
            id: s.id.clone(),
            system: s.system.clone(),
            messages: s.messages.clone(),
            created_at: s.created_at,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct SessionSummary {
    pub id: String,
    /// First user message, flattened and truncated, for display in a session list.
    pub title: Option<String>,
    pub message_count: usize,
    pub created_at: u64,
}

fn session_title(session: &Session) -> Option<String> {
    const MAX_CHARS: usize = 40;
    session
        .messages
        .iter()
        .find(|m| m.role == Role::User)
        .map(|m| {
            let flat = m.content.split_whitespace().collect::<Vec<_>>().join(" ");
            let mut title: String = flat.chars().take(MAX_CHARS).collect();
            if flat.chars().count() > MAX_CHARS {
                title.push('…');
            }
            title
        })
}

#[derive(Debug, Deserialize)]
pub struct SelectModelBody {
    pub model: String,
}

#[derive(Debug, Serialize)]
pub struct ModelsView {
    pub current: String,
    pub models: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ModelView {
    pub current: String,
}

// SSE event payloads: the client gets these as `data: {...}` under a named event.

#[derive(Debug, Serialize)]
pub struct DeltaEvent<'a> {
    pub text: &'a str,
}

#[derive(Debug, Serialize)]
pub struct DoneEvent<'a> {
    pub message: &'a Message,
}

#[derive(Debug, Serialize)]
pub struct ErrorEvent<'a> {
    pub message: &'a str,
}

// ---------- handlers ----------

pub async fn health() -> &'static str {
    "ok"
}

/// Current model plus the list of models available from the upstream provider.
/// If the provider can't be listed, still returns the current model so the UI
/// can keep showing and selecting it.
pub async fn list_models(State(state): State<AppState>) -> Json<ModelsView> {
    let current = state.model.read().await.clone();
    let mut models: Vec<String> = match state.client.models().list().await {
        Ok(response) => response.data.into_iter().map(|m| m.id).collect(),
        Err(_) => Vec::new(),
    };
    if !models.iter().any(|m| m == &current) {
        models.push(current.clone());
    }
    models.sort();
    models.dedup();
    Json(ModelsView { current, models })
}

/// Change the model used for subsequent replies.
pub async fn select_model(
    State(state): State<AppState>,
    Json(body): Json<SelectModelBody>,
) -> Result<Json<ModelView>, ApiError> {
    let model = body.model.trim().to_string();
    if model.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "model must not be empty"));
    }
    *state.model.write().await = model.clone();
    Ok(Json(ModelView { current: model }))
}

pub async fn create_session(
    State(state): State<AppState>,
    body: Option<Json<CreateSessionBody>>,
) -> Result<(StatusCode, Json<SessionView>), ApiError> {
    let system = body
        .and_then(|Json(b)| b.system)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let session = Session {
        id: new_id(),
        system,
        messages: Vec::new(),
        created_at: unix_now(),
        busy: false,
    };
    let view = SessionView::from(&session);
    state
        .store
        .write()
        .await
        .insert(session.id.clone(), session);
    Ok((StatusCode::CREATED, Json(view)))
}

pub async fn list_sessions(State(state): State<AppState>) -> Json<Vec<SessionSummary>> {
    let sessions = state.store.read().await;
    let mut list: Vec<SessionSummary> = sessions
        .values()
        .map(|s| SessionSummary {
            id: s.id.clone(),
            title: session_title(s),
            message_count: s.messages.len(),
            created_at: s.created_at,
        })
        .collect();
    // Newest chats first; IDs break ties between sessions created in the same second.
    list.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| id_number(&b.id).cmp(&id_number(&a.id)))
    });
    Json(list)
}

pub async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SessionView>, ApiError> {
    let sessions = state.store.read().await;
    let session = sessions
        .get(&id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, format!("session {id} not found")))?;
    Ok(Json(SessionView::from(session)))
}

pub async fn delete_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match state.store.write().await.remove(&id) {
        Some(_) => Ok(StatusCode::NO_CONTENT),
        None => Err(error(
            StatusCode::NOT_FOUND,
            format!("session {id} not found"),
        )),
    }
}

async fn clear_busy(state: &AppState, id: &str) {
    if let Some(session) = state.store.write().await.get_mut(id) {
        session.busy = false;
    }
}

/// Add a user message to a session and stream the assistant reply as SSE.
pub async fn post_message(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<PostMessageBody>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let content = body.content.trim().to_string();
    if content.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "content must not be empty"));
    }

    // Lock briefly: check busy, claim the session, snapshot the conversation.
    let (system, history) = {
        let mut sessions = state.store.write().await;
        let session = sessions
            .get_mut(&id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, format!("session {id} not found")))?;
        if session.busy {
            return Err(error(
                StatusCode::CONFLICT,
                format!("session {id} is already generating a reply"),
            ));
        }
        session.busy = true;
        (session.system.clone(), session.messages.clone())
    };

    // Start the upstream call before saving anything, so a provider error is a
    // real HTTP error and leaves the session untouched. Snapshot the model so a
    // switch while streaming only affects later replies.
    let model = state.model.read().await.clone();
    let request = match upstream::build_request(&model, system.as_deref(), &history, &content) {
        Ok(request) => request,
        Err(e) => {
            clear_busy(&state, &id).await;
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("could not build request: {e}"),
            ));
        }
    };
    let stream = match state.client.chat().create_stream(request).await {
        Ok(stream) => stream,
        Err(e) => {
            clear_busy(&state, &id).await;
            return Err(error(
                StatusCode::BAD_GATEWAY,
                format!("upstream model error: {e}"),
            ));
        }
    };

    // Upstream accepted the request: record the user message now.
    {
        let mut sessions = state.store.write().await;
        if let Some(session) = sessions.get_mut(&id) {
            session.messages.push(Message {
                role: Role::User,
                content,
            });
        }
    }

    // The task owns the stream, finalization, and clearing `busy`.
    let rx = upstream::spawn_reply(state, id, stream);
    Ok(Sse::new(rx).keep_alive(KeepAlive::default()))
}
