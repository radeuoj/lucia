import { Markdown } from "./Markdown";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCard } from "./ToolCard";
import type { ChatRow } from "@/types/chat";

export function MessageRow({ row }: { row: ChatRow }) {
  if (row.kind === "user") {
    return (
      <div className="message-row user flex w-full flex-col items-end">
        <div className="max-w-[80%] [overflow-wrap:anywhere] rounded-[18px] rounded-br-[6px] bg-user-bubble px-4 py-[11px] text-base leading-[1.55] whitespace-pre-wrap">
          {row.content}
        </div>
      </div>
    );
  }

  if (row.kind === "reasoning") {
    return (
      <div className="message-row assistant flex w-full flex-col items-start gap-2.5">
        <ReasoningBlock text={row.text} active={row.active} />
      </div>
    );
  }

  if (row.kind === "text") {
    return (
      <div className="message-row assistant flex w-full flex-col items-start gap-2.5">
        <div className="w-full max-w-full px-0.5 text-foreground">
          <Markdown text={row.text} />
        </div>
      </div>
    );
  }

  return (
    <div className="message-row assistant flex w-full flex-col items-start gap-2.5">
      <div className="flex w-full flex-col gap-2">
        <ToolCard
          name={row.name}
          command={row.command}
          status={row.status}
          output={row.output}
        />
      </div>
    </div>
  );
}
