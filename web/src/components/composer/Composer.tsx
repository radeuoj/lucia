import type { KeyboardEvent } from "react";
import { ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { useFolderPicker } from "@/hooks/useFolderPicker";
import type { useModels } from "@/hooks/useModels";
import type { LiveTurn } from "@/types/chat";
import type { TokenUsage } from "@/types/session";
import { ComposerFooter } from "./ComposerFooter";
import { TypingDots } from "@/components/chat/TypingDots";

interface ComposerProps {
  landing: boolean;
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  activeTurn: LiveTurn | undefined;
  busy: boolean;
  creating: boolean;
  models: ReturnType<typeof useModels>;
  folder: ReturnType<typeof useFolderPicker>;
  sessionUsage: TokenUsage | null;
  sessionKey: string;
}

export function Composer({
  landing,
  input,
  onInputChange,
  onSend,
  onStop,
  activeTurn,
  busy,
  creating,
  models,
  folder,
  sessionUsage,
  sessionKey,
}: ComposerProps) {
  const sendDisabled =
    busy ||
    input.trim() === "" ||
    (landing && (models.draftModel === null || folder.draftCwd === null));

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  }

  return (
    <form
      className="mx-auto max-w-[740px]"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <div className="relative">
        {landing && (
          <div className="pointer-events-none absolute right-0 bottom-[calc(100%+57px)] left-0 text-center font-serif text-[104px] leading-none font-semibold tracking-[-0.03em] text-foreground [@media(max-height:420px)]:bottom-[calc(100%+26px)] [@media(max-height:420px)]:text-[64px]">
            lucia
          </div>
        )}
        <div className="flex min-h-[54px] items-center gap-2 rounded-[27px] border border-border bg-background py-2 pr-[9px] pl-5 shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-[border-color,box-shadow] focus-within:border-ring focus-within:shadow-[0_3px_16px_rgba(0,0,0,0.07)]">
          <Textarea
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write a message…"
            rows={1}
            aria-label="Message"
            className="max-h-[180px] min-h-6 flex-1 resize-none [field-sizing:content] border-0 bg-transparent px-0 py-[5px] text-[15.5px] leading-[1.5] shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
          />
          {activeTurn !== undefined ? (
            <Button
              type="button"
              size="icon"
              className="size-9 flex-none rounded-full p-0"
              aria-label="Stop"
              title="Stop"
              onClick={onStop}
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              className="size-9 flex-none rounded-full p-0 disabled:bg-hover disabled:text-muted-foreground disabled:opacity-100"
              aria-label="Send"
              disabled={sendDisabled}
            >
              {creating ? (
                <TypingDots />
              ) : (
                <ArrowUp className="size-4" strokeWidth={2.2} aria-hidden="true" />
              )}
            </Button>
          )}
        </div>
      </div>
      <ComposerFooter
        landing={landing}
        models={models}
        folder={folder}
        sessionUsage={sessionUsage}
        sessionKey={sessionKey}
      />
    </form>
  );
}
