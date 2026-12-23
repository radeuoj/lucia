import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import * as api from "./api";
import type { Message, SessionSummary } from "./types";

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" />
      <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8.5 6.5 12 13 4.5" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function Dots() {
  return (
    <span className="dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

export default function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // In-flight replies keyed by session id. Each value holds the deltas received
  // so far as separate chunks (so each newly arrived piece can fade in), and
  // `[]` means we're waiting for the first token. A session with an entry here
  // is still generating, whether or not it is the chat currently on screen.
  const [streams, setStreams] = useState<Record<string, string[]>>({});
  // True only while POST /sessions is in flight from the front page.
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Model used for the next reply; loaded from and switched through the server.
  const [model, setModelState] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [switchingModel, setSwitchingModel] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  // Latest viewed chat id, for async callbacks that finish after the user may
  // have navigated elsewhere.
  const activeIdRef = useRef<string | null>(null);
  // Sequence number so a slow getSession response can't override a newer click.
  const selectSeqRef = useRef(0);
  activeIdRef.current = activeId;

  const landing = activeId === null;
  const activeStream = activeId !== null ? streams[activeId] : undefined;
  const busy = creating || activeStream !== undefined;

  /** Change the viewed chat, keeping the ref in sync immediately. */
  function showSession(id: string | null) {
    activeIdRef.current = id;
    setActiveId(id);
  }

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.listSessions());
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  useEffect(() => {
    let cancelled = false;
    api
      .listModels()
      .then((info) => {
        if (cancelled) return;
        setModels(info.models);
        setModelState(info.current);
      })
      .catch((e) => {
        if (!cancelled) setError(messageOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages, activeStream]);

  async function changeModel(next: string) {
    if (next === model || switchingModel) return;
    setError(null);
    setSwitchingModel(true);
    try {
      const info = await api.setModel(next);
      setModelState(info.current);
      setModels((prev) =>
        prev.includes(info.current) ? prev : [...prev, info.current].sort(),
      );
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSwitchingModel(false);
    }
  }

  const modelOptions =
    model !== null && !models.includes(model) ? [...models, model].sort() : models;

  /** Go to the front page. No session is created until the first message is sent. */
  function newChat() {
    selectSeqRef.current++;
    setError(null);
    setCopiedIndex(null);
    setConfirmingId(null);
    showSession(null);
    setMessages([]);
    setInput("");
  }

  async function selectSession(id: string) {
    if (id === activeId) {
      setConfirmingId(null);
      return;
    }
    const seq = ++selectSeqRef.current;
    setError(null);
    setCopiedIndex(null);
    setConfirmingId(null);
    try {
      const session = await api.getSession(id);
      if (selectSeqRef.current !== seq) return;
      showSession(session.id);
      setMessages(session.messages);
    } catch (e) {
      if (selectSeqRef.current !== seq) return;
      setError(messageOf(e));
      // It may have been deleted elsewhere; refresh so the sidebar catches up.
      void refreshSessions();
    }
  }

  async function confirmDelete(id: string) {
    setError(null);
    setConfirmingId(null);
    try {
      await api.deleteSession(id);
      // Drop any live stream for it; late deltas for an unknown id are ignored.
      setStreams((prev) => {
        if (prev[id] === undefined) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (activeIdRef.current === id) {
        selectSeqRef.current++;
        showSession(null);
        setMessages([]);
        setCopiedIndex(null);
        setInput("");
      }
      await refreshSessions();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  async function copyMessage(text: string, index: number) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
      window.setTimeout(() => setCopiedIndex((cur) => (cur === index ? null : cur)), 1500);
    } catch {
      // Clipboard unavailable (e.g. insecure context); nothing to do.
    }
  }

  async function send() {
    const content = input.trim();
    if (!content || creating) return;
    const viewing = activeId;
    // A chat can only handle one reply at a time (the server answers 409 too).
    if (viewing !== null && streams[viewing] !== undefined) return;

    setError(null);
    setCopiedIndex(null);
    setConfirmingId(null);
    setInput("");

    let id: string;
    if (viewing === null) {
      // On the front page, the first message creates the session.
      setCreating(true);
      try {
        const session = await api.createSession();
        id = session.id;
        setStreams((prev) => ({ ...prev, [id]: [] }));
        // Only follow the new chat if the user is still on the front page.
        if (activeIdRef.current === null) {
          showSession(id);
          setMessages([{ role: "user", content }]);
        }
        void refreshSessions();
      } catch (e) {
        setError(messageOf(e));
        setInput(content);
        return;
      } finally {
        setCreating(false);
      }
    } else {
      id = viewing;
      setStreams((prev) => ({ ...prev, [id]: [] }));
      setMessages((prev) => [...prev, { role: "user", content }]);
    }

    try {
      await api.sendMessage(id, content, {
        onDelta: (text) =>
          setStreams((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: [...cur, text] };
          }),
        onDone: () => {},
        onError: (message) => {
          // Only surface errors for the chat the user is actually looking at.
          if (activeIdRef.current === id) setError(message);
        },
      });
    } catch (e) {
      if (activeIdRef.current === id) setError(messageOf(e));
    } finally {
      // Re-fetch only the chat we're looking at, so the view matches what the
      // server actually saved (full reply, partial reply, or nothing if the
      // request was rejected). A chat that finished in the background is
      // picked up fresh when the user selects it.
      if (activeIdRef.current === id) {
        try {
          const session = await api.getSession(id);
          if (activeIdRef.current === id) setMessages(session.messages);
        } catch {
          // Session was deleted or the server went away; keep what's on screen.
        }
      }
      setStreams((prev) => {
        if (prev[id] === undefined) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await refreshSessions();
    }
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span>lucia</span>
        </div>

        <nav className="sidebar-nav">
          <button
            className={landing ? "nav-row active" : "nav-row"}
            onClick={newChat}
            aria-current={landing ? "page" : undefined}
          >
            <PlusIcon />
            <span>New chat</span>
          </button>
        </nav>

        <div className="section-label">Chats</div>

        <ul className="session-list">
          {sessions.map((s) => {
            const streaming = streams[s.id] !== undefined;
            return (
              <li key={s.id} className={s.id === activeId ? "session active" : "session"}>
                {confirmingId === s.id ? (
                  <div className="session-confirm" role="group" aria-label="Confirm delete chat">
                    <span className="confirm-text">Delete chat?</span>
                    <span className="confirm-actions">
                      <button className="confirm-yes" onClick={() => void confirmDelete(s.id)}>
                        Delete
                      </button>
                      <button className="confirm-no" onClick={() => setConfirmingId(null)}>
                        Cancel
                      </button>
                    </span>
                  </div>
                ) : (
                  <>
                    <button
                      className="session-open"
                      title={s.title ?? "New chat"}
                      onClick={() => void selectSession(s.id)}
                    >
                      <span
                        className={streaming ? "session-dot streaming" : "session-dot"}
                        aria-hidden="true"
                      />
                      <span className="session-title">{s.title ?? "New chat"}</span>
                    </button>
                    <button
                      className="session-delete"
                      title="Delete chat"
                      aria-label={`Delete chat ${s.id}`}
                      onClick={() => setConfirmingId(s.id)}
                    >
                      <CloseIcon />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </aside>

      <main className={landing ? "chat landing" : "chat"}>
        <div className="messages">
          <div className="messages-inner">
            {messages.map((m, i) => (
              <div key={i} className={`message-row ${m.role}`}>
                <div className={`bubble ${m.role}`}>{m.content}</div>
                {m.role === "assistant" && (
                  <button
                    className="msg-action"
                    onClick={() => void copyMessage(m.content, i)}
                    aria-label="Copy reply"
                    title="Copy"
                  >
                    {copiedIndex === i ? <CheckIcon /> : <CopyIcon />}
                  </button>
                )}
              </div>
            ))}

            {activeStream !== undefined && (
              <div className="message-row assistant">
                <div className="bubble assistant streaming">
                  {activeStream.length === 0 ? (
                    <Dots />
                  ) : (
                    activeStream.map((chunk, i) => (
                      <span key={i} className="chunk">
                        {chunk}
                      </span>
                    ))
                  )}
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        <div className="composer-area">
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button onClick={() => setError(null)}>Dismiss</button>
            </div>
          )}

          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <div className="composer-main">
              {landing && <div className="landing-wordmark">lucia</div>}
              <div className="composer-box">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={onComposerKeyDown}
                  placeholder="Write a message…"
                  rows={1}
                  aria-label="Message"
                />
                <button
                  type="submit"
                  className="send"
                  aria-label="Send"
                  disabled={busy || input.trim() === ""}
                >
                  {busy ? (
                    <Dots />
                  ) : (
                    <svg
                      viewBox="0 0 16 16"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <div className="composer-footer">
              <div className="model-picker">
                <select
                  className="model-select"
                  value={model ?? ""}
                  onChange={(e) => void changeModel(e.target.value)}
                  disabled={model === null || switchingModel}
                  aria-label="Model"
                  title="Model"
                >
                  {model === null ? (
                    <option value="">Loading model…</option>
                  ) : (
                    modelOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
                <ChevronIcon />
              </div>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
