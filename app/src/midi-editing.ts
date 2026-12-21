// Edits to a MIDI clip's notes and timeline, as project updates the FX
// panel's piano roll records in the undo history.
import { patchProjectState } from "./app/session-project.ts";
import type { ProjectState } from "./app/types.ts";
import type { MidiNote } from "./midi-clip.ts";
import type {
  MidiClipTimeline,
  MidiTimelineField,
} from "./midi-clip-timeline.ts";
import { midiTimelineOf } from "./midi-panel-model.ts";

export const midiHistoryLabels = {
  addNote: "Add Note",
  addNotes: "Add Notes",
  recordNote: "Record Note",
  moveNote: "Move Note",
  resizeNote: "Resize Note",
  deleteNote: "Delete Note",
  deleteNotes: "Delete Notes",
  duplicateNote: "Duplicate Note",
  setVelocity: "Set Note Velocity",
  duplicateNotes: "Duplicate Notes",
  nudgeNotes: "Nudge Notes",
  transposeNotes: "Transpose Notes",
  cutNotes: "Cut Notes",
  pasteNotes: "Paste Notes",
  timeline: {
    length: "Set MIDI Clip Length",
    start: "Move Start Marker",
    loopStart: "Move Loop Start",
    loopEnd: "Move Loop End",
  } satisfies Record<MidiTimelineField, string>,
  moveLoop: "Move Loop",
  loop: (loop: boolean) => (loop ? "Enable Clip Loop" : "Disable Clip Loop"),
};

/** `current` with the MIDI clip `spanId`'s notes replaced by `notes`. */
export function setSourceSpanNotes(
  current: ProjectState,
  spanId: string,
  notes: readonly MidiNote[],
): ProjectState {
  return patchProjectState(current, {
    sourceSpans: current.sourceSpans.map((span) =>
      span.id === spanId ? { ...span, notes: [...notes] } : span,
    ),
  });
}

/** `current` with the MIDI clip `spanId`'s timeline set to `timeline`. */
export function setSourceSpanMidiTimeline(
  current: ProjectState,
  spanId: string,
  timeline: MidiClipTimeline,
): ProjectState {
  const target = current.sourceSpans.find((span) => span.id === spanId);
  // Committing the timeline a clip already has, such as typing a field's
  // current value, changes nothing, so it records no undo step (#2059).
  if (
    target &&
    sameMidiTimeline(midiTimelineOf(target, current.bpm), timeline)
  ) {
    return current;
  }
  return patchProjectState(current, {
    sourceSpans: current.sourceSpans.map((span) =>
      span.id === spanId ? { ...span, midiTimeline: { ...timeline } } : span,
    ),
  });
}

// Every field of a MIDI clip timeline, so two timelines compare field by field.
const MIDI_TIMELINE_KEYS = [
  "length",
  "start",
  "loopStart",
  "loopEnd",
  "loop",
] as const satisfies readonly (keyof MidiClipTimeline)[];

function sameMidiTimeline(a: MidiClipTimeline, b: MidiClipTimeline) {
  return MIDI_TIMELINE_KEYS.every((key) => a[key] === b[key]);
}
