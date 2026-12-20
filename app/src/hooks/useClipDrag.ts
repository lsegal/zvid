import { useEffect, useRef } from "react";
import type { ArrangementClip, SourceSpan } from "../app/types.ts";
import { createSnapFeedback } from "../mobile/snap-feedback.ts";
import type {
  ClipDragContext,
  ClipDragInputs,
  LatestClipDragPreview,
  LatestLaneSelectionGesture,
} from "./useClipDrag-context.ts";
import { handleClipDragMove } from "./useClipDrag-move.ts";
import {
  handleClipDragCancel,
  handleClipDragUp,
} from "./useClipDrag-release.ts";

export type { ClipDragInputs } from "./useClipDrag-context.ts";

// Follows the pointer through a lane selection, a move or resize of a drawn
// selection, or a clip move, duplicate or trim started in the timeline,
// previewing it until the release commits it.
export function useClipDrag({
  dragState,
  setDragState,
  setDragPreviewClips,
  setDragPreviewSourceSpans,
  setPendingSelection,
  setSelectedClipId,
  toggleSelection,
  applySelection,
  setSelectedLaneId,
  marquee,
  clips,
  sourceSpans,
  bpm,
  beatUnit,
  snapUnit,
  snapEnabled,
  sourceTracksLocked,
  quarterPx,
  totalQuarters,
  labelWidth,
  timelineScrollRef,
  playbackOriginRef,
  isWorkspaceReadOnlyRef,
  refuseReadOnlyEdit,
  setIsPlaying,
  setPlayheadQ,
  jumpToClipStart,
  commitProjectChange,
}: ClipDragInputs) {
  const minimumWindowQ = Math.max(snapUnit, beatUnit / 4);
  const snapFeedbackRef = useRef(createSnapFeedback());
  const { show: showMarquee, hide: hideMarquee } = marquee;
  // Whether the lane selection drag left its layer and draws a marquee.
  const laneMarqueeRef = useRef(false);
  // The preview at the pointer's last move, and the drag it belongs to. The
  // release reads this rather than the preview state, which lags until React
  // renders the move: a quick release would otherwise land short of the
  // pointer, or read as a click (#1605).
  const latestPreviewRef = useRef<LatestClipDragPreview | null>(null);
  // The lane selection gesture at the pointer's last move, and the drag it
  // belongs to. The gesture in the drag state lags the same way, so a quick
  // release would read a drag as a click (#1607).
  const latestGestureRef = useRef<LatestLaneSelectionGesture | null>(null);

  useEffect(() => {
    if (latestPreviewRef.current?.drag !== dragState) {
      latestPreviewRef.current = null;
    }
    if (latestGestureRef.current?.drag !== dragState) {
      latestGestureRef.current = null;
    }
    if (!dragState) {
      return;
    }

    const showPreview = (
      nextClips: ArrangementClip[] | null,
      spans: SourceSpan[] | null = null,
    ) => {
      latestPreviewRef.current = nextClips && {
        drag: dragState,
        clips: nextClips,
        spans,
      };
      setDragPreviewClips(nextClips);
    };

    const ctx: ClipDragContext = {
      dragState,
      setDragState,
      setDragPreviewClips,
      setDragPreviewSourceSpans,
      setPendingSelection,
      setSelectedClipId,
      toggleSelection,
      applySelection,
      setSelectedLaneId,
      clips,
      sourceSpans,
      bpm,
      beatUnit,
      snapUnit,
      snapEnabled,
      sourceTracksLocked,
      quarterPx,
      totalQuarters,
      labelWidth,
      timelineScrollRef,
      playbackOriginRef,
      isWorkspaceReadOnlyRef,
      refuseReadOnlyEdit,
      setIsPlaying,
      setPlayheadQ,
      jumpToClipStart,
      commitProjectChange,
      minimumWindowQ,
      snapFeedback: snapFeedbackRef.current,
      laneMarqueeRef,
      latestPreviewRef,
      latestGestureRef,
      showMarquee,
      hideMarquee,
      showPreview,
    };
    const onPointerMove = (event: PointerEvent) =>
      handleClipDragMove(ctx, event);
    const onPointerUp = (event: PointerEvent) => handleClipDragUp(ctx, event);
    const onPointerCancel = (event: PointerEvent) =>
      handleClipDragCancel(ctx, event);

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
    dragState,
    jumpToClipStart,
    minimumWindowQ,
    refuseReadOnlyEdit,
    setIsPlaying,
    setPlayheadQ,
    snapEnabled,
    sourceTracksLocked,
    labelWidth,
    quarterPx,
    snapUnit,
    totalQuarters,
    isWorkspaceReadOnlyRef,
    playbackOriginRef,
    setDragPreviewClips,
    setDragPreviewSourceSpans,
    setDragState,
    setPendingSelection,
    setSelectedClipId,
    timelineScrollRef,
    toggleSelection,
    applySelection,
    setSelectedLaneId,
    showMarquee,
    hideMarquee,
    sourceSpans,
  ]);
}
