import { patchProjectState } from "../app/session-project.ts";
import type {
  ArrangementClip,
  DragState,
  ProjectState,
  SourceSpan,
} from "../app/types.ts";
import { copyClipEffects } from "../fx-stack";
import { releaseLaneSelectionGesture } from "../lane-selection-gesture.ts";
import { syncClipsToSourceSpans } from "../source-track-content.ts";
import {
  type ClipDragContext,
  type ClipEditDrag,
  type ClipMoveDrag,
  groupMembers,
  isSingleDuplicate,
  movedSpanGroup,
  passedClickThreshold,
} from "./useClipDrag-context.ts";

// Commits the drag's preview, or takes a press that never became a drag as
// a click.
export function handleClipDragUp(ctx: ClipDragContext, event: PointerEvent) {
  const drag = ctx.dragState;
  if (event.pointerId !== drag.pointerId) {
    return;
  }

  // The release reads the latest preview rather than the preview state,
  // which lags until React renders the move: a quick release would
  // otherwise land short of the pointer, or read as a click (#1605).
  const preview = ctx.latestPreviewRef.current;
  const previewClips = preview?.clips ?? null;

  if (drag.kind === "selection") {
    releaseLaneSelection(ctx, drag);
  } else if (drag.kind !== "selection-edit" && previewClips) {
    commitClipDrag(ctx, drag, previewClips, preview?.spans);
  }

  if (drag.kind === "move" && drag.group) {
    releaseGroupMove(ctx, drag, previewClips, event);
    return;
  }
  if (drag.kind === "move") {
    releaseClipMove(ctx, drag, previewClips, event);
  }

  ctx.snapFeedback.reset();
  ctx.setDragPreviewClips(null);
  ctx.setDragState(null);
}

// Drops the drag without committing it.
export function handleClipDragCancel(
  ctx: ClipDragContext,
  event: PointerEvent,
) {
  const drag = ctx.dragState;
  if (event.pointerId !== drag.pointerId) {
    return;
  }

  if (ctx.laneMarqueeRef.current) {
    ctx.laneMarqueeRef.current = false;
    ctx.hideMarquee();
  }

  if (isSingleDuplicate(drag) && !ctx.latestPreviewRef.current) {
    ctx.setSelectedClipId(drag.sourceClipId);
  }

  ctx.snapFeedback.reset();
  ctx.setDragPreviewClips(null);
  if (drag.kind === "move" && drag.spanGroup) {
    ctx.setDragPreviewSourceSpans(null);
  }
  ctx.setDragState(null);
}

// A drag released off its layer keeps what its marquee selected. Otherwise
// a press released before it became a drag is a click: it stops playback
// and seeks instead of leaving a selection behind. A drag leaves playback
// running (#1447).
function releaseLaneSelection(
  ctx: ClipDragContext,
  drag: Extract<DragState, { kind: "selection" }>,
) {
  if (ctx.laneMarqueeRef.current) {
    ctx.laneMarqueeRef.current = false;
    ctx.hideMarquee();
    return;
  }
  // The gesture in the drag state lags the pointer, so a quick release
  // would read a drag as a click (#1607).
  const release = releaseLaneSelectionGesture(
    ctx.latestGestureRef.current?.gesture ?? drag.gesture,
  );
  if (release.kind !== "click") {
    return;
  }
  ctx.setPendingSelection(null);
  ctx.setPlayheadQ(release.playheadQ);
  ctx.playbackOriginRef.current = release.playheadQ;
  ctx.setIsPlaying(false);
}

function clipDragHistoryLabel(ctx: ClipDragContext, drag: ClipEditDrag) {
  if (drag.kind === "resize-start") {
    return "Trim clip start";
  }
  if (drag.kind === "resize-end") {
    return "Trim clip end";
  }
  const verb = drag.duplicateOnDrag ? "Duplicate" : "Move";
  const count =
    groupMembers(drag).length + (movedSpanGroup(ctx, drag)?.length ?? 0);
  if (drag.group && count > 1) {
    return `${verb} ${count} clips`;
  }
  return `${verb} clip`;
}

// A clip duplicated by dragging gets a copy of the stack.
function duplicatedEffects(drag: ClipEditDrag, current: ProjectState) {
  if (drag.kind !== "move" || !drag.duplicateOnDrag) {
    return {};
  }
  return {
    effects: copyClipEffects(
      current.effects,
      groupMembers(drag).map(
        ({ sourceClipId, clipId }) => [sourceClipId, clipId] as const,
      ),
    ),
  };
}

function commitClipDrag(
  ctx: ClipDragContext,
  drag: ClipEditDrag,
  previewClips: ArrangementClip[],
  movedSpans: SourceSpan[] | null | undefined,
) {
  ctx.commitProjectChange(clipDragHistoryLabel(ctx, drag), (current) =>
    patchProjectState(current, {
      // Moved source clips change only what the other clips' windows hold,
      // never where those clips are.
      ...(movedSpans
        ? {
            sourceSpans: movedSpans,
            clips: syncClipsToSourceSpans(
              previewClips,
              current.sourceSpans,
              movedSpans,
              ctx.bpm,
            ),
          }
        : { clips: previewClips }),
      ...duplicatedEffects(drag, current),
    }),
  );
}

// Released where it was pressed, a Ctrl/Cmd-press is a click that jumps to
// the clip's start.
function jumpOnClick(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  event: PointerEvent,
) {
  if (
    drag.duplicateOnDrag &&
    drag.jumpOnClick &&
    !passedClickThreshold(event, drag.pointerStartX)
  ) {
    ctx.jumpToClipStart(drag.sourceClipId);
  }
}

// A group drag keeps its clips selected, or selects the duplicates, the
// grabbed one primary. Released without dragging, it is a click that takes
// the grabbed clip out of the selection, or a Ctrl/Cmd-click that selects
// just it.
function releaseGroupMove(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  previewClips: ArrangementClip[] | null,
  event: PointerEvent,
) {
  if (previewClips && drag.duplicateOnDrag) {
    ctx.applySelection(
      groupMembers(drag).map(({ clipId }) => ({
        kind: "clip" as const,
        id: clipId,
      })),
    );
  } else if (!previewClips && !drag.toggleOnClick) {
    ctx.setSelectedClipId(drag.sourceClipId);
    jumpOnClick(ctx, drag, event);
  } else if (!previewClips) {
    ctx.toggleSelection({ kind: "clip", id: drag.clipId });
  }
  ctx.snapFeedback.reset();
  ctx.setDragPreviewClips(null);
  ctx.setDragPreviewSourceSpans(null);
  ctx.setDragState(null);
}

// A Shift-press, or a press on the selected clip, selects the clip it
// moved, or toggles it when it never moved. A duplicate that never moved
// selects its source clip instead.
function releaseClipMove(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  previewClips: ArrangementClip[] | null,
  event: PointerEvent,
) {
  if (drag.toggleOnClick && previewClips) {
    ctx.setSelectedClipId(drag.clipId);
  } else if (drag.toggleOnClick) {
    ctx.toggleSelection({ kind: "clip", id: drag.clipId });
  }

  if (drag.duplicateOnDrag && !previewClips) {
    ctx.setSelectedClipId(drag.sourceClipId);
    jumpOnClick(ctx, drag, event);
  }
}
