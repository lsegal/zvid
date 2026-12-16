// The ends of a clip where the clip next to it on its layer carries on the
// same shot: the pieces Split leaves behind, or clips laid end to end that
// show the same thing. Clip-mode animations skip those ends, as they skip
// the session's, so a Split never dips the picture where nothing was cut.
import type { ArrangementClip } from "./composition-active-clips.ts";
import { quartersToSeconds } from "./composition-clip-timing.ts";
import { type EffectIndex, stackEffects } from "./composition-effect-index.ts";
import type { SessionEdges } from "./fx-animation-clip.ts";
import { clipEffectTrackId } from "./fx-stack.ts";

type ContinuityClip = Pick<
  ArrangementClip,
  | "id"
  | "kind"
  | "sourceTrackId"
  | "laneId"
  | "mediaPath"
  | "mediaId"
  | "startQ"
  | "durationSeconds"
  | "sourceOffsetSeconds"
  | "warp"
  | "hidden"
  | "layerClipStartQ"
  | "layerClipDurationSeconds"
>;

type ContinuityEffect = {
  trackId: string;
  effectName: string;
  enabled?: boolean;
  parameters: readonly { key: string; value: string }[];
  animation?: unknown;
  modulation?: unknown;
};

const OFFSET_EPSILON_SECONDS = 1e-6;

// Whether two clips show the same content, as the pieces of a split clip
// do: the same thing drawn, with each song second at the same source time.
function sameContent(left: ContinuityClip, right: ContinuityClip) {
  return sameSource(left, right) && sameSourceTiming(left, right);
}

// Whether two clips draw the same thing: the same kind, source and media,
// both shown or both hidden.
function sameSource(left: ContinuityClip, right: ContinuityClip) {
  if (
    left.kind !== right.kind ||
    left.sourceTrackId !== right.sourceTrackId
  ) {
    return false;
  }
  return (
    left.mediaPath === right.mediaPath &&
    left.mediaId === right.mediaId &&
    Boolean(left.hidden) === Boolean(right.hidden)
  );
}

// Whether each song second maps to the same source time in both clips.
function sameSourceTiming(left: ContinuityClip, right: ContinuityClip) {
  return (
    Math.abs(left.sourceOffsetSeconds - right.sourceOffsetSeconds) <
      OFFSET_EPSILON_SECONDS &&
    JSON.stringify(left.warp ?? null) === JSON.stringify(right.warp ?? null)
  );
}

function effectKey(effect: ContinuityEffect) {
  return JSON.stringify([
    effect.effectName,
    effect.enabled !== false,
    effect.parameters.map(({ key, value }) => [key, value]),
    effect.animation ?? null,
    effect.modulation ?? null,
  ]);
}

// Whether two clips' own stacks are the same effects set the same way.
function sameStack<T extends ContinuityEffect>(
  index: EffectIndex<T>,
  leftId: string,
  rightId: string,
) {
  const left = stackEffects(index, clipEffectTrackId(leftId));
  const right = stackEffects(index, clipEffectTrackId(rightId));
  return (
    left.length === right.length &&
    left.every((effect, at) => effectKey(effect) === effectKey(right[at]))
  );
}

type LayerClip<C> = {
  startFrame: number;
  endFrame: number;
  // The pieces at the clip's ends: a media layer clip renders as one piece
  // per source clip in its window, all with the layer clip's id.
  first: C;
  last: C;
};

/**
 * For each clip among `clips`, the ends where the clip next to it on its
 * layer, compared in whole frames at `fps`, continues it: it shows the same
 * content at the same source time, with the same effects on its own stack.
 * Pieces of one layer clip count as that clip. The arrangement-wide work
 * is done once, so the result is meant to be reused for every clip drawn
 * at a playhead.
 */
export function clipContinuityEdges<
  C extends ContinuityClip,
  T extends ContinuityEffect,
>(
  clips: readonly C[],
  effectIndex: EffectIndex<T>,
  bpm: number,
  fps: number,
): (clip: Pick<ContinuityClip, "id">) => SessionEdges {
  const frame = (seconds: number) => Math.round(seconds * Math.max(1, fps));
  const byId = new Map<string, LayerClip<C>>();
  for (const clip of clips) {
    const layerStartQ = clip.layerClipStartQ ?? clip.startQ;
    const layerDuration = clip.layerClipDurationSeconds ?? clip.durationSeconds;
    const pieceStart = quartersToSeconds(clip.startQ, bpm);
    const entry = byId.get(clip.id);
    if (!entry) {
      const startSeconds = quartersToSeconds(layerStartQ, bpm);
      byId.set(clip.id, {
        startFrame: frame(startSeconds),
        endFrame: frame(startSeconds + layerDuration),
        first: clip,
        last: clip,
      });
      continue;
    }
    if (pieceStart < quartersToSeconds(entry.first.startQ, bpm)) {
      entry.first = clip;
    }
    if (
      pieceStart + clip.durationSeconds >
      quartersToSeconds(entry.last.startQ, bpm) + entry.last.durationSeconds
    ) {
      entry.last = clip;
    }
  }

  // Each layer's clips by the frame they start on.
  const startsByLane = new Map<string, Map<number, string[]>>();
  for (const [id, { startFrame, first }] of byId) {
    const starts = startsByLane.get(first.laneId) ?? new Map();
    starts.set(startFrame, [...(starts.get(startFrame) ?? []), id]);
    startsByLane.set(first.laneId, starts);
  }

  const continuesInto = new Set<string>();
  const continuesFrom = new Set<string>();
  for (const [id, { endFrame, last, startFrame }] of byId) {
    if (endFrame <= startFrame) {
      continue;
    }
    for (const nextId of startsByLane.get(last.laneId)?.get(endFrame) ?? []) {
      const next = byId.get(nextId);
      if (
        next &&
        nextId !== id &&
        sameContent(last, next.first) &&
        sameStack(effectIndex, id, nextId)
      ) {
        continuesInto.add(id);
        continuesFrom.add(nextId);
      }
    }
  }

  return (clip) => ({
    atStart: continuesFrom.has(clip.id),
    atEnd: continuesInto.has(clip.id),
  });
}

// `edges` with the ends of `continued` added.
export function withContinuedEdges(
  edges: SessionEdges,
  continued: SessionEdges,
): SessionEdges {
  return {
    atStart: edges.atStart || continued.atStart,
    atEnd: edges.atEnd || continued.atEnd,
  };
}
