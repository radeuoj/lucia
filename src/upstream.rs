use std::{collections::BTreeMap, convert::Infallible, path::PathBuf, time::Duration};

use async_openai::types::chat::{
    ChatCompletionMessageToolCall, ChatCompletionMessageToolCalls,
    ChatCompletionRequestAssistantMessage, ChatCompletionRequestAssistantMessageContent,
    ChatCompletionRequestMessage, ChatCompletionRequestToolMessage,
    ChatCompletionRequestToolMessageContent, ChatCompletionRequestUserMessage,
    ChatCompletionRequestUserMessageContent, ChatCompletionResponseStream, ChatCompletionTool,
    ChatCompletionTools, CreateChatCompletionRequest, CreateChatCompletionRequestArgs,
    FunctionCall, FunctionObject,
};
use axum::response::sse::Event;
use futures::StreamExt;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_stream::wrappers::ReceiverStream;

use crate::{
    AppState,
    api::{DeltaEvent, DoneEvent, ErrorEvent, StoppedEvent, ToolCallEvent, ToolResultEvent},
    pending_key,
    session::{Message, Role, ToolCall},
    tools::{ToolCtx, ToolOutput, Tools, is_cancelled, wait_cancelled},
};

const MAX_TOOL_ROUNDS: usize = 10;
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(10 * 60);

fn convert_message(m: &Message) -> ChatCompletionRequestMessage {
    match m.role {
        Role::User => ChatCompletionRequestMessage::User(ChatCompletionRequestUserMessage {
            content: ChatCompletionRequestUserMessageContent::Text(m.content.clone()),
            ..Default::default()
        }),
        Role::Assistant => {
            let tool_calls = m
                .tool_calls
                .as_ref()
                .filter(|calls| !calls.is_empty())
                .map(|calls| {
                    calls
                        .iter()
                        .map(|call| {
                            ChatCompletionMessageToolCalls::Function(
                                ChatCompletionMessageToolCall {
                                    id: call.id.clone(),
                                    function: FunctionCall {
                                        name: call.name.clone(),
                                        arguments: call.arguments.clone(),
                                    },
                                },
                            )
                        })
                        .collect()
                });
            let content = if m.content.is_empty() && tool_calls.is_some() {
                None
            } else {
                Some(ChatCompletionRequestAssistantMessageContent::Text(
                    m.content.clone(),
                ))
            };
            ChatCompletionRequestMessage::Assistant(ChatCompletionRequestAssistantMessage {
                content,
                tool_calls,
                ..Default::default()
            })
        }
        Role::Tool => ChatCompletionRequestMessage::Tool(ChatCompletionRequestToolMessage {
            content: ChatCompletionRequestToolMessageContent::Text(m.content.clone()),
            tool_call_id: m.tool_call_id.clone().unwrap_or_default(),
        }),
    }
}

fn tool_definitions(tools: &Tools) -> Vec<ChatCompletionTools> {
    tools
        .all()
        .iter()
        .map(|tool| {
            ChatCompletionTools::Function(ChatCompletionTool {
                function: FunctionObject {
                    name: tool.name().to_string(),
                    description: Some(tool.description().to_string()),
                    parameters: Some(tool.parameters()),
                    strict: None,
                },
            })
        })
        .collect()
}

/// Convert lucia's own message types (plus registered tools) into an
/// async-openai chat request.
pub fn build_request(
    model: &str,
    history: &[Message],
    tools: &Tools,
) -> anyhow::Result<CreateChatCompletionRequest> {
    let mut messages = Vec::with_capacity(history.len());
    messages.extend(history.iter().map(convert_message));

    let mut args = CreateChatCompletionRequestArgs::default();
    args.model(model).messages(messages);
    let defs = tool_definitions(tools);
    if !defs.is_empty() {
        args.tools(defs);
    }
    Ok(args.build()?)
}

fn delta_event(text: &str) -> Event {
    Event::default()
        .event("delta")
        .json_data(DeltaEvent { text })
        .expect("delta event is serializable")
}

fn done_event(message: &Message) -> Event {
    Event::default()
        .event("done")
        .json_data(DoneEvent { message })
        .expect("done event is serializable")
}

fn error_event(message: &str) -> Event {
    Event::default()
        .event("error")
        .json_data(ErrorEvent { message })
        .expect("error event is serializable")
}

fn tool_call_event(call: &ToolCall, cwd: &str) -> Event {
    Event::default()
        .event("tool_call")
        .json_data(ToolCallEvent {
            id: &call.id,
            name: &call.name,
            arguments: &call.arguments,
            cwd,
        })
        .expect("tool_call event is serializable")
}

fn tool_result_event(call: &ToolCall, output: &str, is_error: bool) -> Event {
    Event::default()
        .event("tool_result")
        .json_data(ToolResultEvent {
            id: &call.id,
            output,
            is_error,
        })
        .expect("tool_result event is serializable")
}

