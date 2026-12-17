// The piano roll's keys and grid, and the note helpers its edits share (see
// midi-piano-roll.ts).
import type { MidiNote } from "./midi-clip.ts";

// Edits snap to the roll's grid, given as its cells per quarter note (see
// piano-roll-grid.ts), and a click adds one cell at a firm velocity.
export const NEW_NOTE_VELOCITY = 100;
// The roll's lowest and highest keys: C1 to C8.
export const PIANO_ROLL_LOW_PITCH = 24;
export const PIANO_ROLL_HIGH_PITCH = 108;
// A clip without notes centers the roll on middle C.
export const PIANO_ROLL_DEFAULT_PITCH = 60;

const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];

/** `pitch`'s name, C4 being middle C (60). */
export function pitchName(pitch: number) {
  return `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}

/** Whether `pitch` is a black key. */
export function isBlackKey(pitch: number) {
  return NOTE_NAMES[((pitch % 12) + 12) % 12].endsWith("#");
}

/** `valueQ` snapped down to a grid of `cellsPerQ` cells a quarter. */
export function snapQ(valueQ: number, cellsPerQ: number) {
  return Math.floor(valueQ * cellsPerQ + 1e-9) / cellsPerQ;
}

// `valueQ` snapped to the nearest line of a grid of `cellsPerQ` cells a
// quarter.
export function roundQ(valueQ: number, cellsPerQ: number) {
  return Math.round(valueQ * cellsPerQ) / cellsPerQ;
}

export function clampPitch(pitch: number) {
  return Math.min(
    PIANO_ROLL_HIGH_PITCH,
    Math.max(PIANO_ROLL_LOW_PITCH, Math.round(pitch)),
  );
}

/** `notes` in start order, then low to high, as the session keeps them. */
export function sortNotes(notes: readonly MidiNote[]) {
  return [...notes].sort(
    (left, right) => left.start - right.start || left.pitch - right.pitch,
  );
}

// Whether `note` overlaps quarters `startQ` to `endQ`, more than touching.
export function overlapsSpan(note: MidiNote, startQ: number, endQ: number) {
  return (
    Math.min(note.start + note.length, endQ) - Math.max(note.start, startQ) >
    1e-9
  );
}

/**
 * A key naming a note by its pitch, start and length, which a selection
 * keeps across edits that reorder the notes.
 */
export function noteKey(note: MidiNote) {
  return `${note.pitch}:${note.start}:${note.length}`;
}
