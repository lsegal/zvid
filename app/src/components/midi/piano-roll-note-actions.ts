import type { MidiNote } from "../../midi-clip.ts";
import { midiHistoryLabels } from "../../midi-editing.ts";
import {
  copyNotes,
  deleteNotes,
  duplicateNotes,
  type NoteSelectionEdit,
  noteKey,
  pasteNotes,
  shiftNotes,
} from "../../midi-piano-roll.ts";
import {
  getNoteClipboard,
  NOTE_SHIFTS,
  type NoteAction,
  setNoteClipboard,
} from "../../piano-roll-actions.ts";

export type NoteActionContext = {
  notes: readonly MidiNote[];
  selectedKeys: ReadonlySet<string>;
  cellsPerQ: number;
  // Where Paste puts the clipboard's first note.
  pasteQ: () => number;
  select: (keys: Iterable<string>) => void;
  setNotes: (notes: readonly MidiNote[], label: string) => void;
};

function applyEdit(
  context: NoteActionContext,
  edit: NoteSelectionEdit | undefined,
  label: string,
) {
  if (!edit) {
    return;
  }
  context.select(edit.keys);
  context.setNotes(edit.notes, label);
}

function removeSelected(context: NoteActionContext, label: string) {
  context.select([]);
  context.setNotes(deleteNotes(context.notes, context.selectedKeys), label);
}

function paste(context: NoteActionContext) {
  const clipboard = getNoteClipboard();
  if (!clipboard) {
    return false;
  }
  applyEdit(
    context,
    pasteNotes(context.notes, clipboard, context.pasteQ()),
    midiHistoryLabels.pasteNotes,
  );
  return true;
}

function runSelectionAction(
  context: NoteActionContext,
  action: Exclude<NoteAction, "paste">,
  selectedCount: number,
) {
  const { notes, selectedKeys, cellsPerQ } = context;
  switch (action) {
    case "delete":
      removeSelected(
        context,
        selectedCount > 1
          ? midiHistoryLabels.deleteNotes
          : midiHistoryLabels.deleteNote,
      );
      break;
    case "duplicate":
      applyEdit(
        context,
        duplicateNotes(notes, selectedKeys),
        midiHistoryLabels.duplicateNotes,
      );
      break;
    case "copy":
      setNoteClipboard(copyNotes(notes, selectedKeys));
      break;
    case "cut":
      setNoteClipboard(copyNotes(notes, selectedKeys));
      removeSelected(context, midiHistoryLabels.cutNotes);
      break;
    default: {
      const { cells, deltaPitch } = NOTE_SHIFTS[action];
      applyEdit(
        context,
        shiftNotes(notes, selectedKeys, cells / cellsPerQ, deltaPitch),
        deltaPitch
          ? midiHistoryLabels.transposeNotes
          : midiHistoryLabels.nudgeNotes,
      );
    }
  }
}

// Runs a note action on the selected notes, each edit one undo step.
// Returns whether the action applies: Paste needs the clipboard and the
// rest a selection.
export function runNoteAction(context: NoteActionContext, action: NoteAction) {
  if (action === "paste") {
    return paste(context);
  }
  const selectedCount = context.notes.filter((note) =>
    context.selectedKeys.has(noteKey(note)),
  ).length;
  if (!selectedCount) {
    return false;
  }
  runSelectionAction(context, action, selectedCount);
  return true;
}
