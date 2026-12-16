import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { MidiNote } from "../../midi-clip.ts";
import { noteKey, pitchName } from "../../midi-piano-roll.ts";
import { positionKey } from "../position-key.ts";
import { pianoRollRowTop } from "./piano-roll-rows.ts";
import type { NoteDrag } from "./use-piano-roll-note-drag.ts";

type NoteButtonProps = {
  note: MidiNote;
  index: number;
  left: number;
  width: number;
  selected: boolean;
  dragging: boolean;
  onRemove: (index: number) => void;
  onAudition: (note: MidiNote) => void;
};

function noteClassName(selected: boolean, dragging: boolean) {
  return `piano-roll__note${selected ? " piano-roll__note--selected" : ""}${dragging ? " piano-roll__note--dragging" : ""}`;
}

function PianoRollNote({
  note,
  index,
  left,
  width,
  selected,
  dragging,
  onRemove,
  onAudition,
}: NoteButtonProps) {
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onRemove(index);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onAudition(note);
    }
  };
  return (
    <button
      aria-label={`${pitchName(note.pitch)} at beat ${+(note.start + 1).toFixed(2)}`}
      aria-pressed={selected}
      className={noteClassName(selected, dragging)}
      data-note-index={index}
      onKeyDown={handleKeyDown}
      style={{ left, width, top: pianoRollRowTop(note.pitch) }}
      title={`${pitchName(note.pitch)}: Delete or right-click to remove`}
      type="button"
    >
      <span
        className="piano-roll__note-edge piano-roll__note-edge--start"
        data-note-edge="start"
      />
      <span
        className="piano-roll__note-edge piano-roll__note-edge--end"
        data-note-edge="end"
      />
    </button>
  );
}

type NotesProps = {
  notes: readonly MidiNote[];
  drag: NoteDrag | null;
  selectedKeys: ReadonlySet<string>;
  quarterPx: number;
  gridWidth: number;
  onRemove: (index: number) => void;
  onAudition: (note: MidiNote) => void;
};

// The notes on the piano roll's grid that are in view: during a drag only the
// dragged one shows selected.
export function PianoRollNotes({
  notes,
  drag,
  selectedKeys,
  quarterPx,
  gridWidth,
  onRemove,
  onAudition,
}: NotesProps) {
  return notes.map((note, index) => {
    const left = note.start * quarterPx;
    const width = note.length * quarterPx;
    if (left + width <= 0 || left >= gridWidth) {
      return null;
    }
    const dragging = drag?.index === index;
    return (
      <PianoRollNote
        dragging={dragging}
        index={index}
        // Notes have no ids; a drag keeps each note's index.
        key={positionKey(index)}
        left={left}
        note={note}
        onAudition={onAudition}
        onRemove={onRemove}
        selected={drag ? dragging : selectedKeys.has(noteKey(note))}
        width={width}
      />
    );
  });
}
