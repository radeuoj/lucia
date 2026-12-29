import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import * as api from "./api";
import type { FsListing, Message, SessionSummary, TokenUsage } from "./types";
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

type LivePart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; id: string };

interface LiveTurn {
  parts: LivePart[];
  tools: LiveTool[];
  thinking: boolean;
  streamingText: boolean;
}

type ChatRow =
  | { kind: "user"; key: string; content: string }
  | { kind: "reasoning"; key: string; text: string; active: boolean }
  | { kind: "text"; key: string; text: string; streaming: boolean }
  | {
      kind: "tool";
      key: string;
      name: string;
      command: string;
      status: LiveStatus;
      output?: string;
    };

function appendPart(parts: LivePart[], part: LivePart): LivePart[] {
  const last = parts[parts.length - 1];
  if (part.kind === "text" && last?.kind === "text") {
    return [...parts.slice(0, -1), { kind: "text", text: last.text + part.text }];
  }
  if (part.kind === "reasoning" && last?.kind === "reasoning") {
    return [...parts.slice(0, -1), { kind: "reasoning", text: last.text + part.text }];
  }
  return [...parts, part];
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

const AT_BOTTOM_PX = 24;

function updateStick(
  el: HTMLElement,
  stickRef: React.RefObject<boolean>,
  lastTopRef: React.RefObject<number>,
  lastHeightRef: React.RefObject<number>,
  lastClientRef: React.RefObject<number>,
) {
  const top = el.scrollTop;
  const height = el.scrollHeight;
  const client = el.clientHeight;
  const distance = Math.max(0, height - client - top);
  // An upward scroll while content isn't shrinking and the viewport isn't
  // growing is the reader, even if they're still within the at-bottom
  // threshold. A growing viewport (e.g. the approval bar collapsing) clamps
  // scrollTop down too, which must not count as scrolling away.
  if (
    top < lastTopRef.current &&
    height >= lastHeightRef.current &&
    client <= lastClientRef.current
  ) {
    stickRef.current = false;
  } else if (distance <= AT_BOTTOM_PX) {
    stickRef.current = true;
  }
  lastTopRef.current = top;
  lastHeightRef.current = height;
  lastClientRef.current = client;
}

function formatTokens(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString("en-US");
}

const CONTEXT_RADIUS = 7;
const CONTEXT_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RADIUS;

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
  name,
  command,
  status,
  output,
}: {
  name: string;
  command: string;
  status: LiveStatus;
  output?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={open ? `tool-card ${status} open` : `tool-card ${status}`}>
      <button
        type="button"
        className="tool-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tool-name">{name === "shell" ? "Shell" : name}</span>
        {!open && <code className="tool-preview">{command}</code>}
        <span className="tool-spacer" aria-hidden="true" />
        {status !== "done" && (
          <span className="tool-status">{STATUS_LABELS[status]}</span>
        )}
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-head">
            <span className="tool-prompt">$</span>
            <code className="tool-command">{command}</code>
          </div>
          {output !== undefined && output !== "" && <pre className="tool-output">{output}</pre>}
        </div>
      )}
    </div>
  );
}

function Reasoning({ text, active = false }: { text: string; active?: boolean }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  const lastHeightRef = useRef(0);
  const lastClientRef = useRef(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !open || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [text, open]);

  function onBodyScroll() {
    const el = bodyRef.current;
    if (!el) return;
    updateStick(el, stickRef, lastTopRef, lastHeightRef, lastClientRef);
  }

  return (
    <details
      className={active ? "reasoning active" : "reasoning"}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next) {
          stickRef.current = true;
          lastTopRef.current = 0;
          lastHeightRef.current = 0;
          lastClientRef.current = 0;
        }
        setOpen(next);
      }}
    >
      <summary>
        <span className="reasoning-label">Thinking</span>
      </summary>
      <div
        ref={bodyRef}
        className="bubble assistant reasoning-body"
        onScroll={onBodyScroll}
      >
        <Markdown text={text} />
      </div>
    </details>
  );
}

