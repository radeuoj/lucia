export type Role = "user" | "assistant";

export interface Message {
  role: Role;
  content: string;
}

export interface Session {
  id: string;
  model: string;
  system: string | null;
  messages: Message[];
  created_at: number;
}

export interface SessionSummary {
  id: string;
  title: string | null;
  message_count: number;
  created_at: number;
}
