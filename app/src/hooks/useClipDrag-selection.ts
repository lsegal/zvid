import {
  findClosestTimelineLaneId,
  getTimelinePointerX,
  pointerToTimelineQ,
  snapQuarterValue,
} from "../app/timeline-math.ts";
import type { DragState } from "../app/types.ts";
import { clamp } from "../app/util.ts";
import {
  editTimelineSelection,
  LANE_SELECTION_DRAG_THRESHOLD_PX,
  moveLaneSelectionGesture,
} from "../lane-selection-gesture.ts";
import type { ClipDragContext } from "./useClipDrag-context.ts";

type LaneSelectionDrag = Extract<DragState, { kind: "selection" }>;
type SelectionEditDrag = Extract<DragState, { kind: "selection-edit" }>;

// Off its layer, the drag drops the range and draws a marquee from the
// press instead. Returns whether it did.
function drawLaneMarquee(
  ctx: ClipDragContext,
  drag: LaneSelectionDrag,
  timelineScroll: HTMLDivElement,
  event: PointerEvent,
) {
  if (drag.pointerStartY === undefined) {
    return false;
  }
  const laneBounds = timelineScroll
    .querySelector(`[data-timeline-lane-id="${CSS.escape(drag.laneId)}"]`)
    ?.getBoundingClientRect();
  if (
    laneBounds === undefined ||
    (event.clientY >= laneBounds.top && event.clientY <= laneBounds.bottom)
  ) {
    return false;
  }
  ctx.laneMarqueeRef.current = true;
  ctx.setPendingSelection(null);
  ctx.showMarquee(
    { x: drag.gesture.pointerStartX, y: drag.pointerStartY },
    { x: event.clientX, y: event.clientY },
  );
  return true;
}

// Back on its layer, the range returns.
function leaveLaneMarquee(ctx: ClipDragContext, drag: LaneSelectionDrag) {
  if (!ctx.laneMarqueeRef.current) {
    return;
  }
  ctx.laneMarqueeRef.current = false;
  ctx.hideMarquee();
  ctx.applySelection([]);
  ctx.setSelectedLaneId(drag.laneId);
}

export function moveLaneSelection(
  ctx: ClipDragContext,
  drag: LaneSelectionDrag,
  event: PointerEvent,
  shouldSnap: boolean,
) {
  const timelineScroll = ctx.timelineScrollRef.current;
  if (!timelineScroll || drawLaneMarquee(ctx, drag, timelineScroll, event)) {
    return;
  }
  leaveLaneMarquee(ctx, drag);

  const pointerX = getTimelinePointerX(timelineScroll, event.clientX);
  const nextQ = snapQuarterValue(
    clamp(
      pointerToTimelineQ(
        pointerX,
        timelineScroll.scrollLeft,
        ctx.labelWidth,
        ctx.quarterPx,
      ),
      0,
      ctx.totalQuarters,
    ),
    ctx.snapUnit,
    shouldSnap,
  );
  const latestGesture = ctx.latestGestureRef.current?.gesture ?? drag.gesture;
  const { gesture, selection } = moveLaneSelectionGesture(
    latestGesture,
    event.clientX,
    nextQ,
    ctx.minimumWindowQ,
  );
  if (!selection) {
    return;
  }
  if (gesture !== latestGesture) {
    ctx.latestGestureRef.current = { drag, gesture };
    ctx.setDragState({ ...drag, gesture });
  }
  ctx.setPendingSelection({
    id: `selection-${drag.laneId}`,
    laneId: drag.laneId,
    ...selection,
  });
}

// A drawn selection follows the pointer once it passes the click
// threshold, across or, to change layers, down; until then the press is a
// click that keeps it.
export function moveSelectionEdit(
  ctx: ClipDragContext,
  drag: SelectionEditDrag,
  event: PointerEvent,
  shouldSnap: boolean,
) {
  const dragging =
    drag.dragging ||
    Math.max(
      Math.abs(event.clientX - drag.pointerStartX),
      Math.abs(event.clientY - drag.pointerStartY),
    ) > LANE_SELECTION_DRAG_THRESHOLD_PX;
  if (!dragging) {
    return;
  }
  if (!drag.dragging) {
    ctx.setDragState({ ...drag, dragging });
  }
  const timelineScroll = ctx.timelineScrollRef.current;
  const laneId = timelineScroll
    ? findClosestTimelineLaneId(
        timelineScroll,
        event.clientY,
        drag.origin.laneId,
      )
    : drag.origin.laneId;
  ctx.setPendingSelection(
    editTimelineSelection(
      drag.origin,
      drag.edit,
      (event.clientX - drag.pointerStartX) / ctx.quarterPx,
      laneId,
      (valueQ) => snapQuarterValue(valueQ, ctx.snapUnit, shouldSnap),
      ctx.minimumWindowQ,
      ctx.totalQuarters,
    ),
  );
}
