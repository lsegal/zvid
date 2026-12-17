import { signatureById } from "../app/constants.ts";
import { logClient, pluralize } from "../app/util.ts";
import { isAudibleMix } from "../audio-mix/mix.ts";
import type { AudioMix } from "../audio-mix/resolve.ts";
import { CompositionRenderer } from "../CompositionPlayer";
import {
  type ExportOptions,
  exportSettings,
  exportTiming,
  normalizeExportFileName,
  projectDurationAt,
} from "../export-options.ts";
import { createExportTimeEstimator } from "../export-progress.ts";
import { getHarness, type SaveTarget } from "../harness";
import type { ExportResult } from "../harness/contracts";
import { retainObjectUrls } from "../object-url-retention.ts";
import { exportContainer } from "../session-settings";
import {
  audioMixOf,
  errorMessage,
  isAbort,
  renderClipsOf,
} from "./useExport-render.ts";
import {
  type ExportRunContext,
  prepareExportTarget,
} from "./useExport-target.ts";
import type {
  ExportActivity,
  ExportOutcome,
  ExportSnapshot,
} from "./useExport-types.ts";

// While the editor plays, the export renders at most one frame per this
// many milliseconds, so preview playback stays smooth.
const PLAYING_FRAME_YIELD_MS = 32;

type ExportEnd = { result: ExportActivity | null; outcome: ExportOutcome };

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

// Its own canvas, WebGL context, media elements and audio analysis, so
// the preview and the export never share renderer state.
function createExportRenderer(
  from: ExportSnapshot,
  settings: ReturnType<typeof exportSettings>,
  audioMix: AudioMix,
) {
  const { canvasWidth, canvasHeight, fps } = settings;
  const rendered = renderClipsOf(from.project);
  return new CompositionRenderer(
    {
      mediaItems: from.mediaItems,
      clips: rendered.clips,
      lanes: rendered.lanes,
      effects: rendered.effects,
      bpm: from.project.bpm,
      fps,
      signature: signatureById(from.project.signatureId),
      projectDurationFrames: projectDurationAt(
        from.project.projectDurationFrames,
        from.session.fps,
        fps,
      ),
      canvasWidth,
      canvasHeight,
      audioMix,
    },
    { audioAnalysis: "offline" },
  );
}

function reportExportDone(
  ctx: ExportRunContext,
  exportName: string,
  exported: ExportResult,
  saveTarget: SaveTarget,
): ExportEnd {
  const done =
    exported.saveMethod === "download"
      ? `Exported ${exportName} (${exported.summary}) through the browser download flow.`
      : `Saved ${exportName} (${exported.summary}).`;
  ctx.setStatus(done);
  ctx.setMessage(done);
  ctx.setSavedTarget(saveTarget);
  ctx.setExportedFile(
    new File([exported.blob], exportName, { type: exported.mimeType }),
  );
  logClient("export:complete", {
    filename: exportName,
    bytes: exported.bytes,
    mimeType: exported.mimeType,
    muxedWith: exported.muxedWith,
    saveMethod: exported.saveMethod,
    encoding: exported.encoding,
  });
  return {
    result: { kind: "done", label: `Exported ${exportName}` },
    outcome: {
      kind: "done",
      fileName: exportName,
      summary: exported.summary,
      bytes: exported.bytes,
      mimeType: exported.mimeType,
      saveMethod: exported.saveMethod,
    },
  };
}

function reportExportError(ctx: ExportRunContext, error: unknown): ExportEnd {
  if (isAbort(error)) {
    ctx.setStatus("Export canceled.");
    ctx.setMessage("Export canceled.");
    logClient("export:canceled", {});
    return { result: null, outcome: { kind: "canceled" } };
  }
  const message = errorMessage(error);
  ctx.setStatus(`Export failed: ${message}`);
  ctx.setMessage(`Export failed: ${message}`);
  logClient("export:error", { message });
  return {
    result: { kind: "failed", label: `Export failed: ${message}` },
    outcome: { kind: "failed", message: `Export failed: ${message}` },
  };
}

