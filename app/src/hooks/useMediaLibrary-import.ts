import { PALETTE } from "../app/constants.ts";
import { mediaFrameRate, patchProjectState } from "../app/session-project.ts";
import type { ProjectState, SourceTrackDropTarget } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import { getHarness } from "../harness";
import {
  describeEffectMediaImport,
  isEffectMedia,
  type MediaItem,
  rejectMalformedLuts,
  toShareableMediaItem,
} from "../media";
import { addMediaToSourceTrack } from "../source-track-media.ts";

export function analyzingStatus(files: File[]) {
  return `Analyzing ${pluralize(files.length, "dropped media file")}...`;
}

// Analyzes dropped files, leaving out malformed LUTs with a message saying so.
export async function analyzeDroppedFiles(files: File[], mediaCount: number) {
  return rejectMalformedLuts(
    await getHarness().analyzeMedia(
      { kind: "files", files },
      PALETTE,
      mediaCount,
    ),
  );
}

// Whether dropped media makes clips: LUTs go to the Media drawer only.
export function makesClips(item: MediaItem) {
  return !isEffectMedia(item);
}

// Whether `project` has nothing in it yet, so its first media sizes it.
function isBlankProject(project: ProjectState) {
  const contents = [
    project.mediaItems,
    project.sourceTracks,
    project.sourceSpans,
    project.clips,
  ];
  return !project.sessionName && contents.every((items) => !items.length);
}

// The canvas size and frame rate that a blank project takes from its first
// clip media.
function firstMediaPatch(clipMedia: MediaItem[]): Partial<ProjectState> {
  const patch: Partial<ProjectState> = {};
  const sizedMedia = clipMedia.find((item) => item.width && item.height);
  if (sizedMedia?.width && sizedMedia.height) {
    patch.canvasWidth = Math.max(320, sizedMedia.width);
    patch.canvasHeight = Math.max(320, sizedMedia.height);
  }
  const fps = mediaFrameRate(clipMedia);
  if (fps) {
    patch.fps = fps;
  }
  return patch;
}

// `current` with `analyzed` dropped into the source track `target` names.
// LUTs go to the Media drawer only; they make no clips.
export function dropIntoSourceTrack(
  current: ProjectState,
  analyzed: MediaItem[],
  target: SourceTrackDropTarget,
) {
  const placed = addMediaToSourceTrack(current, analyzed, target);
  const clipMedia = analyzed.filter(makesClips);
  return patchProjectState(current, {
    mediaItems: [
      ...current.mediaItems,
      ...analyzed.map((item) => toShareableMediaItem(item)),
    ],
    ...placed,
    ...(isBlankProject(current) ? firstMediaPatch(clipMedia) : {}),
  });
}

// What dropping `analyzed` into a source track says it did.
export function sourceTrackDropStatus(
  analyzed: MediaItem[],
  target: SourceTrackDropTarget,
  rejected: string | undefined,
) {
  const clipCount = analyzed.filter(makesClips).length;
  if (!clipCount) {
    return [describeEffectMediaImport(analyzed), rejected]
      .filter(Boolean)
      .join(" ");
  }
  const destination =
    target.kind === "track"
      ? "the selected source track"
      : "a new source track";
  return `Dropped ${pluralize(clipCount, "media file")} into ${destination}.${
    rejected ? ` ${rejected}` : ""
  }`;
}
