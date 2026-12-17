// A MIDI clip's lane thumbnail geometry (see midi-piano-roll.ts).
import type { MidiNote } from "./midi-clip.ts";
import { PIANO_ROLL_DEFAULT_PITCH } from "./midi-piano-roll-keys.ts";

/**
 * The pitches a lane thumbnail spans: its notes' lowest to highest, widened
 * to at least an octave so a single note or a unison line sits mid-height.
 */
export function thumbnailPitchRange(notes: readonly MidiNote[]) {
  if (!notes.length) {
    return {
      low: PIANO_ROLL_DEFAULT_PITCH - 6,
      high: PIANO_ROLL_DEFAULT_PITCH + 6,
    };
  }
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const note of notes) {
    low = Math.min(low, note.pitch);
    high = Math.max(high, note.pitch);
  }
  const spread = Math.max(0, 12 - (high - low));
  return {
    low: low - Math.floor(spread / 2),
    high: high + Math.ceil(spread / 2),
  };
}

/** A note bar of a lane thumbnail, in fractions of the clip's box. */
export type ThumbnailNote = {
  left: number;
  width: number;
  top: number;
  height: number;
};

/**
 * The bars a clip's thumbnail draws for `notes` in its window of `lengthQ`
 * quarters from `trimStartQ`: notes outside the window are left out and the
 * rest cut to it. Each pitch takes a row, the highest at the top.
 */
export function thumbnailNotes(
  notes: readonly MidiNote[],
  trimStartQ: number,
  lengthQ: number,
): ThumbnailNote[] {
  if (lengthQ <= 0) {
    return [];
  }
  const { low, high } = thumbnailPitchRange(notes);
  const rows = high - low + 1;
  const endQ = trimStartQ + lengthQ;
  return notes.flatMap((note) => {
    const start = Math.max(note.start, trimStartQ);
    const end = Math.min(note.start + note.length, endQ);
    if (end <= start) {
      return [];
    }
    return [
      {
        left: (start - trimStartQ) / lengthQ,
        width: (end - start) / lengthQ,
        top: (high - note.pitch) / rows,
        height: 1 / rows,
      },
    ];
  });
}
