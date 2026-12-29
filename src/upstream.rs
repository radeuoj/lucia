use std::{collections::BTreeMap, convert::Infallible, path::PathBuf, time::Duration};

use axum::response::sse::Event;
use eventsource_stream::Eventsource;
use futures::{StreamExt, stream::BoxStream};
use reqwest::{Client, Method};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_stream::wrappers::ReceiverStream;

use crate::{
    AppState,
    api::{
        ContentDoneEvent, DeltaEvent, DoneEvent, ErrorEvent, ReasoningDoneEvent, StoppedEvent,
        ToolCallEvent, ToolResultEvent, UsageEvent,
    },
    finish_turn, pending_key,
    session::{Message, Role, TokenUsage, ToolCall},
    tools::{ToolCtx, ToolOutput, Tools, is_cancelled, wait_cancelled},
};

const MAX_TOOL_ROUNDS: usize = 10;
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub context_window: Option<u64>,
}

fn model_info(value: &Value) -> Option<ModelInfo> {
    let id = value["id"].as_str()?.to_string();
    let context_window = value
        .pointer("/meta/n_ctx")
        .and_then(Value::as_u64)
        .filter(|size| *size > 0);
    Some(ModelInfo { id, context_window })
}

fn parse_usage(chunk: &Value) -> Option<TokenUsage> {
    let usage = chunk.get("usage")?.as_object()?;
    let prompt_tokens = usage.get("prompt_tokens")?.as_u64()?;
    let completion_tokens = usage.get("completion_tokens")?.as_u64()?;
    let total_tokens = usage
        .get("total_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(prompt_tokens + completion_tokens);
    Some(TokenUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens,
    })
}

/// Live token counts from llama.cpp's cumulative per-chunk `timings` object.
/// `prompt_n` excludes tokens reused from the KV cache, so the full prompt is
/// `prompt_n + cache_n`; `predicted_n` is the reply generated so far.
fn parse_timings_usage(chunk: &Value) -> Option<TokenUsage> {
    let timings = chunk.get("timings")?.as_object()?;
    let predicted_n = timings.get("predicted_n")?.as_u64()?;
    let prompt_n = timings.get("prompt_n").and_then(Value::as_u64).unwrap_or(0);
    let cache_n = timings.get("cache_n").and_then(Value::as_u64).unwrap_or(0);
    let prompt_tokens = prompt_n + cache_n;
    Some(TokenUsage {
        prompt_tokens,
        completion_tokens: predicted_n,
        total_tokens: prompt_tokens + predicted_n,
    })
}

#[derive(Clone)]
pub struct UpstreamClient {
    http: Client,
    base_url: String,
    api_key: Option<String>,
}

impl UpstreamClient {
    pub fn new(base_url: &str, api_key: Option<String>) -> Self {
        Self {
            http: Client::new(),
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key,
        }
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.base_url));
        if let Some(key) = &self.api_key {
            request = request.bearer_auth(key);
        }
        request
    }

    pub async fn list_models(&self) -> Result<Vec<ModelInfo>, String> {
        let response = self
            .request(Method::GET, "/models")
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(response_error(response).await);
        }
        let body: Value = response.json().await.map_err(|e| e.to_string())?;
        Ok(body["data"]
            .as_array()
            .map(|models| models.iter().filter_map(model_info).collect())
            .unwrap_or_default())
    }

    pub async fn create_stream(
        &self,
        request: &Value,
    ) -> Result<BoxStream<'static, Result<Value, String>>, String> {
        let response = self
            .request(Method::POST, "/chat/completions")
            .json(request)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(response_error(response).await);
        }
        let stream = response
            .bytes_stream()
            .eventsource()
            .filter_map(|event| async move {
                match event {
                    Ok(event) if event.data == "[DONE]" => None,
                    Ok(event) => Some(
                        serde_json::from_str::<Value>(&event.data)
                            .map_err(|e| format!("invalid upstream JSON: {e}")),
                    ),
                    Err(e) => Some(Err(e.to_string())),
                }
            });
        Ok(stream.boxed())
    }
}

