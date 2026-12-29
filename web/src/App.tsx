import { useCallback, useRef, useState } from "react";
import { ChatPane } from "@/components/chat/ChatPane";
import { ComposerArea } from "@/components/composer/ComposerArea";
import { AppShell } from "@/components/layout/AppShell";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { useChatStream } from "@/hooks/useChatStream";
import { useFolderPicker } from "@/hooks/useFolderPicker";
import { useModels } from "@/hooks/useModels";
import { useSessions } from "@/hooks/useSessions";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import * as api from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { TokenUsage } from "@/types/session";

export default function App() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Token counts reported by the provider for the latest completed request.
  const [sessionUsage, setSessionUsage] = useState<TokenUsage | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Bumped by newChat so the context popover closes even while already landing.
  const [viewEpoch, setViewEpoch] = useState(0);
  const activeIdRef = useRef<string | null>(null);
  // Sequence number so a slow getSession response can't override a newer click.
  const selectSeqRef = useRef(0);
  const pinScrollRef = useRef<() => void>(() => {});
  activeIdRef.current = activeId;

  const landing = activeId === null;
  const handleError = useCallback((message: string | null) => setError(message), []);

  const models = useModels({
    landing,
    activeId,
    activeIdRef,
    onError: handleError,
    onSessionUsage: setSessionUsage,
  });

  const folder = useFolderPicker({ landing, onError: handleError });
  const sessions = useSessions(handleError);

  function showSession(id: string | null) {
    activeIdRef.current = id;
    pinScrollRef.current();
    setActiveId(id);
  }

  const chat = useChatStream({
    activeId,
    activeIdRef,
    draftModel: models.draftModel,
    draftCwd: folder.draftCwd,
    onError: handleError,
    onSessionCreated: (session) => {
      showSession(session.id);
      models.setSessionModel(session.model);
      folder.setSessionCwd(session.cwd);
    },
    onSessionSynced: (session) => folder.setSessionCwd(session.cwd),
    setSessionUsage,
    refreshSessions: sessions.refreshSessions,
    pinToBottom: () => pinScrollRef.current(),
  });

  const scroll = useStickToBottom([chat.messages, chat.activeTurn]);
  pinScrollRef.current = scroll.pinToBottom;

  /** Go to the front page. No session is created until the first message is sent. */
  function newChat() {
    selectSeqRef.current++;
    setError(null);
    setConfirmingId(null);
    setViewEpoch((n) => n + 1);
    folder.closePicker();
    showSession(null);
    models.resetForNewChat();
    folder.resetForNewChat();
    setSessionUsage(null);
    chat.resetConversation();
  }

  async function selectSession(id: string) {
    if (id === activeId) {
      setConfirmingId(null);
      return;
    }
    const seq = ++selectSeqRef.current;
    setError(null);
    setConfirmingId(null);
    folder.closePicker();
    chat.setDeciding(false);
    try {
      const session = await api.getSession(id);
      if (selectSeqRef.current !== seq) return;
      showSession(session.id);
      models.setSessionModel(session.model);
      folder.setSessionCwd(session.cwd);
      chat.loadSession(session);
    } catch (e) {
      if (selectSeqRef.current !== seq) return;
      setError(messageOf(e));
      // It may have been deleted elsewhere; refresh so the sidebar catches up.
      void sessions.refreshSessions();
    }
  }

  async function confirmDelete(id: string) {
    setError(null);
    setConfirmingId(null);
    try {
      await sessions.deleteSession(id);
      // Drop any live turn for it; late events for an unknown id are ignored.
      chat.clearTurn(id);
      if (activeIdRef.current === id) newChat();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  function handleSend() {
    setConfirmingId(null);
    void chat.send();
  }

  const sessionKey = `${activeId ?? "landing"}:${viewEpoch}`;

  return (
    <AppShell>
      <Sidebar
        sessions={sessions.sessions}
        activeId={activeId}
        landing={landing}
        confirmingId={confirmingId}
        onNewChat={newChat}
        onSelect={(id) => void selectSession(id)}
        onAskDelete={setConfirmingId}
        onCancelDelete={() => setConfirmingId(null)}
        onConfirmDelete={(id) => void confirmDelete(id)}
      />
      <ChatPane
        landing={landing}
        scrollerRef={scroll.scrollerRef}
        innerRef={scroll.innerRef}
        onScroll={scroll.onScroll}
        rows={chat.rows}
        activeTurn={chat.activeTurn}
        activeId={activeId}
      >
        <ComposerArea
          landing={landing}
          error={error}
          onDismissError={() => setError(null)}
          onSend={handleSend}
          chat={chat}
          models={models}
          folder={folder}
          sessionUsage={sessionUsage}
          sessionKey={sessionKey}
        />
      </ChatPane>
    </AppShell>
  );
}
