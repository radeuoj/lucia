use std::{process::ExitStatus, process::Stdio, time::Duration};

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    task::JoinHandle,
};

use super::{Tool, ToolCtx, ToolOutput, wait_cancelled};

pub const NAME: &str = "shell";
const TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT: usize = 64 * 1024;

pub struct ShellTool;

#[derive(Deserialize)]
struct ShellArgs {
    command: String,
}

#[async_trait]
impl Tool for ShellTool {
    fn name(&self) -> &str {
        NAME
    }

    fn description(&self) -> &str {
        "Run a shell command with `sh -c` in the session's working directory. \
         Requires the user's approval before it runs. Returns combined stdout/stderr \
         and the exit code. Commands time out after 120 seconds."
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "The shell command to run with `sh -c`."
                }
            },
            "required": ["command"],
            "additionalProperties": false
        })
    }

    async fn execute(&self, args: Value, ctx: &ToolCtx) -> ToolOutput {
        let args = match serde_json::from_value::<ShellArgs>(args) {
            Ok(args) => args,
            Err(e) => {
                return ToolOutput {
                    content: format!("Error: invalid arguments for shell: {e}"),
                    is_error: true,
                };
            }
        };
        let command = args.command.trim();
        if command.is_empty() {
            return ToolOutput {
                content: "Error: command must not be empty.".into(),
                is_error: true,
            };
        }

        let mut cmd = Command::new("sh");
        cmd.arg("-c")
            .arg(command)
            .current_dir(&ctx.cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(e) => {
                return ToolOutput {
                    content: format!("Error: failed to start shell: {e}"),
                    is_error: true,
                };
            }
        };
        let pid = child.id();

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let out_task = tokio::spawn(async move {
            match stdout {
                Some(pipe) => read_capped(pipe).await,
                None => (Vec::new(), false),
            }
        });
        let err_task = tokio::spawn(async move {
            match stderr {
                Some(pipe) => read_capped(pipe).await,
                None => (Vec::new(), false),
            }
        });

        enum Outcome {
            Exited(ExitStatus),
            TimedOut,
            Cancelled,
            Failed(String),
        }

        let mut wait_fut = Box::pin(child.wait());
        let mut cancel = ctx.cancel.clone();
        let timeout = tokio::time::sleep(TIMEOUT);
        tokio::pin!(timeout);
        let outcome = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel) => Outcome::Cancelled,
            result = &mut wait_fut => match result {
                Ok(status) => Outcome::Exited(status),
                Err(e) => Outcome::Failed(e.to_string()),
            },
            _ = &mut timeout => Outcome::TimedOut,
        };

        // Kill the whole process group so pipelines and background children die too.
        if !matches!(outcome, Outcome::Exited(_)) {
            if let Some(pid) = pid
                && let Ok(pid) = i32::try_from(pid)
            {
                unsafe {
                    libc::kill(-pid, libc::SIGKILL);
                }
            }
            let _ = wait_fut.await;
        }

        let (mut out, mut truncated) = collect(out_task).await;
        let (err, err_truncated) = collect(err_task).await;
        out.extend_from_slice(&err);
        truncated |= err_truncated;
        if out.len() > MAX_OUTPUT {
            let excess = out.len() - MAX_OUTPUT;
            out.drain(..excess);
            truncated = true;
        }
        let mut text = String::from_utf8_lossy(&out).into_owned();
        if truncated {
            text.insert_str(0, "[output truncated]\n");
        }

        let is_error = match &outcome {
            Outcome::Exited(status) => !status.success(),
            _ => true,
        };

        let mut content = String::new();
        let status_line = match &outcome {
            Outcome::Exited(status) => match status.code() {
                Some(code) => format!("[exit code: {code}]"),
                None => "[killed by signal]".to_string(),
            },
            Outcome::TimedOut => {
                content.push_str(&format!(
                    "Command timed out after {}s and was killed.\n",
                    TIMEOUT.as_secs()
                ));
                "[timed out]".to_string()
            }
            Outcome::Cancelled => {
                content.push_str("Command cancelled by user.\n");
                "[cancelled]".to_string()
            }
            Outcome::Failed(e) => {
                content.push_str(&format!("Failed to wait for command: {e}\n"));
                "[error]".to_string()
            }
        };
        content.push_str(&text);
        if !text.is_empty() && !text.ends_with('\n') {
            content.push('\n');
        }
        content.push_str(&status_line);

        ToolOutput { content, is_error }
    }
}

async fn read_capped<R: AsyncRead + Unpin>(mut reader: R) -> (Vec<u8>, bool) {
    let mut buf = [0u8; 8192];
    let mut out = Vec::new();
    let mut truncated = false;
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                out.extend_from_slice(&buf[..n]);
                if out.len() > MAX_OUTPUT {
                    let excess = out.len() - MAX_OUTPUT;
                    out.drain(..excess);
                    truncated = true;
                }
            }
        }
    }
    (out, truncated)
}

async fn collect(mut handle: JoinHandle<(Vec<u8>, bool)>) -> (Vec<u8>, bool) {
    tokio::select! {
        result = &mut handle => match result {
            Ok(value) => value,
            Err(_) => (Vec::new(), false),
        },
        _ = tokio::time::sleep(Duration::from_secs(2)) => {
            handle.abort();
            (Vec::new(), false)
        }
    }
}