async fn response_error(response: reqwest::Response) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<Value>(&body).ok().and_then(|value| {
        value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| value.get("error").and_then(Value::as_str))
            .or_else(|| value.get("message").and_then(Value::as_str))
            .map(str::to_string)
    });
    match detail.filter(|text| !text.is_empty()) {
        Some(text) => format!("HTTP {status}: {text}"),
        None if body.trim().is_empty() => format!("HTTP {status}"),
        None => format!("HTTP {status}: {}", body.trim()),
    }
}

fn convert_message(m: &Message) -> Value {
    match m.role {
        Role::User => json!({ "role": "user", "content": m.content }),
        Role::Tool => json!({
            "role": "tool",
            "content": m.content,
            "tool_call_id": m.tool_call_id.clone().unwrap_or_default(),
        }),
        Role::Assistant => {
            let mut message = serde_json::Map::new();
            message.insert("role".into(), json!("assistant"));
            if let Some(calls) = m.tool_calls.as_ref().filter(|calls| !calls.is_empty()) {
                if !m.content.is_empty() {
                    message.insert("content".into(), json!(m.content));
                }
                let calls: Vec<Value> = calls
                    .iter()
                    .map(|call| {
                        json!({
                            "id": call.id,
                            "type": "function",
                            "function": {
                                "name": call.name,
                                "arguments": call.arguments,
                            },
                        })
                    })
                    .collect();
                message.insert("tool_calls".into(), Value::Array(calls));
            } else {
                message.insert("content".into(), json!(m.content));
            }
            if let Some(reasoning) = m
                .reasoning_content
                .as_deref()
                .filter(|text| !text.is_empty())
            {
                message.insert("reasoning_content".into(), json!(reasoning));
            }
            Value::Object(message)
        }
    }
}

fn tool_definitions(tools: &Tools) -> Vec<Value> {
    tools
        .all()
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name(),
                    "description": tool.description(),
                    "parameters": tool.parameters(),
                },
            })
        })
        .collect()
}

pub fn build_request(model: &str, history: &[Message], tools: &Tools) -> Value {
    let messages: Vec<Value> = history.iter().map(convert_message).collect();
    let mut request = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "stream_options": { "include_usage": true },
        "timings_per_token": true,
    });
    let definitions = tool_definitions(tools);
    if !definitions.is_empty() {
        request["tools"] = Value::Array(definitions);
    }
    request
}

fn sse(name: &str, data: impl serde::Serialize) -> Event {
    Event::default()
        .event(name)
        .json_data(data)
        .expect("SSE event is serializable")
}

fn delta_event(text: &str) -> Event {
    sse("delta", DeltaEvent { text })
}

fn reasoning_event(text: &str) -> Event {
    sse("reasoning", DeltaEvent { text })
}

fn reasoning_done_event() -> Event {
    sse("reasoning_done", ReasoningDoneEvent {})
}

fn content_done_event() -> Event {
    sse("content_done", ContentDoneEvent {})
}

fn done_event(message: &Message) -> Event {
    sse("done", DoneEvent { message })
}

fn error_event(message: &str) -> Event {
    sse("error", ErrorEvent { message })
}

fn tool_call_event(call: &ToolCall, cwd: &str) -> Event {
    sse(
        "tool_call",
        ToolCallEvent {
            id: &call.id,
            name: &call.name,
            arguments: &call.arguments,
            cwd,
        },
    )
}

fn tool_result_event(call: &ToolCall, output: &str, is_error: bool) -> Event {
    sse(
        "tool_result",
        ToolResultEvent {
            id: &call.id,
            output,
            is_error,
        },
    )
}

fn stopped_event() -> Event {
    sse("stopped", StoppedEvent {})
}

fn usage_event(usage: &TokenUsage) -> Event {
    sse("usage", UsageEvent { usage: *usage })
}

