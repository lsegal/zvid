// The Export dialog's typed In and Out fields and its Reset range button.
import { useState } from "react";
import { quartersToSeconds, secondsToQuarters } from "../app/timeline-math.ts";
import {
  type ExportOptions,
  parseTimecode,
  snapToFrame,
} from "../export-options.ts";
import { formatTimecode } from "../timeline-format.ts";

type TimecodeFieldProps = {
  label: string;
  seconds: number;
  fps: number;
  disabled: boolean;
  onCommit(seconds: number): void;
};

// A typed In or Out, as `mm:ss:ff` (or plain seconds).
function TimecodeField({
  label,
  seconds,
  fps,
  disabled,
  onCommit,
}: TimecodeFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft !== null) {
      const parsed = parseTimecode(draft, fps);
      if (parsed !== undefined) {
        onCommit(parsed);
      }
    }
    setDraft(null);
  }
  return (
    <label className="export-range-field">
      <span>{label}</span>
      <input
        aria-label={`${label} timecode`}
        disabled={disabled}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
        spellCheck={false}
        type="text"
        value={draft ?? formatTimecode(seconds, fps)}
      />
    </label>
  );
}

export function ExportRangeFields({
  options,
  bpm,
  editing,
  setMarkerAt,
  onResetRange,
}: {
  options: ExportOptions;
  bpm: number;
  editing: boolean;
  setMarkerAt(marker: "in" | "out", q: number): void;
  onResetRange(): void;
}) {
  return (
    <div className="export-dialog__range-fields">
      <TimecodeField
        disabled={!editing}
        fps={options.fps}
        label="In"
        onCommit={(seconds) =>
          setMarkerAt(
            "in",
            snapToFrame(secondsToQuarters(seconds, bpm), options.fps, bpm),
          )
        }
        seconds={quartersToSeconds(options.inQ, bpm)}
      />
      <TimecodeField
        disabled={!editing}
        fps={options.fps}
        label="Out"
        onCommit={(seconds) =>
          setMarkerAt(
            "out",
            snapToFrame(secondsToQuarters(seconds, bpm), options.fps, bpm),
          )
        }
        seconds={quartersToSeconds(options.outQ, bpm)}
      />
      <button
        className="export-settings__reset"
        disabled={!editing}
        onClick={onResetRange}
        type="button"
      >
        Reset range
      </button>
      <span className="export-dialog__range-hint">
        Drag In and Out to choose the range; they snap to beats (Shift for
        frames). I and O set them at the playhead.
      </span>
    </div>
  );
}
