use std::{
    convert::Infallible,
    path::{Path as FsPath, PathBuf},
};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{
        Sse,
        sse::{Event, KeepAlive},
    },
};
use futures::Stream;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::{
    AppState, pending_key,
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

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// Resolve a user-supplied directory (`~` expands to home) to an existing
/// canonical directory.
fn resolve_dir(input: Option<&str>) -> Result<PathBuf, String> {
    let raw = input
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("~");
    let path = if raw == "~" {
        home_dir()
    } else if let Some(rest) = raw.strip_prefix("~/") {
        home_dir().join(rest)
    } else {
        PathBuf::from(raw)
    };
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    if !canonical.is_dir() {
        return Err(format!("{} is not a directory", canonical.display()));
    }
    Ok(canonical)
}

fn path_string(path: &FsPath) -> String {
    path.to_string_lossy().into_owned()
}

#[derive(Debug, Deserialize)]
pub struct FsQuery {
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DirEntryView {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct FsView {
    pub path: String,
    pub parent: Option<String>,
    pub dirs: Vec<DirEntryView>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSessionBody {
    /// Required; the session's model for all of its replies.
    #[serde(default)]
    pub model: String,
    /// Working directory for shell commands; defaults to `~`.
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PostMessageBody {
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct SessionView {
    pub id: String,
    pub model: String,
    pub cwd: String,
    pub messages: Vec<Message>,
    pub created_at: u64,
}

impl From<&Session> for SessionView {
    fn from(s: &Session) -> Self {
        Self {
            id: s.id.clone(),
            model: s.model.clone(),
            cwd: s.cwd.clone(),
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
    pub models: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Accept,
    Deny,
}

#[derive(Debug, Deserialize)]
pub struct ToolDecisionBody {
    pub decision: Decision,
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

#[derive(Debug, Serialize)]
pub struct ToolCallEvent<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub arguments: &'a str,
    pub cwd: &'a str,
}

#[derive(Debug, Serialize)]
pub struct ToolResultEvent<'a> {
    pub id: &'a str,
    pub output: &'a str,
    pub is_error: bool,
}

#[derive(Debug, Serialize)]
pub struct StoppedEvent {}

// ---------- handlers ----------

pub async fn health() -> &'static str {
    "ok"
}

/// Models available from the upstream provider, sorted alphabetically.
/// Returns an empty list if the provider can't be reached.
pub async fn list_models(State(state): State<AppState>) -> Json<ModelsView> {
    let mut models: Vec<String> = match state.client.models().list().await {
        Ok(response) => response.data.into_iter().map(|m| m.id).collect(),
        Err(_) => Vec::new(),
    };
    models.sort();
    models.dedup();
    Json(ModelsView { models })
}

/// List subdirectories of a path for the folder picker. Defaults to `~`.
pub async fn list_dirs(Query(query): Query<FsQuery>) -> Result<Json<FsView>, ApiError> {
    let path = resolve_dir(query.path.as_deref())
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    let mut dirs = Vec::new();
    let entries = std::fs::read_dir(&path).map_err(|e| {
        error(
            StatusCode::BAD_REQUEST,
            format!("cannot read {}: {e}", path.display()),
        )
    })?;
    for entry in entries.flatten() {
        let entry_path = entry.path();
        if entry_path.is_dir() {
            dirs.push(DirEntryView {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: path_string(&entry_path),
            });
        }
    }
    dirs.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    let parent = path.parent().map(path_string);
    Ok(Json(FsView {
        path: path_string(&path),
        parent,
        dirs,
    }))
}

/// Change the model used for a session's subsequent replies.
pub async fn select_model(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SelectModelBody>,
) -> Result<Json<SessionView>, ApiError> {
    let model = body.model.trim().to_string();
    if model.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "model must not be empty"));
    }
    let mut sessions = state.store.write().await;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, format!("session {id} not found")))?;
    session.model = model;
    Ok(Json(SessionView::from(&*session)))
}

pub async fn create_session(
    State(state): State<AppState>,
    body: Option<Json<CreateSessionBody>>,
) -> Result<(StatusCode, Json<SessionView>), ApiError> {
    let body = body.map(|Json(b)| b).unwrap_or(CreateSessionBody {
        model: String::new(),
        cwd: None,
    });
    let model = body.model.trim().to_string();
    if model.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "model is required"));
    }
    let cwd = resolve_dir(body.cwd.as_deref())
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;

    let session = Session {
        id: new_id(),
        model,
        cwd: path_string(&cwd),
        messages: Vec::new(),
        created_at: unix_now(),
        busy: false,
        cancel: None,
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
    let mut sessions = state.store.write().await;
    let Some(session) = sessions.get(&id) else {
        return Err(error(
            StatusCode::NOT_FOUND,
            format!("session {id} not found"),
        ));
    };
    // Stop any running turn (including a running shell command) before removing.
    if let Some(cancel) = &session.cancel {
        let _ = cancel.send(true);
    }
    sessions.remove(&id);
    Ok(StatusCode::NO_CONTENT)
}

