// Placing piano roll notes over the others of their pitch, which they trim
// (see midi-piano-roll.ts).
import { type MidiNote, withNoteStartMoved } from "./midi-clip.ts";
import { sortNotes } from "./midi-piano-roll-keys.ts";

const EPSILON = 1e-9;

// `other` trimmed off quarters `start` to `end`, keeping its longer uncovered
// side: itself when it doesn't overlap them, and nothing when it has no side.
function trimOff(other: MidiNote, start: number, end: number): MidiNote[] {
  const otherEnd = other.start + other.length;
  if (Math.min(end, otherEnd) - Math.max(start, other.start) <= EPSILON) {
    return [other];
  }
  const left = Math.max(0, start - other.start);
  const right = Math.max(0, otherEnd - end);
  if (left <= EPSILON && right <= EPSILON) {
    return [];
  }
  return left >= right
    ? [{ ...other, length: left }]
    : [withNoteStartMoved(other, end - other.start)];
}

/**
 * `notes` in start order with the note at `index` placed, trimming the
 * notes of its pitch it overlaps the way `resolveClipOverlaps` trims clips:
 * each keeps its longer uncovered side, and is removed when it has none.
 */
export function placeNote(
  notes: readonly MidiNote[],
  index: number,
): MidiNote[] {
  const placed = notes[index];
  if (!placed) {
    return sortNotes(notes);
  }
  const placedEnd = placed.start + placed.length;
  return sortNotes(
    notes.flatMap((note, noteIndex) =>
      noteIndex === index || note.pitch !== placed.pitch
        ? [note]
        : trimOff(note, placed.start, placedEnd),
    ),
  );
}

/**
 * `notes` in start order with each of `placed` (indexes into `notes`)
 * placed as `placeNote` places one: the other notes of their pitches they
 * overlap are trimmed or removed. Placed notes never trim each other.
 */
export function placeNotes(
  notes: readonly MidiNote[],
  placed: ReadonlySet<number>,
): MidiNote[] {
  let others = notes.filter((_, index) => !placed.has(index));
  for (const index of placed) {
    const note = notes[index];
    if (!note) {
      continue;
    }
    const end = note.start + note.length;
    others = others.flatMap((other) =>
      other.pitch !== note.pitch ? [other] : trimOff(other, note.start, end),
    );
  }
  return sortNotes([
    ...others,
    ...notes.filter((_, index) => placed.has(index)),
  ]);
}
