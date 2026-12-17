// Shared numbers and value helpers for Levels' color wheel control.
import type { FxDeviceParameter } from "../../../fx-stack";

// Pixels of jog drag across the master's whole range.
export const JOG_PIXELS = 240;
export const FINE_FACTOR = 10;
// A keyboard nudge of the puck, as a share of the radius.
export const PUCK_STEP = 0.05;

export type SetWheelValues = (
  values: ReadonlyArray<readonly [FxDeviceParameter, number]>,
  mode: "commit" | "transient",
) => void;

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

export function defaultOf(parameter: FxDeviceParameter) {
  return typeof parameter.defaultValue === "number"
    ? parameter.defaultValue
    : 0;
}

export function channelValue(parameter: FxDeviceParameter) {
  return parameter.numericValue ?? defaultOf(parameter);
}

// The value a jog key press sets the master to, or null for other keys.
export function jogKeyValue(
  key: string,
  fine: boolean,
  master: FxDeviceParameter,
  value: number,
) {
  if (key === "Home") {
    return master.min;
  }
  if (key === "End") {
    return master.max;
  }
  const step = (master.step ?? 0.01) * (fine ? 1 : 5);
  const deltas: Record<string, number> = {
    ArrowRight: step,
    ArrowUp: step,
    ArrowLeft: -step,
    ArrowDown: -step,
  };
  const delta = deltas[key];
  return delta ? value + delta : null;
}
