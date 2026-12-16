// Text clips are arrangement clips with no media: each draws text in its
// layer's box, styled by the Text effect on the clip's own stack. Like fill
// clips they carry the same timing fields as media clips, so moving,
// trimming, copying, splitting and undo treat them like any other clip.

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
import { TEXT_EFFECT_NAME } from "./text-style.ts";

export const TEXT_CLIP_KIND = "text";
export const TEXT_CLIP_LABEL = "Text";

export type TextClipKind = typeof TEXT_CLIP_KIND;

export function isTextClip(clip: object | undefined) {
  return isClipOfKind(clip, TEXT_CLIP_KIND);
}

export type TextClip = SyntheticClip<TextClipKind>;

export type TextClipOptions = SyntheticClipOptions;

export function createTextClip(options: TextClipOptions): TextClip {
  return createSyntheticClip(TEXT_CLIP_KIND, TEXT_CLIP_LABEL, options);
}

export type TextProject<Clip> = {
  clips: Clip[];
  effects: SessionEffect[];
};

/**
 * Adds a text clip spanning `durationQ` quarters from `startQ` on layer
 * `laneId`, with a Text effect with its defaults ("Text" in the default
 * font, white and centered) on the clip's own stack, so the new clip shows
 * straight away.
 */
export function addTextClip<Clip>(
  project: TextProject<Clip>,
  options: TextClipOptions & { effectId: string },
): TextProject<Clip | TextClip> & { clip: TextClip } {
  const clip = createTextClip(options);
  const effects = addEffect(
    project.effects,
    clipEffectTrackId(clip.id),
    TEXT_EFFECT_NAME,
    undefined,
    options.effectId,
  );

  return { clips: [...project.clips, clip], effects, clip };
}