export default function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // In-flight turns keyed by session id. Parts keep text, reasoning, and tool
  // calls in stream order; tools track the live approval/execution state. A
  // session with an entry here is still generating, whether or not it is the
  // chat currently on screen.
  const [turns, setTurns] = useState<Record<string, LiveTurn>>({});
  // True only while POST /sessions is in flight from the front page.
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Models available from the provider (loaded once).
  const [models, setModels] = useState<string[]>([]);
  const [contextWindows, setContextWindows] = useState<Record<string, number | null>>({});
  const [modelsLoaded, setModelsLoaded] = useState(false);
  // Landing page: model the next session will be created with (first available by default).
  const [draftModel, setDraftModel] = useState<string | null>(null);
  // Model stored on the currently viewed session.
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  // Token counts reported by the provider for the latest completed request.
  const [sessionUsage, setSessionUsage] = useState<TokenUsage | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const contextRef = useRef<HTMLDivElement>(null);
  // Working folder: choosable on the landing page, locked once a session exists.
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [draftCwd, setDraftCwd] = useState<string | null>(null);
  const [sessionCwd, setSessionCwd] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picker, setPicker] = useState<FsListing | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const messagesInnerRef = useRef<HTMLDivElement>(null);
  // Whether to follow new output at the bottom. Turns off when the user
  // scrolls up (so streaming doesn't yank them back down) and back on when
  // they return to the bottom or switch/send.
  const stickRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const lastScrollClientRef = useRef(0);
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
  const contextWindow = selectedModel !== null ? (contextWindows[selectedModel] ?? null) : null;
  const contextUsed = sessionUsage
    ? sessionUsage.prompt_tokens + sessionUsage.completion_tokens
    : null;
  const contextAvailable =
    contextWindow !== null ? contextWindow - (contextUsed ?? 0) : null;
  const contextPercent =
    contextUsed !== null && contextWindow !== null && contextWindow > 0
      ? (contextUsed / contextWindow) * 100
      : null;
  const contextLevel =
    contextPercent === null
      ? "neutral"
      : contextPercent >= 95
        ? "critical"
        : contextPercent >= 80
          ? "warning"
          : "normal";
  const contextLabel =
    contextUsed === null
      ? "Context: no usage reported yet"
      : contextWindow !== null && contextPercent !== null
        ? `Context: ${formatTokens(contextUsed)} of ${formatTokens(contextWindow)} used (${Math.round(contextPercent)}%)`
        : `Context: ${formatTokens(contextUsed)} tokens used`;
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

  // Saved messages and the in-flight turn are flattened into the same keyed
  // row list. Keys are based on the persistent row position within the session,
  // so live cards keep their component state (e.g. open/closed) when the turn
  // finishes and is replaced by the saved history.
  const rows: ChatRow[] = [];
  let rowIndex = 0;
  const rowKey = () => `${activeId ?? "draft"}:${rowIndex++}`;
  for (const m of messages) {
    if (m.role === "tool") continue;
    if (m.role === "user") {
      rows.push({ kind: "user", key: rowKey(), content: m.content });
      continue;
    }
    if (m.reasoning_content) {
      rows.push({ kind: "reasoning", key: rowKey(), text: m.reasoning_content, active: false });
    }
    if (m.content !== "") {
      rows.push({ kind: "text", key: rowKey(), text: m.content, streaming: false });
    }
    for (const call of m.tool_calls ?? []) {
      const output = savedToolResults.get(call.id);
      rows.push({
        kind: "tool",
        key: rowKey(),
        name: call.name,
        command: toolCommand(call.name, call.arguments),
        status: savedToolStatus(output),
        output,
      });
    }
  }
  if (activeTurn !== undefined) {
    activeTurn.parts.forEach((part, i) => {
      if (part.kind === "reasoning") {
        rows.push({
          kind: "reasoning",
          key: rowKey(),
          text: part.text,
          active: activeTurn.thinking && i === activeTurn.parts.length - 1,
        });
      } else if (part.kind === "text") {
        rows.push({ kind: "text", key: rowKey(), text: part.text, streaming: true });
      } else {
        const tool = activeTurn.tools.find((t) => t.id === part.id);
        if (!tool) return;
        rows.push({
          kind: "tool",
          key: rowKey(),
          name: tool.name,
          command: toolCommand(tool.name, tool.arguments),
          status: tool.status,
          output: tool.output,
        });
      }
    });
  }

  /** Change the viewed chat, keeping the ref in sync immediately. */
  function showSession(id: string | null) {
    activeIdRef.current = id;
    stickRef.current = true;
    lastScrollTopRef.current = 0;
    lastScrollHeightRef.current = 0;
    lastScrollClientRef.current = 0;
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
        setModels(info.models.map((model) => model.id));
        setContextWindows(
          Object.fromEntries(info.models.map((model) => [model.id, model.context_window])),
        );
        // Default for a new chat: the first model the provider lists.
        setDraftModel(info.models[0]?.id ?? null);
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

  // Expanding a collapsible card changes content height without changing
  // `messages`; keep the conversation pinned to the bottom if we were there.
  useEffect(() => {
    const inner = messagesInnerRef.current;
    const scroller = messagesRef.current;
    if (!inner || !scroller) return;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  function onMessagesScroll() {
    const el = messagesRef.current;
    if (!el) return;
    updateStick(el, stickRef, lastScrollTopRef, lastScrollHeightRef, lastScrollClientRef);
  }

  useEffect(() => {
    if (!contextOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (!contextRef.current?.contains(e.target as Node)) setContextOpen(false);
    }
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") setContextOpen(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [contextOpen]);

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
      if (activeIdRef.current === id) {
        setSessionModel(session.model);
        setSessionUsage(session.usage);
      }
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
    setConfirmingId(null);
    setPickerOpen(false);
    setContextOpen(false);
    showSession(null);
    setSessionModel(null);
    setSessionUsage(null);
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
      setSessionUsage(session.usage);
      setContextOpen(false);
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
      if (activeIdRef.current === id) newChat();
      await refreshSessions();
    } catch (e) {
      setError(messageOf(e));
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
    setConfirmingId(null);
    setInput("");
    stickRef.current = true;
    lastScrollTopRef.current = 0;
    lastScrollHeightRef.current = 0;
    lastScrollClientRef.current = 0;

    let id: string;
    if (viewing === null) {
      // On the front page, the first message creates the session.
      setCreating(true);
      try {
        const session = await api.createSession(newChatModel as string, newChatCwd as string);
        id = session.id;
        setTurns((prev) => ({
          ...prev,
          [id]: { parts: [], tools: [], thinking: false, streamingText: false },
        }));
        // Only follow the new chat if the user is still on the front page.
        if (activeIdRef.current === null) {
          showSession(id);
          setSessionModel(session.model);
          setSessionCwd(session.cwd);
          setSessionUsage(session.usage);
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
      setTurns((prev) => ({
        ...prev,
        [id]: { parts: [], tools: [], thinking: false, streamingText: false },
      }));
      setMessages((prev) => [...prev, { role: "user", content }]);
    }

    try {
      await api.sendMessage(id, content, {
        onDelta: (text) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return {
              ...prev,
              [id]: {
                ...cur,
                thinking: false,
                streamingText: true,
                parts: appendPart(cur.parts, { kind: "text", text }),
              },
            };
          }),
        onReasoning: (text) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return {
              ...prev,
              [id]: {
                ...cur,
                thinking: true,
                streamingText: false,
                parts: appendPart(cur.parts, { kind: "reasoning", text }),
              },
            };
          }),
        onReasoningDone: () =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: { ...cur, thinking: false, streamingText: false } };
          }),
        onToolCall: (call) =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return {
              ...prev,
              [id]: {
                ...cur,
                thinking: false,
                streamingText: false,
                tools: [...cur.tools, { ...call, status: "pending" as const }],
                parts: appendPart(cur.parts, { kind: "tool", id: call.id }),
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
            return { ...prev, [id]: { ...cur, thinking: false, streamingText: false, tools } };
          }),
        onUsage: (usage) => {
          if (activeIdRef.current === id) setSessionUsage(usage);
        },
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
            setSessionUsage(session.usage);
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
          <div className="messages-inner" ref={messagesInnerRef}>
            {rows.map((row) => {
              if (row.kind === "user") {
                return (
                  <div key={row.key} className="message-row user">
                    <div className="bubble user">{row.content}</div>
                  </div>
                );
              }
              if (row.kind === "reasoning") {
                return (
                  <div key={row.key} className="message-row assistant">
                    <Reasoning text={row.text} active={row.active} />
                  </div>
                );
              }
              if (row.kind === "text") {
                return (
                  <div key={row.key} className="message-row assistant">
                    <div
                      className={
                        row.streaming ? "bubble assistant streaming" : "bubble assistant"
                      }
                    >
                      <Markdown text={row.text} />
                    </div>
                  </div>
                );
              }
              return (
                <div key={row.key} className="message-row assistant">
                  <div className="tool-group">
                    <ToolCard
                      name={row.name}
                      command={row.command}
                      status={row.status}
                      output={row.output}
                    />
                  </div>
                </div>
              );
            })}

            {activeTurn !== undefined &&
              !activeTurn.thinking &&
              !activeTurn.streamingText &&
              !pendingTool &&
              !activeTurn.tools.some((t) => t.status === "running") && (
                <div className="message-row assistant" key={`${activeId ?? "draft"}:dots`}>
                  <div className="bubble assistant streaming">
                    <Dots />
                  </div>
                </div>
              )}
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
                <div className="composer-controls">
                  <div className="context-wrap" ref={contextRef}>
                    <button
                      type="button"
                      className={`context-button ${contextLevel}`}
                      onClick={() => setContextOpen((open) => !open)}
                      aria-label={contextLabel}
                      title={contextLabel}
                      aria-haspopup="dialog"
                      aria-expanded={contextOpen}
                      aria-controls="context-popover"
                    >
                      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                        <circle
                          className="context-ring-track"
                          cx="10"
                          cy="10"
                          r={CONTEXT_RADIUS}
                        />
                        {contextPercent !== null && contextPercent > 0 && (
                          <circle
                            className="context-ring-value"
                            cx="10"
                            cy="10"
                            r={CONTEXT_RADIUS}
                            strokeDasharray={CONTEXT_CIRCUMFERENCE}
                            strokeDashoffset={
                              CONTEXT_CIRCUMFERENCE *
                              (1 - Math.min(100, contextPercent) / 100)
                            }
                            transform="rotate(-90 10 10)"
                          />
                        )}
                      </svg>
                    </button>
                    {contextOpen && (
                      <div
                        className="context-popover"
                        id="context-popover"
                        role="dialog"
                        aria-label="Context usage"
                      >
                        <div className="context-popover-head">
                          <span>Context</span>
                          {contextPercent !== null && (
                            <span className={`context-percent ${contextLevel}`}>
                              {Math.round(contextPercent)}%
                            </span>
                          )}
                        </div>
                        <div className="context-stats">
                          <div className="context-stat">
                            <span>Used</span>
                            <span className="context-value">
                              {formatTokens(contextUsed ?? 0)}
                            </span>
                          </div>
                          <div className="context-stat">
                            <span>Available</span>
                            <span className="context-value">
                              {contextAvailable === null
                                ? "Unknown"
                                : formatTokens(Math.max(0, contextAvailable))}
                            </span>
                          </div>
                          <div className="context-stat subtle">
                            <span>Window</span>
                            <span className="context-value">
                              {contextWindow === null ? "Unknown" : formatTokens(contextWindow)}
                            </span>
                          </div>
                        </div>
                        {contextPercent !== null && (
                          <div className="context-bar" aria-hidden="true">
                            <span
                              className={`context-bar-fill ${contextLevel}`}
                              style={{
                                width: `${Math.min(100, Math.max(0, contextPercent))}%`,
                              }}
                            />
                          </div>
                        )}
                        {contextAvailable !== null && contextAvailable < 0 && (
                          <p className="context-warning">
                            Over the window by {formatTokens(-contextAvailable)} tokens.
                          </p>
                        )}
                      </div>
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
