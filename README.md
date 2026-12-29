# lucia

A small, personal AI chat harness: a headless **Rust** API that streams replies from any OpenAI-compatible chat provider, plus a clean **React** web client served by the same process.

- **Backend**: [axum](https://github.com/tokio-rs/axum) HTTP server, `reqwest` for the upstream provider, streaming over Server-Sent Events (SSE).
- **Frontend**: React 19 + Vite + TypeScript. Markdown-rendered assistant replies (`react-markdown` + GFM + LaTeX math via KaTeX, raw HTML escaped), neutral palette, minimal UI. Release builds embed the built web client in the binary via `rust-embed`.
- **State**: in-memory sessions only. No database, no accounts, no telemetry.

> Status: early prototype. Chat plus a user-approved `shell` tool. Don't expose it to untrusted networks.

---

## Features

- Streaming chat with token-by-token replies rendered live as GitHub-flavored markdown (headings, lists, code blocks, tables, links; raw HTML is escaped) with LaTeX math (`$...$` inline, `$$...$$` display) via KaTeX.
- Per-chat model picker under the composer: each chat remembers its own model, new chats start with the first model the provider lists, and changing it applies to that chat's subsequent replies.
- Multiple chats with per-session history, titles derived from the first message, and copy-to-clipboard for replies.
- **Concurrent generation**: each chat generates independently — you can switch chats, start a new one, or delete a chat while another reply is still streaming.
- Delete a chat from the sidebar with an inline confirmation step.
- Single-line composer that grows downward, Enter to send, Shift+Enter for a newline.
- **Shell tool**: the model can request a shell command, which runs with `sh -c` in the session's working folder only after you click **Accept** in the composer's approval bar (or **Deny** to reject it). Tool calls and their output appear as terminal cards in the transcript.
- **Working folder picker**: choose the session's working folder from the composer before the first message (defaults to `~`); it locks once the session exists. Shell commands run there.
- **Stop button**: while a reply is generating, the send button becomes a stop button that cancels the turn and kills any running shell process group.

## Requirements

- [Rust](https://rustup.rs/) (edition 2024, so 1.85+)
- [Bun](https://bun.sh/) for building the web client
- An OpenAI-compatible chat completions endpoint (e.g. [Ollama](https://ollama.com/)). You must point `LUCIA_BASE_URL` at it; there is no built-in default. Each chat picks its own model from the provider's list; new chats start with the first one listed.

## Quick start

```sh
# 1. Build the web client (outputs web/dist; must exist before cargo build)
cd web
bun install
bun run build
cd ..

# 2. Run the server (serves the API and the embedded web client on :3000)
cargo run
```

Debug builds serve `web/dist` from disk at runtime, so you can rebuild the web
client without recompiling Rust. Release builds (`cargo build --release`) embed
`web/dist` into the binary, producing a single self-contained executable.

Open <http://localhost:3000>.

### Configuration

All configuration is via environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `LUCIA_PORT` | `3000` | Port the HTTP server listens on (`127.0.0.1`). |
| `LUCIA_BASE_URL` | *(required)* | Base URL of the OpenAI-compatible provider (includes `/v1`). The server refuses to start without it. |
| `LUCIA_API_KEY` | *(unset)* | Bearer token for the provider, if it needs one. |

Examples:

```sh
# Local Ollama on the same machine
LUCIA_BASE_URL=http://127.0.0.1:11434/v1 cargo run

# Remote OpenAI-compatible API
LUCIA_BASE_URL=https://api.example.com/v1 LUCIA_API_KEY=sk-... cargo run
```

### Development

Run the API and Vite's dev server separately:

```sh
cargo run                        # API on :3000
cd web && bun run dev            # UI on :5173, proxies /sessions and /health to :3000
```

Other web scripts: `bun run build` (typecheck + production build), `bun run typecheck`, `bun run preview`.

## API

No `/v1` prefix. All endpoints are JSON unless noted; errors look like `{"error": "message"}`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Returns plain text `ok`. |
| `GET` | `/models` | Models available from the provider, sorted alphabetically: `{"models": ["..."]}`. Empty if the provider can't be listed. |
| `GET` | `/fs` | List subdirectories for the folder picker. Optional `?path=...` (defaults to `~`, supports `~/...`). Returns `{"path", "parent", "dirs": [{"name", "path"}]}`. `400` if missing/unreadable. |
| `POST` | `/sessions` | Create a session. Body: `{"model": "..."}` and optional `"cwd": "..."` (defaults to `~`). `model` is required (`400` if missing/empty or `cwd` is not a directory). Returns `201` with the session. |
| `GET` | `/sessions` | List chats, **newest first**. Summaries: `id`, `title`, `message_count`, `created_at`. |
| `GET` | `/sessions/{id}` | Get a session with its model, working folder, and full message history. `404` if unknown. |
| `POST` | `/sessions/{id}` | Send a user message (`{"content": "..."}`) and stream the reply as SSE, using the session's model. |
| `PUT` | `/sessions/{id}/model` | Change the model used for this session's subsequent replies. Body: `{"model": "..."}`; returns the updated session. `400` if empty, `404` if unknown. |
| `POST` | `/sessions/{id}/stop` | Cancel the session's active turn (kills any running shell command group). `204` on success, `404` if unknown. |
| `POST` | `/sessions/{id}/tool-calls/{call_id}` | Answer a pending shell approval with `{"decision": "accept" \| "deny"}`. `204` on success, `404` if there is no such pending call. |
| `DELETE` | `/sessions/{id}` | Delete a session (cancels any active turn first). `204` on success, `404` if unknown. |

Session objects look like:

```json
{
  "id": "s1",
  "model": "gemma4:latest",
  "cwd": "/home/you/project",
  "messages": [
    { "role": "user", "content": "Hello" },
    { "role": "assistant", "content": "Hi! How can I help?" }
  ],
  "created_at": 1798057612
}
```

Messages from a tool-using turn also carry `tool_calls` (on assistant messages) and `tool_call_id`/`name` (on `role: "tool"` messages); assistant messages may also carry `reasoning_content`. These fields are omitted when unused.

`title` in the list view is the first user message with whitespace collapsed, truncated to 40 characters plus `…`; it is `null` until a user message exists. `created_at` is Unix time in seconds.

### Streaming a reply

`POST /sessions/{id}` responds with `Content-Type: text/event-stream`. Named events are emitted, each with a single `data:` JSON line:

```
event: delta
data: {"text":"Hel"}

event: delta
data: {"text":"lo"}

event: done
data: {"message":{"role":"assistant","content":"Hello"}}
```

| Event | Payload | Meaning |
| --- | --- | --- |
| `delta` | `{"text": "..."}` | Next chunk of assistant text. |
| `reasoning` | `{"text": "..."}` | Next chunk of assistant `reasoning_content`. |
| `reasoning_done` | `{}` | The model finished the current reasoning block. |
| `content_done` | `{}` | The model finished the current assistant text block. |
| `tool_call` | `{"id", "name", "arguments", "cwd"}` | The model wants to run a tool (currently only `shell`) and the server is waiting for approval. |
| `tool_result` | `{"id", "output", "is_error"}` | The tool call was accepted and finished, or was denied/cancelled/failed. |
| `done` | `{"message": {"role": "assistant", "content": "..."}}` | The final assistant reply finished and was saved. |
| `stopped` | `{}` | The user stopped the turn; the stream ends without `done`. |
| `error` | `{"message": "..."}` | The upstream stream failed mid-turn. |

**Shell approval flow:** when the model calls `shell`, the server saves the assistant message with `tool_calls`, emits `tool_call`, and blocks on `POST /sessions/{id}/tool-calls/{call_id}`. `accept` runs the command with `sh -c` in the session's `cwd`; `deny` records "The user denied this command." Both outcomes are saved as a `role: "tool"` message and emitted as `tool_result`, then the model gets another turn with the updated history. The loop keeps running tool rounds until the model replies without tool calls or the turn is cancelled. A pending approval waits up to 10 minutes; cancelling, deleting the session, or disconnecting the SSE client while waiting records a cancelled tool result and ends the turn. Shell commands time out after 120 seconds, kill their whole process group, and keep the last 64 KB of combined stdout/stderr.

If an error occurs after some text was received, **the partial reply is saved** and the stream ends with an `error` event. If nothing was received, no assistant message is saved. If the client disconnects while the model is generating text, the server finishes generating and saves the complete reply anyway (disconnecting while a command needs approval cancels that turn instead).

Other responses from this endpoint:

- `400` — `content` is empty or whitespace.
- `404` — unknown session.
- `409` — this session is already generating a reply; wait for it to finish or use another chat.
- `502` — the upstream provider failed before streaming started. The session is left untouched and not marked busy.

#### Example

```sh
# create a session (a model is required; cwd defaults to ~)
curl -s -X POST http://localhost:3000/sessions \
  -H 'content-type: application/json' \
  -d '{"model":"gemma4:latest","cwd":"/home/you/project"}'

# stream a reply (use -N to disable curl's buffering)
curl -N -X POST http://localhost:3000/sessions/s1 \
  -H 'content-type: application/json' \
  -d '{"content":"List the files in this project"}'

# approve the pending shell command shown in the tool_call event
curl -s -X POST http://localhost:3000/sessions/s1/tool-calls/call_1 \
  -H 'content-type: application/json' \
  -d '{"decision":"accept"}'

# stop a running turn
curl -s -X POST http://localhost:3000/sessions/s1/stop

# switch this chat's model
curl -s -X PUT http://localhost:3000/sessions/s1/model \
  -H 'content-type: application/json' \
  -d '{"model":"qwen3.8:latest"}'

# list chats, newest first
curl -s http://localhost:3000/sessions

# delete a chat
curl -s -X DELETE http://localhost:3000/sessions/s1
```

## Project layout

```
.
├── Cargo.toml
├── src/
│   ├── main.rs       # env config, startup, static file serving
│   ├── lib.rs        # AppState, pending approvals, router
│   ├── api.rs        # handlers, DTOs, SSE event types, validation, folder listing
│   ├── session.rs    # Session/Message/ToolCall types, in-memory store, IDs
│   ├── upstream.rs   # provider request, streaming + tool loop, approval waits
│   └── tools/
│       ├── mod.rs    # Tool trait, registry, cancellation helpers
│       └── shell.rs  # shell tool: process-group execution, timeout, output cap
└── web/
    ├── index.html
    ├── vite.config.ts
    └── src/
        ├── main.tsx     # React entry
        ├── App.tsx      # UI: sidebar, chats, composer, per-session streams
        ├── api.ts       # typed fetch client + SSE parser
        ├── types.ts     # shared client-side types
        └── styles.css   # neutral theme, layout, animations
```

### How a request flows

1. The client creates a session (`POST /sessions`, with model and working folder) or reuses the selected one.
2. `POST /sessions/{id}` validates the session and marks it busy. The upstream streaming call is opened **before** anything is saved, so provider failures surface as `502` without touching history.
3. The user message is appended, and a background task owns the upstream stream. It forwards `delta` events over an `mpsc` channel to the SSE response and, unless a command is awaiting approval, keeps generating even if the browser disconnects.
4. When the model requests tool calls, the task saves the assistant message, emits `tool_call`, waits for accept/deny, runs the tool if accepted, saves the tool result, emits `tool_result`, and opens another upstream call with the extended history. This repeats up to 10 rounds.
5. When the model responds without tool calls (or the turn is stopped/fails), the task saves whatever applies, clears the busy flag, and sends `done` (or `stopped` / `error`).
6. The client renders deltas and live tool cards per session id as they arrive, then re-fetches the session after completion so the screen matches exactly what the server saved.

## Frontend behavior notes

- **New chat** goes to the landing page (large "lucia" wordmark above the centered composer); a session is only created when you send the first message.
- Sidebar rows show a pulsing dot while that chat is generating. You can browse, send to other chats, or delete a streaming chat — deleting the chat you're viewing while it streams returns you to the landing page and its late deltas are ignored.
- The delete button (`×`) appears on hover (always visible on touch devices) and swaps the row for **"Delete chat? [Delete] [Cancel]"**.
- Assistant replies are rendered as GitHub-flavored markdown with LaTeX math (`$...$` inline, `$$...$$` display, rendered by KaTeX) both live while streaming and once saved; user messages stay plain text with preserved line breaks. Raw HTML in replies is escaped, not rendered. Copy button under each assistant message copies the raw markdown.
- The **folder picker** next to the model picker opens a modal that browses directories via `GET /fs`. It is editable only on the landing page (defaults to `~`, resets for each new chat) and shown read-only once the session exists; the server also never accepts a folder change for an existing session.
- When a shell command needs approval, the composer is replaced by a bar showing the command and its working folder with **Deny** and **Accept** buttons. Accepting runs it (the composer returns with a stop button while it runs); denying tells the model the command was denied. Saved and live tool calls render as terminal cards with the command, status, and output.
- While a turn is active for the viewed chat, the send button becomes a **stop** button that calls `POST /sessions/{id}/stop`. Stop kills any running shell process group and ends the turn with a `stopped` event.
- Reloading the page mid-reply doesn't re-attach to the live stream — the reply is still saved on the server and shows up once you reopen the chat after it finishes. A pending approval belongs to the live stream; reloading cancels that turn.

## Limitations / roadmap ideas

- Sessions are in memory and vanish on restart; JSONL persistence is planned.
- Only the `shell` tool exists. Shell commands run as your user with no sandbox — approval is the safeguard, so read commands before accepting. No syntax highlighting, file attachments, regeneration/edit, or search across chats.
- No authentication or rate limiting; intended for local personal use.
