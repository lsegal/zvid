import { useEffect, useRef } from "react";
import {
  buildSpanDragContext,
  type SourceSpanDragInputs,
  type SpanDragPreview,
} from "./useSourceSpanDrag-context.ts";
import { handleSpanDragMove } from "./useSourceSpanDrag-move.ts";
import {
  handleSpanDragCancel,
  handleSpanDragUp,
} from "./useSourceSpanDrag-release.ts";

export type { SourceSpanDragInputs } from "./useSourceSpanDrag-context.ts";

// Follows the pointer through a source clip move or edge trim, previewing it
// and the clips it overlaps until the release commits it as one undo step.
// A move follows the pointer onto other source track rows, like a layer clip
// onto other layers. A Ctrl/Cmd-drag moves a copy, with the span's stack,
// instead, and swallows the click that would add the span to the
// arrangement. A press released before the click threshold changes nothing.
// Moving one of several selected items moves them all by its offset
// (#1483): the selected source clips across source tracks, the selected
// layer clips in time only. Clips that aren't selected stay where they are.
export function useSourceSpanDrag({
  sourceSpanDrag,
  setSourceSpanDrag,
  setDragPreviewSourceSpans,
  setDragPreviewClips,
  sourceSpans,
  clips,
  selectionItems,
  bpm,
  beatUnit,
  totalQuarters,
  fps,
  snapUnit,
  snapEnabled,
  sourceTracksLocked,
  quarterPx,
  isWorkspaceReadOnlyRef,
  refuseReadOnlyEdit,
  commitProjectChange,
}: SourceSpanDragInputs) {
  // The preview at the pointer's last move. The release commits this rather
  // than the preview state, which lags until React renders the move: a quick
  // release would otherwise land short of the pointer (#1602).
  const latestPreviewRef = useRef<SpanDragPreview | null>(null);

  useEffect(() => {
    if (!sourceSpanDrag) {
      latestPreviewRef.current = null;
      return;
    }

    // Locking the source tracks, here or by a collaborator, drops a drag in
    // progress without changing anything.
    if (sourceTracksLocked) {
      setDragPreviewSourceSpans(null);
      setDragPreviewClips(null);
      setSourceSpanDrag(null);
      return;
    }

    const ctx = buildSpanDragContext(
      {
        setSourceSpanDrag,
        setDragPreviewSourceSpans,
        setDragPreviewClips,
        sourceSpans,
        clips,
        bpm,
        beatUnit,
        totalQuarters,
        fps,
        snapUnit,
        snapEnabled,
        quarterPx,
        isWorkspaceReadOnlyRef,
        refuseReadOnlyEdit,
        commitProjectChange,
      },
      sourceSpanDrag,
      { selectionItems, latestPreviewRef },
    );
    const onPointerMove = (event: PointerEvent) =>
      handleSpanDragMove(ctx, event);
    const onPointerUp = (event: PointerEvent) => handleSpanDragUp(ctx, event);
    const onPointerCancel = (event: PointerEvent) =>
      handleSpanDragCancel(ctx, event);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [
    beatUnit,
    bpm,
    clips,
    commitProjectChange,
    fps,
    isWorkspaceReadOnlyRef,
    quarterPx,
    refuseReadOnlyEdit,
    setDragPreviewClips,
    setDragPreviewSourceSpans,
    selectionItems,
    setSourceSpanDrag,
    snapEnabled,
    snapUnit,
    sourceSpanDrag,
    sourceSpans,
    sourceTracksLocked,
    totalQuarters,
  ]);
}
