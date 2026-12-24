import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import * as api from "./api";
import type { FsListing, Message, SessionSummary, ToolCall } from "./types";
import { Markdown } from "./Markdown";

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type LiveStatus = "pending" | "running" | "done" | "error" | "denied";

interface LiveTool {
  id: string;
  name: string;
  arguments: string;
  cwd: string;
  status: LiveStatus;
  output?: string;
}

interface LiveTurn {
  text: string[];
  tools: LiveTool[];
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

function FolderIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.2l1.3 1.5h5.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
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

function displayPath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

function toolCommand(name: string, args: string): string {
  if (name === "shell") {
    try {
      const parsed = JSON.parse(args) as { command?: unknown };
      if (typeof parsed.command === "string") return parsed.command;
    } catch {
      // Fall through to the raw arguments.
    }
  }
  const trimmed = args.trim();
  return name === "shell" ? trimmed : `${name} ${trimmed}`.trim();
}

function savedToolStatus(output: string | undefined): LiveStatus {
  if (output === undefined) return "done";
  if (output.startsWith("The user denied this command.")) return "denied";
  const exit = output.match(/\[exit code: (-?\d+)\]/);
  if (exit) return exit[1] === "0" ? "done" : "error";
  if (/cancelled|timed out|killed|failed|^Error:|^Unknown tool|^Approval timed out/i.test(output)) {
    return "error";
  }
  return "done";
}

const STATUS_LABELS: Record<LiveStatus, string> = {
  pending: "awaiting approval",
  running: "running…",
  done: "done",
  error: "failed",
  denied: "denied",
};

function ToolCard({
  command,
  status,
  output,
  cwd,
  home,
}: {
  command: string;
  status: LiveStatus;
  output?: string;
  cwd?: string;
  home: string | null;
}) {
  return (
    <div className={`tool-card ${status}`}>
      <div className="tool-head">
        <span className="tool-prompt">$</span>
        <code className="tool-command">{command}</code>
        <span className="tool-status">{STATUS_LABELS[status]}</span>
      </div>
      {cwd && (
        <div className="tool-cwd" title={cwd}>
          {displayPath(cwd, home)}
        </div>
      )}
      {output !== undefined && output !== "" && <pre className="tool-output">{output}</pre>}
    </div>
  );
}

export default function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // In-flight turns keyed by session id. Text deltas are kept as separate
  // chunks (so each newly arrived piece can fade in); tool calls track the
  // live approval/execution state. A session with an entry here is still
  // generating, whether or not it is the chat currently on screen.
  const [turns, setTurns] = useState<Record<string, LiveTurn>>({});
  // True only while POST /sessions is in flight from the front page.
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Models available from the provider (loaded once).
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  // Landing page: model the next session will be created with (first available by default).
  const [draftModel, setDraftModel] = useState<string | null>(null);
  // Model stored on the currently viewed session.
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  // Working folder: choosable on the landing page, locked once a session exists.
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [draftCwd, setDraftCwd] = useState<string | null>(null);
  const [sessionCwd, setSessionCwd] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picker, setPicker] = useState<FsListing | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  // Whether to follow new output at the bottom. Turns off when the user
  // scrolls up (so streaming doesn't yank them back down) and back on when
  // they return to the bottom or switch/send.
  const stickRef = useRef(true);
  // Latest viewed chat id, for async callbacks that finish after the user may
  // have navigated elsewhere.
  const activeIdRef = useRef<string | null>(null);
  // Sequence number so a slow getSession response can't override a newer click.
  const selectSeqRef = useRef(0);
  activeIdRef.current = activeId;

  const landing = activeId === null;
  const activeTurn = activeId !== null ? turns[activeId] : undefined;
  const pendingTool = activeTurn?.tools.find((t) => t.status === "pending");
  const busy = creating || activeTurn !== undefined;
  // What the picker shows: the draft on the landing page, otherwise the session's model.
  const selectedModel = landing ? draftModel : sessionModel;
  const modelOptions =
    selectedModel !== null && !models.includes(selectedModel)
      ? [...models, selectedModel].sort()
      : models;
  const folderLabel = landing
    ? draftCwd
      ? displayPath(draftCwd, homeDir)
      : "~"
    : sessionCwd
      ? displayPath(sessionCwd, homeDir)
      : "…";

  const savedToolResults = new Map<string, string>();
  for (const m of messages) {
    if (m.role === "tool" && m.tool_call_id) {
      savedToolResults.set(m.tool_call_id, m.content);
    }
  }

  /** Change the viewed chat, keeping the ref in sync immediately. */
  function showSession(id: string | null) {
    activeIdRef.current = id;
    stickRef.current = true;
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
        // Default for a new chat: the first model the provider lists.
        setDraftModel(info.models[0] ?? null);
      })
      .catch((e) => {
        if (!cancelled) setError(messageOf(e));
      })
      .finally(() => {
        if (!cancelled) setModelsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Default working folder: the server's home directory.
    api
      .listDirs()
      .then((fs) => {
        if (cancelled) return;
        setHomeDir(fs.path);
        setDraftCwd((cur) => cur ?? fs.path);
        setPicker((cur) => cur ?? fs);
      })
      .catch((e) => {
        if (!cancelled) setError(messageOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, activeTurn]);

  function onMessagesScroll() {
    const el = messagesRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  async function changeModel(next: string) {
    if (next === selectedModel || switchingModel) return;
    if (landing) {
      // No session yet: just remember the choice for the chat about to be created.
      setDraftModel(next);
      return;
    }
    const id = activeId;
    if (id === null) return;
    setError(null);
    setSwitchingModel(true);
    try {
      const session = await api.selectSessionModel(id, next);
      if (activeIdRef.current === id) setSessionModel(session.model);
      setModels((prev) =>
        prev.includes(session.model) ? prev : [...prev, session.model].sort(),
      );
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSwitchingModel(false);
    }
  }

  async function browse(path?: string) {
    setPickerLoading(true);
    try {
      setPicker(await api.listDirs(path));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setPickerLoading(false);
    }
  }

  function openPicker() {
    if (!landing) return;
    setPickerOpen(true);
    void browse(draftCwd ?? homeDir ?? undefined);
  }

  function chooseFolder() {
    if (!picker) return;
    setDraftCwd(picker.path);
    setPickerOpen(false);
  }

  /** Go to the front page. No session is created until the first message is sent. */
  function newChat() {
    selectSeqRef.current++;
    setError(null);
    setCopiedIndex(null);
    setConfirmingId(null);
    setPickerOpen(false);
    showSession(null);
    setSessionModel(null);
    setSessionCwd(null);
    setDraftModel(models[0] ?? null);
    setDraftCwd(homeDir);
    setMessages([]);
    setInput("");
    setDeciding(false);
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
    setPickerOpen(false);
    setDeciding(false);
    try {
      const session = await api.getSession(id);
      if (selectSeqRef.current !== seq) return;
      showSession(session.id);
      setSessionModel(session.model);
      setSessionCwd(session.cwd);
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
      // Drop any live turn for it; late events for an unknown id are ignored.
      setTurns((prev) => {
        if (prev[id] === undefined) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (activeIdRef.current === id) {
        selectSeqRef.current++;
        showSession(null);
        setSessionModel(null);
        setSessionCwd(null);
        setDraftModel(models[0] ?? null);
        setDraftCwd(homeDir);
        setMessages([]);
        setCopiedIndex(null);
        setInput("");
        setDeciding(false);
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

  async function decideTool(callId: string, decision: "accept" | "deny") {
    const id = activeId;
    if (!id || deciding) return;
    setDeciding(true);
    const nextStatus: LiveStatus = decision === "accept" ? "running" : "denied";
    setTurns((prev) => {
      const cur = prev[id];
      if (!cur) return prev;
      const tools = cur.tools.map((t) => (t.id === callId ? { ...t, status: nextStatus } : t));
      return { ...prev, [id]: { ...cur, tools } };
    });
    try {
      await api.decideToolCall(id, callId, decision);
    } catch (e) {
      setError(messageOf(e));
      setTurns((prev) => {
        const cur = prev[id];
        if (!cur) return prev;
        const tools = cur.tools.map((t) =>
          t.id === callId ? { ...t, status: "pending" as const } : t,
        );
        return { ...prev, [id]: { ...cur, tools } };
      });
    } finally {
      setDeciding(false);
    }
  }

  async function stopTurn() {
    const id = activeId;
    if (!id) return;
    try {
      await api.stopSession(id);
    } catch (e) {
      if (activeIdRef.current === id) setError(messageOf(e));
    }
  }

  async function send() {
    const content = input.trim();
    if (!content || creating) return;
    const viewing = activeId;
    // A chat can only handle one reply at a time (the server answers 409 too).
    if (viewing !== null && turns[viewing] !== undefined) return;
    // A new chat needs a model and a folder to be created with.
    const newChatModel = viewing === null ? draftModel : null;
    const newChatCwd = viewing === null ? draftCwd : null;
    if (viewing === null && (newChatModel === null || newChatCwd === null)) return;

    setError(null);
    setCopiedIndex(null);
    setConfirmingId(null);
    setInput("");
    stickRef.current = true;

    let id: string;
    if (viewing === null) {
      // On the front page, the first message creates the session.
      setCreating(true);
      try {
        const session = await api.createSession(newChatModel as string, newChatCwd as string);
        id = session.id;
        setTurns((prev) => ({ ...prev, [id]: { text: [], tools: [] } }));
        // Only follow the new chat if the user is still on the front page.
        if (activeIdRef.current === null) {
          showSession(id);
          setSessionModel(session.model);
          setSessionCwd(session.cwd);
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
      setTurns((prev) => ({ ...prev, [id]: { text: [], tools: [] } }));
      setMessages((prev) => [...prev, { role: "user", content }]);
    }

    try {
      await api.sendMessage(id, content, {
        onDelta: (text) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: { ...cur, text: [...cur.text, text] } };
          }),
        onToolCall: (call) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return {
              ...prev,
              [id]: {
                ...cur,
                tools: [...cur.tools, { ...call, status: "pending" as const }],
              },
            };
          }),
        onToolResult: (result) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            const tools = cur.tools.map((t) => {
              if (t.id !== result.id) return t;
              const status: LiveStatus =
                t.status === "denied" ? "denied" : result.is_error ? "error" : "done";
              return { ...t, output: result.output, status };
            });
            return { ...prev, [id]: { ...cur, tools } };
          }),
        onStopped: () => {},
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
          if (activeIdRef.current === id) {
            setMessages(session.messages);
            setSessionCwd(session.cwd);
          }
        } catch {
          // Session was deleted or the server went away; keep what's on screen.
        }
      }
      setTurns((prev) => {
        if (prev[id] === undefined) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setDeciding(false);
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
            const streaming = turns[s.id] !== undefined;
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
        <div className="messages" ref={messagesRef} onScroll={onMessagesScroll}>
          <div className="messages-inner">
            {messages.map((m, i) => {
              if (m.role === "tool") return null;
              if (m.role === "user") {
                return (
                  <div key={i} className="message-row user">
                    <div className="bubble user">{m.content}</div>
                  </div>
                );
              }
              const calls: ToolCall[] = m.tool_calls ?? [];
              return (
                <div key={i} className="message-row assistant">
                  {m.content !== "" && (
                    <>
                      <div className="bubble assistant">
                        <Markdown text={m.content} />
                      </div>
                      <button
                        className="msg-action"
                        onClick={() => void copyMessage(m.content, i)}
                        aria-label="Copy reply"
                        title="Copy"
                      >
                        {copiedIndex === i ? <CheckIcon /> : <CopyIcon />}
                      </button>
                    </>
                  )}
                  {calls.length > 0 && (
                    <div className="tool-group">
                      {calls.map((call) => {
                        const output = savedToolResults.get(call.id);
                        return (
                          <ToolCard
                            key={call.id}
                            command={toolCommand(call.name, call.arguments)}
                            status={savedToolStatus(output)}
                            output={output}
                            cwd={sessionCwd ?? undefined}
                            home={homeDir}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {activeTurn !== undefined && (
              <>
                {activeTurn.tools.length > 0 && (
                  <div className="message-row assistant">
                    <div className="tool-group">
                      {activeTurn.tools.map((t) => (
                        <ToolCard
                          key={t.id}
                          command={toolCommand(t.name, t.arguments)}
                          status={t.status}
                          output={t.output}
                          cwd={t.cwd}
                          home={homeDir}
                        />
                      ))}
                    </div>
                  </div>
                )}
                {(activeTurn.text.length > 0 || !pendingTool) && (
                  <div className="message-row assistant">
                    <div className="bubble assistant streaming">
                      {activeTurn.text.length === 0 ? (
                        <Dots />
                      ) : (
                        <Markdown text={activeTurn.text.join("")} />
                      )}
                    </div>
                  </div>
                )}
              </>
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

          {pendingTool ? (
            <div className="approval-bar" role="group" aria-label="Shell command approval">
              <div className="approval-meta">
                <span className="approval-title">Run this command?</span>
                <span className="approval-cwd" title={pendingTool.cwd}>
                  {displayPath(pendingTool.cwd, homeDir)}
                </span>
              </div>
              <div className="approval-row">
                <div className="approval-command-box">
                  <span className="approval-prompt">$</span>
                  <code className="approval-command">
                    {toolCommand(pendingTool.name, pendingTool.arguments)}
                  </code>
                </div>
                <div className="approval-actions">
                  <button
                    type="button"
                    className="approval-deny"
                    onClick={() => void decideTool(pendingTool.id, "deny")}
                    disabled={deciding}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className="approval-accept"
                    onClick={() => void decideTool(pendingTool.id, "accept")}
                    disabled={deciding}
                  >
                    Accept
                  </button>
                </div>
              </div>
            </div>
          ) : (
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
                  {activeTurn !== undefined ? (
                    <button
                      type="button"
                      className="send stop"
                      aria-label="Stop"
                      title="Stop"
                      onClick={() => void stopTurn()}
                    >
                      <StopIcon />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="send"
                      aria-label="Send"
                      disabled={
                        busy ||
                        input.trim() === "" ||
                        (landing && (draftModel === null || draftCwd === null))
                      }
                    >
                      {creating ? (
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
                  )}
                </div>
              </div>

              <div className="composer-footer">
                <div className="folder-picker">
                  {landing ? (
                    <button
                      type="button"
                      className="folder-button"
                      onClick={openPicker}
                      title={draftCwd ?? undefined}
                    >
                      <FolderIcon />
                      <span>{folderLabel}</span>
                    </button>
                  ) : (
                    <span className="folder-current" title={sessionCwd ?? undefined}>
                      <FolderIcon />
                      <span>{folderLabel}</span>
                    </span>
                  )}
                </div>
                <div className="model-picker">
                  <select
                    className="model-select"
                    value={selectedModel ?? ""}
                    onChange={(e) => void changeModel(e.target.value)}
                    disabled={selectedModel === null || switchingModel}
                    aria-label="Model"
                    title="Model"
                  >
                    {selectedModel === null ? (
                      <option value="">
                        {modelsLoaded ? "No models available" : "Loading models…"}
                      </option>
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
          )}
        </div>
      </main>

      {pickerOpen && (
        <div className="modal-backdrop" onMouseDown={() => setPickerOpen(false)}>
          <div
            className="folder-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Choose working folder"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="folder-modal-head">
              <h2>Working folder</h2>
              <button
                type="button"
                className="modal-close"
                aria-label="Close"
                onClick={() => setPickerOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="folder-nav">
              <button
                type="button"
                className="folder-up"
                onClick={() => picker?.parent && void browse(picker.parent)}
                disabled={!picker?.parent || pickerLoading}
              >
                Up
              </button>
              <code className="folder-path" title={picker?.path}>
                {picker ? displayPath(picker.path, homeDir) : "…"}
              </code>
            </div>
            <ul className="folder-list">
              {pickerLoading && !picker ? (
                <li className="folder-empty">Loading…</li>
              ) : picker && picker.dirs.length > 0 ? (
                picker.dirs.map((d) => (
                  <li key={d.path}>
                    <button
                      type="button"
                      className="folder-row"
                      onClick={() => void browse(d.path)}
                      title={d.path}
                    >
                      <FolderIcon />
                      <span>{d.name}</span>
                    </button>
                  </li>
                ))
              ) : (
                <li className="folder-empty">
                  {pickerLoading ? "Loading…" : "No subfolders"}
                </li>
              )}
            </ul>
            <div className="folder-modal-foot">
              <button
                type="button"
                className="modal-cancel"
                onClick={() => setPickerOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="modal-select"
                onClick={chooseFolder}
                disabled={!picker || pickerLoading}
              >
                Select this folder
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
