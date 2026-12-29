import { useEffect, useState } from "react";
import type { RefObject } from "react";
import * as api from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { TokenUsage } from "@/types/session";

interface UseModelsOptions {
  landing: boolean;
  activeId: string | null;
  activeIdRef: RefObject<string | null>;
  onError: (message: string | null) => void;
  onSessionUsage: (usage: TokenUsage | null) => void;
}

export function useModels({
  landing,
  activeId,
  activeIdRef,
  onError,
  onSessionUsage,
}: UseModelsOptions) {
  // Models available from the provider (loaded once).
  const [models, setModels] = useState<string[]>([]);
  const [contextWindows, setContextWindows] = useState<Record<string, number | null>>({});
  const [modelsLoaded, setModelsLoaded] = useState(false);
  // Landing page: model the next session will be created with (first available by default).
  const [draftModel, setDraftModel] = useState<string | null>(null);
  // Model stored on the currently viewed session.
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .listModels()
      .then((info) => {
        if (cancelled) return;
        setModels(info.models.map((model) => model.id));
        setContextWindows(
          Object.fromEntries(info.models.map((model) => [model.id, model.context_window])),
        );
        // Default for a new chat: the first model the provider lists.
        setDraftModel(info.models[0]?.id ?? null);
      })
      .catch((e) => {
        if (!cancelled) onError(messageOf(e));
      })
      .finally(() => {
        if (!cancelled) setModelsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  // What the selector shows: the draft on the landing page, otherwise the session's model.
  const selectedModel = landing ? draftModel : sessionModel;
  const modelOptions =
    selectedModel !== null && !models.includes(selectedModel)
      ? [...models, selectedModel].sort()
      : models;
  const contextWindow = selectedModel !== null ? (contextWindows[selectedModel] ?? null) : null;

  async function changeModel(next: string) {
    if (next === selectedModel || switchingModel) return;
    if (landing) {
      // No session yet: just remember the choice for the chat about to be created.
      setDraftModel(next);
      return;
    }
    const id = activeId;
    if (id === null) return;
    onError(null);
    setSwitchingModel(true);
    try {
      const session = await api.selectSessionModel(id, next);
      if (activeIdRef.current === id) {
        setSessionModel(session.model);
        onSessionUsage(session.usage);
      }
      setModels((prev) =>
        prev.includes(session.model) ? prev : [...prev, session.model].sort(),
      );
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setSwitchingModel(false);
    }
  }

  function resetForNewChat() {
    setSessionModel(null);
    setDraftModel(models[0] ?? null);
  }

  return {
    models,
    contextWindows,
    modelsLoaded,
    draftModel,
    sessionModel,
    switchingModel,
    selectedModel,
    modelOptions,
    contextWindow,
    setDraftModel,
    setSessionModel,
    changeModel,
    resetForNewChat,
  };
}
