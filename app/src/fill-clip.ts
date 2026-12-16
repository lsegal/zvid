// Fill clips are arrangement clips with no media: each draws a rectangle
// over its layer's band, painted by the Color effect on the clip's own stack
// or, when it has none, the one on its layer. They carry the same timing
// fields as media clips, so moving, trimming, copying, splitting and undo
// treat them like any other clip.

import {
  COLOR_EFFECT_NAME,
  formatCssColor,
  NEUTRAL_FILL_COLOR,
  parseCssColor,
} from "./fill-paint.ts";
import {
  addEffect,
  clipEffectTrackId,
  type SessionEffect,
} from "./fx-stack.ts";
import {
  createSyntheticClip,
  isClipOfKind,
  type SyntheticClip,
  type SyntheticClipOptions,
} from "./synthetic-clip.ts";

export const FILL_CLIP_KIND = "fill";
export const FILL_CLIP_LABEL = "Fill";

export type FillClipKind = typeof FILL_CLIP_KIND;

export function isFillClip(clip: object | undefined) {
  return isClipOfKind(clip, FILL_CLIP_KIND);
}

export type FillClip = SyntheticClip<FillClipKind>;

export type FillClipOptions = SyntheticClipOptions;

export function createFillClip(options: FillClipOptions): FillClip {
  return createSyntheticClip(FILL_CLIP_KIND, FILL_CLIP_LABEL, options);
}

// The Color effect's starting color for a layer: its accent when it has
// one, otherwise neutral gray.
export function getDefaultFillColor(layerAccent: string | undefined) {
  const color = parseCssColor(layerAccent);
  return color ? formatCssColor(color) : NEUTRAL_FILL_COLOR;
}

export type FillProject<Clip> = {
  clips: Clip[];
  effects: SessionEffect[];
};

/**
 * Adds a fill clip spanning `durationQ` quarters from `startQ` on layer
 * `laneId`, with a Color effect in Solid mode with `color` on the clip's own
 * stack, so the new clip is visible straight away.
 */
export function addFillClip<Clip>(
  project: FillProject<Clip>,
  options: FillClipOptions & { color: string; effectId: string },
): FillProject<Clip | FillClip> & { clip: FillClip } {
  const clip = createFillClip(options);
  const effects = addEffect(
    project.effects,
    clipEffectTrackId(clip.id),
    COLOR_EFFECT_NAME,
    undefined,
    options.effectId,
  ).map((effect) =>
    effect.id === options.effectId
      ? {
          ...effect,
          parameters: effect.parameters.map((parameter) =>
            parameter.key === "Color"
              ? { ...parameter, value: options.color }
              : parameter,
          ),
        }
      : effect,
  );

  return { clips: [...project.clips, clip], effects, clip };
}
