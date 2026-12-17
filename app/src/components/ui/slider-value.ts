// Value math shared by the knob and the fader: clamping, snapping to a
// step, and the target of a slider key.

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function stepDecimals(step: number) {
  const [, fraction = ""] = String(step).split(".");
  return fraction.length;
}

export function quantize(
  value: number,
  min: number,
  max: number,
  step?: number,
) {
  const clamped = clamp(value, min, max);
  if (!step || step <= 0) {
    // Trim floating-point noise from accumulated drag deltas.
    return Number(clamped.toPrecision(12));
  }
  const snapped = min + Math.round((clamped - min) / step) * step;
  return clamp(Number(snapped.toFixed(stepDecimals(step))), min, max);
}

/**
 * How a slider moves one notch: `direction` is 1 or -1, and `page` asks
 * for the larger Page Up/Down step.
 */
export type SliderNudge = (direction: 1 | -1, page: boolean) => number;

const KEY_MOVES = new Map<string, [1 | -1, boolean]>([
  ["ArrowUp", [1, false]],
  ["ArrowRight", [1, false]],
  ["ArrowDown", [-1, false]],
  ["ArrowLeft", [-1, false]],
  ["PageUp", [1, true]],
  ["PageDown", [-1, true]],
]);

/** The value a slider key moves to, or null for a key it ignores. */
export function sliderKeyTarget(
  key: string,
  nudge: SliderNudge,
  min: number,
  max: number,
): number | null {
  if (key === "Home") {
    return min;
  }
  if (key === "End") {
    return max;
  }
  const move = KEY_MOVES.get(key);
  return move ? nudge(move[0], move[1]) : null;
}
