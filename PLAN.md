# Session Persistence Plan

Goal: save sessions to disk so they survive a server restart.

## Current state

- `Store = Arc<RwLock<HashMap<String, Session>>>` in `src/session.rs:124` is purely in-memory.
- `new_id()` (`src/session.rs:127`) restarts at `s1` on every process start.
- Session mutations happen in `src/api.rs` and `src/upstream.rs`.

## Storage format

One JSON file per session in a data directory, e.g. `data/sessions/s1.json`
(path from a new `LUCIA_DATA_DIR` env var, default `./data`, added to
`.gitignore`). A single file per session keeps writes small and avoids
rewriting everything on each message. SQLite is the natural upgrade if
cross-session search/transactions are ever needed.

Persist everything in `Session` except runtime-only fields:

- `id`, `model`, `cwd`, `messages`, `created_at`, `usage`
- **Not** persisted: `busy` (always `false` on load) and `cancel` (only exists
  while a turn is running). Implement with a separate `StoredSession` struct
  or `#[serde(skip)]` on those two fields.

## Startup loading

In `src/main.rs`, before building `AppState`:

1. Create the data dir if missing.
2. Read every `*.json`, deserialize, set `busy = false` and `cancel = None`,
   insert into the store.
3. Skip and log corrupt/unreadable files rather than failing startup.
4. Seed the ID counter: add `seed_id_counter(max_existing)` so `new_id()` starts
   at `max + 1` and doesn't collide with loaded sessions.

## Handling interrupted turns

A restart can happen mid-turn, after an assistant message with `tool_calls` was
saved but before its `tool_result` was. That history is invalid for
OpenAI-style upstreams (every tool call needs a matching tool result). On load,
sanitize each session: for any trailing `tool_calls` without results, append a
synthetic `role: "tool"` result like `"Interrupted by server restart."` (or
drop the incomplete assistant message). This also handles a user message saved
with no reply.

## Write points

Every mutation of a session triggers a save:

- `create_session` (`src/api.rs:306`) — new file
- `post_message` (`src/api.rs:464`) — user message appended
- `append_message` / `record_message` (`src/upstream.rs:304`, `:310`) —
  assistant replies and tool results
- `record_usage` (`src/upstream.rs:323`) — usage update
- `select_model` (`src/api.rs:281`) — model change / usage cleared
- `delete_session` (`src/api.rs:356`) — remove the file

Centralize in one helper, e.g. `save_session(&session)` in `src/session.rs`,
and call it at those points. For crash safety, write to a temp file in the same
directory and `rename` over the target (atomic on POSIX). Use `tokio::fs` to
keep it off async worker threads; awaiting it while holding the write lock is
fine since writes are infrequent.

Wrinkle: `record_usage` is called for intermediate streaming chunks too
(`src/upstream.rs:440-443`, live timings), so saving on every call would mean a
file write per chunk. Persist usage only once at turn end (or on the final
authoritative `usage` chunk), not on every timing update.

## What stays the same

- No API or frontend changes — `SessionView` and `SessionSummary` are
  unchanged.
- `pending` tool approvals and running tasks remain in-memory only; a restart
  drops them, which the interrupted-turn handling above covers.
- Single-server assumption: no file locking for multiple processes.
