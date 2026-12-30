import { Folder, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type { useFolderPicker } from "@/hooks/useFolderPicker";
import { displayPath } from "@/lib/format";

interface FolderPickerProps {
  landing: boolean;
  folder: ReturnType<typeof useFolderPicker>;
}

export function FolderPicker({ landing, folder }: FolderPickerProps) {
  const {
    homeDir,
    picker,
    pickerLoading,
    pickerOpen,
    folderLabel,
    openPicker,
    closePicker,
    browse,
    chooseFolder,
  } = folder;

  return (
    <>
      {landing ? (
        <button
          type="button"
          className="inline-flex h-auto max-w-[300px] items-center gap-1.5 rounded-[7px] bg-transparent px-[9px] py-1 text-[12.5px] leading-[1.4] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          onClick={openPicker}
          title={folder.draftCwd ?? undefined}
        >
          <Folder className="size-3.5 flex-none" aria-hidden="true" />
          <span className="truncate">{folderLabel}</span>
        </button>
      ) : (
        <span
          className="inline-flex max-w-[300px] items-center gap-1.5 rounded-[7px] bg-transparent px-[9px] py-1 text-[12.5px] leading-[1.4] font-medium text-muted-foreground select-none"
          title={folder.sessionCwd ?? undefined}
        >
          <Folder className="size-3.5 flex-none" aria-hidden="true" />
          <span className="truncate">{folderLabel}</span>
        </span>
      )}

      <Dialog
        open={pickerOpen}
        onOpenChange={(open) => {
          if (!open) closePicker();
        }}
      >
        <DialogContent className="flex h-[min(70vh,560px)] w-[min(520px,calc(100%-48px))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border-border bg-background p-0 shadow-[0_16px_48px_rgba(0,0,0,0.18)] sm:max-w-none">
          <div className="flex items-center justify-between pt-3.5 pr-4 pb-2.5 pl-[18px]">
            <DialogTitle className="text-[15px] leading-none font-[650]">
              Working folder
            </DialogTitle>
            <DialogDescription className="sr-only">
              Choose the working folder for this chat.
            </DialogDescription>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 rounded-[7px] text-muted-foreground hover:bg-hover hover:text-foreground"
              aria-label="Close"
              onClick={closePicker}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex items-center gap-2 px-4 pb-2.5">
            <Button
              type="button"
              variant="outline"
              className="h-auto flex-none rounded-[7px] border-border bg-background px-2.5 py-1 text-xs font-[550]"
              onClick={() => picker?.parent && void browse(picker.parent)}
              disabled={!picker?.parent || pickerLoading}
            >
              Up
            </Button>
            <code
              className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              title={picker?.path}
            >
              {picker ? displayPath(picker.path, homeDir) : "…"}
            </code>
          </div>

          <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto border-y border-border px-2 py-1.5">
            {pickerLoading && !picker ? (
              <li className="px-2.5 py-4 text-center text-[13px] text-muted-foreground">
                Loading…
              </li>
            ) : picker && picker.dirs.length > 0 ? (
              picker.dirs.map((d) => (
                <li key={d.path}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-[9px] rounded-lg bg-transparent px-2.5 py-[7px] text-left text-[13.5px] hover:bg-hover"
                    onClick={() => void browse(d.path)}
                    title={d.path}
                  >
                    <Folder className="size-3.5 flex-none text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{d.name}</span>
                  </button>
                </li>
              ))
            ) : (
              <li className="px-2.5 py-4 text-center text-[13px] text-muted-foreground">
                {pickerLoading ? "Loading…" : "No subfolders"}
              </li>
            )}
          </ul>

          <div className="flex justify-end gap-2 px-4 py-3">
            <Button
              type="button"
              variant="outline"
              className="h-auto rounded-lg border-border bg-transparent px-3 py-[7px] text-[13px] font-[550]"
              onClick={closePicker}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="h-auto rounded-lg px-3.5 py-[7px] text-[13px] font-semibold"
              onClick={chooseFolder}
              disabled={!picker || pickerLoading}
            >
              Select this folder
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
