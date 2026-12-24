use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: Role,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct Session {
    pub id: String,
    /// Model used for this session's replies; chosen when the session is created.
    pub model: String,
    pub system: Option<String>,
    pub messages: Vec<Message>,
    pub created_at: u64,
    /// True while an assistant reply is being generated for this session.
    pub busy: bool,
}

/// All sessions live in memory only; they are gone when the process exits.
pub type Store = Arc<RwLock<HashMap<String, Session>>>;

/// Sequential IDs: s1, s2, ...
pub fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("s{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Numeric part of an ID, for stable ordering.
pub fn id_number(id: &str) -> u64 {
    id.trim_start_matches('s').parse().unwrap_or(0)
}

pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}
