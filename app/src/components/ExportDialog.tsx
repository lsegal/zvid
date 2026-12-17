import { XMarkIcon } from "@heroicons/react/24/solid";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { getClipEndQ, secondsToQuarters } from "../app/timeline-math.ts";
import { isAudibleMix } from "../audio-mix/mix.ts";
import { CompositionPlayer } from "../CompositionPlayer";
import {
  type ExportRange,
  estimateExportBytes,
  exportTiming,
  frameQuarters,
  hasExportOptionsErrors,
  modifiedExportFields,
  moveExportMarker,
  projectDurationAt,
  resetExportSettings,
  snapToFrame,
  validateExportOptions,
} from "../export-options.ts";
import type { ExportDialogModel } from "../hooks/useExport.ts";
import { useRangePlayback } from "../hooks/useRangePlayback.ts";
import { DEFAULT_SESSION_SETTINGS } from "../session-settings.ts";
import { isTextEntryTarget } from "../space-shortcut.ts";
import { ExportActions, ExportStatus } from "./ExportActions";
import { ExportRangeFields } from "./ExportRangeFields";
import { ExportRangeTimeline } from "./ExportRangeTimeline";
import { ExportSettingsForm } from "./ExportSettingsForm";
import { ExportReadout, ExportTransport } from "./ExportTransport";
import { useVideoCodecSupport } from "./export-codec-support.ts";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import "./export-dialog.css";

function isFieldTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest("input, select, textarea, button, [role=slider]"))
  );
}

