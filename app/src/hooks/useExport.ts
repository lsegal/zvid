import { useCallback, useMemo, useRef, useState } from "react";
import {
  createExportOptions,
  defaultExportFileName,
  defaultExportRange,
  type ExportOptions,
  type ExportRange,
  reopenExportOptions,
} from "../export-options.ts";
import { describeExportActivity } from "../export-progress.ts";
import { canShareFile } from "../export-share.ts";
import { canRevealSavedFile, type SaveTarget } from "../harness";
import type { ExportProgress } from "../harness/contracts";
import { hasRenderableContent } from "../render-clips.ts";
import {
  exportContainer,
  sessionSettingsFromProject,
} from "../session-settings";
import { revealExportedFile, shareExportedFile } from "./useExport-actions.ts";
import { audioMixOf, renderClipsOf } from "./useExport-render.ts";
import { runExport } from "./useExport-run.ts";
import { useConfirmCloseWhileExporting } from "./useExport-state.ts";
import type { ExportRunContext } from "./useExport-target.ts";
import type {
  ExportActivity,
  ExportDialogModel,
  ExportDialogPhase,
  ExportInputs,
  ExportOutcome,
  ExportSnapshot,
  Remembered,
} from "./useExport-types.ts";

export { useExportState } from "./useExport-state.ts";
export type {
  ExportActivity,
  ExportDialogModel,
  ExportDialogPhase,
  ExportInputs,
  ExportOutcome,
  ExportSnapshot,
} from "./useExport-types.ts";

