// Shared keyboard and pointer plumbing for the separators that resize a
// panel's width (the preview panel and the media drawer).
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";

export type WidthResizeKeyLimits = {
  width: number;
  step: number;
  min: number;
  max: number;
  // The arrow key that widens the panel; the other arrow narrows it.
  growKey: "ArrowLeft" | "ArrowRight";
};

export function getKeyboardResizeWidth(
  key: string,
  { width, step, min, max, growKey }: WidthResizeKeyLimits,
): number | undefined {
  if (key === "Home") {
    return min;
  }
  if (key === "End") {
    return max;
  }
  if (key === growKey) {
    return width + step;
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    return width - step;
  }
  return undefined;
}

// Arrow keys step the width, Home and End jump to the limits; any other key
// is left alone.
export function handleWidthResizeKeyDown(
  event: ReactKeyboardEvent<HTMLHRElement>,
  limits: WidthResizeKeyLimits,
  commitWidth: (width: number) => void,
) {
  const nextWidth = getKeyboardResizeWidth(event.key, limits);
  if (nextWidth === undefined) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  commitWidth(nextWidth);
}

export function releaseHeldPointerCapture(
  event: ReactPointerEvent<HTMLHRElement>,
) {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  }
}
