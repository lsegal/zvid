// Works out which clips the compositor draws at a playhead: at most one clip
// per lane under the playhead whose media is online, in lane order, with the
// source time, visual state and effect chain each one is drawn with. Fill
// and text clips have no media and are always drawable, painted by a Color
// effect or styled by a Text effect. FX clips have no media either: they draw
// nothing and instead apply their own clip stack to what is beneath them.
//
// Effects come from three stacks, resolved Global -> Layer -> Clip: the
// clip's own stack (`clip:<clipId>`), its layer's stack and the Global
// stack. A media clip's own stack starts with its source's (see
// composition-source-effects.ts). A clip is rendered in this order (preview and export alike):
//
//   1. its source: the media frame, the fill's paint or the text raster;
//      content effects (Text, Color) on the clip win over the layer's;
//   2. the clip's shader-chain effects (Colorize, Pixelate, ...), in stack
//      order, on the clip's framed pixels;
//   3. the layer's shader-chain effects, in stack order, on the result;
//   4. geometry: the clip's Transform places the clip inside its layer's
//      box, and the layer's Transform then places that box (the Layout
//      anchor is the layer's own). Moves are Transforms animated over each
//      clip's progress, nested with their stack's Transform in stack order;
//   5. compositing by the Global Order, then the Global chain on the whole
//      composite.
//
// An FX clip draws nothing and takes no Order slot. Its own stack's chain
// runs on the composite of the layers beneath it (higher-numbered layers),
// within the canvas or the box its Transforms move the canvas to, before the
// layers above it are drawn. An Order on its stack arranges those layers
// inside that box first, in place of the Global Order (the nearest such FX
// clip above a layer wins); the rest of its chain then runs on the result.
//
// A Mask on the clip's or its layer's stack multiplies what the clip draws
// by the alpha its Target layer draws at each canvas pixel, or by 1 minus
// it when Subtractive (see fx/effects/mask/mask.ts).
//
// Other visual parameters (opacity and the like) read Global, then Layer,
// then Clip, so the most specific stack wins.
import type { ClipWarp } from "./clip-warp.ts";
import { clamp } from "./composition-active-clips-parameters.ts";
import {
  GROUP_TRACK_ID,
  resolveVisualState,
} from "./composition-active-clips-visual.ts";
import {
  computeActiveClipTimings,
  quartersToSeconds,
  type RetimeBlend,
  transitionCompTimings,
} from "./composition-clip-timing.ts";
import {
  clipStackEffects,
  type EffectIndex,
  indexEffects,
  isEffectIndex,
} from "./composition-effect-index.ts";
import type { TransitionComps } from "./composition-layout.ts";
import {
  type CompositionOrder,
  findOrderEffect,
  type OrderSlide,
  parseCompositionOrder,
  Z_ORDER_COMPOSITION,
} from "./composition-order.ts";
import { orderSlideEdges } from "./composition-order-edges.ts";
import { getCompositionEndQ } from "./composition-progress.ts";
import { findClipRetimes } from "./composition-retime.ts";
import { withInheritedSourceEffects } from "./composition-source-effects.ts";
import {
  clipContinuityEdges,
  withContinuedEdges,
} from "./composition-split-edges.ts";
import type {
  LayerTransform,
  MoveSource,
  TransformMotion,
} from "./composition-transform.ts";
import {
  findTransitionClips,
  resolveClipTransition,
} from "./composition-transition.ts";
import { type FillPaint, resolveFillPaint } from "./fill-paint.ts";
import { findLayerMask, type LayerMask } from "./fx/effects/mask/mask.ts";
import type { TransitionSettings } from "./fx/effects/transition/transition.ts";
import {
  type AnimationClipContext,
  reactsToAudio,
  resolveAnimatedEffects,
  withPlacedOnsets,
} from "./fx-animation.ts";
import {
  clipSessionEdges,
  resolveOrderSlide,
  type SessionEdges,
} from "./fx-animation-clip.ts";
import type { EffectAnimation } from "./fx-animation-defaults.ts";
import type { AudioBands } from "./fx-shaders/audio-bands.ts";
import {
  type EffectChainStep,
  resolveEffectChain,
} from "./fx-shaders/registry.ts";
import { clipEffectTrackId } from "./fx-stack.ts";
import { resolveTextStyle, type TextStyle } from "./text-style.ts";
import type { MeterSignature } from "./timeline-format.ts";

export type MediaKind = "video" | "audio" | "image" | "lut";

