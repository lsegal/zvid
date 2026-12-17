import { useEffect } from "react";
import type { CollaborationStateResult } from "./useCollaboration.ts";

export type CollaborationCursorInputs = Pick<
  CollaborationStateResult,
  | "collaborationControllerRef"
  | "collaborationMode"
  | "lastCollaborationCursorRef"
> & {
  appShellRef: { current: HTMLDivElement | null };
};

// Sends where this tab's pointer is over the app, as a fraction of its size,
// while collaborating, and clears it when the pointer leaves.
export function useCollaborationCursor({
  appShellRef,
  collaborationControllerRef,
  collaborationMode,
  lastCollaborationCursorRef,
}: CollaborationCursorInputs) {
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const pushCursor = (cursor: { x: number; y: number } | null) => {
      const nextKey = cursor
        ? `${cursor.x.toFixed(3)}:${cursor.y.toFixed(3)}`
        : "";
      if (lastCollaborationCursorRef.current === nextKey) {
        return;
      }

      lastCollaborationCursorRef.current = nextKey;
      collaborationControllerRef.current?.updateCursor(cursor);
    };

    if (collaborationMode === "idle") {
      pushCursor(null);
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const appShell = appShellRef.current;
      if (!appShell) {
        return;
      }

      const bounds = appShell.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) {
        pushCursor(null);
        return;
      }

      const insideBounds =
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom;

      if (!insideBounds) {
        pushCursor(null);
        return;
      }

      pushCursor({
        x: (event.clientX - bounds.left) / bounds.width,
        y: (event.clientY - bounds.top) / bounds.height,
      });
    };

    const clearCursor = () => {
      pushCursor(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("blur", clearCursor);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("blur", clearCursor);
      clearCursor();
    };
  }, [
    appShellRef,
    collaborationControllerRef,
    collaborationMode,
    lastCollaborationCursorRef,
  ]);
}
