// Reading back the zvid-only fields a `.zvd` project's session was saved
// with (see session-save.ts). Session files are unchecked JSON, so every
// reader skips malformed fields and entries.

import type { SavedMediaRange } from "./media-range.ts";
import type { ProjectLayerClip, ProjectSession } from "./session.ts";
import { readClipTime } from "./session-clip-time.ts";
import {
  getClipTrackOffsetSeconds,
  type TrackContentSpan,
} from "./source-track-content.ts";

export const SOURCE_SPAN_ID_PREFIX = "source-";

function secondsToQuarters(seconds: number, bpm: number) {
  return (seconds * bpm) / 60;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

// The linear source position a warped clip's warp was saved anchored at, or
// `sourceSeconds`, where its source starts, when it has none.
export function readWarpAnchorSeconds(
  clip: NonNullable<ProjectSession["clips"]>[number],
  sourceSeconds: number,
) {
  return isFiniteNumber(clip.warpAnchorSeconds)
    ? clip.warpAnchorSeconds
    : sourceSeconds;
}

// Source track position minus song position, in seconds, for what
// `selection` shows: as saved, or from the slip older builds saved against
// one of `sourceSpans`, else 0. Malformed fields read as no offset.
export function readSelectionTrackOffset(
  selection: NonNullable<ProjectSession["selections"]>[number],
  sourceSpans: readonly TrackContentSpan[],
  bpm: number,
) {
  if (isFiniteNumber(selection.sourceTrackOffsetSeconds)) {
    return selection.sourceTrackOffsetSeconds;
  }
  const slip = readSelectionSlip(selection);
  return slip
    ? getClipTrackOffsetSeconds(
        { ...slip, sourceSpanOffsetSeconds: undefined },
        sourceSpans,
        bpm,
      )
    : 0;
}

export type SelectionSlip = {
  sourceSpanId: string;
  sourceOffsetSeconds: number;
};

// The source span and offset a slipped selection was saved with, or
// undefined for a selection that plays the span it falls in. Session files
// are unchecked JSON, so malformed fields read as no slip.
export function readSelectionSlip(
  selection: NonNullable<ProjectSession["selections"]>[number],
): SelectionSlip | undefined {
  const { sourceClipId: clipId, sourceOffsetSeconds } = selection;
  if (!isNonEmptyString(clipId) || !isFiniteNumber(sourceOffsetSeconds)) {
    return undefined;
  }
  return {
    sourceSpanId: `${SOURCE_SPAN_ID_PREFIX}${clipId}`,
    sourceOffsetSeconds,
  };
}

export type SessionLayerClip = {
  id: string;
  laneId: string;
  startQ: number;
  durationQ: number;
  selected: boolean;
};

function readLayerClips(
  entries: unknown,
  bpm: number,
  fps: number,
): SessionLayerClip[] {
  const clips: SessionLayerClip[] = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const clip = entry as Partial<ProjectLayerClip> | null;
    if (
      !isNonEmptyString(clip?.id) ||
      !isNonEmptyString(clip.mainTrackId) ||
      !isFiniteNumber(clip.frameStart) ||
      !isFiniteNumber(clip.frameEnd)
    ) {
      continue;
    }
    const time = readClipTime(
      {
        frameStart: clip.frameStart,
        frameEnd: clip.frameEnd,
        startBeats: clip.startBeats,
        durationBeats: clip.durationBeats,
      },
      bpm,
      fps,
    );
    clips.push({
      id: clip.id,
      laneId: clip.mainTrackId,
      startQ: time.startQ,
      durationQ: secondsToQuarters(time.durationSeconds, bpm),
      selected: clip.selected === true,
    });
  }
  return clips;
}

// The media In/Out points a session was saved with, skipping malformed entries.
export function readSessionMediaRanges(
  session: ProjectSession,
): SavedMediaRange[] {
  const ranges: SavedMediaRange[] = [];
  const entries: unknown = session.mediaRanges;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const range = entry as Partial<SavedMediaRange> | null;
    if (
      !isNonEmptyString(range?.path) ||
      !isFiniteNumber(range.inSeconds) ||
      !isFiniteNumber(range.outSeconds)
    ) {
      continue;
    }
    if (range.inSeconds < 0 || range.outSeconds <= range.inSeconds) {
      continue;
    }
    ranges.push({
      path: range.path,
      inSeconds: range.inSeconds,
      outSeconds: range.outSeconds,
    });
  }
  return ranges;
}

// The fill clips a session was saved with, skipping malformed entries.
export function readSessionFills(
  session: ProjectSession,
  bpm: number,
  fps: number,
): SessionLayerClip[] {
  return readLayerClips(session.fills, bpm, fps);
}

// The text clips a session was saved with, skipping malformed entries.
export function readSessionTexts(
  session: ProjectSession,
  bpm: number,
  fps: number,
): SessionLayerClip[] {
  return readLayerClips(session.texts, bpm, fps);
}

// The FX clips a session was saved with, skipping malformed entries.
export function readSessionFxClips(
  session: ProjectSession,
  bpm: number,
  fps: number,
): SessionLayerClip[] {
  return readLayerClips(session.fxClips, bpm, fps);
}
