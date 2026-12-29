import type { ReactNode, RefObject } from "react";
import { cn } from "@/lib/utils";
import type { ChatRow, LiveTurn } from "@/types/chat";
import { MessageList } from "./MessageList";

interface ChatPaneProps {
  landing: boolean;
  scrollerRef: RefObject<HTMLDivElement | null>;
  innerRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  rows: ChatRow[];
  activeTurn: LiveTurn | undefined;
  activeId: string | null;
  children: ReactNode;
}

export function ChatPane({
  landing,
  scrollerRef,
  innerRef,
  onScroll,
  rows,
  activeTurn,
  activeId,
  children,
}: ChatPaneProps) {
  return (
    <main
      className={cn(
        "flex min-w-0 flex-1 flex-col bg-background",
        landing && "justify-start overflow-y-auto",
      )}
    >
      <MessageList
        hidden={landing}
        scrollerRef={scrollerRef}
        innerRef={innerRef}
        onScroll={onScroll}
        rows={rows}
        activeTurn={activeTurn}
        activeId={activeId}
      />
      {landing && <div aria-hidden="true" className="flex-[0_0_calc(50%-59px)]" />}
      {children}
    </main>
  );
}
