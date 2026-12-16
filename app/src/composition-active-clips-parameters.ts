// Reads a layer's or clip's visual parameters (opacity, scale, offsets and
// the like) from effects the compositor has no dedicated reader for, by
// their parameter names (see resolveVisualState).
import type { SessionEffect, VisualState } from "./composition-active-clips.ts";
import { parseLayoutAnchor } from "./fx/effects/layout/layout.ts";

export function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function parseNumericValue(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeUnitValue(value: number, fallback = 1) {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  if (Math.abs(value) > 1.5 && Math.abs(value) <= 100) {
    return value / 100;
  }

  return value;
}

// A value over 4 is read as a percentage.
function percentOver4(numeric: number) {
  return numeric > 4 ? numeric / 100 : numeric;
}

// An offset outside -1..1 is read as a percentage.
function offset(numeric: number) {
  return clamp(numeric > 1 || numeric < -1 ? numeric / 100 : numeric, -2, 2);
}

type ParameterRule = {
  matches: (key: string) => boolean;
  apply: (state: VisualState, numeric: number) => void;
};

// The visual parameters by name, the first match winning.
const PARAMETER_RULES: readonly ParameterRule[] = [
  {
    matches: (key) =>
      key.includes("opacity") || key.includes("alpha") || key === "mix",
    apply: (state, numeric) => {
      state.opacity = clamp(normalizeUnitValue(numeric), 0, 1);
    },
  },
  {
    matches: (key) => key.includes("scale") || key.includes("zoom"),
    apply: (state, numeric) => {
      state.scale = clamp(percentOver4(numeric), 0.1, 8);
    },
  },
  {
    matches: (key) =>
      key === "x" || key.includes("positionx") || key.includes("translatex"),
    apply: (state, numeric) => {
      state.translateX = offset(numeric);
    },
  },
  {
    matches: (key) =>
      key === "y" || key.includes("positiony") || key.includes("translatey"),
    apply: (state, numeric) => {
      state.translateY = offset(numeric);
    },
  },
  {
    matches: (key) => key.includes("rotation") || key.includes("rotate"),
    apply: (state, numeric) => {
      state.rotationDeg = numeric;
    },
  },
  {
    matches: (key) => key.includes("brightness") || key.includes("exposure"),
    apply: (state, numeric) => {
      state.brightness = clamp(normalizeUnitValue(numeric, 0), -1, 1);
    },
  },
  {
    matches: (key) => key.includes("contrast"),
    apply: (state, numeric) => {
      state.contrast = clamp(percentOver4(numeric), 0, 4);
    },
  },
  {
    matches: (key) => key.includes("saturation") || key.includes("sat"),
    apply: (state, numeric) => {
      state.saturation = clamp(percentOver4(numeric), 0, 4);
    },
  },
];

type EffectParameter = SessionEffect["parameters"][number];

function numericValueOf(parameter: EffectParameter) {
  return parameter.numericValue ?? parseNumericValue(parameter.value);
}

function isAnchorKey(key: string) {
  return key.includes("anchor") || key.includes("align") || key === "position";
}

// Sets the layout anchor from a Layout effect's anchor parameters.
export function applyLayoutParameters(
  state: VisualState,
  parameters: SessionEffect["parameters"],
) {
  for (const parameter of parameters) {
    if (!isAnchorKey(parameter.key.toLowerCase())) {
      continue;
    }
    const anchor = parseLayoutAnchor(
      parameter.value?.trim(),
      numericValueOf(parameter),
    );
    if (anchor) {
      state.layoutAnchor = anchor;
    }
  }
}

// Sets the visual values an effect's parameters name.
export function applyVisualParameters(
  state: VisualState,
  parameters: SessionEffect["parameters"],
) {
  for (const parameter of parameters) {
    const numeric = numericValueOf(parameter);
    if (numeric === undefined) {
      continue;
    }
    const key = parameter.key.toLowerCase();
    PARAMETER_RULES.find((rule) => rule.matches(key))?.apply(state, numeric);
  }
}
