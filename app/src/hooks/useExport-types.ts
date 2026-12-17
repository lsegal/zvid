import type { Dispatch, SetStateAction } from "react";
import type { ExportState, ProjectState } from "../app/types.ts";
import type { AudioMix } from "../audio-mix/resolve.ts";
import type { ExportOptions, ExportRange } from "../export-options.ts";
import type { ExportProgress, SaveMethod } from "../harness/contracts";
import type { MediaItem } from "../media";
import type { SessionSettings } from "../session-settings";
import type { MeterSignature } from "../timeline-format.ts";
import type { WaveformPeaks } from "../waveform-peaks";

// How an export ended, for callers that wait on it.
export type ExportOutcome =
  | {
      kind: "done";
      fileName: string;
      summary: string;
      bytes: number;
      mimeType: string;
      saveMethod: SaveMethod;
    }
  | { kind: "failed"; message: string }
  | { kind: "canceled" };

export type ExportInputs = {
  isExporting: boolean;
  setIsExporting: Dispatch<SetStateAction<boolean>>;
  setExportState: Dispatch<SetStateAction<ExportState>>;
  updateExportState: (
    phase: ExportState["phase"],
    detail: string,
    progress?: number | null,
  ) => void;
  // The session: its clips, layers, effects, tempo, length and Session
  // Settings.
  project: ProjectState;
  mediaItems: MediaItem[];
  // The Audio row's waveform of the mix, for the range strip.
  audioPeaks: WaveformPeaks | undefined;
  signature: MeterSignature;
  beatUnit: number;
  // Whether the editor's preview is playing; the export yields more
  // between frames meanwhile.
  isPlaying: boolean;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
};

export type ExportDialogPhase = "editing" | "exporting" | "done";

// The session as it was when an export started. The export renders only
// this, so editing meanwhile doesn't change it, and the dialog shows it
// while exporting and once done.
export type ExportSnapshot = {
  takenAt: Date;
  project: ProjectState;
  session: SessionSettings;
  defaultRange: ExportRange;
  mediaItems: MediaItem[];
  // The Audio row's waveform of the mix, for the range strip.
  audioPeaks: WaveformPeaks | undefined;
  signature: MeterSignature;
  beatUnit: number;
};

// A running export, or one that ended while the dialog was hidden, as the
// status bar and the completion notice show it.
export type ExportActivity =
  | { kind: "running"; label: string; progress: number | null }
  | { kind: "done" | "failed"; label: string };

// What the Export dialog shows and does. See ExportDialog.
export type ExportDialogModel = {
  open: boolean;
  phase: ExportDialogPhase;
  options: ExportOptions;
  setOptions: Dispatch<SetStateAction<ExportOptions>>;
  session: SessionSettings;
  defaultRange: ExportRange;
  progress: ExportProgress | null;
  // Seconds left in the running export's render, once it can be estimated.
  secondsLeft: number | undefined;
  // When the running (or finished) export's snapshot was taken.
  snapshotTakenAt: Date | null;
  // What the last export did, shown once it finishes or fails.
  message: string;
  // Whether the done state offers Reveal file for the saved export.
  canReveal: boolean;
  // Whether the done state offers Share for the exported file.
  canShare: boolean;
  mediaItems: MediaItem[];
  clips: ProjectState["clips"];
  lanes: ProjectState["lanes"];
  effects: ProjectState["effects"];
  // What the dialog's preview plays and the export encodes.
  audioMix: AudioMix;
  // The Audio row's waveform of the mix, for the range strip.
  audioPeaks: WaveformPeaks | undefined;
  bpm: number;
  signature: MeterSignature;
  beatUnit: number;
  // The session's length in frames at its own frame rate.
  projectDurationFrames: number | undefined;
  startExport(): void;
  cancelExport(): void;
  revealFile(): void;
  // Opens the share sheet with the exported file, or else downloads it.
  share(): void;
  // Hides the dialog. A running export keeps going in the background.
  close(): void;
};

export type Remembered = {
  sessionName: string | null;
  options: ExportOptions;
  session: SessionSettings;
};
