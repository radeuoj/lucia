import { useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { STATUS_LABELS } from "@/lib/chat";
import { cn } from "@/lib/utils";
import type { LiveStatus } from "@/types/chat";

interface ToolCardProps {
  name: string;
  command: string;
  status: LiveStatus;
  output?: string;
}

export function ToolCard({ name, command, status, output }: ToolCardProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="w-full">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full cursor-pointer items-baseline gap-2.5 px-1 py-0.5 text-left text-[13px] font-[550] text-muted-foreground select-none">
          <span
            className={cn(
              "shrink-0",
              status === "running" && "animate-thinking-shine",
            )}
          >
            {name === "shell" ? "Shell" : name}
          </span>
          {!open && (
            <code className="min-w-0 flex-[0_1_auto] truncate font-mono text-xs font-normal text-foreground">
              {command}
            </code>
          )}
          <span className="min-w-0 flex-1" aria-hidden="true" />
          {status !== "done" && (
            <span
              className={cn(
                "shrink-0 font-sans text-[11px] font-semibold whitespace-nowrap",
                (status === "error" || status === "denied") && "text-danger",
                (status === "running" || status === "pending") && "text-warning",
              )}
            >
              {STATUS_LABELS[status]}
            </span>
          )}
          <ChevronRight
            className={cn(
              "mr-1 size-3 shrink-0 self-center text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-1.5 overflow-hidden rounded-[10px] border border-border bg-sidebar font-mono text-[12.5px] leading-[1.5]">
            <div className="flex max-h-[160px] items-baseline gap-2 overflow-auto px-3 py-[9px]">
              <span className="shrink-0 text-muted-foreground">$</span>
              <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
                {command}
              </code>
            </div>
            {output !== undefined && output !== "" && (
              <pre className="m-0 max-h-[280px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-t border-border bg-background px-3 py-2.5 font-mono text-foreground">
                {output}
              </pre>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
