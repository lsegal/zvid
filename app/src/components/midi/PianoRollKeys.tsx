import { isBlackKey, pitchName } from "../../midi-piano-roll.ts";
import { PIANO_ROLL_PITCHES, pianoRollRowTop } from "./piano-roll-rows.ts";

function keyClassName(pitch: number, played: boolean) {
  const black = isBlackKey(pitch) ? " piano-roll__key--black" : "";
  return `piano-roll__key${black}${played ? " piano-roll__key--played" : ""}`;
}

// The piano roll's keys down its left, each auditioning its pitch.
export function PianoRollKeys({
  height,
  onPlay,
  playedPitches,
}: {
  height: number;
  onPlay: (pitch: number) => void;
  playedPitches: ReadonlySet<number>;
}) {
  return (
    <div className="piano-roll__keys" style={{ height }}>
      {PIANO_ROLL_PITCHES.map((pitch) => (
        <button
          aria-label={`Play ${pitchName(pitch)}`}
          className={keyClassName(pitch, playedPitches.has(pitch))}
          key={pitch}
          onClick={() => onPlay(pitch)}
          tabIndex={-1}
          type="button"
        >
          {pitch % 12 === 0 ? pitchName(pitch) : null}
        </button>
      ))}
    </div>
  );
}

// The grid rows of the pitches being played.
export function PianoRollPlayedRows({
  playedPitches,
}: {
  playedPitches: ReadonlySet<number>;
}) {
  return PIANO_ROLL_PITCHES.filter((pitch) => playedPitches.has(pitch)).map(
    (pitch) => (
      <span
        className="piano-roll__played-row"
        data-piano-roll-played-row={pitch}
        key={pitch}
        style={{ top: pianoRollRowTop(pitch) }}
      />
    ),
  );
}
