// Converts one arrangement clip of a Live set into session clips, one per
// played segment, on the video frame grid.

import type { ProjectSession } from "../../session.ts";
import type { ClipContent } from "./clip-content.ts";
import type {
  AlsClip,
  AlsTrack,
  LayersRecording,
  ZvidCaptureTake,
} from "./parse.ts";
import { captureDevice } from "./take-match.ts";
import { beatsToFrames, secondsToFrames, type TempoMap } from "./time.ts";

export type SessionClip = NonNullable<ProjectSession["clips"]>[number];

const VIDEO_EXTENSIONS = /\.(?:mp4|mov|m4v)$/i;

function samplePath(clip: AlsClip) {
  return clip.sample?.path || clip.sample?.relativePath || "";
}

/** True for an audio clip whose sample is a video file imported into Live. */
export function isVideoSample(clip: AlsClip) {
  return clip.kind === "audio" && VIDEO_EXTENSIONS.test(samplePath(clip));
}

export function sessionClipId(track: AlsTrack, clip: AlsClip) {
  return `${track.id}-${clip.id}`;
}

/**
 * One session clip per unrolled segment of `clip`, including segments shorter
 * than a frame, which the caller drops.
 *
 * Every clip follows the Layers convention: its video file frame is
 * `clipStart + frameOffset + captureOffset`. `clipStart` is the content start
 * in frames, which for audio goes through the clip's warp map to sample
 * seconds and for MIDI converts beats to seconds, and `captureOffset` is the
 * file frame at the content origin. For a Layers recording that is the
 * recording's `frameStart`, the file frame where its audio starts.
 *
 * The audio content start is warp-aware on purpose: Layers itself ignored
 * warp markers, but Live plays the warped sample time, which is the one that
 * lines up with the recording.
 *
 * A ZVID Capture take started independently of the sample, so audio content
 * maps to the song time it was recorded at and from there into the take (see
 * `clipContent`), and MIDI content maps its arrangement position onto the
 * take. Its `captureOffset` is whatever puts `clipStart` at that file frame.
 *
 * Without a Layers `recording`, an audio clip plays its own sample and a MIDI
 * clip becomes a placeholder with no media, both with a `captureOffset` of 0.
 * An `importedVideo` clip is written as the Layers app wrote one, with
 * `clipStart: 0` and the `captureOffset: -1` sentinel: its warp markers, not
 * a capture offset, place the video.
 */
export function convertClip(
  track: AlsTrack,
  clip: AlsClip,
  content: ClipContent,
  recording: LayersRecording | undefined,
  importedVideo: boolean,
  tempoMap: TempoMap,
  fps: number,
): SessionClip[] {
  const isAudio = clip.kind === "audio";
  const { unrolled, warpMap, recordedAt } = content;
  const take =
    recording && captureDevice(track) === "zvid-capture"
      ? (recording as ZvidCaptureTake)
      : undefined;
  const contentToFrames = (position: number) =>
    warpMap
      ? secondsToFrames(warpMap.beatToSampleSec(position), fps)
      : beatsToFrames(position, tempoMap, fps);
  // The file frame a ZVID Capture segment starts at: where its audio content
  // was recorded, or where it sits in the song.
  const takeFrame = (take: ZvidCaptureTake, songSeconds: number) =>
    Math.max(
      0,
      secondsToFrames(
        take.fileOffsetSec + songSeconds - (take.transportStartSec as number),
        fps,
      ),
    );
  const duration = clip.sample
    ? clip.sample.defaultDuration / clip.sample.defaultSampleRate
    : Number.NaN;
  const baseId = sessionClipId(track, clip);
  const filePath = recording?.filename ?? (isAudio ? samplePath(clip) : "");

  return unrolled.segments.map((segment, index) => {
    const id = index === 0 ? baseId : `${baseId}~${index}`;
    const startSeconds = tempoMap.beatsToSeconds(segment.arrStartBeat);
    const endSeconds = tempoMap.beatsToSeconds(segment.arrEndBeat);
    const clipStart = importedVideo
      ? 0
      : contentToFrames(segment.contentStartBeat);
    const captureOffset = importedVideo
      ? -1
      : take
        ? takeFrame(
            take,
            recordedAt ? recordedAt(segment.contentStartBeat) : startSeconds,
          ) - clipStart
        : (recording?.frameStart ?? 0);
    // Rounding both edges, not the start and the length, keeps adjacent
    // clips and loop passes sharing an edge when a beat isn't whole frames.
    const frameStart = secondsToFrames(startSeconds, fps);
    return {
      id,
      trackId: String(track.id),
      name: clip.name,
      frameStart,
      frameCount: secondsToFrames(endSeconds, fps) - frameStart,
      frameOffset: 0,
      clipStart,
      filePath,
      // Live keeps an unwarped clip's markers but plays it at native speed,
      // so it gets none here: the player follows every clip's markers.
      warpMarkers: (isAudio && !clip.isWarped ? [] : clip.warpMarkers).map(
        (marker, markerIndex) => ({
          id: String(markerIndex),
          clipId: id,
          secTime: marker.secTime,
          beatTime: marker.beatTime,
        }),
      ),
      frameHiddenLoopEnd: contentToFrames(unrolled.hiddenLoopEnd),
      captureOffset,
      audioFileDuration: Number.isFinite(duration) ? duration : "NaN",
    };
  });
}