// Puts the dialog and the Export button back once the export ends.
function settleExport(ctx: ExportRunContext, result: ExportActivity | null) {
  ctx.abortRef.current = null;
  ctx.setPhase(result?.kind === "done" ? "done" : "editing");
  ctx.setProgress(null);
  ctx.setSecondsLeft(undefined);
  ctx.setIsExporting(false);
  ctx.setExportState({ phase: "idle", progress: null, detail: "" });
}

// Renders `from` with `exportOptions` and saves it to `preparedTarget`,
// or else wherever the harness asks the user to save it.
export async function runExport(
  ctx: ExportRunContext,
  exportOptions: ExportOptions,
  from: ExportSnapshot,
  preparedTarget?: SaveTarget,
): Promise<ExportOutcome> {
  const { bpm } = from.project;
  const settings = exportSettings(exportOptions);
  const { startSeconds, durationSeconds, frameCount } = exportTiming(
    exportOptions,
    bpm,
  );
  const container = exportContainer(settings.encoding.videoCodec);
  const exportName = normalizeExportFileName(exportOptions.fileName, container);

  const prepared = await prepareExportTarget(
    ctx,
    exportName,
    container,
    preparedTarget,
  );
  if ("outcome" in prepared) {
    return prepared.outcome;
  }
  const { saveTarget } = prepared;

  const abort = new AbortController();
  ctx.abortRef.current = abort;
  // Media replaced or removed in the editor meanwhile stays readable.
  const releaseMedia = retainObjectUrls(
    from.mediaItems.map((item) => item.previewUrl),
  );
  const audioMix = audioMixOf(from.project, from.mediaItems);
  const estimateSecondsLeft = createExportTimeEstimator();
  ctx.setSnapshot(from);
  ctx.setSecondsLeft(undefined);
  ctx.setPhase("exporting");
  ctx.setIsExporting(true);
  ctx.updateExportState(
    "preparing",
    `Preparing export (${pluralize(frameCount, "frame")})...`,
    null,
  );
  logClient("export:start", {
    startSeconds,
    durationSeconds,
    frameRate: settings.fps,
    frames: frameCount,
    canvasWidth: settings.canvasWidth,
    canvasHeight: settings.canvasHeight,
    encoding: settings.encoding,
    audioClips: audioMix.clips.length,
    audibleAudio: isAudibleMix(audioMix),
  });
  logClient("export:phase", { phase: "preparing", frames: frameCount });

  const exportRenderer = createExportRenderer(from, settings, audioMix);

  let end: ExportEnd = { result: null, outcome: { kind: "canceled" } };
  try {
    const exported = await getHarness().exportVideo({
      filename: exportName,
      saveTarget,
      canvas: exportRenderer.canvas,
      settings,
      startSeconds,
      durationSeconds,
      frameCount,
      bpm,
      audio: { mix: audioMix, mediaItems: from.mediaItems },
      signal: abort.signal,
      renderFrameAt: (frameQ, frameSeconds) =>
        exportRenderer.renderFrameAt(frameQ, frameSeconds),
      setPlayheadQ: () => {},
      yieldBetweenFrames: () =>
        wait(ctx.isPlayingRef.current ? PLAYING_FRAME_YIELD_MS : 0),
      onProgress: (update) => {
        ctx.setProgress(update);
        ctx.setSecondsLeft(estimateSecondsLeft(update, performance.now()));
        ctx.updateExportState(update.phase, update.detail, update.progress);
      },
      onLog: logClient,
    });
    end = reportExportDone(ctx, exportName, exported, saveTarget);
  } catch (error) {
    end = reportExportError(ctx, error);
  } finally {
    settleExport(ctx, end.result);
    exportRenderer.destroy();
    releaseMedia();
    // An export that ends out of sight says so until the dialog is shown.
    if (!ctx.openRef.current) {
      ctx.setUnseenResult(end.result);
    }
  }
  return end.outcome;
}
