import { getClipDurationQ, snapQuarterValue } from "../app/timeline-math.ts";
import { buildSelection } from "../lane-selection-gesture.ts";
import {
  findSourceSpan,
  type Press,
  pressQ,
  startHold,
  type TouchGestureContext,
} from "./useTouchClipGestures-context.ts";

// The selection starts as the shortest one at the snapped time under
// the finger, so the hold shows at once, and stretches as it drags.
function startSelection(
  ctx: TouchGestureContext,
  current: Press,
  laneId: string,
) {
  const latest = ctx.latestRef.current;
  const anchorQ = snapQuarterValue(
    pressQ(ctx, current),
    latest.snapUnit,
    latest.snapEnabled,
  );
  startHold(ctx, current);
  latest.setSelectedClipId(undefined);
  latest.setSelectedLaneId(laneId);
  latest.setDragPreviewClips(null);
  latest.setPendingSelection({
    id: `selection-${laneId}`,
    laneId,
    ...buildSelection(anchorQ, anchorQ, latest.minimumSelectionQ),
  });
  latest.setDragState({
    kind: "selection",
    pointerId: current.pointerId,
    laneId,
    gesture: { anchorQ, pointerStartX: current.startX, dragging: true },
  });
}

function pickUpSelection(ctx: TouchGestureContext, current: Press) {
  const latest = ctx.latestRef.current;
  if (!latest.pendingSelection) {
    return;
  }
  startHold(ctx, current);
  latest.setDragState({
    kind: "selection-edit",
    pointerId: current.pointerId,
    edit: "move",
    pointerStartX: current.startX,
    pointerStartY: current.startY,
    origin: latest.pendingSelection,
    dragging: false,
  });
}

function pickUp(ctx: TouchGestureContext, current: Press, clipId: string) {
  const latest = ctx.latestRef.current;
  const clip = latest.timelineClips.find((item) => item.id === clipId);
  if (!clip) {
    return;
  }
  startHold(ctx, current);
  latest.setPendingSelection(null);
  latest.setDragPreviewClips(null);
  latest.setSelectedClipId(clip.id);
  latest.setDragState({
    kind: "move",
    pointerId: current.pointerId,
    clipId: clip.id,
    sourceClipId: clip.id,
    pointerStartX: current.startX,
    originStartQ: clip.startQ,
    originDurationQ: getClipDurationQ(clip, latest.bpm),
    originLaneId: clip.laneId,
    duplicateOnDrag: false,
    jumpOnClick: false,
    lifted: true,
  });
}

// useSourceSpanDrag follows the finger from here.
function pickUpSourceSpan(
  ctx: TouchGestureContext,
  current: Press,
  spanId: string,
) {
  const latest = ctx.latestRef.current;
  const span = findSourceSpan(ctx, spanId);
  if (!span) {
    return;
  }
  startHold(ctx, current);
  latest.setPendingSelection(null);
  latest.selectSourceSpan(span, "menu");
  if (latest.sourceTracksLocked) {
    return;
  }
  latest.setSourceSpanDrag({
    kind: "move",
    pointerId: current.pointerId,
    spanId,
    pointerStartX: current.startX,
    pointerStartY: current.startY,
  });
}

// A press held still picks up what it is on, or starts a selection on empty
// lane space.
export function holdPress(ctx: TouchGestureContext) {
  const current = ctx.press;
  if (!current || current.moved) {
    return;
  }
  if (current.clipId) {
    pickUp(ctx, current, current.clipId);
  } else if (current.spanId) {
    pickUpSourceSpan(ctx, current, current.spanId);
  } else if (current.onSelection) {
    pickUpSelection(ctx, current);
  } else if (current.laneId) {
    startSelection(ctx, current, current.laneId);
  }
}
