import { exceedsTouchSlop, LONG_PRESS_MS } from "../mobile/timeline-touch.ts";
import {
  endPress,
  type TouchGestureContext,
} from "./useTouchClipGestures-context.ts";
import { holdPress } from "./useTouchClipGestures-hold.ts";

// The layer rows' timeline space and the source clips, where touches are
// taken over. Labels, trim handles, the ruler and empty space in the source
// tracks keep their own handling.
const ARRANGEMENT_SPACE = ".track-row__content--arrangement";
const SOURCE_SPAN = ".source-span";
// Trim handles and a selection's edge handles take their own presses.
const EDGE_HANDLE =
  ".clip-card__handle, .source-span__handle, .timeline-selection__handle";
const SELECTION = ".timeline-selection";

function closestData(target: Element | null, selector: string) {
  return target?.closest<HTMLElement>(selector)?.dataset;
}

export function handlePressPointerDown(
  ctx: TouchGestureContext,
  event: PointerEvent,
) {
  if (event.pointerType !== "touch" || !event.isPrimary) {
    return;
  }
  const target = event.target as Element | null;
  const space = target?.closest(`${ARRANGEMENT_SPACE}, ${SOURCE_SPAN}`);
  if (!space || target?.closest(EDGE_HANDLE)) {
    return;
  }

  // Keeps lane selections and immediate clip drags from starting, so
  // the browser can scroll.
  event.stopPropagation();
  endPress(ctx);
  ctx.suppressContextMenu = false;
  const clipId = closestData(target, ".clip-card")?.clipId ?? undefined;
  ctx.press = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    clipId,
    spanId: closestData(target, SOURCE_SPAN)?.sourceSpanId ?? undefined,
    laneId:
      closestData(space, "[data-timeline-lane-id]")?.timelineLaneId ??
      undefined,
    onSelection: !clipId && Boolean(target?.closest(SELECTION)),
    moved: false,
    held: false,
    timer: window.setTimeout(() => holdPress(ctx), LONG_PRESS_MS),
  };
}

export function handlePressPointerMove(
  ctx: TouchGestureContext,
  event: PointerEvent,
) {
  const { press } = ctx;
  if (!press || event.pointerId !== press.pointerId || press.moved) {
    return;
  }
  if (
    exceedsTouchSlop(event.clientX - press.startX, event.clientY - press.startY)
  ) {
    press.moved = true;
    window.clearTimeout(press.timer);
  }
}

// Once a hold picks up a clip or the selection, or starts a selection,
// the finger drags it instead of scrolling.
export function handlePressTouchMove(
  ctx: TouchGestureContext,
  event: TouchEvent,
) {
  const { press } = ctx;
  if (!press?.held) {
    return;
  }
  if (event.cancelable) {
    event.preventDefault();
  }
  press.moved ||= exceedsTouchSlop(
    event.touches[0].clientX - press.startX,
    event.touches[0].clientY - press.startY,
  );
}

export function handlePressTouchEnd(
  ctx: TouchGestureContext,
  event: TouchEvent,
) {
  if (ctx.suppressClick && event.cancelable) {
    event.preventDefault();
  }
  ctx.suppressClick = false;
}

export function handlePressContextMenu(
  ctx: TouchGestureContext,
  event: Event,
) {
  if (ctx.press || ctx.suppressContextMenu) {
    event.preventDefault();
    event.stopPropagation();
    ctx.suppressContextMenu = false;
  }
}
