export type LiveStatus = "pending" | "running" | "done" | "error" | "denied";

export interface LiveTool {
  id: string;
  name: string;
  arguments: string;
  cwd: string;
  status: LiveStatus;
  output?: string;
}

export type LivePart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; id: string };

export interface LiveTurn {
  parts: LivePart[];
  tools: LiveTool[];
  thinking: boolean;
  streamingText: boolean;
}

export type ChatRow =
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