// Export opens the Export dialog, where the In→Out range and the settings
// are chosen; the dialog's Export renders that range to an MP4 and saves it.
// The export runs in the background: the dialog can be hidden and reopened
// meanwhile, and the editor stays usable.
export function useExport({
  isExporting,
  setIsExporting,
  setExportState,
  updateExportState,
  project,
  mediaItems,
  audioPeaks,
  signature,
  beatUnit,
  isPlaying,
  setIsPlaying,
  setStatus,
}: ExportInputs) {
  const { sessionName } = project;
  const session = sessionSettingsFromProject(project);
  const render = renderClipsOf(project);
  const currentAudioMix = useMemo(
    () => audioMixOf(project, mediaItems),
    [mediaItems, project],
  );
  const defaultRange = defaultExportRange({
    clips: render.clips,
    bpm: project.bpm,
    fps: session.fps,
    projectDurationFrames: project.projectDurationFrames,
    audioClips: currentAudioMix.clips,
  });
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<ExportDialogPhase>("editing");
  const [options, setOptions] = useState<ExportOptions>(() =>
    createExportOptions(session, defaultRange, defaultExportFileName(null)),
  );
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [message, setMessage] = useState("");
  const [snapshot, setSnapshot] = useState<ExportSnapshot | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | undefined>();
  // How an export that ended while the dialog was hidden went, until the
  // dialog is shown again.
  const [unseenResult, setUnseenResult] = useState<ExportActivity | null>(null);
  // Where the last successful export was saved, for Reveal file.
  const [savedTarget, setSavedTarget] = useState<SaveTarget | null>(null);
  // The last successful export's file, for Share.
  const [exportedFile, setExportedFile] = useState<File | null>(null);
  // The options last used, kept while the app is open (not saved) so
  // reopening Export picks up where it left off.
  const rememberedRef = useRef<Remembered | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  useConfirmCloseWhileExporting(isExporting);

  function openExportDialog() {
    if (isExporting) {
      return;
    }
    if (!hasRenderableContent(project)) {
      setStatus("Open a session or import media before exporting.");
      return;
    }
    const remembered = rememberedRef.current;
    setOptions(
      remembered && remembered.sessionName === sessionName
        ? reopenExportOptions(remembered.options, remembered.session, session)
        : createExportOptions(
            session,
            defaultRange,
            defaultExportFileName(
              sessionName,
              exportContainer(session.encoding.videoCodec),
            ),
          ),
    );
    // The dialog plays on its own; the editor's playback stops meanwhile.
    setIsPlaying(false);
    setPhase("editing");
    setProgress(null);
    setMessage("");
    setSavedTarget(null);
    setExportedFile(null);
    setSnapshot(null);
    setUnseenResult(null);
    setOpen(true);
  }

  // Shows the dialog again as it was: a running export's progress, or how
  // the last one ended.
  const reopenExportDialog = useCallback(() => {
    setUnseenResult(null);
    setOpen(true);
  }, []);

  const dismissExportActivity = useCallback(() => setUnseenResult(null), []);

  function close() {
    if (!abortRef.current) {
      rememberedRef.current = { sessionName, options, session };
    }
    setOpen(false);
  }

  function cancelExport() {
    abortRef.current?.abort();
  }

  const runContext: ExportRunContext = {
    setStatus,
    setMessage,
    setSnapshot,
    setSecondsLeft,
    setPhase,
    setProgress,
    setSavedTarget,
    setExportedFile,
    setUnseenResult,
    setIsExporting,
    setExportState,
    updateExportState,
    abortRef,
    openRef,
    isPlayingRef,
  };

  function takeSnapshot(): ExportSnapshot {
    return {
      takenAt: new Date(),
      project,
      session,
      defaultRange,
      mediaItems,
      audioPeaks,
      signature,
      beatUnit,
    };
  }

  function startExport() {
    if (isExporting) {
      return;
    }
    rememberedRef.current = { sessionName, options, session };
    setMessage("");
    setSavedTarget(null);
    setExportedFile(null);
    setUnseenResult(null);
    void runExport(runContext, options, takeSnapshot());
  }

  // Exports the session as it is now with its own settings, without the
  // dialog, over `range` (the default range when unset), saved to `target`
  // under the target's file name. The control surface exports this way.
  async function exportTo(
    target: SaveTarget,
    range?: ExportRange,
  ): Promise<ExportOutcome> {
    if (isExporting) {
      return { kind: "failed", message: "An export is already running." };
    }
    if (!hasRenderableContent(project)) {
      return { kind: "failed", message: "The session has nothing to export." };
    }
    setIsPlaying(false);
    setUnseenResult(null);
    return runExport(
      runContext,
      createExportOptions(session, range ?? defaultRange, target.filename),
      takeSnapshot(),
      target,
    );
  }

  function revealFile() {
    revealExportedFile(savedTarget, setStatus);
  }

  function share() {
    shareExportedFile(exportedFile, (failure) => {
      setStatus(failure);
      setMessage(failure);
    });
  }

  // Exporting and done show the snapshot the export rendered; editing shows
  // the session as it is now.
  const shown = phase !== "editing" && snapshot ? snapshot : null;
  const shownProject = shown?.project ?? project;
  const shownRender = shown ? renderClipsOf(shown.project) : render;
  const shownMediaItems = shown?.mediaItems ?? mediaItems;
  const shownAudioMix = useMemo(
    () =>
      shown ? audioMixOf(shown.project, shown.mediaItems) : currentAudioMix,
    [currentAudioMix, shown],
  );
  const exportDialog: ExportDialogModel = {
    open,
    phase,
    options,
    setOptions,
    session: shown?.session ?? session,
    defaultRange: shown?.defaultRange ?? defaultRange,
    progress,
    secondsLeft,
    snapshotTakenAt: shown?.takenAt ?? null,
    message,
    canReveal: canRevealSavedFile(window.harness, savedTarget),
    canShare: Boolean(
      exportedFile &&
        (canShareFile(exportedFile) || window.harness?.id === "web"),
    ),
    mediaItems: shownMediaItems,
    clips: shownRender.clips,
    lanes: shownRender.lanes,
    effects: shownRender.effects,
    audioMix: shownAudioMix,
    audioPeaks: shown ? shown.audioPeaks : audioPeaks,
    bpm: shownProject.bpm,
    signature: shown?.signature ?? signature,
    beatUnit: shown?.beatUnit ?? beatUnit,
    projectDurationFrames: shownProject.projectDurationFrames,
    startExport,
    cancelExport,
    revealFile,
    share,
    close,
  };

  // Shown in the status bar while the dialog is hidden.
  const activityLabel = describeExportActivity(progress, secondsLeft);
  const activityProgress = progress?.progress ?? null;
  const exportActivity = useMemo<ExportActivity | null>(
    () =>
      open
        ? null
        : isExporting
          ? {
              kind: "running",
              label: activityLabel,
              progress: activityProgress,
            }
          : unseenResult,
    [activityLabel, activityProgress, isExporting, open, unseenResult],
  );

  return {
    openExportDialog,
    exportTo,
    reopenExportDialog,
    dismissExportActivity,
    exportDialog,
    exportActivity,
  };
}