export type MediaItem = {
  id: string;
  name: string;
  kind: MediaKind;
  durationSeconds: number;
  width?: number;
  height?: number;
  // A video's frame rate, when its analysis read one.
  fps?: number;
  hasAudio: boolean;
  hasVideo: boolean;
  previewUrl: string;
};

export type Lane = {
  id: string;
  name: string;
  colorIndex: number;
  fxEnabled?: boolean;
};

export type ArrangementClip = {
  id: string;
  // "fill", "text" or "fx" for a media-less fill, text or FX clip; media
  // clips leave it unset.
  kind?: "fill" | "text" | "fx";
  sourceTrackId: string;
  laneId: string;
  label: string;
  mediaPath: string;
  mediaId?: string;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  sourceOffsetSeconds: number;
  sourceWindowStartSeconds: number;
  sourceWindowEndSeconds: number;
  // Present when the clip's source follows warp markers instead of playing
  // at 1×.
  warp?: ClipWarp;
  // See retime-anchor.ts.
  retimeAnchorOffsetSeconds?: number;
  tint: string;
  accent: string;
  // Set when this is one piece of a layer clip (see render-clips.ts): the
  // whole clip's timing, which its animations run over.
  layerClipStartQ?: number;
  layerClipDurationSeconds?: number;
  // Set when the clip's layer is hidden (see render-clips.ts): it draws
  // nothing and takes no Order slot, but still draws into the mask of a
  // layer whose Mask targets its layer.
  hidden?: boolean;
};

export type SessionEffect = {
  id: string;
  trackId: string;
  effectName: string;
  parameters: Array<{
    key: string;
    value: string;
    numericValue?: number;
  }>;
  enabled?: boolean;
  animation?: EffectAnimation;
};

export type VisualState = {
  opacity: number;
  scale: number;
  translateX: number;
  translateY: number;
  rotationDeg: number;
  brightness: number;
  contrast: number;
  saturation: number;
  layoutAnchor: "top" | "center" | "bottom";
  // Set only when the layer's own stack has an enabled Transform.
  transform?: LayerTransform;
  // Set only when the clip's own stack has an enabled Transform. It places
  // the clip inside the layer's transformed box.
  clipTransform?: LayerTransform;
  // Set only when the layer's (`motion`) or the clip's own (`clipMotion`)
  // stack has an enabled Move: its Moves at the clip's progress, around and
  // inside that stack's Transform.
  motion?: TransformMotion;
  clipMotion?: TransformMotion;
  // Where each of those Moves sits, set only when there are any.
  moves?: MoveSource[];
};

export type ActiveClip = {
  clip: ArrangementClip;
  media: MediaItem;
  // The media element this clip is drawn from. Clips that share a media at
  // the same playhead each get their own element, since one element can only
  // show one time.
  sourceKey: string;
  mediaTime: number;
  // Source seconds per song second at the playhead: 1 unless warped.
  playbackRate: number;
  isInBounds: boolean;
  laneRank: number;
  clipProgress: number;
  // The clip's ends on the session's, and those where the next clip on its
  // layer continues it (see clipContinuityEdges), which Clip-mode
  // animations skip.
  sessionEdges: SessionEdges;
  // Those and the ends an animated Order doesn't slide the clip's layer at:
  // cuts on its layer and Transitions (see orderSlideEdges).
  orderEdges: SessionEdges;
  visual: VisualState;
  // The clip's chain steps, then its layer's.
  effectChain: EffectChainStep[];
  // Set for fill clips, which draw this paint instead of a media element.
  fill?: FillPaint;
  // Set for text clips, which draw this text instead of a media element.
  text?: TextStyle;
  // Set for FX clips, which draw nothing and instead run `effectChain` on
  // the composite beneath them.
  fx?: true;
  // Set for FX clips with an enabled Order, which arranges the layers
  // beneath them.
  order?: CompositionOrder;
  // Set for FX clips with an enabled Transition, which blends from the
  // clips beneath them at their start to those at their end.
  transition?: TransitionSettings & TransitionComps;
  // Set for a clip a Transition draws while it isn't under the playhead,
  // held on its last or first frame.
  held?: true;
  // Set for a clip a Retime blends: the next source frame, which its own
  // frame is crossfaded toward.
  blend?: RetimeBlend;
  // Set for a clip a Retime plays at another speed, which draws from media
  // elements of its own rather than the mixer's.
  retimed?: true;
  // Set for clips whose layer or own stack has an enabled Mask with a
  // Target: the layer whose drawn pixels show or hide this one.
  mask?: LayerMask;
};

export { GROUP_TRACK_ID, resolveVisualState };