export function ExportDialog({ model }: { model: ExportDialogModel }) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const exporting = model.phase === "exporting";

  useEffect(() => {
    if (!exporting) {
      setConfirmCancel(false);
    }
  }, [exporting]);

  return (
    <Dialog
      open={model.open}
      onOpenChange={(open) => {
        if (!open) {
          model.close();
        }
      }}
    >
      <DialogContent
        aria-describedby="export-dialog-description"
        className="export-dialog"
        // With the cancel confirmation open, Esc only closes the
        // confirmation: this layer can still be listening for Esc until it
        // rerenders, and it hears the key first.
        onEscapeKeyDown={(event) => {
          if (confirmCancel) {
            event.preventDefault();
            setConfirmCancel(false);
          }
        }}
        // Esc and, mid-export, an outside click hide the dialog; a running
        // export keeps going in the background.
        onInteractOutside={(event) => {
          if (!exporting) {
            event.preventDefault();
          }
        }}
        onOpenAutoFocus={(event) => {
          // Focus the dialog itself, so Space, I and O work right away.
          event.preventDefault();
          contentRef.current
            ?.querySelector<HTMLElement>(".export-dialog__body")
            ?.focus();
        }}
        ref={contentRef}
      >
        {model.open ? (
          <ExportDialogBody
            confirmCancel={confirmCancel}
            model={model}
            setConfirmCancel={setConfirmCancel}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type ExportDialogBodyProps = {
  model: ExportDialogModel;
  confirmCancel: boolean;
  setConfirmCancel(confirm: boolean): void;
};

function ExportDialogBody({
  model,
  confirmCancel,
  setConfirmCancel,
}: ExportDialogBodyProps) {
  const { options, setOptions, session, bpm, signature, phase } = model;
  const editing = phase === "editing";
  const exporting = phase === "exporting";
  const playback = useRangePlayback(options, bpm);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const errors = validateExportOptions(options, bpm);
  const sizeValid = !errors.canvasWidth && !errors.canvasHeight;
  const support = useVideoCodecSupport(options, sizeValid && !errors.bitrate);
  const allErrors = validateExportOptions(options, bpm, support);
  const modified = modifiedExportFields(options, session);
  const timing = exportTiming(options, bpm);
  const minimumQ = frameQuarters(options.fps, bpm);
  // The preview keeps the last valid size while a size is being typed.
  const previewWidth = sizeValid
    ? options.canvasWidth
    : session.canvasWidth || DEFAULT_SESSION_SETTINGS.canvasWidth;
  const previewHeight = sizeValid
    ? options.canvasHeight
    : session.canvasHeight || DEFAULT_SESSION_SETTINGS.canvasHeight;
  const previewFps = errors.fps ? session.fps : options.fps;
  const contentEndQ = Math.max(
    model.defaultRange.outQ,
    ...model.clips.map((clip) => getClipEndQ(clip, bpm)),
    ...model.audioMix.clips.map((clip) =>
      secondsToQuarters(clip.startSeconds + clip.durationSeconds, bpm),
    ),
  );
  const totalQ = Math.max(contentEndQ, options.outQ);

  // Exporting and closing stop the dialog's playback.
  const { setIsPlaying } = playback;
  useEffect(() => {
    if (!editing) {
      setIsPlaying(false);
    }
  }, [editing, setIsPlaying]);

  function setRange(range: ExportRange) {
    setOptions((current) => ({ ...current, ...range }));
  }

  function setMarkerAt(marker: "in" | "out", q: number) {
    setRange(moveExportMarker(options, marker, q, minimumQ));
  }

  function stepFrame(direction: -1 | 1) {
    playback.setIsPlaying(false);
    const q = snapToFrame(playback.signal.get(), options.fps, bpm);
    playback.seek(Math.min(totalQ, Math.max(0, q + direction * minimumQ)));
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // The editor's shortcuts stay out of the dialog.
    event.stopPropagation();
    const modified = event.metaKey || event.ctrlKey || event.altKey;
    if (modified || isTextEntryTarget(event.target) || !editing) {
      return;
    }
    const key = event.key.toLowerCase();
    if (event.code === "Space") {
      event.preventDefault();
      playback.toggle();
    } else if (key === "i") {
      event.preventDefault();
      setMarkerAt("in", snapToFrame(playback.signal.get(), options.fps, bpm));
    } else if (key === "o") {
      event.preventDefault();
      setMarkerAt("out", snapToFrame(playback.signal.get(), options.fps, bpm));
    } else if (
      key === "enter" &&
      !isFieldTarget(event.target) &&
      !hasExportOptionsErrors(allErrors)
    ) {
      event.preventDefault();
      model.startExport();
    }
  }

  function onKeyUp(event: ReactKeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    // A focused button would also click on Space's release.
    if (event.code === "Space" && !isTextEntryTarget(event.target)) {
      event.preventDefault();
    }
  }

  // An invalid bitrate gives no meaningful size, so the estimate hides.
  const estimate = errors.bitrate
    ? undefined
    : estimateExportBytes(
        options,
        timing.durationSeconds,
        isAudibleMix(model.audioMix),
      );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the dialog's keyboard shortcuts.
    <div
      className="export-dialog__body"
      data-space-playback=""
      data-playhead-q={playback.playheadQ}
      data-playing={playback.isPlaying ? "true" : "false"}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      tabIndex={-1}
    >
      <DialogHeader>
        <button
          aria-label="Dismiss dialog"
          className="export-dialog__dismiss"
          onClick={model.close}
          title={
            exporting ? "Hide; the export keeps running (Esc)" : "Close (Esc)"
          }
          type="button"
        >
          <XMarkIcon aria-hidden="true" />
        </button>
        {/* Names the dialog for assistive tech; the actions take its place. */}
        <DialogTitle>Export</DialogTitle>
        <ExportActions
          canExport={!hasExportOptionsErrors(allErrors)}
          confirmCancel={confirmCancel}
          model={model}
          setConfirmCancel={setConfirmCancel}
        />
      </DialogHeader>

      <div className="export-dialog__main">
        <div className="export-dialog__preview-column">
          <div className="export-dialog__preview">
            <CompositionPlayer
              bpm={bpm}
              canvasHeight={previewHeight}
              canvasWidth={previewWidth}
              clips={model.clips}
              effects={model.effects}
              fps={previewFps}
              isAudibleScrubbing={false}
              isContinuousScrubbing={false}
              isPlaying={playback.isPlaying}
              isScrubbing={isScrubbing}
              lanes={model.lanes}
              audioMix={model.audioMix}
              mediaItems={model.mediaItems}
              playheadSignal={playback.signal}
              projectDurationFrames={projectDurationAt(
                model.projectDurationFrames,
                session.fps,
                previewFps,
              )}
            />
          </div>

          <ExportTransport
            editing={editing}
            options={options}
            playback={playback}
            stepFrame={stepFrame}
          />

          <ExportReadout
            bpm={bpm}
            durationSeconds={timing.durationSeconds}
            options={options}
            playheadQ={playback.playheadQ}
            signature={signature}
          />
        </div>

        <div className="export-dialog__side">
          <ExportSettingsForm
            disabled={!editing}
            errors={allErrors}
            modified={modified}
            onChange={setOptions}
            onReset={() =>
              setOptions((current) => resetExportSettings(current, session))
            }
            options={options}
            support={support}
          />
          <ExportStatus
            durationSeconds={timing.durationSeconds}
            estimateBytes={estimate}
            frameCount={timing.frameCount}
            model={model}
          />
        </div>
      </div>

      <div className="export-dialog__range">
        <ExportRangeFields
          bpm={bpm}
          editing={editing}
          onResetRange={() => setRange(model.defaultRange)}
          options={options}
          setMarkerAt={setMarkerAt}
        />
        <ExportRangeTimeline
          beatQ={model.beatUnit}
          bpm={bpm}
          clips={model.clips}
          fps={options.fps}
          lanes={model.lanes}
          audioPeaks={model.audioPeaks}
          mediaItems={model.mediaItems}
          minimumQ={minimumQ}
          onRangeChange={(range) => (editing ? setRange(range) : undefined)}
          onScrub={(q) => {
            playback.setIsPlaying(false);
            playback.seek(q);
          }}
          onScrubbingChange={setIsScrubbing}
          playheadQ={playback.playheadQ}
          range={options}
          totalQ={totalQ}
        />
        {allErrors.range ? (
          <small className="export-settings__error" role="alert">
            {allErrors.range}
          </small>
        ) : null}
      </div>
    </div>
  );
}
