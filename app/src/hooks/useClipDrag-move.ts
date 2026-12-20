import { moveClipGroup } from "../app/clip-group-move.ts";
import { cloneClipAtStartQ } from "../app/clip-ops.ts";
import { TIMELINE_DRAG_EPSILON } from "../app/constants.ts";
import {
  findClosestTimelineLaneId,
  resolveClipOverlapPreview,
  snapQuarterValue,
} from "../app/timeline-math.ts";
import { clamp } from "../app/util.ts";
import { moveSourceSpanGroup } from "../source-span-edit.ts";
import {
  type ClipDragContext,
  type ClipEditDrag,
  type ClipMoveDrag,
  groupMembers,
  movedSpanGroup,
  isSingleDuplicate,
  passedClickThreshold,
} from "./useClipDrag-context.ts";
import {
  moveLaneSelection,
  moveSelectionEdit,
} from "./useClipDrag-selection.ts";
import { previewClipTrim } from "./useClipDrag-trim.ts";

// Where a moved clip goes: its snapped start and the layer under the pointer.
type MoveTarget = { startQ: number; laneId: string };

// Follows the pointer through a lane selection, a move or resize of a drawn
// selection, or a clip move, duplicate or trim, previewing it.
export function handleClipDragMove(ctx: ClipDragContext, event: PointerEvent) {
  const drag = ctx.dragState;
  if (event.pointerId !== drag.pointerId) {
    return;
  }

  const shouldSnap = ctx.snapEnabled && !event.shiftKey;
  if (drag.kind === "selection") {
    moveLaneSelection(ctx, drag, event, shouldSnap);
  } else if (drag.kind === "selection-edit") {
    moveSelectionEdit(ctx, drag, event, shouldSnap);
  } else if (ctx.isWorkspaceReadOnlyRef.current) {
    refuseReadOnlyDrag(ctx, drag, event);
  } else if (drag.kind === "move") {
    previewClipMove(ctx, drag, event, shouldSnap);
  } else {
    previewClipTrim(ctx, drag, event, shouldSnap);
  }
}

// A read-only tab never previews a move or trim. Once the pointer passes
// the click threshold, the drag ends and asks to take over.
function refuseReadOnlyDrag(
  ctx: ClipDragContext,
  drag: ClipEditDrag,
  event: PointerEvent,
) {
  if (!passedClickThreshold(event, drag.pointerStartX)) {
    return;
  }
  if (isSingleDuplicate(drag)) {
    ctx.setSelectedClipId(drag.sourceClipId);
  }
  ctx.setDragState(null);
  ctx.refuseReadOnlyEdit();
}

function previewClipMove(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  event: PointerEvent,
  shouldSnap: boolean,
) {
  const deltaQuarters = (event.clientX - drag.pointerStartX) / ctx.quarterPx;
  const startQ = clamp(
    snapQuarterValue(
      drag.originStartQ + deltaQuarters,
      ctx.snapUnit,
      shouldSnap,
    ),
    0,
    Math.max(0, ctx.totalQuarters - drag.originDurationQ - ctx.beatUnit),
  );
  ctx.snapFeedback.update(event.pointerType, shouldSnap, startQ);
  const timelineScroll = ctx.timelineScrollRef.current;
  const laneId = timelineScroll
    ? findClosestTimelineLaneId(
        timelineScroll,
        event.clientY,
        drag.originLaneId,
      )
    : drag.originLaneId;

  if (drag.group) {
    previewGroupMove(ctx, drag, { startQ, laneId });
  } else if (drag.duplicateOnDrag) {
    previewDuplicateMove(ctx, drag, { startQ, laneId });
  } else {
    ctx.showPreview(
      resolveClipOverlapPreview(
        ctx.clips,
        drag.clipId,
        startQ,
        drag.originDurationQ,
        ctx.bpm,
        laneId,
      ),
    );
  }
}

// Several selected clips follow the grabbed one by its offset, in time and
// in layers (#1470).
function previewGroupMove(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  target: MoveTarget,
) {
  const timelineScroll = ctx.timelineScrollRef.current;
  const laneIds = timelineScroll
    ? Array.from(
        timelineScroll.querySelectorAll<HTMLElement>("[data-timeline-lane-id]"),
        (lane) => lane.dataset.timelineLaneId ?? "",
      )
    : [];
  const deltaQ = target.startQ - drag.originStartQ;
  const laneShift =
    laneIds.indexOf(target.laneId) - laneIds.indexOf(drag.originLaneId);
  const moved = laneShift !== 0 || Math.abs(deltaQ) > TIMELINE_DRAG_EPSILON;
  // Selected source clips take the same time offset, clamped on their own,
  // and stay on their source tracks (#1483).
  const spanGroup = movedSpanGroup(ctx, drag);
  const movedSpans =
    moved && spanGroup
      ? moveSourceSpanGroup(ctx.sourceSpans, new Set(spanGroup), {
          deltaQ,
          trackShift: 0,
          trackIds: [],
          bpm: ctx.bpm,
        })
      : null;
  ctx.showPreview(
    moved
      ? moveClipGroup(ctx.clips, groupMembers(drag), {
          deltaQ,
          laneShift,
          laneIds,
          totalQuarters: ctx.totalQuarters,
          beatUnit: ctx.beatUnit,
          bpm: ctx.bpm,
          duplicate: drag.duplicateOnDrag,
        })
      : null,
    movedSpans,
  );
  if (drag.spanGroup) {
    ctx.setDragPreviewSourceSpans(movedSpans);
  }
}

function previewDuplicateMove(
  ctx: ClipDragContext,
  drag: ClipMoveDrag,
  target: MoveTarget,
) {
  if (
    target.laneId === drag.originLaneId &&
    Math.abs(target.startQ - drag.originStartQ) <= TIMELINE_DRAG_EPSILON
  ) {
    ctx.showPreview(null);
    return;
  }

  const sourceClip = ctx.clips.find((clip) => clip.id === drag.sourceClipId);
  if (!sourceClip) {
    return;
  }

  ctx.showPreview(
    resolveClipOverlapPreview(
      [
        ...ctx.clips,
        cloneClipAtStartQ(sourceClip, ctx.bpm, drag.originStartQ, drag.clipId),
      ],
      drag.clipId,
      target.startQ,
      drag.originDurationQ,
      ctx.bpm,
      target.laneId,
    ),
  );
}
