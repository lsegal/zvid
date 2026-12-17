// Collects the session clips of a Live set's imported tracks, with the clips
// that were skipped and why.

import { type ClipContent, clipContent } from "./clip-content.ts";
import {
  convertClip,
  isVideoSample,
  type SessionClip,
  sessionClipId,
} from "./convert-clip.ts";
import type { AlsClip, AlsTrack } from "./parse.ts";
import { captureDevice, TAKE_MATCHERS, trackRecordings } from "./take-match.ts";
import { LoopTooShortError, type TempoMap } from "./time.ts";

export type AlsSkipReason =
  /** The clip is deactivated in Live. */
  | "disabled"
  /** The track has a capture device but no recordings. */
  | "no-recording"
  /** No ZVID Capture take overlaps the clip. */
  | "no-take"
  /** The clip, or one unrolled segment of it, rounds to zero frames. */
  | "shorter-than-frame"
  /** The clip's loop is so short it would unroll into too many passes. */
  | "loop-too-short";

export interface AlsSkippedClip {
  trackId: string;
  trackName: string;
  /** Session clip id, including a `~n` suffix for an unrolled loop segment. */
  clipId: string;
  clipName: string;
  reason: AlsSkipReason;
}

export interface CollectedClips {
  skipped: AlsSkippedClip[];
  allClips: SessionClip[];
  /** Clips that play a Layers recording or an imported video. */
  videoClips: SessionClip[];
  /** Video files imported into Live, by the track that plays them. */
  importedVideos: Map<AlsTrack, Set<string>>;
}

/** Converts every clip of `tracks`, skipping the ones that can't be placed. */
export function collectClips(
  tracks: readonly AlsTrack[],
  tempoMap: TempoMap,
  fps: number,
): CollectedClips {
  const collected: CollectedClips = {
    skipped: [],
    allClips: [],
    videoClips: [],
    importedVideos: new Map(),
  };
  for (const track of tracks) {
    for (const clip of track.clips) {
      collectClip(collected, track, clip, { tempoMap, fps });
    }
  }
  return collected;
}

function collectClip(
  collected: CollectedClips,
  track: AlsTrack,
  clip: AlsClip,
  grid: { tempoMap: TempoMap; fps: number },
) {
  const { tempoMap, fps } = grid;
  const skip = (reason: AlsSkipReason, clipId = sessionClipId(track, clip)) =>
    collected.skipped.push({
      trackId: String(track.id),
      trackName: track.name,
      clipId,
      clipName: clip.name,
      reason,
    });
  const content = tryClipContent(clip, tempoMap);
  if (!content) {
    skip("loop-too-short");
    return;
  }
  const trackTakes = track.isVideoTrack ? trackRecordings(track) : [];
  const recording = trackTakes.length
    ? TAKE_MATCHERS[captureDevice(track)](trackTakes, clip, content, tempoMap)
    : undefined;
  const reason = clipSkipReason(track, clip, trackTakes.length, recording);
  if (reason) {
    skip(reason);
    return;
  }
  const importedVideo = !track.isVideoTrack && isVideoSample(clip);
  for (const converted of convertClip(
    track,
    clip,
    content,
    recording,
    importedVideo,
    tempoMap,
    fps,
  )) {
    if (converted.frameCount < 1) {
      skip("shorter-than-frame", converted.id);
      continue;
    }
    collected.allClips.push(converted);
    if (recording || importedVideo) collected.videoClips.push(converted);
    if (importedVideo) {
      const files = collected.importedVideos.get(track) ?? new Set();
      collected.importedVideos.set(track, files.add(converted.filePath));
    }
  }
}

/** The clip's content, or `null` when its loop is too short to unroll. */
function tryClipContent(clip: AlsClip, tempoMap: TempoMap): ClipContent | null {
  try {
    return clipContent(clip, tempoMap);
  } catch (error) {
    if (!(error instanceof LoopTooShortError)) throw error;
    return null;
  }
}

/** Why a clip with converted content is skipped, or `null` to import it. */
function clipSkipReason(
  track: AlsTrack,
  clip: AlsClip,
  takeCount: number,
  recording: unknown,
): AlsSkipReason | null {
  if (clip.disabled) return "disabled";
  if (track.isVideoTrack && !takeCount) return "no-recording";
  if (track.isVideoTrack && !recording) return "no-take";
  return null;
}
