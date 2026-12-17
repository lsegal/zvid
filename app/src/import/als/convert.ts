// Converts a parsed Ableton Live set into a `ProjectSession`, the session shape
// a project saves as `project.json`. Arrangement clips are unrolled into one
// session clip per played segment and placed on the video frame grid. Clips on
// a track with a Layers Record or ZVID Capture device play one of its
// recordings (see `TAKE_MATCHERS`), and audio clips whose sample is a video
// file play that file as imported video. Both are video clips. A set with
// video keeps only the tracks that have a video clip, as the Layers app did. In
// a set without any, every audio and MIDI track is kept: audio clips play their
// sample, and MIDI clips are media-less placeholders that video can be linked
// to.
//
// Everything is derived from the `.als` alone. `mainTracks` and `selections`
// are Layers-app data with no counterpart in Live, so the import opens with an
// empty arrangement, as the Layers app did: one empty `Layer 1` and no
// selections. The user builds the edit from the source clips. Effects are out
// of scope. Media probing (`numFrames`, `frameRate`) and resolving recording
// files on disk happen elsewhere.

import type { ProjectSession } from "../../session.ts";
import { sourceTrackColorIndex } from "../../source-track-color.ts";
import { type AlsSkippedClip, collectClips } from "./collect-clips.ts";
import type { AlsDocument, RecordRoot } from "./parse.ts";
import {
  captureDevice,
  isAnchored,
  trackRecordings,
  zvidState,
} from "./take-match.ts";
import { beatsToFrames, createTempoMap } from "./time.ts";

export type { AlsSkippedClip, AlsSkipReason } from "./collect-clips.ts";
export { matchZvidTake } from "./take-match.ts";

export interface AlsImportSummary {
  skipped: AlsSkippedClip[];
  /** True when at least one imported clip plays a Layers recording. */
  hasLayersVideo: boolean;
  /** Where each ZVID Capture recording was saved, by filename. */
  recordRoots?: Record<string, RecordRoot>;
  /**
   * Ids of tracks whose recordings come from Layers Record. Their audio
   * clips' `captureOffset` is end-aligned once the recording is probed (see
   * `probeAlsRecordings`).
   */
  layersRecordTracks?: string[];
}

export interface AlsImportOptions {
  /** Path of the `.als` file, stored as `sessionFile`. */
  sessionFile?: string;
  /** Mixdown audio for the session, usually `siblingAudioFilename(...)`. */
  audioFilename?: string;
}

export interface AlsImportResult {
  session: ProjectSession;
  summary: AlsImportSummary;
}

const DEFAULT_FPS = 30;

/**
 * A set that parsed but can't be converted, such as one without a usable
 * tempo. The message completes "<file> could not be read: …".
 */
export class AlsConvertError extends Error {
  name = "AlsConvertError";
}

/** Throws `AlsConvertError` when no tempo in `doc` is usable. */
function assertUsableTempo(doc: AlsDocument) {
  const hasTempo =
    doc.tempo > 0 ||
    doc.tempoAutomation.some(
      (point) => Number.isFinite(point.time) && point.bpm > 0,
    );
  if (!hasTempo) {
    throw new AlsConvertError(
      Number.isFinite(doc.tempo)
        ? `its tempo (${doc.tempo} BPM) is out of range`
        : "it has no usable tempo",
    );
  }
}

/**
 * The `<name>.wav` mixdown next to a `.als` file. The caller checks whether it
 * exists before passing it as `audioFilename`.
 */
export function siblingAudioFilename(alsPath: string) {
  return /\.als$/i.test(alsPath)
    ? alsPath.replace(/\.als$/i, ".wav")
    : `${alsPath}.wav`;
}

