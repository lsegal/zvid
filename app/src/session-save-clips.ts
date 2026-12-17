// The source clips, selections and layer clips projectToSession writes (see
// session-save.ts).

import { warpSampleStartSeconds } from "./clip-warp.ts";
import { savedRetimeAnchor } from "./retime-anchor.ts";
import type { ProjectLayerClip, ProjectSession } from "./session.ts";
import { saveClipTime } from "./session-clip-time.ts";
import type {
  SaveableClip,
  SaveableProject,
  SaveableSourceSpan,
  SaveableView,
} from "./session-save.ts";
import { SOURCE_SPAN_ID_PREFIX } from "./session-save-read.ts";
import { getClipTrackOffsetSeconds } from "./source-track-content.ts";

const SELECTION_ID_PATTERN = /^selection-(\d+)$/;
// Warp anchors closer than this to their span's start are not saved.
const SLIP_EPSILON_SECONDS = 1e-6;

export function toFrames(seconds: number, fps: number) {
  return Math.round(seconds * fps);
}

export function sourceClipId(spanId: string) {
  return spanId.startsWith(SOURCE_SPAN_ID_PREFIX)
    ? spanId.slice(SOURCE_SPAN_ID_PREFIX.length)
    : spanId;
}

// Opening a session places a span's source at `clipStart + frameOffset +
// captureOffset` and anchors its warp at that position, so a warped span
// writes its warp's sample start as `clipStart` and the rest as
// `captureOffset`. A span whose start was trimmed keeps its warp anchored
// where it was, so the anchor goes in a zvid-only field.
function spanSourceFrames(span: SaveableSourceSpan, fps: number) {
  const trimFrames = Math.max(0, toFrames(span.trimStartSeconds, fps));
  if (!span.warp) {
    return { clipStart: trimFrames };
  }
  const anchor =
    Math.abs(span.warp.anchorSeconds - trimFrames / fps) < SLIP_EPSILON_SECONDS
      ? {}
      : { warpAnchorSeconds: span.warp.anchorSeconds };
  const sampleStartFrames = toFrames(warpSampleStartSeconds(span.warp), fps);
  const captureOffset = trimFrames - sampleStartFrames;
  // A capture offset of -1 marks an imported video and is read as 0.
  if (captureOffset === 0 || captureOffset === -1) {
    return { clipStart: trimFrames, ...anchor };
  }
  return { clipStart: sampleStartFrames, captureOffset, ...anchor };
}

function spanWarpMarkers(span: SaveableSourceSpan, clipId: string) {
  if (!span.warp) {
    return {};
  }
  return {
    warpMarkers: span.warp.markers.map((marker, index) => ({
      id: `${clipId}-warp-${index}`,
      clipId,
      secTime: marker.secTime,
      beatTime: marker.beatTime,
    })),
  };
}

// The source spans, written as the session's clips.
export function saveSourceClips(
  project: SaveableProject,
): NonNullable<ProjectSession["clips"]> {
  const { bpm, fps } = project;
  return project.sourceSpans.map((span) => {
    const clipId = sourceClipId(span.id);
    const { frameEnd, ...time } = saveClipTime(
      span.startQ,
      span.durationSeconds,
      bpm,
      fps,
    );
    return {
      id: clipId,
      trackId: span.sourceTrackId,
      name: span.label,
      ...time,
      frameCount: frameEnd - time.frameStart,
      ...spanSourceFrames(span, fps),
      ...savedRetimeAnchor(span, bpm),
      filePath: span.mediaPath,
      ...(span.notes ? { notes: span.notes } : {}),
      ...(span.midiTimeline ? { midiTimeline: span.midiTimeline } : {}),
      ...spanWarpMarkers(span, clipId),
    };
  });
}

// A clip that shows its source track at another time than its own keeps
// that offset in a zvid-only field; any other shows the track at its own
// position on open.
function selectionTrackOffset(
  clip: SaveableClip,
  spans: SaveableSourceSpan[],
  bpm: number,
) {
  if (clip.sourceOffsetSeconds === undefined) {
    return {};
  }
  const sourceTrackOffsetSeconds = getClipTrackOffsetSeconds(
    {
      sourceSpanId: clip.sourceSpanId ?? "",
      sourceOffsetSeconds: clip.sourceOffsetSeconds,
      sourceSpanOffsetSeconds: clip.sourceSpanOffsetSeconds,
    },
    spans,
    bpm,
  );
  return sourceTrackOffsetSeconds === 0 ? {} : { sourceTrackOffsetSeconds };
}

function isMediaClip(clip: SaveableClip) {
  return clip.kind !== "fill" && clip.kind !== "text" && clip.kind !== "fx";
}

// Hands out selection ids: a clip already called `selection-<id>` keeps its
// id, and any other gets the lowest id no clip uses.
function selectionIdAllocator(mediaClips: readonly SaveableClip[]) {
  const usedSelectionIds = new Set<number>();
  for (const clip of mediaClips) {
    const match = SELECTION_ID_PATTERN.exec(clip.id);
    if (match) {
      usedSelectionIds.add(Number(match[1]));
    }
  }
  let nextSelectionId = 0;
  return (clipId: string) => {
    const match = SELECTION_ID_PATTERN.exec(clipId);
    if (match) {
      return Number(match[1]);
    }
    while (usedSelectionIds.has(nextSelectionId)) {
      nextSelectionId += 1;
    }
    usedSelectionIds.add(nextSelectionId);
    return nextSelectionId;
  };
}

// The media clips, written as the session's selections, with the id each
// clip is saved under.
export function saveSelections(project: SaveableProject, view: SaveableView) {
  const { bpm, fps } = project;
  const mediaClips = project.clips.filter(isMediaClip);
  const allocateSelectionId = selectionIdAllocator(mediaClips);
  // Media clips load back as `selection-<id>`, so their own effect stacks are
  // saved under that id too.
  const savedClipIds = new Map<string, string>();
  const selections = mediaClips.map<
    NonNullable<ProjectSession["selections"]>[number]
  >((clip) => {
    const id = allocateSelectionId(clip.id);
    savedClipIds.set(clip.id, `selection-${id}`);
    return {
      id,
      trackId: clip.sourceTrackId,
      mainTrackId: clip.laneId,
      ...saveClipTime(clip.startQ, clip.durationSeconds, bpm, fps),
      ...(clip.id === view.selectedClipId ? { selected: true } : {}),
      ...selectionTrackOffset(clip, project.sourceSpans, bpm),
      ...savedRetimeAnchor(clip, bpm),
    };
  });
  return { selections, savedClipIds };
}

// The fill, text or FX clips, written as the session's layer clips.
export function saveLayerClips(
  project: SaveableProject,
  view: SaveableView,
  kind: "fill" | "text" | "fx",
) {
  return project.clips
    .filter((clip) => clip.kind === kind)
    .map<ProjectLayerClip>((clip) => ({
      id: clip.id,
      mainTrackId: clip.laneId,
      ...saveClipTime(
        clip.startQ,
        clip.durationSeconds,
        project.bpm,
        project.fps,
      ),
      ...(clip.id === view.selectedClipId ? { selected: true } : {}),
    }));
}
