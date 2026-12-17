// The curve control's plot geometry: its paths, and where points go when
// added, dragged or nudged.
import {
  type CurvePoint,
  evaluateCurve,
  MAX_CURVE_POINTS,
  MIN_POINT_GAP,
} from "../../../fx/effects/levels/curve.ts";
import { HISTOGRAM_BINS } from "../../../fx/effects/levels/histogram.ts";

export const WIDTH = 280;
// How near, in pixels, a press must be to a point to grab it.
const GRAB_RADIUS = 8;
// Samples drawn along the curve.
const CURVE_SAMPLES = 96;
// Keeps neighboring points this far apart on x, a little over the gap at
// which stored points merge.
const POINT_GAP = MIN_POINT_GAP + 0.002;
const KEY_STEP = 0.01;

export function clampUnit(value: number) {
  return Math.max(0, Math.min(1, value));
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

// The histogram's bins as a filled area, tallest bin at the top, on a
// square-root scale so a few dominant levels don't flatten the rest.
export function histogramPath(bins: Float32Array, height: number) {
  let peak = 0;
  for (const value of bins) {
    peak = Math.max(peak, Math.sqrt(value));
  }
  if (peak <= 0) {
    return "";
  }
  const width = WIDTH / HISTOGRAM_BINS;
  let path = `M0 ${height}`;
  for (let bin = 0; bin < HISTOGRAM_BINS; bin++) {
    const y = height - (Math.sqrt(bins[bin]) / peak) * height * 0.9;
    path += ` L${bin * width} ${y} L${(bin + 1) * width} ${y}`;
  }
  return `${path} L${WIDTH} ${height} Z`;
}

export function curvePath(points: readonly CurvePoint[], height: number) {
  let path = "";
  for (let index = 0; index <= CURVE_SAMPLES; index++) {
    const x = index / CURVE_SAMPLES;
    const y = evaluateCurve(points, x);
    path += `${index ? " L" : "M"}${x * WIDTH} ${(1 - y) * height}`;
  }
  return path;
}

// `point` moved to `[x, y]`, kept between its neighbors, with the first and
// last points held at their x.
export function movePoint(
  points: readonly CurvePoint[],
  index: number,
  x: number,
  y: number,
): CurvePoint[] {
  const last = points.length - 1;
  const nextX =
    index === 0 || index === last
      ? points[index][0]
      : Math.max(
          points[index - 1][0] + POINT_GAP,
          Math.min(points[index + 1][0] - POINT_GAP, x),
        );
  return points.map((point, at) =>
    at === index ? [round(nextX), round(clampUnit(y))] : point,
  );
}

// The index of the point within the grab radius nearest `[x, y]`, with the
// plot `scaleX` by `scaleY` pixels, or -1 if none is.
export function nearestPointIndex(
  points: readonly CurvePoint[],
  [x, y]: readonly [number, number],
  [scaleX, scaleY]: readonly [number, number],
) {
  let best = -1;
  let bestDistance = GRAB_RADIUS;
  for (const [index, [px, py]] of points.entries()) {
    const distance = Math.hypot((px - x) * scaleX, (py - y) * scaleY);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

// `points` with a new point at `[x, y]` and its index, or null when the
// curve is full or the point would crowd a neighbor.
export function insertPoint(
  points: readonly CurvePoint[],
  x: number,
  y: number,
) {
  if (points.length >= MAX_CURVE_POINTS) {
    return null;
  }
  const index = points.findIndex(([px]) => px > x);
  if (
    index <= 0 ||
    x - points[index - 1][0] < POINT_GAP ||
    points[index][0] - x < POINT_GAP
  ) {
    return null;
  }
  const next: CurvePoint[] = [...points];
  next.splice(index, 0, [round(x), round(y)]);
  return { index, next };
}

// How an arrow key moves a point, finer with Shift, or undefined for other
// keys.
export function keyMove(key: string, fine: boolean) {
  const step = fine ? KEY_STEP / 10 : KEY_STEP;
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, step],
    ArrowDown: [0, -step],
  };
  return moves[key] as [number, number] | undefined;
}
