import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MidiNote } from "./midi-clip.ts";
import { placeNote, placeNotes } from "./midi-piano-roll-place.ts";

const note = (pitch: number, start: number, length: number): MidiNote => ({
  pitch,
  start,
  length,
  velocity: 100,
});

describe("placing a note that isn't there", () => {
  it("only sorts the notes when the index is out of range", () => {
    const notes = [note(60, 2, 1), note(60, 0, 4), note(62, 0, 1)];
    const sorted = [note(60, 0, 4), note(62, 0, 1), note(60, 2, 1)];
    assert.deepEqual(placeNote(notes, 3), sorted);
    assert.deepEqual(placeNote(notes, -1), sorted);
    assert.deepEqual(placeNote([], 0), []);
  });

  it("returns a new array, leaving the input untouched", () => {
    const notes = [note(60, 1, 1), note(60, 0, 1)];
    const placed = placeNote(notes, 5);
    assert.notEqual(placed, notes);
    assert.deepEqual(notes, [note(60, 1, 1), note(60, 0, 1)]);
  });
});

describe("placing several notes, some of which aren't there", () => {
  it("skips missing indexes and still places the rest", () => {
    const notes = [note(60, 0, 4), note(60, 1, 1)];
    // Index 7 names no note, so only the note at 1 trims the long one.
    assert.deepEqual(placeNotes(notes, new Set([7, 1])), [
      note(60, 1, 1),
      note(60, 2, 2),
    ]);
  });

  it("only sorts the notes when no index names a note", () => {
    const notes = [note(60, 2, 1), note(60, 0, 4)];
    assert.deepEqual(placeNotes(notes, new Set([2, 9])), [
      note(60, 0, 4),
      note(60, 2, 1),
    ]);
  });
});
