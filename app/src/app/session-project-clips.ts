// The layers, source tracks and clips sessionToProject reads from a session
// (see session-project.ts).

import { createClipWarp } from "../clip-warp.ts";
import { createFillClip } from "../fill-clip.ts";
import { createFxClip } from "../fx-clip.ts";
import type { MediaItem } from "../media.ts";
import { readMidiNotes } from "../midi-clip.ts";
import { readMidiTimeline } from "../midi-clip-timeline.ts";
import { readRetimeAnchor } from "../retime-anchor.ts";
import { clipSourceFrame, type ProjectSession } from "../session.ts";
import { readClipTime } from "../session-clip-time.ts";
import {
  readSelectionTrackOffset,
  readSessionFills,
  readSessionFxClips,
  readSessionTexts,
  readWarpAnchorSeconds,
} from "../session-save.ts";
import { sessionSourceTrackColorIndex } from "../source-track-color.ts";
import {
  getSourceTrackPieces,
  getSpanSourceOffsetSeconds,
} from "../source-track-content.ts";
import { createTextClip } from "../text-clip.ts";
import {
  FILL_CLIP_ACCENT,
  FILL_CLIP_TINT,
  LEGACY_DEFAULT_LANES,
} from "./constants.ts";
import {
  chooseSourceSpanForWindow,
  quartersToSeconds,
  secondsToQuarters,
} from "./timeline-math.ts";
import type {
  ArrangementClip,
  Lane,
  SourceSpan,
  SourceTrack,
} from "./types.ts";
import { basename, getSwatch, normalizeMediaPath } from "./util.ts";

type SessionSelection = NonNullable<ProjectSession["selections"]>[number];
type SessionClip = NonNullable<ProjectSession["clips"]>[number];

// What reading clips needs to know about the session being read.
export type SessionReadContext = {
  bpm: number;
  fps: number;
  sourceTracks: readonly SourceTrack[];
  nameByTrack: ReadonlyMap<string, string>;
};

// The clips read so far, and the one the session was saved with selected, if
// it could be placed.
export type ReadArrangement = {
  arrangementClips: ArrangementClip[];
  selectedClipId: string | undefined;
};

export function pickMediaByPath(
  items: MediaItem[],
  rawPath: string | undefined,
) {
  if (!rawPath?.trim()) {
    return undefined;
  }

  const normalizedTarget = normalizeMediaPath(rawPath);
  const exactMatch = items.find(
    (item) =>
      item.sourcePath &&
      normalizeMediaPath(item.sourcePath) === normalizedTarget,
  );
  if (exactMatch) {
    return exactMatch;
  }

  const targetBase = basename(rawPath).toLowerCase();
  return items.find((item) => item.name.toLowerCase() === targetBase);
}

function readTrackFlags(track: { fxEnabled?: boolean; hidden?: boolean }) {
  return {
    ...(track.fxEnabled === false ? { fxEnabled: false } : {}),
    ...(track.hidden === true ? { hidden: true } : {}),
  };
}

export function readSessionLanes(session: ProjectSession) {
  return (session.mainTracks ?? LEGACY_DEFAULT_LANES).map<Lane>((track) => ({
    id: track.id,
    name: track.name,
    colorIndex: track.colorIndex ?? -1,
    ...readTrackFlags(track),
  }));
}

export function readSessionSourceTracks(session: ProjectSession) {
  return (session.tracks ?? []).map<SourceTrack>((track, index) => ({
    id: track.id,
    name: track.name,
    colorIndex: sessionSourceTrackColorIndex(track.colorIndex, index),
    recordingPaths: (track.recordings ?? []).map(
      (recording) => recording.filename,
    ),
    ...readTrackFlags(track),
  }));
}

function trackSwatch(context: SessionReadContext, trackId: string) {
  return getSwatch(
    context.sourceTracks.find((track) => track.id === trackId)?.colorIndex ?? 0,
  );
}

function readClipMidi(clip: SessionClip) {
  const notes = readMidiNotes(clip.notes);
  const midiTimeline = notes ? readMidiTimeline(clip.midiTimeline) : undefined;
  return {
    ...(notes ? { notes } : {}),
    ...(midiTimeline ? { midiTimeline } : {}),
  };
}

function readSourceSpan(
  clip: SessionClip,
  mediaItems: MediaItem[],
  context: SessionReadContext,
): SourceSpan {
  const { bpm, fps } = context;
  const swatch = trackSwatch(context, clip.trackId);
  const media = pickMediaByPath(mediaItems, clip.filePath);
  const trimStartSeconds = clipSourceFrame(clip) / fps;
  const time = readClipTime(
    {
      frameStart: clip.frameStart,
      frameEnd: clip.frameStart + Math.max(1, clip.frameCount),
      startBeats: clip.startBeats,
      durationBeats: clip.durationBeats,
    },
    bpm,
    fps,
  );
  return {
    ...readClipMidi(clip),
    id: `source-${clip.id}`,
    sourceTrackId: clip.trackId,
    label:
      context.nameByTrack.get(clip.trackId) ??
      clip.name ??
      `Track ${clip.trackId}`,
    mediaPath: clip.filePath,
    mediaId: media?.id,
    startQ: time.startQ,
    durationSeconds: time.durationSeconds,
    trimStartSeconds,
    ...readRetimeAnchor(clip, quartersToSeconds(time.startQ, bpm)),
    // `clipStart + frameOffset` is the content start in the warp markers'
    // seconds, before any capture offset. A start-trimmed span's warp
    // stays anchored where it was before the trim.
    warp: createClipWarp(
      clip.warpMarkers,
      ((clip.clipStart ?? 0) + (clip.frameOffset ?? 0)) / fps,
      readWarpAnchorSeconds(clip, trimStartSeconds),
      bpm,
    ),
    tint: swatch.color,
    accent: swatch.accent,
  };
}

