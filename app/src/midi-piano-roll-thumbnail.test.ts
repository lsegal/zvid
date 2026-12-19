import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MidiNote } from "./midi-clip.ts";
import { PIANO_ROLL_DEFAULT_PITCH } from "./midi-piano-roll-keys.ts";
import {
  thumbnailNotes,
  thumbnailPitchRange,
} from "./midi-piano-roll-thumbnail.ts";

const note = (pitch: number, start: number, length: number): MidiNote => ({
  pitch,
  start,
  length,
  velocity: 100,
});

describe("thumbnailPitchRange", () => {
  it("centres an octave on the default pitch when there are no notes", () => {
    assert.deepEqual(thumbnailPitchRange([]), {
      low: PIANO_ROLL_DEFAULT_PITCH - 6,
      high: PIANO_ROLL_DEFAULT_PITCH + 6,
    });
  });

  it("widens a single note to an octave around it", () => {
    assert.deepEqual(thumbnailPitchRange([note(64, 0, 1)]), {
      low: 58,
      high: 70,
    });
  });

  it("widens an odd shortfall with the extra row on top", () => {
    assert.deepEqual(thumbnailPitchRange([note(60, 0, 1), note(65, 1, 1)]), {
      low: 57,
      high: 69,
    });
  });

  it("keeps a span wider than an octave as is", () => {
    assert.deepEqual(thumbnailPitchRange([note(72, 0, 1), note(40, 1, 1)]), {
      low: 40,
      high: 72,
    });
  });
});

describe("thumbnailNotes", () => {
  it("draws nothing for an empty or negative window", () => {
    const notes = [note(60, 0, 1)];
    assert.deepEqual(thumbnailNotes(notes, 0, 0), []);
    assert.deepEqual(thumbnailNotes(notes, 0, -2), []);
  });

  it("draws nothing when there are no notes", () => {
    assert.deepEqual(thumbnailNotes([], 0, 4), []);
  });

  it("places notes by time and pitch, highest at the top", () => {
    const bars = thumbnailNotes([note(60, 0, 1), note(72, 2, 2)], 0, 4);
    assert.deepEqual(bars, [
      { left: 0, width: 0.25, top: 12 / 13, height: 1 / 13 },
      { left: 0.5, width: 0.5, top: 0, height: 1 / 13 },
    ]);
  });

  it("cuts notes to the trimmed window and leaves out those outside it", () => {
    const notes = [
      note(60, 0, 2), // straddles the window start
      note(62, 3, 4), // straddles the window end
      note(64, 6, 1), // after the window
      note(65, 0, 1), // ends exactly at the window start
    ];
    const bars = thumbnailNotes(notes, 1, 4);
    assert.equal(bars.length, 2);
    assert.deepEqual(
      bars.map(({ left, width }) => ({ left, width })),
      [
        { left: 0, width: 0.25 },
        { left: 0.5, width: 0.5 },
      ],
    );
  });
});
