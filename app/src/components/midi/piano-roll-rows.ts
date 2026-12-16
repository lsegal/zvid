import {
  PIANO_ROLL_HIGH_PITCH,
  PIANO_ROLL_LOW_PITCH,
} from "../../midi-piano-roll.ts";

// A key row's height and a quarter note's width on the roll's grid.
export const PIANO_ROLL_ROW_PX = 10;
export const PIANO_ROLL_QUARTER_PX = 32;
// The ruler's height over the grid.
export const PIANO_ROLL_RULER_PX = 22;

// The roll's pitches, top row first.
export const PIANO_ROLL_PITCHES = Array.from(
  { length: PIANO_ROLL_HIGH_PITCH - PIANO_ROLL_LOW_PITCH + 1 },
  (_, index) => PIANO_ROLL_HIGH_PITCH - index,
);

// The top of `pitch`'s row on the grid, in pixels.
export function pianoRollRowTop(pitch: number) {
  return (PIANO_ROLL_HIGH_PITCH - pitch) * PIANO_ROLL_ROW_PX;
}
