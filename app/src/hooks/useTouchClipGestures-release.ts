import { gridCellSelection } from "../lane-selection-gesture.ts";
import { isDoubleTap } from "../mobile/timeline-touch.ts";
import {
  endPress,
  findSourceSpan,
  type Press,
  pressQ,
  type TouchGestureContext,
} from "./useTouchClipGestures-context.ts";

function selectGridCell(
  ctx: TouchGestureContext,
  current: Press,
  laneId: string,
) {
  const latest = ctx.latestRef.current;
  latest.setPendingSelection(
    gridCellSelection(
      laneId,
      pressQ(ctx, current),
      latest.gridCellQ,
      latest.quarterPx,
    ),
  );
}

// A held press opens the source clip's menu and a tap selects the clip.
// The tap's own click would take an already selected clip out of the
// selection, as a mouse click does, and hide its toolbar.
function releaseSourceSpan(
  ctx: TouchGestureContext,
  current: Press,
  event: PointerEvent,
) {
  const latest = ctx.latestRef.current;
  const span = findSourceSpan(ctx, current.spanId);
  if (!span || current.moved) {
    return;
  }
  if (current.held) {
    latest.setClipMenu({
      kind: "span",
      spanId: span.id,
      anchor: { x: event.clientX, y: event.clientY },
    });
    return;
  }
  ctx.suppressClick = true;
  latest.setPendingSelection(null);
  latest.selectSourceSpan(span, "select");
}

// A tap on empty space selects the layer and drops the clip selection,
// which hides the selection toolbar. Taps on a clip select it through the
// clip's own click.
function tapEmptySpace(
  ctx: TouchGestureContext,
  current: Press,
  event: PointerEvent,
) {
  const latest = ctx.latestRef.current;
  latest.setPendingSelection(null);
  latest.setSelectedClipId(undefined);
  latest.setSelectedLaneId(current.laneId);
  // A second tap there selects the grid cell under the finger.
  const tap = {
    x: current.startX,
    y: current.startY,
    timeMs: event.timeStamp,
    laneId: current.laneId,
  };
  const { lastTap } = ctx;
  if (
    current.laneId &&
    lastTap?.laneId === current.laneId &&
    isDoubleTap(lastTap, tap)
  ) {
    selectGridCell(ctx, current, current.laneId);
    ctx.suppressClick = true;
    ctx.lastTap = null;
  } else {
    ctx.lastTap = tap;
  }
}

function releasePress(
  ctx: TouchGestureContext,
  current: Press,
  event: PointerEvent,
) {
  const latest = ctx.latestRef.current;
  const anchor = { x: event.clientX, y: event.clientY };
  const still = !current.moved;
  if (current.held && still && current.clipId) {
    latest.setClipMenu({ kind: "clip", clipId: current.clipId, anchor });
  } else if (current.spanId) {
    releaseSourceSpan(ctx, current, event);
  } else if (still && current.onSelection) {
    // Its menu, the same as the selection's right-click menu on desktop.
    latest.setClipMenu({ kind: "selection", anchor });
  } else if (!current.held && still && !current.clipId) {
    tapEmptySpace(ctx, current, event);
  }
}

export function handlePressPointerUp(
  ctx: TouchGestureContext,
  event: PointerEvent,
) {
  const current = ctx.press;
  if (!current || event.pointerId !== current.pointerId) {
    return;
  }
  // A tap on the selection opens a sheet too, like a held press.
  ctx.suppressClick = current.held || (current.onSelection && !current.moved);
  releasePress(ctx, current, event);
  endPress(ctx);
}
