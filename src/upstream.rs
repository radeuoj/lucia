use std::convert::Infallible;

use async_openai::types::chat::{
    ChatCompletionRequestAssistantMessage, ChatCompletionRequestAssistantMessageContent,
    ChatCompletionRequestMessage, ChatCompletionRequestSystemMessage,
    ChatCompletionRequestSystemMessageContent, ChatCompletionRequestUserMessage,
    ChatCompletionRequestUserMessageContent, ChatCompletionResponseStream,
    CreateChatCompletionRequest, CreateChatCompletionRequestArgs,
};
use axum::response::sse::Event;
use futures::StreamExt;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::{
    AppState,
    api::{DeltaEvent, DoneEvent, ErrorEvent},
    session::{Message, Role},
};

/// Convert lucia's own message types into an async-openai chat request.
pub fn build_request(
    model: &str,
    system: Option<&str>,
    history: &[Message],
    user_content: &str,
) -> anyhow::Result<CreateChatCompletionRequest> {
    let mut messages = Vec::with_capacity(history.len() + 2);

    if let Some(system) = system {
        messages.push(ChatCompletionRequestMessage::System(
            ChatCompletionRequestSystemMessage {
                content: ChatCompletionRequestSystemMessageContent::Text(system.to_string()),
                ..Default::default()
            },
        ));
    }

    for m in history {
        let message = match m.role {
            Role::User => ChatCompletionRequestMessage::User(ChatCompletionRequestUserMessage {
                content: ChatCompletionRequestUserMessageContent::Text(m.content.clone()),
                ..Default::default()
            }),
            Role::Assistant => {
                ChatCompletionRequestMessage::Assistant(ChatCompletionRequestAssistantMessage {
                    content: Some(ChatCompletionRequestAssistantMessageContent::Text(
                        m.content.clone(),
                    )),
                    ..Default::default()
                })
            }
        };
        messages.push(message);
    }

    messages.push(ChatCompletionRequestMessage::User(
        ChatCompletionRequestUserMessage {
            content: ChatCompletionRequestUserMessageContent::Text(user_content.to_string()),
            ..Default::default()
        },
    ));

    let request = CreateChatCompletionRequestArgs::default()
        .model(model)
        .messages(messages)
        .build()?;
    Ok(request)
}

fn delta_event(text: &str) -> Event {
    Event::default()
        .event("delta")
        .json_data(DeltaEvent { text })
        .expect("delta event is serializable")
}

/// Spawn the task that drains the upstream stream, forwards deltas to the
/// client over `mpsc`, and saves the assistant reply to the session.
///
/// The task owns finalization, so a client disconnect (which only drops the
/// receiver) does not lose the reply or leave the session marked busy.
pub fn spawn_reply(
    state: AppState,
    session_id: String,
    mut stream: ChatCompletionResponseStream,
) -> ReceiverStream<Result<Event, Infallible>> {
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(32);

    tokio::spawn(async move {
        let mut text = String::new();
        let mut failed: Option<String> = None;

        while let Some(item) = stream.next().await {
            match item {
                Ok(chunk) => {
                    // Choices can be empty (e.g. usage-only chunks), so never index [0].
                    let Some(content) = chunk
                        .choices
                        .first()
                        .and_then(|c| c.delta.content.as_deref())
                    else {
                        continue;
                    };
                    if content.is_empty() {
                        continue;
                    }
                    text.push_str(content);
                    // If the client went away this send fails; keep draining so
                    // the full reply still gets saved.
                    let _ = tx.send(Ok(delta_event(content))).await;
                }
                Err(e) => {
                    failed = Some(e.to_string());
                    break;
                }
            }
        }

        // Save whatever we got and release the session.
        let saved: Option<Message> = {
            let mut sessions = state.store.write().await;
            match sessions.get_mut(&session_id) {
                Some(session) => {
                    session.busy = false;
                    // Keep an empty reply on a clean finish, but don't save an
                    // empty assistant message when the upstream errored.
                    if !text.is_empty() || failed.is_none() {
                        let message = Message {
                            role: Role::Assistant,
                            content: text,
                        };
                        session.messages.push(message.clone());
                        Some(message)
                    } else {
                        None
                    }
                }
                // Session was deleted while streaming; nothing to save.
                None => None,
            }
        };

        if let Some(err) = failed {
            let event = Event::default()
                .event("error")
                .json_data(ErrorEvent { message: &err })
                .expect("error event is serializable");
            let _ = tx.send(Ok(event)).await;
        }
        if let Some(message) = saved {
            let event = Event::default()
                .event("done")
                .json_data(DoneEvent { message: &message })
                .expect("done event is serializable");
            let _ = tx.send(Ok(event)).await;
        }
    });

    ReceiverStream::new(rx)
}
