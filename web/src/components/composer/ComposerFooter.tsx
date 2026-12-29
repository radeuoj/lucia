import type { useFolderPicker } from "@/hooks/useFolderPicker";
import type { useModels } from "@/hooks/useModels";
import type { TokenUsage } from "@/types/session";
import { ContextUsage } from "./ContextUsage";
import { FolderPicker } from "./FolderPicker";
import { ModelSelector } from "./ModelSelector";

interface ComposerFooterProps {
  landing: boolean;
  models: ReturnType<typeof useModels>;
  folder: ReturnType<typeof useFolderPicker>;
  sessionUsage: TokenUsage | null;
  sessionKey: string;
}

export function ComposerFooter({
  landing,
  models,
  folder,
  sessionUsage,
  sessionKey,
}: ComposerFooterProps) {
  return (
    <div className="mt-2 flex h-6 items-center justify-between gap-2 px-1">
      <div className="inline-flex min-w-0 items-center">
        <FolderPicker landing={landing} folder={folder} />
      </div>
      <div className="ml-auto inline-flex min-w-0 items-center gap-0.5">
        <ContextUsage
          usage={sessionUsage}
          contextWindow={models.contextWindow}
          sessionKey={sessionKey}
        />
        <ModelSelector
          selectedModel={models.selectedModel}
          modelOptions={models.modelOptions}
          modelsLoaded={models.modelsLoaded}
          switchingModel={models.switchingModel}
          onChange={(model) => void models.changeModel(model)}
        />
      </div>
    </div>
  );
}
