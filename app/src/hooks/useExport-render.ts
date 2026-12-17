import { signatureById } from "../app/constants.ts";
import type { ProjectState } from "../app/types.ts";
import { resolveAudioClips } from "../audio-mix/resolve.ts";
import type { MediaItem } from "../media";
import { resolveRenderClips } from "../render-clips.ts";

// What an export of `project` renders: its layer clips and layers, or its
// source tracks as layers when it has no layer clips, and the effects they
// render with.
export function renderClipsOf(project: ProjectState) {
  return resolveRenderClips({
    clips: project.clips,
    lanes: project.lanes,
    sourceTracks: project.sourceTracks,
    sourceSpans: project.sourceSpans,
    bpm: project.bpm,
    effects: project.effects,
  });
}

// What an export of `project` hears: its layer clips with audio, or else its
// source clips with audio (see resolveAudioClips).
export function audioMixOf(
  project: ProjectState,
  mediaItems: readonly MediaItem[],
) {
  return resolveAudioClips({
    clips: project.clips,
    lanes: project.lanes,
    sourceTracks: project.sourceTracks,
    sourceSpans: project.sourceSpans,
    mediaById: new Map(mediaItems.map((item) => [item.id, item])),
    bpm: project.bpm,
    signature: signatureById(project.signatureId),
    effects: project.effects,
  });
}

export function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
