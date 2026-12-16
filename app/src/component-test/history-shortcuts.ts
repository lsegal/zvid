import { useEffect } from "react";
import { redoShortcut, undoShortcut } from "../shortcuts/history.ts";
import { matchesShortcutKey } from "../shortcuts/keys.ts";
import type { Shortcut, ShortcutContext } from "../shortcuts/types.ts";

const HISTORY_SHORTCUTS: Shortcut[] = [undoShortcut, redoShortcut];

type HistoryDispatch = (action: { type: "undo" } | { type: "redo" }) => void;

// Binds the app's Undo and Redo shortcuts to a harness's project history, so
// a component test can press them without mounting the whole App.
export function useHistoryShortcuts(dispatchProject: HistoryDispatch) {
  useEffect(() => {
    const context = {
      handleUndo: () => dispatchProject({ type: "undo" }),
      handleRedo: () => dispatchProject({ type: "redo" }),
    } as unknown as ShortcutContext;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = HISTORY_SHORTCUTS.find(
        (candidate) =>
          candidate.keys.some((key) => matchesShortcutKey(key, event)) &&
          (candidate.when?.(context, event) ?? true),
      );
      shortcut?.run(context, event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatchProject]);
}
