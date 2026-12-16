// The visual state a layer or clip is drawn with (see
// composition-active-clips.ts): its opacity, Layout anchor, Transforms and
// Moves, and the visual values other effects name, read Global, then Layer,
// then Clip, so the most specific stack wins.

import type { SessionEffect, VisualState } from "./composition-active-clips.ts";
import {
  applyLayoutParameters,
  applyVisualParameters,
} from "./composition-active-clips-parameters.ts";
import { isOrderEffectName } from "./composition-order.ts";
import {
  isMoveEffectName,
  isTransformEffectName,
  type LayerMove,
  type LayerTransform,
  type MoveSource,
  parseLayerMove,
  parseLayerTransform,
  resolveMoveTransform,
} from "./composition-transform.ts";
import { isColorEffectName } from "./fill-paint.ts";
import { isMaskEffectName } from "./fx/effects/mask/mask.ts";
import {
  isOpacityEffectName,
  parseOpacity,
} from "./fx/effects/opacity/opacity.ts";
import { isAudioEffectName, isMidiEffectName } from "./fx-registry.ts";
import { isChainEffectName } from "./fx-shaders/registry.ts";
import { clipEffectTrackId } from "./fx-stack.ts";
import { isTextEffectName } from "./text-style.ts";

export const GROUP_TRACK_ID = "__group_main";

type TransformMotionDraft = {
  outer: LayerTransform[];
  inner: LayerTransform[];
};

type PlacedMove = {
  effectId: string;
  isLayer: boolean;
  move: LayerMove;
  transform: LayerTransform;
};

// What resolveVisualState gathers while it reads the stacks.
type VisualDraft = {
  state: VisualState;
  laneId: string;
  clipTrackId: string | undefined;
  clipProgress: number;
  layerMotion: TransformMotionDraft;
  clipMotion: TransformMotionDraft;
  moves: PlacedMove[];
  // What the layer's and the clip's Opacity effects multiply the opacity by.
  faded: number;
};

// Shader-chain effects render their own passes, the Color and Text effects
// only style fill and text clips, audio and MIDI effects (a Reverb's Mix,
// say) process sound, and Order arranges every layer at once and Mask reads
// another layer's pixels, which the compositor reads itself.
const NON_VISUAL_EFFECT_KINDS: readonly ((name: string) => boolean)[] = [
  isAudioEffectName,
  isMidiEffectName,
  isChainEffectName,
  isColorEffectName,
  isTextEffectName,
  isOrderEffectName,
  isMaskEffectName,
];

// Whether `effect` contributes nothing to the visual state: a bypassed
// effect, or one read elsewhere.
function contributesNothing(effect: SessionEffect) {
  return (
    effect.enabled === false ||
    NON_VISUAL_EFFECT_KINDS.some((isKind) => isKind(effect.effectName))
  );
}

// The effects with the clip's own stack moved last, so it overrides its
// layer's and the Global stack's.
function withClipStackLast(
  effects: SessionEffect[],
  clipTrackId: string | undefined,
) {
  return clipTrackId === undefined
    ? effects
    : [
        ...effects.filter((effect) => effect.trackId !== clipTrackId),
        ...effects.filter((effect) => effect.trackId === clipTrackId),
      ];
}

function appliesTo(draft: VisualDraft, trackId: string) {
  return (
    trackId === draft.laneId ||
    trackId === GROUP_TRACK_ID ||
    trackId === draft.clipTrackId
  );
}

// Transform is per layer or clip and read by its exact keys, which the
// name heuristics would misread ("PositionX" as an offset, and so on). The
// last enabled one in each stack wins.
function readTransform(draft: VisualDraft, effect: SessionEffect) {
  let motion: TransformMotionDraft | undefined;
  if (effect.trackId === draft.laneId) {
    draft.state.transform = parseLayerTransform(effect.parameters);
    motion = draft.layerMotion;
  } else if (effect.trackId === draft.clipTrackId) {
    draft.state.clipTransform = parseLayerTransform(effect.parameters);
    motion = draft.clipMotion;
  }
  // The Moves so far are outside the stack's Transform, which is this one
  // unless a later one replaces it.
  motion?.outer.push(...motion.inner.splice(0));
}

