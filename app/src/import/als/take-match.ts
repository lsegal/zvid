// Picks the capture-device recording each arranged clip of a Live set plays.

import type { ClipContent } from "./clip-content.ts";
import type {
  AlsClip,
  AlsTrack,
  CaptureDeviceKind,
  LayersRecording,
  ZvidCaptureState,
  ZvidCaptureTake,
} from "./parse.ts";
import type { TempoMap } from "./time.ts";

type TakeMatcher = (
  recordings: readonly LayersRecording[],
  clip: AlsClip,
  content: ClipContent,
  tempoMap: TempoMap,
) => LayersRecording | undefined;

/** How each capture device picks the recording an arranged clip plays. */
export const TAKE_MATCHERS: Record<CaptureDeviceKind, TakeMatcher> = {
  // Layers Record kept one recording per track that mattered: the last.
  "layers-record": (recordings) => recordings.at(-1),
  // An audio clip plays the take its content was recorded in, wherever the
  // clip was moved, trimmed or copied to since. Where takes overlap, the one
  // its sample was recorded with wins, so clips sharing a sample share a
  // take. A MIDI clip has no recorded content, so it plays the take under it.
  "zvid-capture": (recordings, clip, content, tempoMap) =>
    matchZvidTake(
      recordings as readonly ZvidCaptureTake[],
      ...(content.recordedSpan ?? [
        tempoMap.beatsToSeconds(clip.currentStart),
        tempoMap.beatsToSeconds(clip.currentEnd),
      ]),
      content.sampleSpan ?? undefined,
    ),
};

export function captureDevice(track: AlsTrack): CaptureDeviceKind {
  return track.captureDevice ?? "layers-record";
}

export function zvidState(track: AlsTrack): ZvidCaptureState | null {
  return captureDevice(track) === "zvid-capture"
    ? (track.layers as ZvidCaptureState | null)
    : null;
}

export function isAnchored(take: ZvidCaptureTake) {
  return (
    take.transportStartSec !== null && Number.isFinite(take.transportStartSec)
  );
}

/**
 * The recordings a track can place on the timeline, one source-track entry
 * each. Unanchored ZVID Capture takes have no song position, so they are left
 * out.
 */
export function trackRecordings(track: AlsTrack): LayersRecording[] {
  const zvid = zvidState(track);
  return zvid
    ? zvid.recordings.filter(isAnchored)
    : (track.layers?.recordings ?? []);
}

/**
 * The anchored take whose `[transportStartSec, transportStartSec +
 * durationSec)` span overlaps the song-time span `[startSec, endSec)` the
 * most, preferring the latest `createdAt` on a tie. `undefined` when no
 * take overlaps it.
 *
 * With `sampleSpan`, the song-time span a clip's whole sample was recorded
 * over, the overlapping take that best fits the sample wins instead: the one
 * sharing the most of the sample's span with it, less the time only one of
 * the two covers. Several takes can start at the same song time, and this
 * picks the one whose length matches the sample's.
 */
export function matchZvidTake<T extends ZvidCaptureTake>(
  takes: readonly T[],
  startSec: number,
  endSec: number,
  sampleSpan?: readonly [number, number],
): T | undefined {
  const spanOf = (take: T) => {
    const takeStart = take.transportStartSec as number;
    return [takeStart, takeStart + Math.max(0, take.durationSec || 0)];
  };
  const overlap = (take: T, start: number, end: number) => {
    const [takeStart, takeEnd] = spanOf(take);
    return Math.min(end, takeEnd) - Math.max(start, takeStart);
  };
  const score = (take: T) => {
    if (!sampleSpan) return overlap(take, startSec, endSec);
    const [sampleStart, sampleEnd] = sampleSpan;
    const [takeStart, takeEnd] = spanOf(take);
    const shared = overlap(take, sampleStart, sampleEnd);
    const union =
      Math.max(sampleEnd, takeEnd) - Math.min(sampleStart, takeStart);
    return shared - (union - Math.max(0, shared));
  };

  let best: { take: T; score: number; createdAt: number } | undefined;
  for (const take of takes) {
    if (!isAnchored(take) || !(overlap(take, startSec, endSec) > 0)) continue;
    const createdAt = Date.parse(take.createdAt);
    const candidate = {
      take,
      score: score(take),
      createdAt: Number.isNaN(createdAt) ? -Infinity : createdAt,
    };
    if (
      !best ||
      candidate.score > best.score ||
      (candidate.score === best.score && candidate.createdAt > best.createdAt)
    ) {
      best = candidate;
    }
  }
  return best?.take;
}
