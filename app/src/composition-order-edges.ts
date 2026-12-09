// The ends of a clip an animated Order doesn't slide its layer in or out at.
// The Order's slides show a layer's slot entering and leaving the
// arrangement, so they skip the ends where the slot never actually leaves:
// a cut to another clip on the same layer, and the clips a Transition blends
// between, whose comps it already crossfades.
import type {
  ArrangementClip,
  MediaItem,
} from "./composition-active-clips.ts";
import {
  quartersToSeconds,
  transitionCompTimings,
} from "./composition-clip-timing.ts";
import type { SessionEdges } from "./fx-animation-clip.ts";

type ClipSpan = { startFrame: number; endFrame: number };

// When `clip` starts and ends, in whole frames at `fps`: a piece of a layer
// clip spans the whole clip, as its slides do.
function clipFrameSpan(
  clip: ArrangementClip,
  bpm: number,
  fps: number,
): ClipSpan {
  const frame = (seconds: number) => Math.round(seconds * Math.max(1, fps));
  const startSeconds = quartersToSeconds(
    clip.layerClipStartQ ?? clip.startQ,
    bpm,
  );
  const durationSeconds = clip.layerClipDurationSeconds ?? clip.durationSeconds;
  return {
    startFrame: frame(startSeconds),
    endFrame: frame(startSeconds + durationSeconds),
  };
}

/**
 * For each clip among `clips`, the ends an animated Order skips: its
 * `sessionEdges`, and also
 * - a start another clip on its layer runs up to or across, and an end
 *   another clip on its layer runs on from, compared in whole frames at
 *   `fps`;
 * - the end of a clip in one of `transitions`' comp A (outgoing) that comes
 *   while the Transition runs, and the start of a clip in its comp B
 *   (incoming) that does.
 * The arrangement-wide work is done once, so the result is meant to be
 * reused for every clip drawn at a playhead.
 */
export function orderSlideEdges(
  clips: readonly ArrangementClip[],
  mediaById: Map<string, MediaItem>,
  bpm: number,
  lanePriority: Map<string, number>,
  transitions: readonly ArrangementClip[],
  fps: number,
) {
  const spansByLane = new Map<string, { id: string; span: ClipSpan }[]>();
  for (const clip of clips) {
    if (clip.kind === "fx") {
      continue;
    }
    const lane = spansByLane.get(clip.laneId) ?? [];
    lane.push({ id: clip.id, span: clipFrameSpan(clip, bpm, fps) });
    spansByLane.set(clip.laneId, lane);
  }

  const heldStarts = new Set<string>();
  const heldEnds = new Set<string>();
  for (const transition of transitions) {
    const window = clipFrameSpan(transition, bpm, fps);
    const { outgoing, incoming } = transitionCompTimings(
      clips as ArrangementClip[],
      mediaById,
      transition,
      bpm,
      lanePriority,
    );
    for (const { clip } of outgoing) {
      const { endFrame } = clipFrameSpan(clip, bpm, fps);
      if (endFrame > window.startFrame && endFrame <= window.endFrame) {
        heldEnds.add(clip.id);
      }
    }
    for (const { clip } of incoming) {
      const { startFrame } = clipFrameSpan(clip, bpm, fps);
      if (startFrame >= window.startFrame && startFrame < window.endFrame) {
        heldStarts.add(clip.id);
      }
    }
  }

  return (clip: ArrangementClip, sessionEdges: SessionEdges): SessionEdges => {
    const { startFrame, endFrame } = clipFrameSpan(clip, bpm, fps);
    // Pieces of one layer clip share its span, so they never count as each
    // other's neighbors.
    const neighbors = (spansByLane.get(clip.laneId) ?? []).filter(
      ({ id, span }) =>
        id !== clip.id &&
        (span.startFrame !== startFrame || span.endFrame !== endFrame),
    );
    return {
      atStart:
        sessionEdges.atStart ||
        heldStarts.has(clip.id) ||
        neighbors.some(
          ({ span }) =>
            span.startFrame < startFrame && span.endFrame >= startFrame,
        ),
      atEnd:
        sessionEdges.atEnd ||
        heldEnds.has(clip.id) ||
        neighbors.some(
          ({ span }) => span.startFrame <= endFrame && span.endFrame > endFrame,
        ),
    };
  };
}
