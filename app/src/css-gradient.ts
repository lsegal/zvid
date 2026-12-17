// CSS `linear-gradient()` and `radial-gradient()` strings as the color
// picker writes them, parsed into stops (see fill-paint.ts).

import { clamp, parseCssColor, type Rgba } from "./css-color.ts";

export type GradientStop = { offset: number; color: Rgba };

// Splits on commas that are not inside parentheses.
function splitTopLevel(text: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    } else if (char === "," && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

const SIDE_ANGLES: Record<string, number> = {
  top: 0,
  "top right": 45,
  "right top": 45,
  right: 90,
  "bottom right": 135,
  "right bottom": 135,
  bottom: 180,
  "bottom left": 225,
  "left bottom": 225,
  left: 270,
  "top left": 315,
  "left top": 315,
};

function parseAngle(text: string) {
  const match = /^(-?[\d.]+)(deg|turn|rad)?$/.exec(text.trim());
  if (match) {
    const value = Number.parseFloat(match[1]);
    if (!Number.isFinite(value)) {
      return undefined;
    }
    if (match[2] === "turn") {
      return value * 360;
    }
    if (match[2] === "rad") {
      return (value * 180) / Math.PI;
    }
    return value;
  }

  const side = /^to\s+(.+)$/.exec(text.trim())?.[1]?.replace(/\s+/g, " ");
  return side === undefined ? undefined : SIDE_ANGLES[side];
}

// A stop is a color optionally followed by a percentage position. Stops
// without one are spread evenly between their neighbors, as in CSS.
function parseStops(parts: string[]) {
  const raw = parts.map((part) => {
    const match = /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(part.trim());
    return {
      color: parseCssColor(match?.[1]),
      offset:
        match?.[2] === undefined
          ? undefined
          : clamp(Number.parseFloat(match[2]) / 100, 0, 1),
    };
  });
  if (raw.length < 1 || raw.some((stop) => !stop.color)) {
    return undefined;
  }

  const offsets = raw.map((stop) => stop.offset);
  offsets[0] ??= 0;
  offsets[offsets.length - 1] ??= 1;
  for (let index = 1; index < offsets.length; index += 1) {
    if (offsets[index] !== undefined) {
      continue;
    }
    const nextIndex = offsets.findIndex(
      (offset, candidate) => candidate > index && offset !== undefined,
    );
    const from = offsets[index - 1] ?? 0;
    const to = offsets[nextIndex] ?? 1;
    offsets[index] = from + (to - from) / (nextIndex - index + 1);
  }

  // Positions never go backwards.
  let previous = 0;
  return raw.map<GradientStop>((stop, index) => {
    previous = Math.max(previous, offsets[index] ?? previous);
    return { offset: previous, color: stop.color as Rgba };
  });
}

export type ParsedGradient =
  | { kind: "linear"; angleDeg: number; stops: GradientStop[] }
  | { kind: "radial"; stops: GradientStop[] };

/** Parses a CSS `linear-gradient()` or `radial-gradient()` string. */
export function parseCssGradient(
  value: string | undefined,
): ParsedGradient | undefined {
  const match = /^\s*(linear|radial)-gradient\((.*)\)\s*$/is.exec(value ?? "");
  if (!match) {
    return undefined;
  }

  const kind = match[1].toLowerCase() as "linear" | "radial";
  const parts = splitTopLevel(match[2]);
  let angleDeg = 180;
  if (kind === "linear") {
    const angle = parts[0] ? parseAngle(parts[0]) : undefined;
    if (angle !== undefined) {
      angleDeg = angle;
      parts.shift();
    }
  } else if (parts[0] && !parseStops([parts[0]])) {
    // Shape and size, such as `circle`; the fill always uses a circle that
    // reaches the farthest corner, the CSS default.
    parts.shift();
  }

  const stops = parseStops(parts);
  if (!stops) {
    return undefined;
  }

  return kind === "linear"
    ? { kind, angleDeg: ((angleDeg % 360) + 360) % 360, stops }
    : { kind, stops };
}
