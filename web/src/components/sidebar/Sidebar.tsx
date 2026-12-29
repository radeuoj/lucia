import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SessionSummary } from "@/types/session";
import { SessionItem } from "./SessionItem";

interface SidebarProps {
  sessions: SessionSummary[];
  activeId: string | null;
  landing: boolean;
  confirmingId: string | null;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onAskDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
}

export function Sidebar({
  sessions,
  activeId,
  landing,
  confirmingId,
  onNewChat,
  onSelect,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: SidebarProps) {
  return (
    <aside className="flex w-[264px] flex-none flex-col border-r border-border bg-sidebar px-2.5 pt-3.5 pb-3">
      <div className="px-2 pt-1 pb-3 font-serif text-[21px] font-semibold tracking-[-0.01em]">
        lucia
      </div>

      <nav className="mb-2 flex flex-col gap-px">
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50",
            landing && "bg-active",
          )}
          onClick={onNewChat}
          aria-current={landing ? "page" : undefined}
        >
          <Plus className={cn("size-4", landing ? "text-foreground" : "text-muted-foreground")} aria-hidden="true" />
          <span>New chat</span>
        </button>
      </nav>

      <div className="px-2.5 pt-1.5 pb-[5px] text-[11.5px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">
        Chats
      </div>

      <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-px overflow-y-auto p-0">
        {sessions.map((s) => (
          <SessionItem
            key={s.id}
            session={s}
            active={s.id === activeId}
            confirming={confirmingId === s.id}
            onSelect={() => onSelect(s.id)}
            onAskDelete={() => onAskDelete(s.id)}
            onCancelDelete={onCancelDelete}
            onConfirmDelete={() => onConfirmDelete(s.id)}
          />
        ))}
      </ul>
    </aside>
  );
}
