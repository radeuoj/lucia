import { useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatTokens } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TokenUsage } from "@/types/session";

interface ContextUsageProps {
  usage: TokenUsage | null;
  contextWindow: number | null;
  sessionKey: string;
}

const CONTEXT_RADIUS = 7;
const CONTEXT_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RADIUS;

type ContextLevel = "neutral" | "normal" | "warning" | "critical";

export function ContextUsage({ usage, contextWindow, sessionKey }: ContextUsageProps) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
  }, [sessionKey]);

  const contextUsed = usage ? usage.prompt_tokens + usage.completion_tokens : null;
  const contextAvailable =
    contextWindow !== null ? contextWindow - (contextUsed ?? 0) : null;
  const contextPercent =
    contextUsed !== null && contextWindow !== null && contextWindow > 0
      ? (contextUsed / contextWindow) * 100
      : null;
  const contextLevel: ContextLevel =
    contextPercent === null
      ? "neutral"
      : contextPercent >= 95
        ? "critical"
        : contextPercent >= 80
          ? "warning"
          : "normal";
  const contextLabel =
    contextUsed === null
      ? "Context: no usage reported yet"
      : contextWindow !== null && contextPercent !== null
        ? `Context: ${formatTokens(contextUsed)} of ${formatTokens(contextWindow)} used (${Math.round(contextPercent)}%)`
        : `Context: ${formatTokens(contextUsed)} tokens used`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex size-7 items-center justify-center rounded-[7px] bg-transparent text-muted-foreground transition-colors hover:bg-hover data-[state=open]:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          aria-label={contextLabel}
          title={contextLabel}
        >
          <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
            <circle
              cx="10"
              cy="10"
              r={CONTEXT_RADIUS}
              fill="none"
              className="stroke-border"
              strokeWidth="2"
            />
            {contextPercent !== null && contextPercent > 0 && (
              <circle
                cx="10"
                cy="10"
                r={CONTEXT_RADIUS}
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray={CONTEXT_CIRCUMFERENCE}
                strokeDashoffset={
                  CONTEXT_CIRCUMFERENCE * (1 - Math.min(100, contextPercent) / 100)
                }
                transform="rotate(-90 10 10)"
                className={cn(
                  "transition-[stroke-dashoffset,stroke] duration-200",
                  contextLevel === "critical"
                    ? "stroke-danger"
                    : contextLevel === "warning"
                      ? "stroke-warning"
                      : "stroke-context",
                )}
              />
            )}
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={10}
        className="w-[248px] rounded-[10px] border-border bg-background p-3 text-left shadow-[0_8px_28px_rgba(0,0,0,0.12),0_1px_3px_rgba(0,0,0,0.06)]"
      >
        <div className="mb-2.5 flex items-center justify-between text-[12.5px] font-semibold">
          <span>Context</span>
          {contextPercent !== null && (
            <span
              className={cn(
                "text-[11.5px] font-semibold tabular-nums",
                contextLevel === "critical"
                  ? "text-danger"
                  : contextLevel === "warning"
                    ? "text-warning"
                    : "text-context",
              )}
            >
              {Math.round(contextPercent)}%
            </span>
          )}
        </div>

        <div className="flex flex-col gap-[7px]">
          <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
            <span>Used</span>
            <span className="text-[11.5px] font-normal tabular-nums text-muted-foreground">
              {formatTokens(contextUsed ?? 0)}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
            <span>Available</span>
            <span className="text-[11.5px] font-normal tabular-nums text-muted-foreground">
              {contextAvailable === null
                ? "Unknown"
                : formatTokens(Math.max(0, contextAvailable))}
            </span>
          </div>
          <div className="mt-px flex items-baseline justify-between gap-3 text-[11.5px] text-muted-foreground">
            <span>Window</span>
            <span className="text-[11.5px] font-normal tabular-nums text-muted-foreground">
              {contextWindow === null ? "Unknown" : formatTokens(contextWindow)}
            </span>
          </div>
        </div>

        {contextPercent !== null && (
          <div
            className="mt-2.5 h-1 overflow-hidden rounded-full bg-hover"
            aria-hidden="true"
          >
            <span
              className={cn(
                "block h-full rounded-[inherit] transition-[width] duration-200",
                contextLevel === "critical"
                  ? "bg-danger"
                  : contextLevel === "warning"
                    ? "bg-warning"
                    : "bg-context",
              )}
              style={{
                width: `${Math.min(100, Math.max(0, contextPercent))}%`,
              }}
            />
          </div>
        )}

        {contextAvailable !== null && contextAvailable < 0 && (
          <p className="mt-[9px] mb-0 text-[11px] leading-[1.4] text-danger">
            Over the window by {formatTokens(-contextAvailable)} tokens.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
