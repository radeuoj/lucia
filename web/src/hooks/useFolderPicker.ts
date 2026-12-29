import { useEffect, useState } from "react";
import * as api from "@/lib/api";
import { displayPath, messageOf } from "@/lib/format";
import type { FsListing } from "@/types/session";

interface UseFolderPickerOptions {
  landing: boolean;
  onError: (message: string | null) => void;
}

export function useFolderPicker({ landing, onError }: UseFolderPickerOptions) {
  // Working folder: choosable on the landing page, locked once a session exists.
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [draftCwd, setDraftCwd] = useState<string | null>(null);
  const [sessionCwd, setSessionCwd] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picker, setPicker] = useState<FsListing | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Default working folder: the server's home directory.
    api
      .listDirs()
      .then((fs) => {
        if (cancelled) return;
        setHomeDir(fs.path);
        setDraftCwd((cur) => cur ?? fs.path);
        setPicker((cur) => cur ?? fs);
      })
      .catch((e) => {
        if (!cancelled) onError(messageOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  async function browse(path?: string) {
    setPickerLoading(true);
    try {
      setPicker(await api.listDirs(path));
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setPickerLoading(false);
    }
  }

  function openPicker() {
    if (!landing) return;
    setPickerOpen(true);
    void browse(draftCwd ?? homeDir ?? undefined);
  }

  function chooseFolder() {
    if (!picker) return;
    setDraftCwd(picker.path);
    setPickerOpen(false);
  }

  function closePicker() {
    setPickerOpen(false);
  }

  function resetForNewChat() {
    setSessionCwd(null);
    setDraftCwd(homeDir);
    setPickerOpen(false);
  }

  const activeCwd = landing ? draftCwd : sessionCwd;
  const folderLabel = activeCwd ? displayPath(activeCwd, homeDir) : landing ? "~" : "…";

  return {
    homeDir,
    draftCwd,
    sessionCwd,
    activeCwd,
    folderLabel,
    pickerOpen,
    picker,
    pickerLoading,
    browse,
    openPicker,
    chooseFolder,
    closePicker,
    setSessionCwd,
    resetForNewChat,
  };
}