export function readSessionSourceSpans(
  session: ProjectSession,
  mediaItems: MediaItem[],
  context: SessionReadContext,
) {
  return (session.clips ?? []).map((clip) =>
    readSourceSpan(clip, mediaItems, context),
  );
}

// The source span whose media a selection's fields describe: the first one
// it shows, or else the one under its window.
function selectionSourceSpan(
  selection: SessionSelection,
  window: {
    startQ: number;
    durationSeconds: number;
    trackOffsetSeconds: number;
  },
  sourceSpans: SourceSpan[],
  bpm: number,
) {
  const { startQ, durationSeconds, trackOffsetSeconds } = window;
  return (
    getSourceTrackPieces(
      { sourceTrackId: selection.trackId, startQ, durationSeconds },
      trackOffsetSeconds,
      sourceSpans,
      bpm,
    )[0]?.span ??
    chooseSourceSpanForWindow(
      sourceSpans,
      selection.trackId,
      startQ + secondsToQuarters(trackOffsetSeconds, bpm),
      secondsToQuarters(durationSeconds, bpm),
      bpm,
    )
  );
}

function spanSourceWindow(sourceSpan: SourceSpan | undefined) {
  if (!sourceSpan) {
    return { sourceWindowStartSeconds: 0, sourceWindowEndSeconds: 0 };
  }
  return {
    sourceWindowStartSeconds: sourceSpan.trimStartSeconds,
    sourceWindowEndSeconds:
      sourceSpan.trimStartSeconds + sourceSpan.durationSeconds,
  };
}

function readSelectionClip(
  selection: SessionSelection,
  sourceSpans: SourceSpan[],
  context: SessionReadContext,
): ArrangementClip {
  const { bpm, fps } = context;
  const { startQ, durationSeconds } = readClipTime(selection, bpm, fps);
  const startSeconds = quartersToSeconds(startQ, bpm);
  const trackOffsetSeconds = readSelectionTrackOffset(
    selection,
    sourceSpans,
    bpm,
  );
  const sourceSpan = selectionSourceSpan(
    selection,
    { startQ, durationSeconds, trackOffsetSeconds },
    sourceSpans,
    bpm,
  );
  const spanOffsetSeconds = sourceSpan
    ? getSpanSourceOffsetSeconds(sourceSpan, bpm)
    : 0;
  const sourceOffsetSeconds = trackOffsetSeconds + spanOffsetSeconds;
  const swatch = trackSwatch(context, selection.trackId);
  return {
    id: `selection-${selection.id}`,
    sourceSpanId: sourceSpan?.id ?? "",
    sourceTrackId: selection.trackId,
    laneId: selection.mainTrackId,
    label:
      context.nameByTrack.get(selection.trackId) ??
      sourceSpan?.label ??
      `Track ${selection.trackId}`,
    mediaPath: sourceSpan?.mediaPath ?? "",
    mediaId: sourceSpan?.mediaId,
    startQ,
    durationSeconds,
    trimStartSeconds: startSeconds + sourceOffsetSeconds,
    sourceOffsetSeconds,
    sourceSpanOffsetSeconds: spanOffsetSeconds,
    ...readRetimeAnchor(selection, startSeconds),
    ...spanSourceWindow(sourceSpan),
    warp: sourceSpan?.warp,
    tint: sourceSpan?.tint ?? swatch.color,
    accent: sourceSpan?.accent ?? swatch.accent,
  };
}

// A selection shows its source track from its own position plus its
// offset, whatever source clips are there. Its media fields describe the
// first (see source-track-content.ts); one over nothing keeps its place.
export function readSessionSelections(
  session: ProjectSession,
  sourceSpans: SourceSpan[],
  context: SessionReadContext,
): ReadArrangement {
  const read: ReadArrangement = {
    arrangementClips: [],
    selectedClipId: undefined,
  };
  for (const selection of session.selections ?? []) {
    const clip = readSelectionClip(selection, sourceSpans, context);
    if (selection.selected && read.selectedClipId === undefined) {
      read.selectedClipId = clip.id;
    }
    read.arrangementClips.push(clip);
  }
  return read;
}

function laneClipAccent(lane: Lane) {
  return lane.colorIndex >= 0
    ? getSwatch(lane.colorIndex).accent
    : FILL_CLIP_ACCENT;
}

// Adds the session's fill, text and FX clips on layers that exist to `read`.
export function readSessionLayerClips(
  session: ProjectSession,
  lanes: readonly Lane[],
  context: Pick<SessionReadContext, "bpm" | "fps">,
  read: ReadArrangement,
) {
  const { bpm, fps } = context;
  const layerClips = [
    ...readSessionFills(session, bpm, fps).map((clip) => ({
      clip,
      create: createFillClip,
    })),
    ...readSessionTexts(session, bpm, fps).map((clip) => ({
      clip,
      create: createTextClip,
    })),
    ...readSessionFxClips(session, bpm, fps).map((clip) => ({
      clip,
      create: createFxClip,
    })),
  ];
  for (const { clip, create } of layerClips) {
    const lane = lanes.find((candidate) => candidate.id === clip.laneId);
    if (!lane) {
      continue;
    }

    if (clip.selected && read.selectedClipId === undefined) {
      read.selectedClipId = clip.id;
    }
    read.arrangementClips.push(
      create({
        id: clip.id,
        laneId: clip.laneId,
        startQ: clip.startQ,
        durationQ: clip.durationQ,
        bpm,
        tint: FILL_CLIP_TINT,
        accent: laneClipAccent(lane),
      }),
    );
  }
}
