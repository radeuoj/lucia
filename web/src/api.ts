import type { Message, Session, SessionSummary } from "./types";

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

export function createSession(model: string, system?: string): Promise<Session> {
  return request<Session>("/sessions", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify(system ? { model, system } : { model }),
  });
}

export function getSession(id: string): Promise<Session> {
  return request<Session>(`/sessions/${encodeURIComponent(id)}`);
}

export function deleteSession(id: string): Promise<void> {
  return request<void>(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface ModelsInfo {
  models: string[];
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

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onDone: (message: Message) => void;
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
    } else if (event === "done") {
      handlers.onDone((payload as { message: Message }).message);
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
