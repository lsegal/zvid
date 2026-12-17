// The piano roll's note edits and geometry, and the lane thumbnail's. Notes
// are a MIDI clip's (see midi-clip.ts): `start` and `length` in quarter notes
// from the clip's content start, so the clip's visible window starts
// `trimStartQ` quarters in.
import { type MidiNote, withNoteStartMoved } from "./midi-clip.ts";
import {
  clampPitch,
  NEW_NOTE_VELOCITY,
  noteKey,
  overlapsSpan,
  PIANO_ROLL_HIGH_PITCH,
  PIANO_ROLL_LOW_PITCH,
  roundQ,
  snapQ,
  sortNotes,
} from "./midi-piano-roll-keys.ts";

export {
  isBlackKey,
  NEW_NOTE_VELOCITY,
  noteKey,
  PIANO_ROLL_DEFAULT_PITCH,
  PIANO_ROLL_HIGH_PITCH,
  PIANO_ROLL_LOW_PITCH,
  pitchName,
  snapQ,
  sortNotes,
} from "./midi-piano-roll-keys.ts";
export { placeNote, placeNotes } from "./midi-piano-roll-place.ts";
export {
  copyNotes,
  duplicateNotes,
  type NoteClipboard,
  type NoteSelectionEdit,
  pasteNotes,
  shiftNotes,
} from "./midi-piano-roll-selection.ts";
export {
  type ThumbnailNote,
  thumbnailNotes,
  thumbnailPitchRange,
} from "./midi-piano-roll-thumbnail.ts";

/**
 * `notes` with a new note of `pitch` one cell long in the cell of a grid of
 * `cellsPerQ` cells a quarter at `startQ`, kept in start order.
 */
export function addNote(
  notes: readonly MidiNote[],
  pitch: number,
  startQ: number,
  cellsPerQ: number,
): MidiNote[] {
  return sortNotes([
    ...notes,
    {
      pitch: clampPitch(pitch),
      start: Math.max(0, snapQ(startQ, cellsPerQ)),
      length: 1 / cellsPerQ,
      velocity: NEW_NOTE_VELOCITY,
    },
  ]);
}

/**
 * `notes` with a stroke's new note in the cell of a grid of `cellsPerQ`
 * cells a quarter at `pitch` and `startQ`,
 * replacing any notes of that pitch from `base`, the clip before the stroke,
 * that reach into the cell. `notes` itself when the cell is off the grid or
 * the stroke already painted it.
 */
export function paintNote(
  notes: readonly MidiNote[],
  pitch: number,
  startQ: number,
  base: readonly MidiNote[],
  cellsPerQ: number,
): readonly MidiNote[] {
  const start = snapQ(startQ, cellsPerQ);
  const under = notes.filter(
    (note) =>
      note.pitch === pitch && overlapsSpan(note, start, start + 1 / cellsPerQ),
  );
  return under.some((note) => !base.includes(note)) ||
    start < 0 ||
    pitch < PIANO_ROLL_LOW_PITCH ||
    pitch > PIANO_ROLL_HIGH_PITCH
    ? notes
    : addNote(
        notes.filter((note) => !under.includes(note)),
        pitch,
        start,
        cellsPerQ,
      );
}

/**
 * `notes` with the note at `index` moved by `deltaQ` quarters and
 * `deltaPitch` semitones from `from`, its place before the move: snapped to
 * a grid of `cellsPerQ` cells a quarter, kept at or after the content start
 * and inside the roll's keys. The note keeps its index while it moves;
 * `sortNotes` reorders the result.
 */
export function moveNote(
  notes: readonly MidiNote[],
  index: number,
  from: MidiNote,
  deltaQ: number,
  deltaPitch: number,
  cellsPerQ: number,
): MidiNote[] {
  return notes.map((note, noteIndex) =>
    noteIndex === index
      ? {
          ...note,
          start: Math.max(0, roundQ(from.start + deltaQ, cellsPerQ)),
          pitch: clampPitch(from.pitch + deltaPitch),
        }
      : note,
  );
}

/** A note's edge a resize drags. */
export type NoteEdge = "start" | "end";

/**
 * `notes` with the note at `index` resized by dragging its `edge` `deltaQ`
 * quarters from `from`, its place before the drag. The dragged edge snaps to
 * a grid of `cellsPerQ` cells a quarter and the other stays put, so dragging the end changes the length
 * and dragging the start moves the note and changes its length the other
 * way. The note never gets shorter than one cell, nor starts before the
 * content start.
 */
export function resizeNote(
  notes: readonly MidiNote[],
  index: number,
  from: MidiNote,
  edge: NoteEdge,
  deltaQ: number,
  cellsPerQ: number,
): MidiNote[] {
  const endQ = from.start + from.length;
  const cellQ = 1 / cellsPerQ;
  const snapped = (valueQ: number) => roundQ(valueQ, cellsPerQ);
  return notes.map((note, noteIndex) => {
    if (noteIndex !== index) {
      return note;
    }
    if (edge === "end") {
      const end = Math.max(from.start + cellQ, snapped(endQ + deltaQ));
      return { ...note, start: from.start, length: end - from.start };
    }
    const start = Math.max(
      0,
      Math.min(endQ - cellQ, snapped(from.start + deltaQ)),
    );
    return withNoteStartMoved({ ...note, ...from }, start - from.start);
  });
}

/**
 * `notes` in start order after the note at `index` was resized from `from`,
 * without the notes of its pitch under the span it grew over. A note it
 * only touches, or overlapped before and didn't grow over, stays.
 */
export function resizeOverNotes(
  notes: readonly MidiNote[],
  index: number,
  from: MidiNote,
): MidiNote[] {
  const resized = notes[index];
  if (!resized) {
    return sortNotes(notes);
  }
  const under = (note: MidiNote) =>
    note.pitch === resized.pitch &&
    (overlapsSpan(note, resized.start, from.start) ||
      overlapsSpan(
        note,
        from.start + from.length,
        resized.start + resized.length,
      ));
  return sortNotes(
    notes.filter((note, noteIndex) => noteIndex === index || !under(note)),
  );
}

/** `notes` without the note at `index`. */
export function deleteNote(
  notes: readonly MidiNote[],
  index: number,
): MidiNote[] {
  return notes.filter((_, noteIndex) => noteIndex !== index);
}

/**
 * `notes` without the note of `pitch` sounding at `q`, or `notes` itself when
 * there is none.
 */
export function eraseNote(
  notes: readonly MidiNote[],
  pitch: number,
  q: number,
): readonly MidiNote[] {
  const index = notes.findIndex(
    (note) =>
      note.pitch === pitch && note.start <= q && q < note.start + note.length,
  );
  return index < 0 ? notes : deleteNote(notes, index);
}

/** `notes` without those whose `noteKey` is in `keys`. */
export function deleteNotes(
  notes: readonly MidiNote[],
  keys: ReadonlySet<string>,
): MidiNote[] {
  return notes.filter((note) => !keys.has(noteKey(note)));
}

/** Whether two note lists hold the same notes in the same order. */
export function sameNotes(
  left: readonly MidiNote[],
  right: readonly MidiNote[],
) {
  return (
    left.length === right.length &&
    left.every((note, index) => {
      const other = right[index];
      if (note.pitch !== other.pitch || note.start !== other.start) {
        return false;
      }
      return (
        note.length === other.length &&
        note.velocity === other.velocity &&
        JSON.stringify(note.expression) === JSON.stringify(other.expression)
      );
    })
  );
}
