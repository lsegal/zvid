import type { RecordRoot } from "./import/als/parse.ts";
import type { ProjectSession } from "./session.ts";
import type { VideoFormatProbe } from "./session-format.ts";

// Types shared by the Ableton Live set (.als) import modules.

// What the converter reports alongside the session it produced. The skipped
// entries name clips that were dropped.
export type AlsImportReport = {
  skippedTracks?: string[];
  /** False when no imported clip plays a Layers recording. */
  hasLayersVideo?: boolean;
  /** Where each ZVID Capture recording was saved, by filename. */
  recordRoots?: Record<string, RecordRoot>;
  /** Tracks whose clips play a Layers Record recording, by id. */
  layersRecordTracks?: string[];
};

export type ImportedAlsSession = ProjectSession & {
  importReport?: AlsImportReport;
};

export type AlsImportSummary = {
  tracks: number;
  clips: number;
  skippedTracks: string[];
  missingMedia: string[];
  /** Set when the set had no Layers video, so every clip is a placeholder. */
  noLayersVideo?: boolean;
  /** Notes on the canvas size and frame rate detected from the media. */
  formatNotes?: string[];
};

export type RecordingProbe = VideoFormatProbe & {
  numFrames: number;
  frameRate: number;
};
