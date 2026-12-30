import { useState } from "react";
import type { RefObject } from "react";
import * as api from "@/lib/api";
import { appendPart, buildRows } from "@/lib/chat";
import { messageOf } from "@/lib/format";
import type { LiveStatus, LiveTurn } from "@/types/chat";
import type { Message, Session, TokenUsage } from "@/types/session";

interface UseChatStreamOptions {
  activeId: string | null;
  activeIdRef: RefObject<string | null>;
  draftModel: string | null;
  draftCwd: string | null;
  onError: (message: string | null) => void;
  onSessionCreated: (session: Session) => void;
  onSessionSynced: (session: Session) => void;
  setSessionUsage: (usage: TokenUsage | null) => void;
  refreshSessions: () => Promise<void>;
  pinToBottom: () => void;
}

export function useChatStream({
  activeId,
  activeIdRef,
  draftModel,
  draftCwd,
  onError,
  onSessionCreated,
  onSessionSynced,
  setSessionUsage,
  refreshSessions,
  pinToBottom,
}: UseChatStreamOptions) {
  const [messages, setMessages] = useState<Message[]>([]);
  // In-flight turns keyed by session id. Parts keep text, reasoning, and tool
  // calls in stream order; tools track the live approval/execution state. A
  // session with an entry here is still generating, whether or not it is the
  // chat currently on screen.
  const [turns, setTurns] = useState<Record<string, LiveTurn>>({});
  // True only while POST /sessions is in flight from the front page.
  const [creating, setCreating] = useState(false);
  // Prompt drafts keyed by session id; the landing page gets its own draft.
  // Switching sessions keeps each one's typed text instead of carrying it over.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = activeId ?? "new";
  const input = drafts[draftKey] ?? "";
  const [deciding, setDeciding] = useState(false);

  function setInput(value: string) {
    setDrafts((prev) => ({ ...prev, [draftKey]: value }));
  }

  const activeTurn = activeId !== null ? turns[activeId] : undefined;
  const pendingTool = activeTurn?.tools.find((t) => t.status === "pending");
  const busy = creating || activeTurn !== undefined;
  const rows = buildRows(activeId, messages, activeTurn);

  function loadSession(session: Session) {
    setMessages(session.messages);
    setSessionUsage(session.usage);
  }

  function resetConversation() {
    setMessages([]);
    setDeciding(false);
  }

  function clearTurn(id: string) {
    setTurns((prev) => {
      if (prev[id] === undefined) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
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
      onError(messageOf(e));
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
      if (activeIdRef.current === id) onError(messageOf(e));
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

    onError(null);
    setInput("");
    pinToBottom();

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
          onSessionCreated(session);
          setSessionUsage(session.usage);
          setMessages([{ role: "user", content }]);
        }
        void refreshSessions();
      } catch (e) {
        onError(messageOf(e));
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
        onContentDone: () =>
          setTurns((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: { ...cur, streamingText: false } };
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
          if (activeIdRef.current === id) onError(message);
        },
      });
    } catch (e) {
      if (activeIdRef.current === id) onError(messageOf(e));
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
            setSessionUsage(session.usage);
            onSessionSynced(session);
          }
        } catch {
          // Session was deleted or the server went away; keep what's on screen.
        }
      }
      clearTurn(id);
      setDeciding(false);
      await refreshSessions();
    }
  }

  return {
    messages,
    turns,
    activeTurn,
    pendingTool,
    busy,
    creating,
    deciding,
    setDeciding,
    input,
    setInput,
    rows,
    send,
    stopTurn,
    decideTool,
    clearTurn,
    loadSession,
    resetConversation,
  };
}
