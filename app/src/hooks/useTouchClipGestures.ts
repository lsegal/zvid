import { useEffect, useRef } from "react";
import {
  endPress,
  type TouchClipGesturesInputs,
  type TouchGestureContext,
} from "./useTouchClipGestures-context.ts";
import { handlePressPointerUp } from "./useTouchClipGestures-release.ts";
import {
  handlePressContextMenu,
  handlePressPointerDown,
  handlePressPointerMove,
  handlePressTouchEnd,
  handlePressTouchMove,
} from "./useTouchClipGestures-touch.ts";

export type { TouchClipGesturesInputs } from "./useTouchClipGestures-context.ts";

// Touch on the mobile timeline. A swipe scrolls (and so scrubs, see
// useCenterPlayhead) instead of moving a clip or drawing a selection; a tap
// selects. Holding still buzzes where the platform can, then: on a clip it
// picks the clip up, and dragging moves it, while letting go without moving
// opens its menu, for a layer clip or a source clip; on empty lane space it starts a selection there, and
// dragging stretches it; on the selection it picks the selection up to
// move it, and letting go without moving opens its menu, as a tap does.
export function useTouchClipGestures({
  enabled,
  timelineScrollRef,
  ...latest
}: TouchClipGesturesInputs) {
  const latestRef = useRef(latest);
  latestRef.current = latest;

  useEffect(() => {
    const scroll = timelineScrollRef.current;
    if (!enabled || !scroll) {
      return;
    }

    const ctx: TouchGestureContext = {
      scroll,
      latestRef,
      press: null,
      suppressContextMenu: false,
      suppressClick: false,
      lastTap: null,
    };
    const handlePointerDown = (event: PointerEvent) =>
      handlePressPointerDown(ctx, event);
    const handlePointerMove = (event: PointerEvent) =>
      handlePressPointerMove(ctx, event);
    const handlePointerUp = (event: PointerEvent) =>
      handlePressPointerUp(ctx, event);
    const handlePointerCancel = () => endPress(ctx);
    const handleTouchMove = (event: TouchEvent) =>
      handlePressTouchMove(ctx, event);
    const handleTouchEnd = (event: TouchEvent) =>
      handlePressTouchEnd(ctx, event);
    const handleContextMenu = (event: Event) =>
      handlePressContextMenu(ctx, event);

    // A touch's events go to the element it started on for as long as it
    // lasts. A clip dragged onto another layer renders a new card there, and
    // from the removed one they no longer bubble to the timeline, so take
    // them from the element itself or the browser starts scrolling (#1799).
    let touched: EventTarget | null = null;
    const handleDetachedTouch = (event: TouchEvent) => {
      if (event.target instanceof Node && scroll.contains(event.target)) {
        return;
      }
      if (event.type === "touchmove") {
        handleTouchMove(event);
      } else {
        handleTouchEnd(event);
      }
    };
    const followTouched = (target: EventTarget | null) => {
      const listener = handleDetachedTouch as EventListener;
      touched?.removeEventListener("touchmove", listener);
      touched?.removeEventListener("touchend", listener);
      touched = target;
      touched?.addEventListener("touchmove", listener, { passive: false });
      touched?.addEventListener("touchend", listener, { passive: false });
    };
    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 1) {
        followTouched(event.target);
      }
    };

    scroll.addEventListener("pointerdown", handlePointerDown, true);
    scroll.addEventListener("contextmenu", handleContextMenu, true);
    scroll.addEventListener("touchstart", handleTouchStart, {
      capture: true,
      passive: true,
    });
    scroll.addEventListener("touchmove", handleTouchMove, { passive: false });
    scroll.addEventListener("touchend", handleTouchEnd, { passive: false });
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    return () => {
      endPress(ctx);
      followTouched(null);
      scroll.removeEventListener("touchstart", handleTouchStart, true);
      scroll.removeEventListener("pointerdown", handlePointerDown, true);
      scroll.removeEventListener("contextmenu", handleContextMenu, true);
      scroll.removeEventListener("touchmove", handleTouchMove);
      scroll.removeEventListener("touchend", handleTouchEnd);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
    };
  }, [enabled, timelineScrollRef]);
}
