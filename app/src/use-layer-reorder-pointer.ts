// The window listeners that follow a pointer lifting a layer for
// use-layer-reorder.ts.
import type { PointerEvent as ReactPointerEvent } from "react";
import type { LayerReorderController } from "./use-layer-reorder-controller.ts";
import type { Session } from "./use-layer-reorder-session.ts";

// How far a mouse or pen moves before a press on the grip becomes a drag.
const DRAG_THRESHOLD_PX = 4;
// A touch must rest on the grip this long, without wandering further than
// the slop, before it picks the layer up.
const LONG_PRESS_MS = 400;
const LONG_PRESS_SLOP_PX = 10;
// In the phone shell's Reorder Layers mode, a touch on a grip drags right
// away, as a mouse does, instead of waiting for the long press.
const TOUCH_DRAG_SCOPE = ".app-shell--reordering";

// How a press lifts a layer: `touchDrags` when a touch drags right away,
// `holds` when it must rest first. Mouse and pen presses do neither.
export type TouchMode = { touchDrags: boolean; holds: boolean };

export function getTouchMode(
  event: ReactPointerEvent<HTMLElement>,
  gripAttribute: string,
): TouchMode {
  const isTouch = event.pointerType === "touch";
  const touchDrags =
    isTouch &&
    event.currentTarget.hasAttribute(gripAttribute) &&
    event.currentTarget.closest(TOUCH_DRAG_SCOPE) !== null;
  return { touchDrags, holds: isTouch && !touchDrags };
}

// Whether a move before the lift lets it start: past the drag threshold, or
// for a hold, never (wandering past the slop lets the touch go instead).
function pointerMoveActivates(
  session: Session,
  moveEvent: PointerEvent,
  { holds }: TouchMode,
  finish: (commit: boolean) => void,
) {
  const distance = Math.hypot(
    moveEvent.clientX - session.startX,
    moveEvent.clientY - session.startY,
  );
  if (!holds) {
    return distance >= DRAG_THRESHOLD_PX;
  }
  // Wandering before the long press lands lets the touch go.
  if (distance > LONG_PRESS_SLOP_PX) {
    finish(false);
  }
  return false;
}

// Follows `session`'s pointer until it is released, canceled or Escape is
// pressed; `session.endPointer` removes the listeners.
export function attachPointerSession(
  session: Session,
  sessionRef: { current: Session | null },
  touchMode: TouchMode,
  controller: Pick<
    LayerReorderController,
    "finish" | "activatePointer" | "followPointer"
  >,
) {
  const { finish, activatePointer, followPointer } = controller;
  if (touchMode.holds) {
    session.longPress = window.setTimeout(() => {
      if (sessionRef.current === session && !session.active) {
        navigator.vibrate?.(10);
        activatePointer(session);
      }
    }, LONG_PRESS_MS);
  }

  const handleMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== session.pointerId) {
      return;
    }

    session.lastY = moveEvent.clientY;
    if (!session.active) {
      if (!pointerMoveActivates(session, moveEvent, touchMode, finish)) {
        return;
      }
      activatePointer(session);
    }

    moveEvent.preventDefault();
    followPointer(session);
  };

  const handleUp = (upEvent: PointerEvent) => {
    if (upEvent.pointerId === session.pointerId) {
      finish(true);
    }
  };

  const handleCancel = (cancelEvent: PointerEvent) => {
    if (cancelEvent.pointerId === session.pointerId) {
      finish(false);
    }
  };

  const handleKey = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== "Escape") {
      return;
    }

    // Keep Escape from also clearing selections elsewhere in the app.
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    finish(false);
  };

  // A long press opens the browser's context menu on some devices, and
  // the layer's own menu with it.
  const handleContextMenu = (menuEvent: Event) => {
    if (session.active) {
      menuEvent.preventDefault();
      menuEvent.stopPropagation();
    }
  };

  // Once a touch has picked the layer up, or from the moment it takes a
  // grip that drags right away, the finger drags it instead of scrolling,
  // wherever it started (a header's label as well as a grip).
  const handleTouchMove = (touchEvent: TouchEvent) => {
    if ((session.active || touchMode.touchDrags) && touchEvent.cancelable) {
      touchEvent.preventDefault();
    }
  };

  session.endPointer = () => {
    window.removeEventListener("pointermove", handleMove);
    window.removeEventListener("pointerup", handleUp);
    window.removeEventListener("pointercancel", handleCancel);
    window.removeEventListener("keydown", handleKey, true);
    window.removeEventListener("contextmenu", handleContextMenu, true);
    window.removeEventListener("touchmove", handleTouchMove);
  };
  window.addEventListener("pointermove", handleMove, { passive: false });
  window.addEventListener("pointerup", handleUp);
  window.addEventListener("pointercancel", handleCancel);
  window.addEventListener("keydown", handleKey, true);
  window.addEventListener("contextmenu", handleContextMenu, true);
  window.addEventListener("touchmove", handleTouchMove, { passive: false });
}
