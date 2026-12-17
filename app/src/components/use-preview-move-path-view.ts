// What the Move path over the preview (PreviewMovePath.tsx) shows: the
// preview's size, the hint at the waypoint limit, and the selected clip's
// Move and its path.

import { type RefObject, useEffect, useState } from "react";
import type { Point } from "../composition-transform.ts";
import { findPathMove, resolveMovePath } from "../move-path.ts";
import type { PreviewLayer, Size } from "../preview-edit.ts";
import type { PreviewMovePathEditing } from "./PreviewMovePath";

// How long the hint at the waypoint limit shows.
const HINT_MS = 1600;

/** The element's size, kept up to date as it resizes. */
export function useElementSize(rootRef: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }

    const measure = () =>
      setSize({ width: root.clientWidth, height: root.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [rootRef]);
  return size;
}

/** A hint at a point, which hides itself after a moment. */
export function useTimedHint() {
  const [hint, setHint] = useState<Point>();
  useEffect(() => {
    if (!hint) {
      return;
    }
    const timer = window.setTimeout(() => setHint(undefined), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [hint]);
  return [hint, setHint] as const;
}

type ShownMoveOptions = {
  canvas: Size;
  layers: readonly PreviewLayer[];
  selectedLaneId: string | undefined;
  selectedClipId: string | undefined;
  editing: PreviewMovePathEditing;
  activeEffectId: string | undefined;
};

/** The selected clip's Move whose path shows, and that path. */
export function resolveShownMove({
  canvas,
  layers,
  selectedLaneId,
  selectedClipId,
  editing,
  activeEffectId,
}: ShownMoveOptions) {
  const layer = layers.find((candidate) => candidate.laneId === selectedLaneId);
  const shown =
    layer && (selectedClipId === undefined || layer.clipId === selectedClipId)
      ? layer
      : undefined;
  const found = shown
    ? findPathMove(
        shown,
        { laneId: shown.laneId, clipId: selectedClipId },
        activeEffectId,
      )
    : undefined;
  // The path is drawn from the Move as stored, which its dots edit, rather
  // than as its Animation has it at the playhead, so a dragged dot stays
  // under the pointer even where the Animation eases the Move in or out.
  const stored = found && editing.getMove(found.effectId);
  const source = found && stored ? { ...found, move: stored } : found;
  const path = shown && source ? resolveMovePath(shown, source, canvas) : null;
  return { source, path };
}
