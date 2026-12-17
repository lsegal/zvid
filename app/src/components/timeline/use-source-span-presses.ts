// What pressing and clicking a source span (SourceSpan.tsx) does: a drag
// moves or trims it, or moves a Ctrl/Cmd-drag copy; a click selects it, or
// with Ctrl/Cmd adds it to the arrangement.

import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";
import type {
  SourceSpan as SourceSpanClip,
  SourceSpanDragState,
} from "../../app/types.ts";
import { isContextMenuPress } from "../../context-menu.ts";
import { LANE_SELECTION_DRAG_THRESHOLD_PX } from "../../lane-selection-gesture.ts";
import { isSourceClipDropClick } from "../../source-clip-drop.ts";
import type { SourceSpanContext } from "./SourceSpan";

type SourceSpanPressOptions = Pick<
  SourceSpanContext,
  | "locked"
  | "shortcutLabels"
  | "selectedSourceSpanIds"
  | "selectSourceSpan"
  | "addSourceSpanToArrangement"
  | "setSourceSpanDrag"
> & { clip: SourceSpanClip };

type Point = { x: number; y: number };

// Whether a click ended where its press started, rather than a drag.
function isStill(press: Point | null, event: ReactMouseEvent) {
  return (
    !press ||
    (Math.abs(event.clientX - press.x) <= LANE_SELECTION_DRAG_THRESHOLD_PX &&
      Math.abs(event.clientY - press.y) <= LANE_SELECTION_DRAG_THRESHOLD_PX)
  );
}

export function useSourceSpanPresses({
  clip,
  locked,
  shortcutLabels,
  selectedSourceSpanIds,
  selectSourceSpan,
  addSourceSpanToArrangement,
  setSourceSpanDrag,
}: SourceSpanPressOptions) {
  // Where the body was last pressed, which tells a click from a drag.
  const pressRef = useRef<Point | null>(null);

  // Whether a press starts a drag of `kind`. Right-click keeps opening the
  // menu. Ctrl/Cmd on the body drags a copy, and still adds the span to the
  // arrangement when released without dragging; on an edge it only adds
  // it.
  const startsDrag = (
    event: ReactPointerEvent,
    kind: SourceSpanDragState["kind"],
  ) =>
    !locked &&
    event.button === 0 &&
    !isContextMenuPress(event, shortcutLabels.mac) &&
    (kind === "move" || !isSourceClipDropClick(event));

  function startDrag(
    event: ReactPointerEvent,
    kind: SourceSpanDragState["kind"],
  ) {
    if (!startsDrag(event, kind)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    setSourceSpanDrag({
      kind,
      pointerId: event.pointerId,
      spanId: clip.id,
      pointerStartX: event.clientX,
      pointerStartY: event.clientY,
      ...(isSourceClipDropClick(event)
        ? { duplicateId: `source-span-${crypto.randomUUID()}` }
        : {}),
    });
  }

  const notePress = (event: ReactPointerEvent) => {
    pressRef.current = { x: event.clientX, y: event.clientY };
  };

  const click = (event: ReactMouseEvent) => {
    // Ctrl-click on macOS opens the menu instead.
    if (isContextMenuPress(event, shortcutLabels.mac)) {
      return;
    }
    if (isSourceClipDropClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      addSourceSpanToArrangement(clip);
      return;
    }
    // A Shift-click, or a click on a selected span, adds it or takes
    // it out (#1481); one ending a drag selects the span it moved.
    // Selecting never moves the playhead.
    const toggle =
      isStill(pressRef.current, event) &&
      (event.shiftKey || selectedSourceSpanIds.has(clip.id));
    selectSourceSpan(clip, toggle ? "toggle" : "select");
  };

  return { startDrag, notePress, click };
}
