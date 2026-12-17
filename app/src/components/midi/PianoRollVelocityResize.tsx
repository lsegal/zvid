// The velocity lane's top edge, which resizes the lane, and the lane height
// it keeps between sessions.
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from "react";
import {
  clampVelocityLaneHeight,
  readVelocityLaneHeight,
  saveVelocityLaneHeight,
  VELOCITY_LANE_DEFAULT_PX,
  VELOCITY_LANE_MAX_PX,
  VELOCITY_LANE_MIN_PX,
} from "../../piano-roll-velocity.ts";

// How far an arrow key moves the lane's edge.
const RESIZE_KEY_STEP = 8;

/** The lane's height, which its top edge resizes, kept between sessions. */
export function useVelocityLaneHeight() {
  const [height, setHeight] = useState(readVelocityLaneHeight);
  const commit = (next: number) => {
    const clamped = clampVelocityLaneHeight(next);
    setHeight(clamped);
    saveVelocityLaneHeight(clamped);
  };
  return { height, setHeight, commit };
}

export type VelocityLane = ReturnType<typeof useVelocityLaneHeight>;

export function PianoRollVelocityResize({ lane }: { lane: VelocityLane }) {
  const resizeRef = useRef<{
    pointerId: number;
    startY: number;
    origin: number;
  } | null>(null);

  function handleResizePointerDown(event: ReactPointerEvent<HTMLHRElement>) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      origin: lane.height,
    };
  }

  function handleResizePointerMove(event: ReactPointerEvent<HTMLHRElement>) {
    const resize = resizeRef.current;
    if (resize?.pointerId !== event.pointerId) {
      return;
    }
    lane.setHeight(
      clampVelocityLaneHeight(resize.origin + resize.startY - event.clientY),
    );
  }

  function handleResizePointerEnd(event: ReactPointerEvent<HTMLHRElement>) {
    if (resizeRef.current?.pointerId !== event.pointerId) {
      return;
    }
    resizeRef.current = null;
    lane.commit(lane.height);
  }

  function handleResizeKeyDown(event: ReactKeyboardEvent<HTMLHRElement>) {
    const delta =
      event.key === "ArrowUp"
        ? RESIZE_KEY_STEP
        : event.key === "ArrowDown"
          ? -RESIZE_KEY_STEP
          : 0;
    if (delta) {
      event.preventDefault();
      lane.commit(lane.height + delta);
    }
  }

  return (
    <hr
      aria-label="Resize velocity lane"
      aria-orientation="horizontal"
      aria-valuemax={VELOCITY_LANE_MAX_PX}
      aria-valuemin={VELOCITY_LANE_MIN_PX}
      aria-valuenow={lane.height}
      className="piano-roll__velocity-resize"
      onDoubleClick={() => lane.commit(VELOCITY_LANE_DEFAULT_PX)}
      onKeyDown={handleResizeKeyDown}
      onPointerCancel={handleResizePointerEnd}
      onPointerDown={handleResizePointerDown}
      onPointerMove={handleResizePointerMove}
      onPointerUp={handleResizePointerEnd}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
    />
  );
}
