// Lines an arrangement clip's content up with the arrangement and with the
// song time it was recorded at.

import type { AlsClip } from "./parse.ts";
import {
  createWarpMap,
  type TempoMap,
  type UnrolledClip,
  unrollClipLoop,
  type WarpMap,
} from "./time.ts";

export type ClipContent = {
  unrolled: UnrolledClip;
  warpMap: WarpMap | null;
  /**
   * Song seconds at which an audio clip's content position was recorded, or
   * `null` for a MIDI clip.
   */
  recordedAt: ((position: number) => number) | null;
  /** Song-time span over which the content the clip plays was recorded. */
  recordedSpan: [number, number] | null;
  /** Song-time span over which the clip's whole sample was recorded. */
  sampleSpan: [number, number] | null;
};

/**
 * How `clip`'s content lines up with the arrangement and with the song time
 * it was recorded at.
 *
 * Live warps an arrangement recording so its content beats are the song
 * beats it was recorded over, which a trimmed, moved or copied clip keeps.
 * Sample second 0 was therefore recorded at the song time of the beat its
 * warp map puts there, and every later sample second follows in real time.
 * An unwarped clip keeps no beat grid, so it is taken to play its content at
 * the song time it was recorded.
 */
export function clipContent(clip: AlsClip, tempoMap: TempoMap): ClipContent {
  const isAudio = clip.kind === "audio";
  const isWarped = !isAudio || clip.isWarped;
  const unrolled = unrollClipLoop(
    {
      ...clip.loop,
      currentStart: clip.currentStart,
      currentEnd: clip.currentEnd,
    },
    { isWarped, tempoMap },
  );
  const warpMap = isAudio ? tryWarpMap(clip) : null;
  const [first] = unrolled.segments;
  if (!isAudio || !first || (isWarped && !warpMap)) {
    return {
      unrolled,
      warpMap,
      recordedAt: null,
      recordedSpan: null,
      sampleSpan: null,
    };
  }

  // Song seconds at which sample second 0 was recorded.
  let origin: number;
  let recordedAt: (position: number) => number;
  if (warpMap && isWarped) {
    origin = tempoMap.beatsToSeconds(warpMap.sampleSecToBeat(0));
    recordedAt = (position) => origin + warpMap.beatToSampleSec(position);
  } else {
    origin =
      tempoMap.beatsToSeconds(first.arrStartBeat) - first.contentStartBeat;
    recordedAt = (position) => origin + position;
  }
  const sampleDuration = clip.sample
    ? clip.sample.defaultDuration / clip.sample.defaultSampleRate
    : Number.NaN;
  // Warped content advances one beat per arrangement beat, unwarped content
  // one second per arrangement second.
  const contentEnd = (segment: (typeof unrolled.segments)[number]) =>
    segment.contentStartBeat +
    (isWarped
      ? segment.arrEndBeat - segment.arrStartBeat
      : tempoMap.beatsToSeconds(segment.arrEndBeat) -
        tempoMap.beatsToSeconds(segment.arrStartBeat));
  const starts = unrolled.segments.map((segment) =>
    recordedAt(segment.contentStartBeat),
  );
  const ends = unrolled.segments.map((segment) =>
    recordedAt(contentEnd(segment)),
  );
  return {
    unrolled,
    warpMap,
    recordedAt,
    recordedSpan: [Math.min(...starts), Math.max(...ends)],
    sampleSpan:
      Number.isFinite(sampleDuration) && sampleDuration > 0
        ? [origin, origin + sampleDuration]
        : null,
  };
}

/** The clip's warp map, or `null` when a warped clip lacks usable markers. */
function tryWarpMap(clip: AlsClip) {
  try {
    return createWarpMap(clip.warpMarkers, clip.isWarped);
  } catch {
    return null;
  }
}
