// Cut, copy and paste. Cut and copy act on the uncommitted selection's span
// when there is one, else on the selected clip or source clip. Paste goes
// into the selected source clip's track, or the selected source track, when
// one is selected. Source clips paste only into source tracks and layer clips
// only onto layers; the other kind does nothing but say so in the status bar.
import { canEditTimeline } from "./guards.ts";
import type { Shortcut } from "./types.ts";

const SELECTION_METHODS = {
  copy: "copySelection",
  cut: "cutSelection",
} as const;

// Cut and copy differ only in which clip and source clip action they call.
function clipboardShortcut(
  id: string,
  key: string,
  action: keyof typeof SELECTION_METHODS,
): Shortcut {
  return {
    id,
    keys: [key],
    when: canEditTimeline,
    run: (
      {
        clipActionsRef,
        pendingSelection,
        selectedClip,
        selectedSourceSpan,
        sourceClipActionsRef,
      },
      event,
    ) => {
      const clipActions = clipActionsRef.current;
      if (pendingSelection) {
        event.preventDefault();
        clipActions[SELECTION_METHODS[action]](pendingSelection);
        return;
      }

      if (selectedClip) {
        event.preventDefault();
        clipActions[action](selectedClip);
        return;
      }

      if (!selectedSourceSpan) {
        return;
      }

      event.preventDefault();
      sourceClipActionsRef.current[action](selectedSourceSpan);
    },
  };
}

export const copyShortcut = clipboardShortcut(
  "clipboard.copy",
  "Mod+C",
  "copy",
);

export const cutShortcut = clipboardShortcut("clipboard.cut", "Mod+X", "cut");

export const pasteShortcut: Shortcut = {
  id: "clipboard.paste",
  keys: ["Mod+V"],
  when: canEditTimeline,
  run: (
    {
      clipActionsRef,
      clipClipboardRef,
      selectedClip,
      selectedSourceSpan,
      selectedSourceTrack,
      sourceClipActionsRef,
    },
    event,
  ) => {
    if (!clipClipboardRef.current) {
      return;
    }

    event.preventDefault();
    const sourceTrackId =
      selectedSourceSpan?.sourceTrackId ?? selectedSourceTrack?.id;
    if (sourceTrackId && !selectedClip) {
      sourceClipActionsRef.current.paste({ sourceTrackId });
      return;
    }

    clipActionsRef.current.paste();
  },
};