async fn send_event(tx: &mpsc::Sender<Result<Event, Infallible>>, event: Event) {
    let _ = tx.send(Ok(event)).await;
}

async fn append_message(state: &AppState, session_id: &str, message: Message) {
    if let Some(session) = state.store.write().await.get_mut(session_id) {
        session.messages.push(message);
    }
}

async fn record_message(
    state: &AppState,
    session_id: &str,
    history: &mut Vec<Message>,
    message: Message,
) {
    append_message(state, session_id, message.clone()).await;
    history.push(message);
}

/// Keep usage only when it belongs to the session's current model. A model can
/// be switched while a turn is still running; the in-flight request then
/// belongs to the old model and must not repopulate the cleared usage.
async fn record_usage(
    state: &AppState,
    session_id: &str,
    model: &str,
    usage: TokenUsage,
    tx: &mpsc::Sender<Result<Event, Infallible>>,
) {
    let mut sessions = state.store.write().await;
    let Some(session) = sessions.get_mut(session_id) else {
        return;
    };
    if session.model != model {
        return;
    }
    session.usage = Some(usage);
    drop(sessions);
    send_event(tx, usage_event(&usage)).await;
}

#[derive(Default)]
struct PartialCall {
    id: String,
    name: String,
    arguments: String,
}

enum Approval {
    Accept,
    Deny,
    Cancel,
    Timeout,
    Disconnected,
}

fn apply_delta<'a>(
    delta: &'a Value,
    text: &mut String,
    reasoning: &mut String,
    partial: &mut BTreeMap<u32, PartialCall>,
) -> (Option<&'a str>, Option<&'a str>) {
    let content = delta["content"].as_str().filter(|text| !text.is_empty());
    if let Some(content) = content {
        text.push_str(content);
    }
    let reasoning_chunk = delta["reasoning_content"]
        .as_str()
        .filter(|text| !text.is_empty());
    if let Some(chunk) = reasoning_chunk {
        reasoning.push_str(chunk);
    }
    if let Some(tool_calls) = delta["tool_calls"].as_array() {
        for call in tool_calls {
            let index = call["index"].as_u64().unwrap_or(0) as u32;
            let entry = partial.entry(index).or_default();
            if let Some(id) = call["id"].as_str().filter(|id| !id.is_empty()) {
                entry.id = id.to_string();
            }
            if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
                entry.name.push_str(name);
            }
            if let Some(args) = call.pointer("/function/arguments").and_then(Value::as_str) {
                entry.arguments.push_str(args);
            }
        }
    }
    (content, reasoning_chunk)
}