// The frame rate of a session that doesn't say.
export const DEFAULT_FPS = 30;

export { quartersToSeconds };

// Whether `effect` needs the audio mix's bands. Only Reactive animations
// follow them; shader passes never read the mix (see EffectContext).
export function effectUsesAudio(effect: SessionEffect) {
  return effect.enabled !== false && reactsToAudio(effect);
}

// The analyser the preview measures the mix through: none while no effect
// reacts to it, so a session without such effects analyzes no audio.
export function liveBandsAnalyser<T>(
  effects: readonly SessionEffect[],
  analyser: T | null,
) {
  return effects.some(effectUsesAudio) ? analyser : null;
}

export function computeActiveClips(
  clips: ArrangementClip[],
  mediaById: Map<string, MediaItem>,
  playheadQ: number,
  bpm: number,
  lanePriority: Map<string, number>,
  // The session's effects, or them indexed once per state change.
  sessionEffects: SessionEffect[] | EffectIndex<SessionEffect>,
  // The session's frame rate, which animation timings are counted in.
  fps = DEFAULT_FPS,
  // The audio mix at this frame, for effects that react to it.
  audio?: AudioBands,
  // The session's length (Live's loop end or the last clip end from an
  // import), as the wand and export use it. Without one the session ends
  // with its last clip.
  projectDurationFrames?: number,
  // The session's time signature, which synced LFO animations follow.
  signature?: MeterSignature,
): ActiveClip[] {
  const effectIndex = isEffectIndex(sessionEffects)
    ? sessionEffects
    : indexEffects(sessionEffects);
  const sessionEndSeconds =
    projectDurationFrames && projectDurationFrames > 0 && fps > 0
      ? projectDurationFrames / fps
      : quartersToSeconds(getCompositionEndQ(clips, bpm), bpm);

  // Shared by every clip, so the frame's hits are placed once.
  const frameContext = withPlacedOnsets({
    playheadQ,
    bpm,
    fps,
    audio,
    signature,
  });
  const transitions = findTransitionClips(clips, effectIndex);
  const orderEdgesOf = orderSlideEdges(
    clips,
    mediaById,
    bpm,
    lanePriority,
    transitions,
    fps,
  );
  const continuityOf = clipContinuityEdges(clips, effectIndex, bpm, fps);
  return computeActiveClipTimings(
    clips,
    mediaById,
    playheadQ,
    bpm,
    lanePriority,
    transitions,
    findClipRetimes(clips, effectIndex, fps),
  ).map<ActiveClip>((timing) => {
    const { clip } = timing;
    const animationTiming = getAnimationTiming(clip);
    // A split clip's pieces don't animate where one continues the other.
    const sessionEdges = withContinuedEdges(
      clipSessionEdges(
        quartersToSeconds(animationTiming.startQ, bpm),
        animationTiming.durationSeconds,
        sessionEndSeconds,
        fps,
      ),
      continuityOf(clip),
    );
    const clipContext = animationClipContext(
      clip,
      playheadQ,
      bpm,
      sessionEdges,
    );
    const clipProgress = clipContext.progress;
    const clipTrackId = clipEffectTrackId(clip.id);
    // The parameters the clip's stacks are drawn with for this clip and
    // frame, so a layer or Global effect animates with each clip on its own.
    // Other clips' and layers' stacks never apply to it.
    const effects = withInheritedSourceEffects(
      resolveAnimatedEffects(
        clipStackEffects(effectIndex, clip.laneId, clipTrackId),
        clipContext,
        frameContext,
      ),
      effectIndex,
      clip,
      frameContext,
      sessionEndSeconds,
    );
    const resolved = {
      ...timing,
      clipProgress,
      sessionEdges,
      orderEdges: orderEdgesOf(clip, sessionEdges),
      visual: resolveVisualState(effects, clip.laneId, clip.id, clipProgress),
    };
    if (clip.kind === "fx") {
      // Only the FX clip's own stack adjusts what is beneath it, so an FX
      // clip without effects changes nothing.
      const transition = resolveClipTransition(
        effects,
        clipTrackId,
        fps,
        clipContext.elapsedSeconds,
        clipContext.durationSeconds,
        () => transitionCompTimings(clips, mediaById, clip, bpm, lanePriority),
      );
      // A Mask on its own stack limits where its effects apply.
      const mask = findLayerMask(
        effects.filter((effect) => effect.trackId === clipTrackId),
        clip.laneId,
        clipTrackId,
      );
      return {
        ...resolved,
        effectChain: resolveEffectChain(effects, clipTrackId),
        fx: true,
        ...(mask ? { mask } : {}),
        ...(transition ? { transition } : {}),
        ...withOrder(
          findAnimatedOrder(effects, clipTrackId, fps, {
            elapsedSeconds: clipContext.elapsedSeconds,
            remainingSeconds:
              clipContext.durationSeconds - clipContext.elapsedSeconds,
          }),
        ),
      };
    }

    const mask = findLayerMask(effects, clip.laneId, clipTrackId);
    return {
      ...resolved,
      effectChain: resolveClipEffectChain(effects, clip),
      ...(mask ? { mask } : {}),
      ...(clip.kind === "text"
        ? { text: resolveTextStyle(effects, clip.laneId, clipTrackId) }
        : clip.kind === "fill"
          ? { fill: resolveFillPaint(effects, clip.laneId, clipTrackId) }
          : {}),
    };
  });
}

