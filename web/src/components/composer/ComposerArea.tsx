import type { useChatStream } from "@/hooks/useChatStream";
import type { useFolderPicker } from "@/hooks/useFolderPicker";
import type { useModels } from "@/hooks/useModels";
import type { TokenUsage } from "@/types/session";
import { ApprovalBar } from "./ApprovalBar";
import { Composer } from "./Composer";
import { ErrorBanner } from "./ErrorBanner";

interface ComposerAreaProps {
  landing: boolean;
  error: string | null;
  onDismissError: () => void;
  onSend: () => void;
  chat: ReturnType<typeof useChatStream>;
  models: ReturnType<typeof useModels>;
  folder: ReturnType<typeof useFolderPicker>;
  sessionUsage: TokenUsage | null;
  sessionKey: string;
}

export function ComposerArea({
  landing,
  error,
  onDismissError,
  onSend,
  chat,
  models,
  folder,
  sessionUsage,
  sessionKey,
}: ComposerAreaProps) {
  return (
    <div className="flex-none px-6 pt-3 pb-5 max-md:px-3.5">
      {error && <ErrorBanner message={error} onDismiss={onDismissError} />}

      {chat.pendingTool ? (
        <ApprovalBar
          tool={chat.pendingTool}
          homeDir={folder.homeDir}
          deciding={chat.deciding}
          onDecide={(callId, decision) => void chat.decideTool(callId, decision)}
        />
      ) : (
        <Composer
          landing={landing}
          input={chat.input}
          onInputChange={chat.setInput}
          onSend={onSend}
          onStop={() => void chat.stopTurn()}
          activeTurn={chat.activeTurn}
          busy={chat.busy}
          creating={chat.creating}
          models={models}
          folder={folder}
          sessionUsage={sessionUsage}
          sessionKey={sessionKey}
        />
      )}
    </div>
  );
}
