# lucia

A small, personal AI chat harness: a headless **Rust** API that streams replies from any OpenAI-compatible chat provider, plus a clean **React** web client served by the same process.

- **Backend**: [axum](https://github.com/tokio-rs/axum) HTTP server, [async-openai](https://github.com/64bit/async-openai) for the upstream provider, streaming over Server-Sent Events (SSE).
- **Frontend**: React 19 + Vite + TypeScript. Markdown-rendered assistant replies (`react-markdown` + GFM + LaTeX math via KaTeX, raw HTML escaped), neutral palette, minimal UI.
- **State**: in-memory sessions only. No database, no accounts, no telemetry.

> Status: early prototype. Chat only — no tools, no persistence, no auth. Don't expose it to untrusted networks.

---

## Features

- Streaming chat with token-by-token replies rendered live as GitHub-flavored markdown (headings, lists, code blocks, tables, links; raw HTML is escaped) with LaTeX math (`$...$` inline, `$$...$$` display) via KaTeX.
- Per-chat model picker under the composer: each chat remembers its own model, new chats start with the first model the provider lists, and changing it applies to that chat's subsequent replies.
- Multiple chats with per-session history, titles derived from the first message, and copy-to-clipboard for replies.
- **Concurrent generation**: each chat generates independently — you can switch chats, start a new one, or delete a chat while another reply is still streaming.
- Delete a chat from the sidebar with an inline confirmation step.
- Single-line composer that grows downward, Enter to send, Shift+Enter for a newline.

## Requirements

- [Rust](https://rustup.rs/) (edition 2024, so 1.85+)
- [Bun](https://bun.sh/) for building the web client
- An OpenAI-compatible chat completions endpoint (e.g. [Ollama](https://ollama.com/)). You must point `LUCIA_BASE_URL` at it; there is no built-in default. Each chat picks its own model from the provider's list; new chats start with the first one listed.

## Quick start

```sh
# 1. Build the web client (outputs web/dist)
cd web
bun install
bun run build
cd ..

# 2. Run the server (serves the API and web/dist on :3000)
cargo run
```

Open <http://localhost:3000>.

### Configuration

All configuration is via environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `LUCIA_PORT` | `3000` | Port the HTTP server listens on (`127.0.0.1`). |
| `LUCIA_BASE_URL` | *(required)* | Base URL of the OpenAI-compatible provider (includes `/v1`). The server refuses to start without it. |
| `LUCIA_API_KEY` | *(unset)* | Bearer token for the provider, if it needs one. |
| `LUCIA_WEB_DIR` | `web/dist` | Directory of the built frontend to serve. If missing, the server runs API-only. |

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
| `POST` | `/sessions` | Create a session. Body: `{"model": "..."}`, plus optional `"system": "..."` for a system prompt. `model` is required (`400` if missing/empty). Returns `201` with the session. |
| `GET` | `/sessions` | List chats, **newest first**. Summaries: `id`, `title`, `message_count`, `created_at`. |
| `GET` | `/sessions/{id}` | Get a session with its model and full message history. `404` if unknown. |
| `POST` | `/sessions/{id}` | Send a user message (`{"content": "..."}`) and stream the reply as SSE, using the session's model. |
| `PUT` | `/sessions/{id}/model` | Change the model used for this session's subsequent replies. Body: `{"model": "..."}`; returns the updated session. `400` if empty, `404` if unknown. |
| `DELETE` | `/sessions/{id}` | Delete a session. `204` on success, `404` if unknown. |

Session objects look like:

```json
{
  "id": "s1",
  "model": "gemma4:latest",
  "system": null,
  "messages": [
    { "role": "user", "content": "Hello" },
    { "role": "assistant", "content": "Hi! How can I help?" }
  ],
  "created_at": 1798057612
}
```

`title` in the list view is the first user message with whitespace collapsed, truncated to 40 characters plus `…`; it is `null` until a user message exists. `created_at` is Unix time in seconds.

### Streaming a reply

`POST /sessions/{id}` responds with `Content-Type: text/event-stream`. Three named events can be emitted, each with a single `data:` JSON line:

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
| `done` | `{"message": {"role": "assistant", "content": "..."}}` | Reply finished and saved. |
| `error` | `{"message": "..."}` | The upstream stream failed mid-reply. |

If an error occurs after some text was received, **the partial reply is saved** and the stream ends with an `error` event. If nothing was received, no assistant message is saved. If the client disconnects mid-stream, the server finishes generating and saves the complete reply anyway.

Other responses from this endpoint:

- `400` — `content` is empty or whitespace.
- `404` — unknown session.
- `409` — this session is already generating a reply; wait for it to finish or use another chat.
- `502` — the upstream provider failed before streaming started. The session is left untouched and not marked busy.

#### Example

```sh
# create a session (a model is required)
curl -s -X POST http://localhost:3000/sessions \
  -H 'content-type: application/json' \
  -d '{"model":"gemma4:latest"}'

# stream a reply (use -N to disable curl's buffering)
curl -N -X POST http://localhost:3000/sessions/s1 \
  -H 'content-type: application/json' \
  -d '{"content":"Write a haiku about Rust"}'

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
│   ├── lib.rs        # AppState and router
│   ├── api.rs        # handlers, DTOs, SSE event types, validation
│   ├── session.rs    # Session/Message types, in-memory store, IDs
│   └── upstream.rs   # provider request + streaming task & finalization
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

1. The client creates a session (`POST /sessions`) or reuses the selected one.
2. `POST /sessions/{id}` validates the session and marks it busy. The upstream streaming call is opened **before** anything is saved, so provider failures surface as `502` without touching history.
3. The user message is appended, and a background task owns the upstream stream. It forwards `delta` events over an `mpsc` channel to the SSE response and keeps generating even if the browser disconnects.
4. When the upstream finishes, the task appends the assistant message, saves partial text on mid-stream errors, clears the busy flag, and sends `done` (or `error`).
5. The client renders deltas per session id as they arrive, then re-fetches the session after completion so the screen matches exactly what the server saved.

## Frontend behavior notes

- **New chat** goes to the landing page (large "lucia" wordmark above the centered composer); a session is only created when you send the first message.
- Sidebar rows show a pulsing dot while that chat is generating. You can browse, send to other chats, or delete a streaming chat — deleting the chat you're viewing while it streams returns you to the landing page and its late deltas are ignored.
- The delete button (`×`) appears on hover (always visible on touch devices) and swaps the row for **"Delete chat? [Delete] [Cancel]"**.
- Assistant replies are rendered as GitHub-flavored markdown with LaTeX math (`$...$` inline, `$$...$$` display, rendered by KaTeX) both live while streaming and once saved; user messages stay plain text with preserved line breaks. Raw HTML in replies is escaped, not rendered. Copy button under each assistant message copies the raw markdown.
- Reloading the page mid-reply doesn't re-attach to the live stream — the reply is still saved on the server and shows up once you reopen the chat after it finishes.

## Limitations / roadmap ideas

- Sessions are in memory and vanish on restart; JSONL persistence is planned.
- No tools/function calling, no syntax highlighting, no file attachments, no regeneration/edit, no search across chats.
- No authentication or rate limiting; intended for local personal use.
