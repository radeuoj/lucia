import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { updateStick } from "@/hooks/useStickToBottom";
import { cn } from "@/lib/utils";
import { Markdown } from "./Markdown";

interface ReasoningBlockProps {
  text: string;
  active?: boolean;
}

export function ReasoningBlock({ text, active = false }: ReasoningBlockProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  const lastHeightRef = useRef(0);
  const lastClientRef = useRef(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !open || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [text, open]);

  function handleOpenChange(next: boolean) {
    if (next) {
      stickRef.current = true;
      lastTopRef.current = 0;
      lastHeightRef.current = 0;
      lastClientRef.current = 0;
    }
    setOpen(next);
  }

  function onBodyScroll() {
    const el = bodyRef.current;
    if (!el) return;
    updateStick(el, stickRef, lastTopRef, lastHeightRef, lastClientRef);
  }

  return (
    <div className="w-full">
      <Collapsible open={open} onOpenChange={handleOpenChange}>
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2.5 px-1 py-0.5 text-[13px] font-[550] text-muted-foreground select-none">
          <span className={cn("inline-block", active && "animate-thinking-shine")}>
            Thinking
          </span>
          <ChevronRight
            className={cn(
              "mr-1 size-3 shrink-0 transition-transform",
              open && "rotate-90",
            )}
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div
            ref={bodyRef}
            onScroll={onBodyScroll}
            className="reasoning-body mt-1.5 mr-0 ml-0.5 max-h-[480px] overflow-y-auto border-l-2 border-border py-0.5 pl-3.5 text-sm leading-[1.6] text-muted-foreground"
          >
            <Markdown text={text} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
