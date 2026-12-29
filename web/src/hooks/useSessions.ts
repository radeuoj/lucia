import { useCallback, useEffect, useState } from "react";
import * as api from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { SessionSummary } from "@/types/session";

export function useSessions(onError: (message: string | null) => void) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.listSessions());
    } catch (e) {
      onError(messageOf(e));
    }
  }, [onError]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  async function deleteSession(id: string) {
    await api.deleteSession(id);
    await refreshSessions();
  }

  return { sessions, refreshSessions, deleteSession };
}
