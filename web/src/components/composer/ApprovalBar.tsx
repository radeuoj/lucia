import { Button } from "@/components/ui/button";
import { toolCommand } from "@/lib/chat";
import { displayPath } from "@/lib/format";
import type { LiveTool } from "@/types/chat";

interface ApprovalBarProps {
  tool: LiveTool;
  homeDir: string | null;
  deciding: boolean;
  onDecide: (callId: string, decision: "accept" | "deny") => void;
}

export function ApprovalBar({ tool, homeDir, deciding, onDecide }: ApprovalBarProps) {
  return (
    <div
      className="mx-auto flex max-w-[740px] flex-col gap-2 rounded-[18px] border border-border bg-background py-3 pr-3.5 pl-4 shadow-[0_2px_12px_rgba(0,0,0,0.05)]"
      role="group"
      aria-label="Shell command approval"
    >
      <div className="flex items-center justify-between gap-2.5 text-xs text-muted-foreground">
        <span className="text-[12.5px] font-semibold text-foreground">Run this command?</span>
        <span
          className="truncate font-mono [overflow-wrap:anywhere]"
          title={tool.cwd}
        >
          {displayPath(tool.cwd, homeDir)}
        </span>
      </div>
      <div className="flex items-center gap-2.5">
        <div className="flex max-h-[160px] min-w-0 flex-1 items-start gap-2 overflow-auto rounded-[10px] border border-border bg-sidebar px-2.5 py-[9px] font-mono text-[13px] leading-[1.5]">
          <span className="flex-none text-muted-foreground">$</span>
          <code className="whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
            {toolCommand(tool.name, tool.arguments)}
          </code>
        </div>
        <div className="flex flex-none gap-1.5">
          <Button
            type="button"
            variant="outline"
            className="h-auto rounded-[9px] border-border px-3.5 py-2 text-[13px] font-semibold"
            onClick={() => onDecide(tool.id, "deny")}
            disabled={deciding}
          >
            Deny
          </Button>
          <Button
            type="button"
            className="h-auto rounded-[9px] px-3.5 py-2 text-[13px] font-semibold"
            onClick={() => onDecide(tool.id, "accept")}
            disabled={deciding}
          >
            Accept
          </Button>
        </div>
      </div>
    </div>
  );
}
