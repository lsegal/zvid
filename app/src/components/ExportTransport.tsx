// The Export dialog's transport buttons and position readout.
import {
  ArrowPathRoundedSquareIcon,
  BackwardIcon,
  ForwardIcon,
  PauseIcon,
  PlayIcon,
} from "@heroicons/react/24/solid";
import { quartersToSeconds } from "../app/timeline-math.ts";
import { type ExportOptions, formatMusicalLength } from "../export-options.ts";
import type { useRangePlayback } from "../hooks/useRangePlayback.ts";
import {
  formatMusicalPosition,
  formatTimecode,
  type MeterSignature,
} from "../timeline-format.ts";

type RangePlayback = ReturnType<typeof useRangePlayback>;

export function ExportTransport({
  playback,
  options,
  editing,
  stepFrame,
}: {
  playback: RangePlayback;
  options: ExportOptions;
  editing: boolean;
  stepFrame(direction: -1 | 1): void;
}) {
  return (
    <div className="export-dialog__transport">
      <button
        aria-label="Jump to In"
        className="transport-button transport-button--skip-start"
        disabled={!editing}
        onClick={() => playback.seek(options.inQ)}
        title="Jump to In"
        type="button"
      >
        <BackwardIcon aria-hidden="true" />
      </button>
      <button
        aria-label="Step back one frame"
        className="transport-button export-dialog__step"
        disabled={!editing}
        onClick={() => stepFrame(-1)}
        title="Step back one frame"
        type="button"
      >
        −1
      </button>
      <button
        aria-label={playback.isPlaying ? "Pause" : "Play"}
        className="transport-button transport-button--primary"
        disabled={!editing}
        onClick={playback.toggle}
        title={playback.isPlaying ? "Pause (Space)" : "Play (Space)"}
        type="button"
      >
        {playback.isPlaying ? (
          <PauseIcon aria-hidden="true" />
        ) : (
          <PlayIcon aria-hidden="true" />
        )}
      </button>
      <button
        aria-label="Step forward one frame"
        className="transport-button export-dialog__step"
        disabled={!editing}
        onClick={() => stepFrame(1)}
        title="Step forward one frame"
        type="button"
      >
        +1
      </button>
      <button
        aria-label="Jump to Out"
        className="transport-button transport-button--skip-end"
        disabled={!editing}
        onClick={() => playback.seek(options.outQ)}
        title="Jump to Out"
        type="button"
      >
        <ForwardIcon aria-hidden="true" />
      </button>
      <button
        aria-label="Loop In to Out"
        aria-pressed={playback.loop}
        className={`transport-button export-dialog__loop${
          playback.loop ? " export-dialog__loop--on" : ""
        }`}
        disabled={!editing}
        onClick={() => playback.setLoop(!playback.loop)}
        title="Loop In to Out"
        type="button"
      >
        <ArrowPathRoundedSquareIcon aria-hidden="true" />
      </button>
    </div>
  );
}

export function ExportReadout({
  playheadQ,
  options,
  bpm,
  signature,
  durationSeconds,
}: {
  playheadQ: number;
  options: ExportOptions;
  bpm: number;
  signature: MeterSignature;
  durationSeconds: number;
}) {
  const position = (q: number) =>
    `${formatMusicalPosition(q, signature)} · ${formatTimecode(
      quartersToSeconds(q, bpm),
      options.fps,
    )}`;
  const rangeLengthQ = options.outQ - options.inQ;
  return (
    <dl className="export-dialog__readout">
      <div>
        <dt>Position</dt>
        <dd data-export-readout="position">{position(playheadQ)}</dd>
      </div>
      <div>
        <dt>In</dt>
        <dd data-export-readout="in">{position(options.inQ)}</dd>
      </div>
      <div>
        <dt>Out</dt>
        <dd data-export-readout="out">{position(options.outQ)}</dd>
      </div>
      <div>
        <dt>Duration</dt>
        <dd data-export-readout="duration">
          {formatMusicalLength(rangeLengthQ, signature)} ·{" "}
          {formatTimecode(durationSeconds, options.fps)}
        </dd>
      </div>
    </dl>
  );
}
