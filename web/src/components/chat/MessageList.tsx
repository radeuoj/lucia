import type { RefObject } from "react";
import { cn } from "@/lib/utils";
import type { ChatRow, LiveTurn } from "@/types/chat";
import { MessageRow } from "./MessageRow";
import { TypingDots } from "./TypingDots";

interface MessageListProps {
  hidden: boolean;
  scrollerRef: RefObject<HTMLDivElement | null>;
  innerRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  rows: ChatRow[];
  activeTurn: LiveTurn | undefined;
  activeId: string | null;
}

export function MessageList({
  hidden,
  scrollerRef,
  innerRef,
  onScroll,
  rows,
  activeTurn,
  activeId,
}: MessageListProps) {
  const pendingTool = activeTurn?.tools.find((t) => t.status === "pending");
  const showTypingDots =
    activeTurn !== undefined &&
    !activeTurn.thinking &&
    !activeTurn.streamingText &&
    !pendingTool &&
    !activeTurn.tools.some((t) => t.status === "running");

  return (
    <div
      ref={scrollerRef}
      onScroll={onScroll}
      className={cn("min-h-0 flex-1 overflow-y-auto px-6 pt-8 max-md:px-3.5", hidden && "hidden")}
    >
      <div
        ref={innerRef}
        className="mx-auto flex max-w-[740px] flex-col gap-[22px] pb-7 [&>.assistant+.assistant]:-mt-3"
      >
        {rows.map((row) => (
          <MessageRow key={row.key} row={row} />
        ))}

        {showTypingDots && (
          <div
            className="message-row assistant flex w-full flex-col items-start"
            key={`${activeId ?? "draft"}:dots`}
          >
            <div className="w-full px-0.5 text-foreground">
              <TypingDots />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