fn stopped_event() -> Event {
    Event::default()
        .event("stopped")
        .json_data(StoppedEvent {})
        .expect("stopped event is serializable")
}

async fn send_event(tx: &mpsc::Sender<Result<Event, Infallible>>, event: Event) {
    let _ = tx.send(Ok(event)).await;
}

async fn append_message(state: &AppState, session_id: &str, message: Message) {
    if let Some(session) = state.store.write().await.get_mut(session_id) {
        session.messages.push(message);
    }
}

async fn finish_turn(state: &AppState, session_id: &str) {
    if let Some(session) = state.store.write().await.get_mut(session_id) {
        session.busy = false;
        session.cancel = None;
    }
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
    mut stream: ChatCompletionResponseStream,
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
            let mut partial: BTreeMap<u32, PartialCall> = BTreeMap::new();
            let mut failed: Option<String> = None;
            let mut stopped = false;

            // Drain one model response, forwarding text deltas as they arrive
            // and accumulating any streamed tool calls.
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
                                // Choices can be empty (e.g. usage-only chunks), so never index [0].
                                let Some(choice) = chunk.choices.first() else {
                                    continue;
                                };
                                if let Some(content) = choice.delta.content.as_deref()
                                    && !content.is_empty()
                                {
                                    text.push_str(content);
                                    // If the client went away this send fails; keep draining so
                                    // the full reply still gets saved.
                                    send_event(&tx, delta_event(content)).await;
                                }
                                if let Some(tool_calls) = choice.delta.tool_calls.as_ref() {
                                    for tc in tool_calls {
                                        let entry = partial.entry(tc.index).or_default();
                                        if let Some(id) = tc.id.as_deref()
                                            && !id.is_empty()
                                        {
                                            entry.id = id.to_string();
                                        }
                                        if let Some(function) = tc.function.as_ref() {
                                            if let Some(name) = function.name.as_deref() {
                                                entry.name.push_str(name);
                                            }
                                            if let Some(args) = function.arguments.as_deref() {
                                                entry.arguments.push_str(args);
                                            }
                                        }
                                    }
                                }
                            }
                            Some(Err(e)) => {
                                failed = Some(e.to_string());
                                break;
                            }
                        }
                    }
                }
            }

            if stopped {
                if !text.is_empty() {
                    append_message(&state, &session_id, Message::assistant(text)).await;
                }
                send_event(&tx, stopped_event()).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            if let Some(err) = failed {
                if !text.is_empty() {
                    append_message(&state, &session_id, Message::assistant(text)).await;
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
                let message = Message::assistant(text);
                append_message(&state, &session_id, message.clone()).await;
                send_event(&tx, done_event(&message)).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            if round >= MAX_TOOL_ROUNDS {
                if !text.is_empty() {
                    append_message(&state, &session_id, Message::assistant(text)).await;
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

            let assistant = Message::assistant_tool_calls(text, tool_calls.clone());
            append_message(&state, &session_id, assistant.clone()).await;
            history.push(assistant);

            let mut stop_now = false;
            let mut stop_notice = String::new();

            for call in &tool_calls {
                if stop_now || is_cancelled(&cancel) {
                    if stop_notice.is_empty() {
                        stop_notice = "Cancelled by user.".to_string();
                    }
                    stop_now = true;
                    let output = stop_notice.clone();
                    let message = Message::tool_result(call, output.clone());
                    append_message(&state, &session_id, message.clone()).await;
                    history.push(message);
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
                    let message = Message::tool_result(call, output.clone());
                    append_message(&state, &session_id, message.clone()).await;
                    history.push(message);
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
                                let message = Message::tool_result(call, output.clone());
                                append_message(&state, &session_id, message.clone()).await;
                                history.push(message);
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
                        let message = Message::tool_result(call, output.content.clone());
                        append_message(&state, &session_id, message.clone()).await;
                        history.push(message);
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
                        let message = Message::tool_result(call, output);
                        append_message(&state, &session_id, message.clone()).await;
                        history.push(message);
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
                        let message = Message::tool_result(call, output.clone());
                        append_message(&state, &session_id, message.clone()).await;
                        history.push(message);
                        send_event(&tx, tool_result_event(call, &output, true)).await;
                    }
                }
            }

            if stop_now {
                send_event(&tx, stopped_event()).await;
                finish_turn(&state, &session_id).await;
                return;
            }

            let request = match build_request(&model, &history, &state.tools) {
                Ok(request) => request,
                Err(e) => {
                    send_event(&tx, error_event(&format!("could not build request: {e}"))).await;
                    finish_turn(&state, &session_id).await;
                    return;
                }
            };
            let client = state.client.clone();
            let chat = client.chat();
            let next = tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel) => None,
                result = chat.create_stream(request) => Some(result),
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
