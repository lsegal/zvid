// The project an import of media into a workspace without a session
// builds: a source track and a clip for each piece of media.

import { isEffectMedia, isImageMedia, type MediaItem } from "../media.ts";
import { snapFrameRate } from "../session-format.ts";
import { sourceTrackColorIndex } from "../source-track-color.ts";
import { LEGACY_DEFAULT_LANES } from "./constants.ts";
import { quartersToSeconds } from "./timeline-math.ts";
import type { ArrangementClip, SourceSpan, SourceTrack } from "./types.ts";
import { getSwatch } from "./util.ts";

// Whether importing `item` into a project without a session builds clips of
// it. Images and LUTs stay in the Media drawer, for dropping onto source
// tracks or for effects to use.
export function makesStandaloneClip(item: MediaItem) {
  return !isEffectMedia(item) && !isImageMedia(item);
}

export function buildStandaloneProject(allMediaItems: MediaItem[]) {
  const mediaItems = allMediaItems.filter(makesStandaloneClip);
  const lanes = LEGACY_DEFAULT_LANES;
  const canvasWidth = mediaItems.find((item) => item.width)?.width ?? 1080;
  const canvasHeight = mediaItems.find((item) => item.height)?.height ?? 1920;
  const fps = mediaFrameRate(mediaItems);
  const sourceTracks = mediaItems.map<SourceTrack>((item, index) => ({
    id: `import-track-${index}`,
    name: item.name.replace(/\.[^/.]+$/, ""),
    colorIndex: sourceTrackColorIndex(index),
    recordingPaths: [item.name],
  }));
  const sourceSpans = mediaItems.map<SourceSpan>((item, index) => {
    const swatch = getSwatch(sourceTrackColorIndex(index));
    return {
      id: `source-span-${item.id}`,
      sourceTrackId: sourceTracks[index]?.id ?? `import-track-${index}`,
      label: item.name.replace(/\.[^/.]+$/, ""),
      mediaPath: item.name,
      mediaId: item.id,
      startQ: 0,
      durationSeconds: Math.max(1, item.durationSeconds),
      trimStartSeconds: 0,
      tint: swatch.color,
      accent: swatch.accent,
    };
  });
  const arrangementClips = mediaItems.map<ArrangementClip>((item, index) => {
    const sourceSpan = sourceSpans[index];
    return {
      id: `import-clip-${item.id}`,
      sourceSpanId: sourceSpan?.id ?? `source-span-${item.id}`,
      sourceTrackId:
        sourceSpan?.sourceTrackId ??
        sourceTracks[index]?.id ??
        `import-track-${index}`,
      laneId: lanes[index % lanes.length]?.id ?? lanes[0].id,
      label: item.name.replace(/\.[^/.]+$/, ""),
      mediaPath: item.name,
      mediaId: item.id,
      startQ: index * 4,
      durationSeconds: Math.max(1, item.durationSeconds),
      trimStartSeconds: index * quartersToSeconds(4, 120),
      sourceOffsetSeconds: 0,
      sourceWindowStartSeconds: 0,
      sourceWindowEndSeconds: Math.max(0, item.durationSeconds),
      tint: sourceSpan?.tint ?? getSwatch(index).color,
      accent: sourceSpan?.accent ?? getSwatch(index).accent,
    };
  });
  return {
    lanes,
    sourceTracks,
    sourceSpans,
    arrangementClips,
    canvasWidth,
    canvasHeight,
    fps,
  };
}

/**
 * The frame rate of the first video among `mediaItems`, snapped to a standard
 * rate, for a session created from them. Undefined when none has one.
 */
export function mediaFrameRate(mediaItems: readonly MediaItem[]) {
  const fps = mediaItems.find(
    (item) => item.hasVideo && item.fps && Number.isFinite(item.fps),
  )?.fps;
  return fps && fps > 0 ? snapFrameRate(fps) : undefined;
}