// When `clip` starts and how long it lasts as its animations see it: a
// piece of a layer clip animates over the whole clip.
function getAnimationTiming(
  clip: Pick<
    ArrangementClip,
    | "startQ"
    | "durationSeconds"
    | "layerClipStartQ"
    | "layerClipDurationSeconds"
  >,
) {
  return {
    startQ: clip.layerClipStartQ ?? clip.startQ,
    durationSeconds: clip.layerClipDurationSeconds ?? clip.durationSeconds,
  };
}

function animationClipContext(
  clip: ArrangementClip,
  playheadQ: number,
  bpm: number,
  sessionEdges?: SessionEdges,
): AnimationClipContext {
  const { startQ, durationSeconds } = getAnimationTiming(clip);
  const elapsedSeconds = quartersToSeconds(playheadQ - startQ, bpm);
  return {
    clipId: clip.id,
    laneId: clip.laneId,
    progress:
      durationSeconds > 0 ? clamp(elapsedSeconds / durationSeconds, 0, 1) : 0,
    elapsedSeconds,
    durationSeconds,
    sessionEdges,
  };
}

// The effects whole-frame work is drawn with: the Global chain (Zoom & Pan
// among it) and the Global Order act on every layer at once, so they animate
// with the topmost active clip, the first of `activeClips`. With no active
// clip they are drawn as set.
export function resolveFrameEffects<T extends SessionEffect>(
  effects: T[],
  activeClips: readonly (Pick<ActiveClip, "clip"> &
    Partial<Pick<ActiveClip, "sessionEdges">>)[],
  playheadQ: number,
  bpm: number,
  fps = DEFAULT_FPS,
  signature?: MeterSignature,
): T[] {
  const topmost = activeClips[0];
  return topmost
    ? resolveAnimatedEffects(
        effects,
        animationClipContext(
          topmost.clip,
          playheadQ,
          bpm,
          topmost.sessionEdges,
        ),
        { playheadQ, bpm, fps, signature },
      )
    : effects;
}

// The arrangement the last enabled Order effect on the `trackId` stack
// sets, with the slides its Clip-mode animation gives the layers at `fps`,
// or undefined when the stack has none. `window` is the FX clip's the Order
// is on: its clips only slide while it is active.
export function findAnimatedOrder(
  effects: readonly SessionEffect[],
  trackId: string,
  fps = DEFAULT_FPS,
  window?: OrderSlide["window"],
): CompositionOrder | undefined {
  const effect = findOrderEffect(effects, trackId);
  if (!effect) {
    return undefined;
  }
  const order = parseCompositionOrder(effect.parameters);
  const slide = resolveOrderSlide(effect.animation, fps, window);
  return slide ? { ...order, slide } : order;
}

// The arrangement the compositor uses: the Global Order, animated, or the
// z-order overlay when there is none.
export function resolveAnimatedOrder(
  effects: readonly SessionEffect[],
  globalTrackId: string,
  fps = DEFAULT_FPS,
): CompositionOrder {
  return findAnimatedOrder(effects, globalTrackId, fps) ?? Z_ORDER_COMPOSITION;
}

function withOrder(order: CompositionOrder | undefined) {
  return order ? { order } : {};
}

// The chain a clip is drawn with: its own stack's steps first, on the clip's
// pixels, then its layer's.
export function resolveClipEffectChain(
  effects: SessionEffect[],
  clip: Pick<ArrangementClip, "id" | "laneId">,
): EffectChainStep[] {
  return [
    ...resolveEffectChain(effects, clipEffectTrackId(clip.id)),
    ...resolveEffectChain(effects, clip.laneId),
  ];
}
