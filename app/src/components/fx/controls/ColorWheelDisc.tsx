import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";
import {
  puckChannels,
  puckPosition,
} from "../../../fx/effects/levels/levels.ts";
import type { FxDeviceParameter } from "../../../fx-stack";
import {
  channelValue,
  clamp,
  defaultOf,
  FINE_FACTOR,
  PUCK_STEP,
  type SetWheelValues,
} from "./color-wheel-values.ts";

type PuckDrag = {
  pointerId: number;
  x: number;
  y: number;
  // The disc's radius in pixels, which a short panel makes smaller: a drag
  // across it moves the puck across it.
  radius: number;
  start: [number, number];
  mean: number;
  moved: boolean;
};

// The puck's tint: each color number's lean from their mean, as a color.
function puckTint(rgb: readonly number[], mean: number, reach: number) {
  return `rgb(${rgb
    .map((value) =>
      Math.round(clamp(128 + ((value - mean) / reach) * 127, 0, 255)),
    )
    .join(", ")})`;
}

// The color wheel's disc: a puck that tints the wheel's tonal range by
// moving its red, green and blue numbers apart, dragged or nudged with the
// arrow keys, and centered by a double-click.
export function ColorWheelDisc({
  name,
  reach,
  red,
  green,
  blue,
  setValues,
}: {
  name: string;
  reach: number;
  red: FxDeviceParameter | undefined;
  green: FxDeviceParameter | undefined;
  blue: FxDeviceParameter | undefined;
  setValues: SetWheelValues;
}) {
  const drag = useRef<PuckDrag | null>(null);
  const colors = red && green && blue ? [red, green, blue] : [];
  const rgb = colors.map(channelValue) as [number, number, number];
  const [puckX, puckY] = colors.length ? puckPosition(rgb, reach) : [0, 0];
  const puckLength = Math.hypot(puckX, puckY);
  const shown = puckLength > 1 ? 1 / puckLength : 1;

  const moveColors = (
    position: [number, number],
    mean: number,
    mode: "commit" | "transient",
  ) => {
    if (!colors.length) {
      return;
    }
    const next = puckChannels(position, mean, reach);
    setValues(
      colors.map((channel, index) => [channel, next[index]] as const),
      mode,
    );
  };

  const meanOf = () => (rgb[0] + rgb[1] + rgb[2]) / 3;

  const onWheelPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !colors.length) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      radius: event.currentTarget.getBoundingClientRect().width / 2,
      start: [puckX, puckY],
      mean: meanOf(),
      moved: false,
    };
  };

  const dragPosition = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) {
      return null;
    }
    const factor = event.shiftKey ? 1 / FINE_FACTOR : 1;
    return [
      state.start[0] + ((event.clientX - state.x) / state.radius) * factor,
      state.start[1] + ((event.clientY - state.y) / state.radius) * factor,
    ] as [number, number];
  };

  const onWheelPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const position = dragPosition(event);
    if (!state || !position || state.pointerId !== event.pointerId) {
      return;
    }
    state.moved = true;
    moveColors(position, state.mean, "transient");
  };

  const onWheelPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const position = dragPosition(event);
    drag.current = null;
    if (!state || !position || state.pointerId !== event.pointerId) {
      return;
    }
    if (state.moved) {
      moveColors(position, state.mean, "commit");
    }
  };

  const onWheelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? PUCK_STEP / FINE_FACTOR : PUCK_STEP;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) {
      return;
    }
    event.preventDefault();
    moveColors([puckX + move[0], puckY + move[1]], meanOf(), "commit");
  };

  // Centers the puck: the color numbers back to their defaults.
  const resetColors = () =>
    setValues(
      colors.map((channel) => [channel, defaultOf(channel)] as const),
      "commit",
    );

  const tint = colors.length ? puckTint(rgb, meanOf(), reach) : "transparent";

  return (
    <div
      aria-label={`${name} color`}
      aria-roledescription="color wheel"
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(Math.min(1, puckLength) * 100)}
      aria-valuetext={`R ${red?.display ?? ""}, G ${green?.display ?? ""}, B ${blue?.display ?? ""}`}
      className="fx-wheel__disc"
      onDoubleClick={resetColors}
      onKeyDown={onWheelKeyDown}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerDown={onWheelPointerDown}
      onPointerMove={onWheelPointerMove}
      onPointerUp={onWheelPointerUp}
      role="slider"
      tabIndex={0}
      title={`Drag to tint ${name}; double-click to center`}
    >
      <span
        className="fx-wheel__puck"
        style={{
          left: `${50 + puckX * shown * 50}%`,
          top: `${50 + puckY * shown * 50}%`,
          background: tint,
        }}
      />
    </div>
  );
}