// A Move is a Transform at the clip's progress, nested in stack order with
// the stack's Transform: inside it when after it in the stack, and around
// it when before it. Each Move in a stack applies.
function readMove(draft: VisualDraft, effect: SessionEffect) {
  if (effect.trackId === GROUP_TRACK_ID) {
    return;
  }
  const isLayer = effect.trackId === draft.laneId;
  const hasTransform = isLayer
    ? draft.state.transform !== undefined
    : draft.state.clipTransform !== undefined;
  const motion = isLayer ? draft.layerMotion : draft.clipMotion;
  const move = parseLayerMove(effect.parameters);
  const transform = resolveMoveTransform(move, draft.clipProgress);
  (hasTransform ? motion.inner : motion.outer).push(transform);
  draft.moves.push({ effectId: effect.id, isLayer, move, transform });
}

function isLayoutEffectName(effectName: string) {
  return effectName.trim().toLowerCase().includes("layout");
}

// Layout is per layer or clip: the anchor comes only from the layer's own
// stack, or the clip's, which comes last and so overrides it.
function readLayout(draft: VisualDraft, effect: SessionEffect) {
  if (effect.trackId === draft.laneId || effect.trackId === draft.clipTrackId) {
    applyLayoutParameters(draft.state, effect.parameters);
  }
}

function readEffect(draft: VisualDraft, effect: SessionEffect) {
  const name = effect.effectName;
  if (isOpacityEffectName(name)) {
    // Each Opacity on the layer's or the clip's stack fades it further.
    if (effect.trackId !== GROUP_TRACK_ID) {
      draft.faded *= parseOpacity(effect.parameters);
    }
  } else if (isTransformEffectName(name)) {
    readTransform(draft, effect);
  } else if (isMoveEffectName(name)) {
    readMove(draft, effect);
  } else if (isLayoutEffectName(name)) {
    readLayout(draft, effect);
  } else {
    applyVisualParameters(draft.state, effect.parameters);
  }
}

function hasMotion(motion: TransformMotionDraft) {
  return motion.outer.length > 0 || motion.inner.length > 0;
}

// Where each Move sits. A later Transform moves the Moves before it outside
// it, so each Move's place is found once the stacks are read.
function moveSources(draft: VisualDraft) {
  return draft.moves.map<MoveSource>(
    ({ effectId, isLayer, move, transform }) => {
      const motion = isLayer ? draft.layerMotion : draft.clipMotion;
      const inner = motion.inner.indexOf(transform);
      return {
        effectId,
        stack: isLayer ? "layer" : "clip",
        slot: inner >= 0 ? "inner" : "outer",
        index: inner >= 0 ? inner : motion.outer.indexOf(transform),
        move,
      };
    },
  );
}

export function resolveVisualState(
  effects: SessionEffect[],
  laneId: string,
  // The clip's own stack, when the state is for a clip.
  clipId?: string,
  // How far through the clip the playhead is (0..1), for its Moves.
  clipProgress = 0,
): VisualState {
  const clipTrackId =
    clipId === undefined ? undefined : clipEffectTrackId(clipId);
  const draft: VisualDraft = {
    state: {
      opacity: 1,
      scale: 1,
      translateX: 0,
      translateY: 0,
      rotationDeg: 0,
      brightness: 0,
      contrast: 1,
      saturation: 1,
      layoutAnchor: "center",
    },
    laneId,
    clipTrackId,
    clipProgress,
    layerMotion: { outer: [], inner: [] },
    clipMotion: { outer: [], inner: [] },
    moves: [],
    faded: 1,
  };

  for (const effect of withClipStackLast(effects, clipTrackId)) {
    if (appliesTo(draft, effect.trackId) && !contributesNothing(effect)) {
      readEffect(draft, effect);
    }
  }

  const { state } = draft;
  state.opacity *= draft.faded;
  if (hasMotion(draft.layerMotion)) {
    state.motion = draft.layerMotion;
  }
  if (hasMotion(draft.clipMotion)) {
    state.clipMotion = draft.clipMotion;
  }
  const sources = moveSources(draft);
  if (sources.length) {
    state.moves = sources;
  }
  return state;
}