export function convertAls(
  doc: AlsDocument,
  options: AlsImportOptions = {},
): AlsImportResult {
  assertUsableTempo(doc);
  const tempoMap = createTempoMap(
    doc.tempoAutomation.map((point) => ({ beat: point.time, bpm: point.bpm })),
    doc.tempo,
  );
  const videoTracks = doc.tracks.filter((track) => track.isVideoTrack);
  const importedTracks = doc.tracks.filter(
    (track) =>
      track.isVideoTrack || track.kind === "audio" || track.kind === "midi",
  );
  const recordings = videoTracks.flatMap(trackRecordings);
  const recordRoots: Record<string, RecordRoot> = {};
  for (const track of videoTracks) {
    const zvid = zvidState(track);
    if (!zvid) continue;
    for (const take of zvid.recordings.filter(isAnchored)) {
      recordRoots[take.filename] = take.recordRoot ?? zvid.recordRoot;
    }
  }
  const fpsFraction = mostCommon(
    recordings
      .map((recording) => recording.fps)
      .filter(([numerator, denominator]) => numerator > 0 && denominator > 0),
  );
  const fps = fpsFraction ? fpsFraction[0] / fpsFraction[1] : DEFAULT_FPS;
  const dimensions = mostCommon(
    recordings
      .map((recording) => recording.dimensions)
      .filter(([width, height]) => width > 0 && height > 0),
  );

  const { skipped, allClips, videoClips, importedVideos } = collectClips(
    importedTracks,
    tempoMap,
    fps,
  );

  // In a set with video, the source tracks are the tracks that play it.
  const videoTrackIds = new Set(videoClips.map((clip) => clip.trackId));
  const isSourceTrack = (trackId: string) =>
    !videoClips.length || videoTrackIds.has(trackId);
  const sourceTracks = importedTracks.filter((track) =>
    isSourceTrack(String(track.id)),
  );
  const clips = allClips.filter((clip) => isSourceTrack(clip.trackId));
  // Skips on a dropped track without video would only be noise.
  const reported = new Set(
    importedTracks
      .filter((track) => track.isVideoTrack || isSourceTrack(String(track.id)))
      .map((track) => String(track.id)),
  );
  const reportedSkips = skipped.filter((entry) => reported.has(entry.trackId));

  const { transport } = doc;
  const projectDuration =
    transport.loopOn && transport.loopLength > 0
      ? beatsToFrames(transport.loopStart + transport.loopLength, tempoMap, fps)
      : clips.reduce(
          (end, clip) => Math.max(end, clip.frameStart + clip.frameCount),
          0,
        );
  const playPosition = Number.isFinite(transport.currentTime)
    ? beatsToFrames(transport.currentTime, tempoMap, fps)
    : 0;

  const session: ProjectSession = {
    mainTracks: [{ id: "1", name: "Layer 1", colorIndex: -1 }],
    tracks: sourceTracks.map((track, index) => ({
      id: String(track.id),
      name: track.name,
      colorIndex: sourceTrackColorIndex(index),
      recordings: [
        ...trackRecordings(track).map(({ filename, frameStart }) => ({
          filename,
          frameStart,
        })),
        ...Array.from(importedVideos.get(track) ?? [], (filename) => ({
          filename,
        })),
      ],
    })),
    clips,
    selections: [],
    timeline: {
      // One session BPM can't follow tempo changes, so take the tempo at
      // the start of the arrangement, where bar 1 lines up with Live. The
      // saved Manual value follows wherever the playhead last left it.
      bpm: tempoMap.bpmAtBeat(0),
      fps,
      ...(dimensions && {
        canvasWidth: dimensions[0],
        canvasHeight: dimensions[1],
      }),
      projectDuration,
    },
    playPosition,
    playStartPosition: playPosition,
    ...(options.audioFilename !== undefined && {
      audioFilename: options.audioFilename,
    }),
    ...(options.sessionFile !== undefined && {
      sessionFile: options.sessionFile,
    }),
    // An imported set's source tracks mirror Live's, so they start locked.
    sourceTracksLocked: true,
  };
  const layersRecordTracks = videoTracks
    .filter((track) => captureDevice(track) === "layers-record")
    .map((track) => String(track.id));
  return {
    session,
    summary: {
      skipped: reportedSkips,
      hasLayersVideo: videoClips.length > 0,
      ...(Object.keys(recordRoots).length > 0 && { recordRoots }),
      ...(layersRecordTracks.length > 0 && { layersRecordTracks }),
    },
  };
}

/** Most frequent `[a, b]` pair, preferring the earliest on a tie. */
function mostCommon(
  pairs: ReadonlyArray<[number, number]>,
): [number, number] | undefined {
  const counts = new Map<string, { pair: [number, number]; count: number }>();
  for (const pair of pairs) {
    const key = pair.join("/");
    const entry = counts.get(key) ?? { pair, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  let best: { pair: [number, number]; count: number } | undefined;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best?.pair;
}