/// Cancel the active turn for a session, if any.
pub async fn stop_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let sessions = state.store.read().await;
    let session = sessions
        .get(&id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, format!("session {id} not found")))?;
    if let Some(cancel) = &session.cancel {
        let _ = cancel.send(true);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Accept or deny a pending shell command.
pub async fn decide_tool_call(
    State(state): State<AppState>,
    Path((id, call_id)): Path<(String, String)>,
    Json(body): Json<ToolDecisionBody>,
) -> Result<StatusCode, ApiError> {
    let key = pending_key(&id, &call_id);
    let pending = state.pending.lock().await.remove(&key);
    let Some(tx) = pending else {
        return Err(error(
            StatusCode::NOT_FOUND,
            format!("no pending tool call {call_id} in session {id}"),
        ));
    };
    let accept = matches!(body.decision, Decision::Accept);
    let _ = tx.send(accept);
    Ok(StatusCode::NO_CONTENT)
}

async fn release_session(state: &AppState, id: &str) {
    if let Some(session) = state.store.write().await.get_mut(id) {
        session.busy = false;
        session.cancel = None;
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

    let (cancel_tx, cancel_rx) = watch::channel(false);

    // Lock briefly: check busy, claim the session, snapshot the conversation,
    // model and working directory (changes while streaming only affect later
    // turns).
    let (model, history, cwd) = {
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
        session.cancel = Some(cancel_tx);
        (
            session.model.clone(),
            session.messages.clone(),
            session.cwd.clone(),
        )
    };

    let user_message = Message::user(content);
    let mut turn_history = history;
    turn_history.push(user_message.clone());

    // Start the upstream call before saving anything, so a provider error is a
    // real HTTP error and leaves the session untouched.
    let request = match upstream::build_request(&model, &turn_history, &state.tools) {
        Ok(request) => request,
        Err(e) => {
            release_session(&state, &id).await;
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("could not build request: {e}"),
            ));
        }
    };
    let stream = match state.client.chat().create_stream(request).await {
        Ok(stream) => stream,
        Err(e) => {
            release_session(&state, &id).await;
            return Err(error(
                StatusCode::BAD_GATEWAY,
                format!("upstream model error: {e}"),
            ));
        }
    };

    // Upstream accepted the request: record the user message now.
    let saved = {
        let mut sessions = state.store.write().await;
        match sessions.get_mut(&id) {
            Some(session) => {
                session.messages.push(user_message);
                true
            }
            None => false,
        }
    };
    if !saved {
        return Err(error(
            StatusCode::NOT_FOUND,
            format!("session {id} not found"),
        ));
    }

    // The task owns the stream, tool loop, finalization, and clearing `busy`.
    let rx = upstream::spawn_reply(state, id, stream, turn_history, model, cwd, cancel_rx);
    Ok(Sse::new(rx).keep_alive(KeepAlive::default()))
}
