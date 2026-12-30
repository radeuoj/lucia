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

---

# UI consistency cleanup (web)

Audit of `web/src/components/{chat,composer,layout,sidebar}` for inconsistencies.
Already done: raw hex grays replaced with tokens (`outline-ring`, `bg-hover`,
`border-ring`, `stroke-border`), ToolCard warning color → `text-warning`,
`bg-white` → `bg-background`, sidebar hover/disabled/font-weight normalization,
dead `disabled:` classes removed from sidebar.

Remaining:

## 1. Disabled-state handling (composer)

Two different philosophies for disabled controls:

- `ModelSelector.tsx:34` — `disabled:opacity-60 disabled:cursor-default
  disabled:hover:bg-transparent disabled:hover:text-muted-foreground`
- `Composer.tsx:92` (send button) — `disabled:bg-hover
  disabled:text-muted-foreground disabled:opacity-100` (custom disabled colors
  instead of opacity)

Pick one convention. If it's "custom disabled colors", ModelSelector should
match; if it's opacity, the send button should drop `opacity-100` and use
`disabled:opacity-50` (the value the sidebar settled on before those classes
were removed as dead code).

## 2. Font weights

Arbitrary weights scattered alongside the standard scale:

- `font-[550]` — `ToolCard.tsx:25`, `ReasoningBlock.tsx:50` (collapsible
  trigger labels), `FolderPicker.tsx:82` (close X), `FolderPicker.tsx:126`
- `font-[650]` — `FolderPicker.tsx:60` (dialog title)

The sidebar standard is `font-medium` (500). Collapse 550 → `font-medium` and
650 → `font-semibold` (or define real type-scale weights), so there's one
weight vocabulary project-wide.

## 3. Near-duplicate text sizes

Five sizes within 2px of each other: `text-xs` (12px) ×9, `text-[12.5px]` ×7,
`text-[13px]` ×10, `text-[13.5px]` ×1, `text-sm` (14px) ×4. Collapse to three
(e.g. 12/13/14) unless a specific size is doing deliberate work — the 12.5px
cluster is all composer trigger buttons and could just be `text-xs`.

## 4. Focus styles

Three different approaches:

- Composer triggers (ContextUsage, FolderPicker, ModelSelector): custom
  `focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring`
- Composer textarea (`Composer.tsx:75`): kills the ring with
  `focus-visible:ring-0` (the whole composer border lights up instead —
  intentional, keep)
- Sidebar buttons and session rows: no focus styles at all, browser default

Give sidebar controls the same `focus-visible:outline-ring` treatment as the
composer triggers so keyboard navigation looks consistent everywhere.