/// Spawn the task that drains the upstream stream, runs the tool loop (with
/// mandatory approval before any shell command), forwards events to the client
/// over `mpsc`, and saves messages to the session.
///
/// The task owns finalization, so a client disconnect does not leave the
/// session marked busy. While waiting for approval a disconnect cancels the
/// turn instead.
pub fn spawn_reply(
    state: AppState,
    session_id: String,
    mut stream: BoxStream<'static, Result<Value, String>>,
    mut history: Vec<Message>,
    model: String,
    cwd: String,
    mut cancel: watch::Receiver<bool>,
) -> ReceiverStream<Result<Event, Infallible>> {
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(32);

    tokio::spawn(async move {
        let mut round = 0usize;

        loop {
            let mut text = String::new();
            let mut reasoning = String::new();
            let mut partial: BTreeMap<u32, PartialCall> = BTreeMap::new();
            let mut failed: Option<String> = None;
            let mut stopped = false;
            let mut reasoning_open = false;
            let mut content_open = false;

            // Drain one model response, forwarding text deltas as they arrive
            // and accumulating any streamed tool calls and reasoning.
            loop {
                tokio::select! {
                    biased;
                    _ = wait_cancelled(&mut cancel) => {
                        stopped = true;
                        break;
                    }
                    item = stream.next() => {
                        match item {
                            None => break,
                            Some(Ok(chunk)) => {
                                // Usage arrives in the final chunk, often with an empty
                                // `choices` array, so read it before looking for a delta.
                                // Intermediate chunks carry llama.cpp `timings` for live
                                // counts; prefer the authoritative final `usage` when both
                                // are present.
                                if let Some(usage) =
                                    parse_usage(&chunk).or_else(|| parse_timings_usage(&chunk))
                                {
                                    record_usage(&state, &session_id, &model, usage, &tx).await;
                                }
                                let Some(delta) = chunk.pointer("/choices/0/delta") else {
                                    continue;
                                };
                                let has_tool_delta = delta["tool_calls"]
                                    .as_array()
                                    .map(|calls| !calls.is_empty())
                                    .unwrap_or(false);
                                let (content, reasoning_chunk) =
                                    apply_delta(delta, &mut text, &mut reasoning, &mut partial);
                                // If the client went away these sends fail; keep draining so the
                                // full reply still gets saved.
                                if let Some(chunk) = reasoning_chunk {
                                    if content_open {
                                        send_event(&tx, content_done_event()).await;
                                        content_open = false;
                                    }
                                    send_event(&tx, reasoning_event(chunk)).await;
                                    reasoning_open = true;
                                }
                                if reasoning_open && (content.is_some() || has_tool_delta) {
                                    send_event(&tx, reasoning_done_event()).await;
                                    reasoning_open = false;
                                }
                                if let Some(content) = content {
                                    send_event(&tx, delta_event(content)).await;
                                    content_open = true;
                                }
                                if content_open && has_tool_delta {
                                    send_event(&tx, content_done_event()).await;
                                    content_open = false;
                                }
                            }
                            Some(Err(e)) => {
                                failed = Some(e);
                                break;
                            }
                        }
                    }
                }
            }

            if reasoning_open {
                send_event(&tx, reasoning_done_event()).await;
            }
            if content_open {
                send_event(&tx, content_done_event()).await;
            }

            if stopped {
                if !text.is_empty() || !reasoning.is_empty() {
                    append_message(
                        &state,
                        &session_id,
                        Message::assistant(text).with_reasoning(reasoning),
                    )
                    .await;
                }
                send_event(&tx, stopped_event()).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            if let Some(err) = failed {
                if !text.is_empty() || !reasoning.is_empty() {
                    append_message(
                        &state,
                        &session_id,
                        Message::assistant(text).with_reasoning(reasoning),
                    )
                    .await;
                }
                send_event(&tx, error_event(&err)).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            let tool_calls: Vec<ToolCall> = partial
                .into_values()
                .enumerate()
                .map(|(i, p)| ToolCall {
                    id: if p.id.is_empty() {
                        format!("call_{round}_{i}")
                    } else {
                        p.id
                    },
                    name: p.name,
                    arguments: p.arguments,
                })
                .collect();

            if tool_calls.is_empty() {
                let message = Message::assistant(text).with_reasoning(reasoning);
                append_message(&state, &session_id, message.clone()).await;
                send_event(&tx, done_event(&message)).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            if round >= MAX_TOOL_ROUNDS {
                if !text.is_empty() || !reasoning.is_empty() {
                    append_message(
                        &state,
                        &session_id,
                        Message::assistant(text).with_reasoning(reasoning),
                    )
                    .await;
                }
                send_event(
                    &tx,
                    error_event(&format!(
                        "Exceeded maximum of {MAX_TOOL_ROUNDS} tool rounds"
                    )),
                )
                .await;
                finish_turn(&state, &session_id).await;
                return;
            }
            round += 1;

            let assistant =
                Message::assistant_tool_calls(text, tool_calls.clone()).with_reasoning(reasoning);
            record_message(&state, &session_id, &mut history, assistant).await;

            let mut stop_now = false;
            let mut stop_notice = String::new();

            for call in &tool_calls {
                if stop_now || is_cancelled(&cancel) {
                    if stop_notice.is_empty() {
                        stop_notice = "Cancelled by user.".to_string();
                    }
                    stop_now = true;
                    let output = stop_notice.clone();
                    record_message(
                        &state,
                        &session_id,
                        &mut history,
                        Message::tool_result(call, output.clone()),
                    )
                    .await;
                    send_event(&tx, tool_result_event(call, &output, true)).await;
                    continue;
                }

                let key = pending_key(&session_id, &call.id);
                let (decision_tx, decision_rx) = oneshot::channel::<bool>();
                state.pending.lock().await.insert(key.clone(), decision_tx);

                if tx.send(Ok(tool_call_event(call, &cwd))).await.is_err() {
                    state.pending.lock().await.remove(&key);
                    stop_now = true;
                    stop_notice = "Cancelled: client disconnected.".to_string();
                    let output = stop_notice.clone();
                    record_message(
                        &state,
                        &session_id,
                        &mut history,
                        Message::tool_result(call, output.clone()),
                    )
                    .await;
                    continue;
                }

                let decision = tokio::select! {
                    biased;
                    _ = wait_cancelled(&mut cancel) => Approval::Cancel,
                    _ = tx.closed() => Approval::Disconnected,
                    result = tokio::time::timeout(APPROVAL_TIMEOUT, decision_rx) => match result {
                        Ok(Ok(true)) => Approval::Accept,
                        Ok(Ok(false)) => Approval::Deny,
                        Ok(Err(_)) => Approval::Disconnected,
                        Err(_) => Approval::Timeout,
                    },
                };
                state.pending.lock().await.remove(&key);

                match decision {
                    Approval::Accept => {
                        let args: Value = match serde_json::from_str(&call.arguments) {
                            Ok(value) => value,
                            Err(e) => {
                                let output = format!("Error: invalid tool arguments JSON: {e}");
                                record_message(
                                    &state,
                                    &session_id,
                                    &mut history,
                                    Message::tool_result(call, output.clone()),
                                )
                                .await;
                                send_event(&tx, tool_result_event(call, &output, true)).await;
                                continue;
                            }
                        };
                        let output = match state.tools.get(&call.name) {
                            Some(tool) => {
                                let ctx = ToolCtx {
                                    cwd: PathBuf::from(&cwd),
                                    cancel: cancel.clone(),
                                };
                                tool.execute(args, &ctx).await
                            }
                            None => ToolOutput {
                                content: format!("Unknown tool: {}", call.name),
                                is_error: true,
                            },
                        };
                        record_message(
                            &state,
                            &session_id,
                            &mut history,
                            Message::tool_result(call, output.content.clone()),
                        )
                        .await;
                        send_event(
                            &tx,
                            tool_result_event(call, &output.content, output.is_error),
                        )
                        .await;
                        if is_cancelled(&cancel) {
                            stop_now = true;
                            stop_notice = "Cancelled by user.".to_string();
                        }
                    }
                    Approval::Deny => {
                        let output = "The user denied this command.";
                        record_message(
                            &state,
                            &session_id,
                            &mut history,
                            Message::tool_result(call, output),
                        )
                        .await;
                        send_event(&tx, tool_result_event(call, output, true)).await;
                        continue;
                    }
                    Approval::Cancel | Approval::Timeout | Approval::Disconnected => {
                        stop_now = true;
                        stop_notice = match decision {
                            Approval::Cancel => "Cancelled by user.".to_string(),
                            Approval::Timeout => {
                                "Approval timed out; command was not run.".to_string()
                            }
                            Approval::Disconnected => "Cancelled: client disconnected.".to_string(),
                            _ => unreachable!(),
                        };
                        let output = stop_notice.clone();
                        record_message(
                            &state,
                            &session_id,
                            &mut history,
                            Message::tool_result(call, output.clone()),
                        )
                        .await;
                        send_event(&tx, tool_result_event(call, &output, true)).await;
                    }
                }
            }

            if stop_now {
                send_event(&tx, stopped_event()).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            let request = build_request(&model, &history, &state.tools);
            let next = tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel) => None,
                result = state.client.create_stream(&request) => Some(result),
            };
            match next {
                None => {
                    send_event(&tx, stopped_event()).await;
                    finish_turn(&state, &session_id).await;
                    return;
                }
                Some(Err(e)) => {
                    send_event(&tx, error_event(&format!("upstream model error: {e}"))).await;
                    finish_turn(&state, &session_id).await;
                    return;
                }
                Some(Ok(next_stream)) => stream = next_stream,
            }
        }
    });

    ReceiverStream::new(rx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_asks_for_reported_usage() {
        let tools = Tools::new(Vec::new());
        let request = build_request("model", &[], &tools);
        assert_eq!(request["stream_options"]["include_usage"], true);
        assert_eq!(request["timings_per_token"], true);
    }

    #[test]
    fn live_usage_is_read_from_llamacpp_timings() {
        let chunk = json!({
            "choices": [{ "delta": { "content": "hi" } }],
            "timings": {
                "cache_n": 800,
                "prompt_n": 12,
                "predicted_n": 7,
                "predicted_per_second": 42.0,
            },
        });
        assert_eq!(
            parse_timings_usage(&chunk),
            Some(TokenUsage {
                prompt_tokens: 812,
                completion_tokens: 7,
                total_tokens: 819,
            })
        );
        assert_eq!(parse_timings_usage(&json!({ "timings": {} })), None);
        assert_eq!(parse_timings_usage(&json!({ "timings": null })), None);
    }

    #[test]
    fn usage_is_read_from_a_chunk_without_choices() {
        let chunk = json!({
            "choices": [],
            "usage": {
                "prompt_tokens": 812,
                "completion_tokens": 35,
                "total_tokens": 847,
            },
        });
        assert_eq!(
            parse_usage(&chunk),
            Some(TokenUsage {
                prompt_tokens: 812,
                completion_tokens: 35,
                total_tokens: 847,
            })
        );
    }

    #[test]
    fn usage_without_total_is_still_usable() {
        let chunk = json!({
            "usage": { "prompt_tokens": 10, "completion_tokens": 4 },
        });
        assert_eq!(
            parse_usage(&chunk),
            Some(TokenUsage {
                prompt_tokens: 10,
                completion_tokens: 4,
                total_tokens: 14,
            })
        );
        assert_eq!(parse_usage(&json!({ "usage": null })), None);
    }

    #[test]
    fn model_info_uses_llamacpp_runtime_context_size() {
        let model = json!({
            "id": "qwen",
            "meta": { "n_ctx": 128000, "n_ctx_train": 1048576 },
        });
        assert_eq!(
            model_info(&model),
            Some(ModelInfo {
                id: "qwen".into(),
                context_window: Some(128000),
            })
        );
        assert_eq!(
            model_info(&json!({ "id": "other" })),
            Some(ModelInfo {
                id: "other".into(),
                context_window: None,
            })
        );
    }

    #[test]
    fn assistant_reasoning_is_replayed() {
        let message = Message::assistant("answer").with_reasoning("thought".into());
        assert_eq!(
            convert_message(&message),
            json!({
                "role": "assistant",
                "content": "answer",
                "reasoning_content": "thought",
            })
        );
    }

    #[test]
    fn delta_accumulates_reasoning_separately() {
        let mut text = String::new();
        let mut reasoning = String::new();
        let mut calls = BTreeMap::new();
        let delta = json!({
            "content": "visible",
            "reasoning_content": "hidden",
            "tool_calls": [{
                "index": 0,
                "id": "call_1",
                "function": { "name": "shell", "arguments": "{\"command\":" }
            }],
        });
        assert_eq!(
            apply_delta(&delta, &mut text, &mut reasoning, &mut calls),
            (Some("visible"), Some("hidden"))
        );
        assert_eq!(text, "visible");
        assert_eq!(reasoning, "hidden");
        assert_eq!(calls[&0].id, "call_1");
        assert_eq!(calls[&0].name, "shell");
        assert_eq!(calls[&0].arguments, "{\"command\":");
    }
}
