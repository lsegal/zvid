import type { RefObject } from "react";
import {
  getTimelinePointerX,
  pointerToTimelineQ,
} from "../app/timeline-math.ts";
import type {
  ArrangementClip,
  ClipMenuState,
  DragState,
  SourceSpan,
  SourceSpanDragState,
  TimelineSelection,
} from "../app/types.ts";
import { clamp } from "../app/util.ts";
import type { TouchTap } from "../mobile/timeline-touch.ts";

export type TouchClipGesturesInputs = {
  enabled: boolean;
  timelineScrollRef: RefObject<HTMLDivElement | null>;
  timelineClips: ArrangementClip[];
  sourceSpans: SourceSpan[];
  // Locked source tracks' clips open their menu but can't be moved.
  sourceTracksLocked: boolean;
  bpm: number;
  pendingSelection: TimelineSelection | null;
  labelWidth: number;
  quarterPx: number;
  totalQuarters: number;
  snapUnit: number;
  snapEnabled: boolean;
  // The finest grid cell drawn, which a double tap selects.
  gridCellQ: number;
  // The shortest selection, as a drag on desktop draws.
  minimumSelectionQ: number;
  setSelectedClipId: (clipId: string | undefined) => void;
  setSelectedLaneId: (laneId: string | undefined) => void;
  setPendingSelection: (selection: TimelineSelection | null) => void;
  setDragPreviewClips: (clips: null) => void;
  setDragState: (state: DragState | null) => void;
  setClipMenu: (menu: ClipMenuState | null) => void;
  // "menu" keeps a multi-selection the source clip is in.
  selectSourceSpan: (span: SourceSpan, mode: "select" | "menu") => void;
  setSourceSpanDrag: (drag: SourceSpanDragState) => void;
};

// The latest render's inputs, read by the listeners.
export type TouchGestureLatest = Omit<
  TouchClipGesturesInputs,
  "enabled" | "timelineScrollRef"
>;

export type Press = {
  pointerId: number;
  startX: number;
  startY: number;
  clipId: string | undefined;
  spanId: string | undefined;
  laneId: string | undefined;
  // Pressed inside the lane's selection, outside a clip's own handling.
  onSelection: boolean;
  moved: boolean;
  held: boolean;
  timer: number;
};

// The listeners' shared state while the timeline is mounted.
export type TouchGestureContext = {
  scroll: HTMLDivElement;
  latestRef: { current: TouchGestureLatest };
  press: Press | null;
  // Android follows a long press with a contextmenu event; the hold
  // already handled it.
  suppressContextMenu: boolean;
  // A held press opens a sheet on release; the click the browser would
  // follow it with would land on the sheet's backdrop and close it.
  suppressClick: boolean;
  // The last tap on empty lane space, so the next can make a double tap.
  lastTap: (TouchTap & { laneId: string | undefined }) | null;
};

export function endPress(ctx: TouchGestureContext) {
  if (!ctx.press) {
    return;
  }
  window.clearTimeout(ctx.press.timer);
  ctx.press = null;
}

export function startHold(ctx: TouchGestureContext, current: Press) {
  current.held = true;
  // Moving to another layer removes the element under the finger, and
  // its pointer events would stop there instead of reaching the window.
  ctx.scroll.setPointerCapture(current.pointerId);
  ctx.suppressContextMenu = true;
  navigator.vibrate?.(12);
}

// The time under the finger where the press touched down, unsnapped.
export function pressQ(ctx: TouchGestureContext, current: Press) {
  const latest = ctx.latestRef.current;
  return clamp(
    pointerToTimelineQ(
      getTimelinePointerX(ctx.scroll, current.startX),
      ctx.scroll.scrollLeft,
      latest.labelWidth,
      latest.quarterPx,
    ),
    0,
    latest.totalQuarters,
  );
}

export function findSourceSpan(
  ctx: TouchGestureContext,
  spanId: string | undefined,
) {
  return ctx.latestRef.current.sourceSpans.find((span) => span.id === spanId);
}
