import type { AlsImportSummary, RecordingProbe } from "./als-import-types.ts";
import type { ProjectSession, ServerMediaRef } from "./session.ts";
import {
  applySessionFormat,
  detectSessionFormat,
  probeRefs,
} from "./session-format.ts";

// Probing an imported set's recordings and describing the import.

// Fills each located recording's frame count and rate from the file itself,
// then sets the session's canvas size and frame rate from the probed video
// (see `detectSessionFormat`). A recording that cannot be probed is left as it
// is, and without any probe the set's plugin metadata, or the defaults, stay.
// A detected rate that differs from the set's rescales every frame position,
// so the clips keep their times. `formatNotes` are lines for the import
// summary, such as a note on mixed recording sizes.
//
// Layers lines each audio take on a `layersRecordTracks` track up with the end
// of its video rather than with the recording's stored `frameStart`, so once
// the video's length is known, each such clip's `captureOffset` becomes
// `round((numFrames / frameRate - audioFileDuration) * fps)`, which is
// `round(numFrames - audioFileDuration * fps)` when the video runs at the
// session's rate. The offset is per clip: clips playing different samples of
// one recording get different offsets. MIDI clips have no sample and ZVID
// Capture takes are aligned by the plugin's own clock, so both keep theirs.
export async function probeAlsRecordings(
  session: ProjectSession,
  recordingRefs: Array<Pick<ServerMediaRef, "path" | "url" | "exists">>,
  probe: (url: string) => Promise<RecordingProbe | null>,
  layersRecordTracks: readonly string[] = [],
): Promise<{ session: ProjectSession; formatNotes: string[] }> {
  const probes = await probeRefs(recordingRefs, probe);
  if (!probes.size) {
    return { session, formatNotes: [] };
  }

  const { notes, ...detected } = detectSessionFormat(
    Array.from(probes.values()),
  );
  const formatted = applySessionFormat(session, detected);
  const tracks = formatted.tracks?.map((track) => ({
    ...track,
    recordings: track.recordings?.map((recording) => {
      const result = probes.get(recording.filename);
      return result
        ? {
            ...recording,
            numFrames: result.numFrames,
            frameRate: result.frameRate,
          }
        : recording;
    }),
  }));
  const endAligned = new Set(layersRecordTracks);
  const fps = formatted.timeline?.fps;
  // Seconds of video, by track id and recording filename.
  const videoSeconds = new Map<string, number>();
  for (const track of tracks ?? []) {
    if (!endAligned.has(track.id)) continue;
    for (const { filename, numFrames, frameRate } of track.recordings ?? []) {
      if (numFrames !== undefined && frameRate) {
        videoSeconds.set(`${track.id}:${filename}`, numFrames / frameRate);
      }
    }
  }

  return {
    session: {
      ...formatted,
      tracks,
      clips: formatted.clips?.map((clip) => {
        const seconds = videoSeconds.get(`${clip.trackId}:${clip.filePath}`);
        const duration = clip.audioFileDuration;
        if (
          seconds === undefined ||
          typeof duration !== "number" ||
          !Number.isFinite(duration) ||
          !fps
        ) {
          return clip;
        }
        return {
          ...clip,
          captureOffset: Math.round((seconds - duration) * fps),
        };
      }),
    },
    formatNotes: notes,
  };
}

// The import summary with the notes from `probeAlsRecordings` added.
export function withFormatNotes(
  summary: AlsImportSummary,
  formatNotes: readonly string[],
): AlsImportSummary {
  return formatNotes.length
    ? { ...summary, formatNotes: [...formatNotes] }
    : summary;
}

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatAlsImportSummary(
  summary: AlsImportSummary,
  name = "this set",
) {
  const imported = `${pluralize(summary.tracks, "track")} and ${pluralize(summary.clips, "clip")}`;
  const lines = [
    summary.noLayersVideo
      ? `No Layers video in ${name}. Imported ${imported} as placeholders.`
      : `Imported ${imported}.`,
  ];
  if (summary.skippedTracks.length) {
    lines.push(
      `Skipped ${pluralize(summary.skippedTracks.length, "track or clip", "tracks and clips")}: ${summary.skippedTracks.join(", ")}.`,
    );
  }
  if (summary.missingMedia.length) {
    lines.push(
      `${pluralize(summary.missingMedia.length, "media file")} could not be found and will open offline: ${summary.missingMedia.join(", ")}.`,
    );
  }
  lines.push(...(summary.formatNotes ?? []));
  return lines;
}
