import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";
import type { FxDeviceParameter } from "../../../fx-stack";
import {
  channelValue,
  defaultOf,
  FINE_FACTOR,
  JOG_PIXELS,
  jogKeyValue,
  type SetWheelValues,
} from "./color-wheel-values.ts";

// The color wheel's jog for its master Y: a drag across it moves the value,
// the arrow keys nudge it, Home and End take it to its ends, and a
// double-click resets it.
export function ColorWheelJog({
  name,
  master,
  setValues,
}: {
  name: string;
  master: FxDeviceParameter;
  setValues: SetWheelValues;
}) {
  const jog = useRef<{
    pointerId: number;
    x: number;
    start: number;
    moved: boolean;
  } | null>(null);
  const masterRange = master.max - master.min;
  const masterValue = channelValue(master);
  const masterPosition = masterRange
    ? (masterValue - master.min) / masterRange
    : 0;

  const onJogPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    jog.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      start: masterValue,
      moved: false,
    };
  };

  const jogValue = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = jog.current;
    if (!state) {
      return null;
    }
    const factor = event.shiftKey ? 1 / FINE_FACTOR : 1;
    return (
      state.start +
      ((event.clientX - state.x) / JOG_PIXELS) * masterRange * factor
    );
  };

  const onJogPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = jog.current;
    const value = jogValue(event);
    if (!state || value === null || state.pointerId !== event.pointerId) {
      return;
    }
    state.moved = true;
    setValues([[master, value]], "transient");
  };

  const onJogPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = jog.current;
    const value = jogValue(event);
    jog.current = null;
    if (state?.moved && value !== null && state.pointerId === event.pointerId) {
      setValues([[master, value]], "commit");
    }
  };

  const onJogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const value = jogKeyValue(event.key, event.shiftKey, master, masterValue);
    if (value !== null) {
      event.preventDefault();
      setValues([[master, value]], "commit");
    }
  };

  return (
    <div
      aria-label={`${name} master`}
      aria-valuemax={master.max}
      aria-valuemin={master.min}
      aria-valuenow={masterValue}
      aria-valuetext={master.display}
      className="fx-wheel__jog"
      onDoubleClick={() => setValues([[master, defaultOf(master)]], "commit")}
      onKeyDown={onJogKeyDown}
      onLostPointerCapture={() => {
        jog.current = null;
      }}
      onPointerDown={onJogPointerDown}
      onPointerMove={onJogPointerMove}
      onPointerUp={onJogPointerUp}
      role="slider"
      tabIndex={0}
      title={`Drag to adjust ${name}; double-click to reset`}
    >
      <span
        className="fx-wheel__jog-mark"
        style={{ left: `${masterPosition * 100}%` }}
      />
    </div>
  );
}
