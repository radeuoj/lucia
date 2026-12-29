import type {
  FsListing,
  Session,
  SessionSummary,
  TokenUsage,
} from "@/types/session";

async function errorFrom(res: Response): Promise<Error> {
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    // Non-JSON error body; keep the status-based message.
  }
  return new Error(message);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw await errorFrom(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const jsonHeaders = { "content-type": "application/json" };

export function listSessions(): Promise<SessionSummary[]> {
  return request<SessionSummary[]>("/sessions");
}

export function createSession(model: string, cwd: string): Promise<Session> {
  return request<Session>("/sessions", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ model, cwd }),
  });
}

export function getSession(id: string): Promise<Session> {
  return request<Session>(`/sessions/${encodeURIComponent(id)}`);
}

export function deleteSession(id: string): Promise<void> {
  return request<void>(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function stopSession(id: string): Promise<void> {
  return request<void>(`/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" });
}

export function decideToolCall(
  sessionId: string,
  callId: string,
  decision: "accept" | "deny",
): Promise<void> {
  return request<void>(
    `/sessions/${encodeURIComponent(sessionId)}/tool-calls/${encodeURIComponent(callId)}`,
    {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ decision }),
    },
  );
}

export function listDirs(path?: string): Promise<FsListing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  return request<FsListing>(`/fs${query}`);
}

export interface ModelInfo {
  id: string;
  context_window: number | null;
}

export interface ModelsInfo {
  models: ModelInfo[];
}

export function listModels(): Promise<ModelsInfo> {
  return request<ModelsInfo>("/models");
}

export function selectSessionModel(id: string, model: string): Promise<Session> {
  return request<Session>(`/sessions/${encodeURIComponent(id)}/model`, {
    method: "PUT",
    headers: jsonHeaders,
    body: JSON.stringify({ model }),
  });
}

export interface ToolCallEvent {
  id: string;
  name: string;
  arguments: string;
  cwd: string;
}

export interface ToolResultEvent {
  id: string;
  output: string;
  is_error: boolean;
}

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onReasoning: (text: string) => void;
  onReasoningDone: () => void;
  onContentDone: () => void;
  onToolCall: (call: ToolCallEvent) => void;
  onToolResult: (result: ToolResultEvent) => void;
  onUsage: (usage: TokenUsage) => void;
  onError: (message: string) => void;
}

/**
 * POST a user message and consume the SSE reply stream until it ends.
 *
 * EventSource can only issue GET requests, so we read the response body
 * ourselves and split the byte stream into SSE blocks on blank lines.
 */
export async function sendMessage(
  id: string,
  content: string,
  handlers: StreamHandlers,
): Promise<void> {
  const res = await fetch(`/sessions/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw await errorFrom(res);
  if (!res.body) throw new Error("response has no body");

  const dispatch = (block: string) => {
    let event = "message";
    const dataLines: string[] = [];
    for (const rawLine of block.split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    // Keep-alive comments and empty blocks have no data lines.
    if (dataLines.length === 0) return;

    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    if (event === "delta") {
      handlers.onDelta((payload as { text: string }).text);
    } else if (event === "reasoning") {
      handlers.onReasoning((payload as { text: string }).text);
    } else if (event === "reasoning_done") {
      handlers.onReasoningDone();
    } else if (event === "content_done") {
      handlers.onContentDone();
    } else if (event === "tool_call") {
      handlers.onToolCall(payload as ToolCallEvent);
    } else if (event === "tool_result") {
      handlers.onToolResult(payload as ToolResultEvent);
    } else if (event === "usage") {
      handlers.onUsage((payload as { usage: TokenUsage }).usage);
    } else if (event === "error") {
      handlers.onError((payload as { message: string }).message);
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      dispatch(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
    }
  }

  // Flush whatever remains if the stream ended without a trailing blank line.
  const tail = buffer.trim();
  if (tail) dispatch(tail);
}
