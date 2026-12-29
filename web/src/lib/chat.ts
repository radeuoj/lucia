import type {
  ChatRow,
  LivePart,
  LiveStatus,
  LiveTurn,
} from "@/types/chat";
import type { Message } from "@/types/session";

export function appendPart(parts: LivePart[], part: LivePart): LivePart[] {
  const last = parts[parts.length - 1];
  if (part.kind === "text" && last?.kind === "text") {
    return [...parts.slice(0, -1), { kind: "text", text: last.text + part.text }];
  }
  if (part.kind === "reasoning" && last?.kind === "reasoning") {
    return [...parts.slice(0, -1), { kind: "reasoning", text: last.text + part.text }];
  }
  return [...parts, part];
}

export function toolCommand(name: string, args: string): string {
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

export function savedToolStatus(output: string | undefined): LiveStatus {
  if (output === undefined) return "done";
  if (output.startsWith("The user denied this command.")) return "denied";
  const exit = output.match(/\[exit code: (-?\d+)\]/);
  if (exit) return exit[1] === "0" ? "done" : "error";
  if (/cancelled|timed out|killed|failed|^Error:|^Unknown tool|^Approval timed out/i.test(output)) {
    return "error";
  }
  return "done";
}

export const STATUS_LABELS: Record<LiveStatus, string> = {
  pending: "awaiting approval",
  running: "running…",
  done: "done",
  error: "failed",
  denied: "denied",
};

/**
 * Flatten saved messages and the in-flight turn into one keyed row list.
 *
 * Keys are based on the persistent row position within the session, so live
 * cards keep their component state (e.g. open/closed) when the turn finishes
 * and is replaced by the saved history.
 */
export function buildRows(
  activeId: string | null,
  messages: Message[],
  activeTurn: LiveTurn | undefined,
): ChatRow[] {
  const rows: ChatRow[] = [];
  let rowIndex = 0;
  const rowKey = () => `${activeId ?? "draft"}:${rowIndex++}`;

  const savedToolResults = new Map<string, string>();
  for (const m of messages) {
    if (m.role === "tool" && m.tool_call_id) {
      savedToolResults.set(m.tool_call_id, m.content);
    }
  }

  for (const m of messages) {
    if (m.role === "tool") continue;
    if (m.role === "user") {
      rows.push({ kind: "user", key: rowKey(), content: m.content });
      continue;
    }
    if (m.reasoning_content) {
      rows.push({
        kind: "reasoning",
        key: rowKey(),
        text: m.reasoning_content,
        active: false,
      });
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

  return rows;
}
