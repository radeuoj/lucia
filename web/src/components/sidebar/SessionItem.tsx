import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SessionSummary } from "@/types/session";

interface SessionItemProps {
  session: SessionSummary;
  active: boolean;
  confirming: boolean;
  onSelect: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

export function SessionItem({
  session,
  active,
  confirming,
  onSelect,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: SessionItemProps) {
  return (
    <li
      className={cn(
        "group flex h-9 items-center rounded-[9px] pr-1 transition-colors",
        active ? "bg-active" : "hover:bg-hover",
      )}
      data-active={active ? "true" : undefined}
    >
      {confirming ? (
        <div
          className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 pr-1.5 pl-[11px]"
          role="group"
          aria-label="Confirm delete chat"
        >
          <span className="text-[13px] font-medium whitespace-nowrap text-foreground">
            Delete chat?
          </span>
          <span className="inline-flex flex-none items-center gap-1">
            <button
              type="button"
              className="rounded-[7px] px-[9px] py-[3px] text-xs leading-[1.4] font-semibold whitespace-nowrap text-danger transition-colors hover:bg-danger/9 disabled:opacity-50"
              onClick={onConfirmDelete}
            >
              Delete
            </button>
            <button
              type="button"
              className="rounded-[7px] px-[9px] py-[3px] text-xs leading-[1.4] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
              onClick={onCancelDelete}
            >
              Cancel
            </button>
          </span>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="flex h-full min-w-0 flex-1 items-center gap-[9px] px-[11px] text-left disabled:opacity-60"
            title={session.title ?? "New chat"}
            onClick={onSelect}
          >
            <span
              className={cn(
                "truncate text-sm",
                active ? "[font-weight:550]" : "[font-weight:450]",
              )}
            >
              {session.title ?? "New chat"}
            </span>
          </button>
          <button
            type="button"
            className="grid size-6 flex-none place-items-center rounded-md bg-transparent p-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 group-data-[active=true]:opacity-100 hover:bg-black/5 hover:text-danger disabled:opacity-25 [@media(hover:none)]:opacity-100"
            title="Delete chat"
            aria-label={`Delete chat ${session.id}`}
            onClick={onAskDelete}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </>
      )}
    </li>
  );
}
