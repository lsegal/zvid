import { type PointerEvent as ReactPointerEvent, useState } from "react";
import type { MidiNote } from "../../midi-clip.ts";
import { midiHistoryLabels } from "../../midi-editing.ts";
import {
  moveNote,
  type NoteEdge,
  noteKey,
  placeNote,
  resizeNote,
  resizeOverNotes,
  sameNotes,
} from "../../midi-piano-roll.ts";
import { PIANO_ROLL_ROW_PX } from "./piano-roll-rows.ts";

export type NoteDrag = {
  pointerId: number;
  index: number;
  // The edge a resize drags, or undefined for a move.
  edge?: NoteEdge;
  // Whether the drag moves a copy of the note, leaving the note in place.
  duplicate: boolean;
  from: MidiNote;
  startX: number;
  startY: number;
  // The clip's notes before the drag, with the copy at `index` when
  // duplicating.
  base: MidiNote[];
  // The clip's notes during the drag, the dragged one moved or resized.
  notes: MidiNote[];
};

type NoteDragOptions = {
  quarterPx: number;
  cellsPerQ: number;
  onAudition: (pitch: number) => void;
  // Selects the dropped note.
  onSelect: (keys: Iterable<string>) => void;
  onSetNotes: (notes: readonly MidiNote[], label: string) => void;
};

type DragPress = ReactPointerEvent<HTMLElement>;

// The edge of a note a press is on, or undefined in its middle.
function pressedEdge(event: DragPress) {
  return (event.target as Element).closest<HTMLElement>("[data-note-edge]")
    ?.dataset.noteEdge as NoteEdge | undefined;
}

// The drag that pressing the note at `index` starts: Ctrl/Cmd drags a copy.
export function noteDragFor(
  event: DragPress,
  notes: readonly MidiNote[],
  index: number,
  from: MidiNote,
): NoteDrag {
  const duplicate = event.ctrlKey || event.metaKey;
  const base = duplicate ? [...notes, { ...from }] : [...notes];
  return {
    pointerId: event.pointerId,
    index: duplicate ? notes.length : index,
    edge: duplicate ? undefined : pressedEdge(event),
    duplicate,
    from,
    startX: event.clientX,
    startY: event.clientY,
    base,
    notes: base,
  };
}

function sameNote(before: MidiNote, after: MidiNote) {
  return (
    before.pitch === after.pitch &&
    before.start === after.start &&
    before.length === after.length
  );
}

function dropLabel(drag: NoteDrag) {
  if (drag.edge) {
    return midiHistoryLabels.resizeNote;
  }
  return drag.duplicate
    ? midiHistoryLabels.duplicateNote
    : midiHistoryLabels.moveNote;
}

// A note's drag on the piano roll: moving it in time and pitch, resizing it by
// an edge, or moving a copy of it. The drop is one undo step.
export function usePianoRollNoteDrag({
  quarterPx,
  cellsPerQ,
  onAudition,
  onSelect,
  onSetNotes,
}: NoteDragOptions) {
  const [drag, setDrag] = useState<NoteDrag | null>(null);

  const draggedNotes = (current: NoteDrag, event: DragPress) => {
    const deltaQ = (event.clientX - current.startX) / quarterPx;
    const { base, index, from, edge } = current;
    if (edge) {
      return resizeNote(base, index, from, edge, deltaQ, cellsPerQ);
    }
    const deltaPitch = -Math.round(
      (event.clientY - current.startY) / PIANO_ROLL_ROW_PX,
    );
    return moveNote(base, index, from, deltaQ, deltaPitch, cellsPerQ);
  };

  // The drag `event`'s pointer makes, if any.
  const dragOf = (event: DragPress) =>
    drag?.pointerId === event.pointerId ? drag : null;

  return {
    drag,
    cancel: () => setDrag(null),
    start(event: DragPress, next: NoteDrag) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setDrag(next);
    },
    move(event: DragPress) {
      const current = dragOf(event);
      if (!current) {
        return;
      }
      const moved = draggedNotes(current, event);
      const before = current.notes[current.index];
      const after = moved[current.index];
      if (sameNote(before, after)) {
        return;
      }
      if (before.pitch !== after.pitch) {
        onAudition(after.pitch);
      }
      setDrag({ ...current, notes: moved });
    },
    end(event: DragPress, commit: boolean) {
      const current = dragOf(event);
      if (!current) {
        return;
      }
      setDrag(null);
      if (!commit || sameNotes(current.notes, current.base)) {
        return;
      }
      const { notes, index, from, edge } = current;
      onSelect([noteKey(notes[index])]);
      onSetNotes(
        edge ? resizeOverNotes(notes, index, from) : placeNote(notes, index),
        dropLabel(current),
      );
    },
  };
}
