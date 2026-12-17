// Edits to a piano roll's selected notes: moving, duplicating, copying and
// pasting them (see midi-piano-roll.ts).
import type { MidiNote } from "./midi-clip.ts";
import {
  noteKey,
  PIANO_ROLL_HIGH_PITCH,
  PIANO_ROLL_LOW_PITCH,
  sortNotes,
} from "./midi-piano-roll-keys.ts";
import { placeNotes } from "./midi-piano-roll-place.ts";

/** Notes after a selection edit, with the keys of the notes to select. */
export type NoteSelectionEdit = { notes: MidiNote[]; keys: Set<string> };

// `notes` with `added` appended and placed, selecting `added`.
function withPlacedNotes(
  notes: readonly MidiNote[],
  added: readonly MidiNote[],
): NoteSelectionEdit {
  const placed = new Set(added.map((_, index) => notes.length + index));
  return {
    notes: placeNotes([...notes, ...added], placed),
    keys: new Set(added.map(noteKey)),
  };
}

/**
 * `notes` with those whose `noteKey` is in `keys` moved `deltaQ` quarters
 * and `deltaPitch` semitones together, placed over the rest. The move is
 * cut short so no note starts before the content start or leaves the roll's
 * keys, keeping the notes' spacing; it returns undefined when nothing can
 * move.
 */
export function shiftNotes(
  notes: readonly MidiNote[],
  keys: ReadonlySet<string>,
  deltaQ: number,
  deltaPitch: number,
): NoteSelectionEdit | undefined {
  const selected = notes.filter((note) => keys.has(noteKey(note)));
  if (!selected.length) {
    return undefined;
  }
  const firstStart = Math.min(...selected.map((note) => note.start));
  const low = Math.min(...selected.map((note) => note.pitch));
  const high = Math.max(...selected.map((note) => note.pitch));
  const shiftQ = Math.max(deltaQ, -firstStart);
  const shiftPitch = Math.min(
    PIANO_ROLL_HIGH_PITCH - high,
    Math.max(PIANO_ROLL_LOW_PITCH - low, deltaPitch),
  );
  if (Math.abs(shiftQ) < 1e-9 && shiftPitch === 0) {
    return undefined;
  }
  return withPlacedNotes(
    notes.filter((note) => !keys.has(noteKey(note))),
    selected.map((note) => ({
      ...note,
      start: note.start + shiftQ,
      pitch: note.pitch + shiftPitch,
    })),
  );
}

/**
 * `notes` with copies of those whose `noteKey` is in `keys` placed right
 * after them: shifted by the span from the first one's start to the last
 * one's end. The copies are selected.
 */
export function duplicateNotes(
  notes: readonly MidiNote[],
  keys: ReadonlySet<string>,
): NoteSelectionEdit | undefined {
  const clipboard = copyNotes(notes, keys);
  if (!clipboard) {
    return undefined;
  }
  const selected = notes.filter((note) => keys.has(noteKey(note)));
  const firstStart = Math.min(...selected.map((note) => note.start));
  return pasteNotes(notes, clipboard, firstStart + clipboard.lengthQ);
}

/**
 * Copied notes, their starts from the first one's, and `lengthQ` from the
 * first one's start to the last one's end.
 */
export type NoteClipboard = {
  notes: readonly MidiNote[];
  lengthQ: number;
};

/** The clipboard for the notes whose `noteKey` is in `keys`. */
export function copyNotes(
  notes: readonly MidiNote[],
  keys: ReadonlySet<string>,
): NoteClipboard | undefined {
  const selected = notes.filter((note) => keys.has(noteKey(note)));
  if (!selected.length) {
    return undefined;
  }
  const firstStart = Math.min(...selected.map((note) => note.start));
  const lastEnd = Math.max(...selected.map((note) => note.start + note.length));
  return {
    notes: sortNotes(
      selected.map((note) => ({ ...note, start: note.start - firstStart })),
    ),
    lengthQ: lastEnd - firstStart,
  };
}

/**
 * `notes` with `clipboard`'s notes placed from `atQ`, keeping their spacing
 * and pitches. The pasted notes are selected.
 */
export function pasteNotes(
  notes: readonly MidiNote[],
  clipboard: NoteClipboard,
  atQ: number,
): NoteSelectionEdit {
  const startQ = Math.max(0, atQ);
  return withPlacedNotes(
    notes,
    clipboard.notes.map((note) => ({ ...note, start: startQ + note.start })),
  );
}
