pub mod shell;

use std::{path::PathBuf, sync::Arc};

use async_trait::async_trait;
use serde_json::Value;
use tokio::sync::watch;

use crate::tools::shell::ShellTool;

#[derive(Debug, Clone)]
pub struct ToolOutput {
    pub content: String,
    pub is_error: bool,
}

pub struct ToolCtx {
    pub cwd: PathBuf,
    pub cancel: watch::Receiver<bool>,
}

#[async_trait]
pub trait Tool: Send + Sync {
    fn name(&self) -> &str;
    fn description(&self) -> &str;
    /// JSON Schema for the tool's arguments object.
    fn parameters(&self) -> Value;
    async fn execute(&self, args: Value, ctx: &ToolCtx) -> ToolOutput;
}

/// Tools available to the model. Kept as a registry so adding tools later is
/// just another module and one `new` entry.
pub struct Tools {
    tools: Vec<Arc<dyn Tool>>,
}

impl Tools {
    pub fn new(tools: Vec<Arc<dyn Tool>>) -> Self {
        Self { tools }
    }

    pub fn get(&self, name: &str) -> Option<&Arc<dyn Tool>> {
        self.tools.iter().find(|t| t.name() == name)
    }

    pub fn all(&self) -> &[Arc<dyn Tool>] {
        &self.tools
    }
}

impl Default for Tools {
    fn default() -> Self {
        Self::new(vec![Arc::new(ShellTool)])
    }
}

impl std::fmt::Debug for Tools {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.tools.iter().map(|t| t.name()).collect();
        f.debug_struct("Tools").field("names", &names).finish()
    }
}

/// Resolves once the session's cancel flag is set (or its sender is gone).
pub async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    loop {
        if rx.changed().await.is_err() {
            return;
        }
        if *rx.borrow() {
            return;
        }
    }
}

pub fn is_cancelled(rx: &watch::Receiver<bool>) -> bool {
    *rx.borrow()
}
