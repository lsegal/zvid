import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MidiNote } from "../../midi-clip.ts";
import { midiHistoryLabels } from "../../midi-editing.ts";
import { noteKey } from "../../midi-piano-roll.ts";
import {
  getNoteClipboard,
  setNoteClipboard,
} from "../../piano-roll-actions.ts";
import {
  type NoteActionContext,
  runNoteAction,
} from "./piano-roll-note-actions.ts";

const C4: MidiNote = { pitch: 60, start: 0, length: 1, velocity: 100 };
const E4: MidiNote = { pitch: 64, start: 1, length: 1, velocity: 100 };

function context(selected: MidiNote[]) {
  const edits: { notes: readonly MidiNote[]; label: string }[] = [];
  const selections: string[][] = [];
  const value: NoteActionContext = {
    notes: [C4, E4],
    selectedKeys: new Set(selected.map(noteKey)),
    cellsPerQ: 4,
    pasteQ: () => 2,
    select: (keys) => selections.push([...keys]),
    setNotes: (notes, label) => edits.push({ notes, label }),
  };
  return { value, edits, selections };
}

describe("runNoteAction", () => {
  it("does nothing without a selection, except Paste", () => {
    setNoteClipboard(undefined);
    const { value, edits } = context([]);
    assert.equal(runNoteAction(value, "delete"), false);
    assert.equal(runNoteAction(value, "pitchUp"), false);
    assert.equal(runNoteAction(value, "paste"), false);
    assert.deepEqual(edits, []);
  });

  it("deletes the selected notes, one undo step named by their count", () => {
    const one = context([C4]);
    assert.equal(runNoteAction(one.value, "delete"), true);
    assert.deepEqual(one.selections, [[]]);
    assert.deepEqual(one.edits, [
      { notes: [E4], label: midiHistoryLabels.deleteNote },
    ]);

    const both = context([C4, E4]);
    runNoteAction(both.value, "delete");
    assert.deepEqual(both.edits, [
      { notes: [], label: midiHistoryLabels.deleteNotes },
    ]);
  });

  it("transposes the selection and selects the moved notes", () => {
    const { value, edits, selections } = context([C4]);
    assert.equal(runNoteAction(value, "pitchUp"), true);
    assert.equal(edits[0]?.label, midiHistoryLabels.transposeNotes);
    assert.ok(edits[0]?.notes.some((note) => note.pitch === 61));
    assert.deepEqual(selections, [[noteKey({ ...C4, pitch: 61 })]]);
  });

  it("nudges by a grid cell", () => {
    const { value, edits } = context([E4]);
    runNoteAction(value, "nudgeRight");
    assert.equal(edits[0]?.label, midiHistoryLabels.nudgeNotes);
    assert.ok(edits[0]?.notes.some((note) => note.start === 1.25));
  });

  it("cuts to the clipboard and pastes it at the paste point", () => {
    setNoteClipboard(undefined);
    const cut = context([C4]);
    runNoteAction(cut.value, "cut");
    assert.deepEqual(cut.edits, [
      { notes: [E4], label: midiHistoryLabels.cutNotes },
    ]);

    const paste = context([]);
    assert.equal(runNoteAction(paste.value, "paste"), true);
    assert.equal(paste.edits[0]?.label, midiHistoryLabels.pasteNotes);
    assert.ok(
      paste.edits[0]?.notes.some(
        (note) => note.pitch === 60 && note.start === 2,
      ),
    );
    setNoteClipboard(undefined);
  });

  it("duplicates the selection right after it and selects the copies", () => {
    const { value, edits, selections } = context([C4, E4]);
    assert.equal(runNoteAction(value, "duplicate"), true);
    const copies = [
      { ...C4, start: 2 },
      { ...E4, start: 3 },
    ];
    assert.equal(edits.length, 1);
    assert.equal(edits[0]?.label, midiHistoryLabels.duplicateNotes);
    assert.deepEqual(
      [...(edits[0]?.notes ?? [])].sort((a, b) => a.start - b.start),
      [C4, E4, ...copies],
    );
    assert.deepEqual(
      [...(selections[0] ?? [])].sort(),
      copies.map(noteKey).sort(),
    );
  });

  it("copies the selection to the clipboard without editing", () => {
    setNoteClipboard(undefined);
    const { value, edits, selections } = context([E4]);
    assert.equal(runNoteAction(value, "copy"), true);
    assert.deepEqual(getNoteClipboard(), {
      notes: [{ ...E4, start: 0 }],
      lengthQ: 1,
    });
    assert.deepEqual(edits, []);
    assert.deepEqual(selections, []);
    setNoteClipboard(undefined);
  });

  it("applies but records no edit when a shift cannot move the notes", () => {
    const { value, edits, selections } = context([C4]);
    assert.equal(runNoteAction(value, "nudgeLeft"), true);
    assert.deepEqual(edits, []);
    assert.deepEqual(selections, []);
  });
});
