import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { getShortcutLabels } from "../../app/shortcut-labels.ts";
import { isContextMenuPress, type MenuPoint } from "../../context-menu.ts";
import type { AuditionVoice } from "../../midi-audition.ts";
import {
  type ExpressionSample,
  expressionSampleAtStart,
  type MidiInstrument,
  type MidiNote,
} from "../../midi-clip.ts";
import type { MidiClipTimeline } from "../../midi-clip-timeline.ts";
import { midiHistoryLabels } from "../../midi-editing.ts";
import {
  type ComputerKeyboardEntry,
  computerKeyboardEntry,
} from "../../midi-input/computer-keyboard.ts";
import { type MidiInputHub, midiInputHub } from "../../midi-input/input-hub.ts";
import type { MidiClipModel } from "../../midi-panel-model.ts";
import {
  deleteNote,
  noteKey,
  PIANO_ROLL_DEFAULT_PITCH,
  PIANO_ROLL_HIGH_PITCH,
  placeNote,
  snapQ,
} from "../../midi-piano-roll.ts";
import {
  getNoteClipboard,
  type NoteAction,
  noteActionForKey,
  noteMenuEntries,
} from "../../piano-roll-actions.ts";
import {
  type PianoRollGrid,
  pianoRollCellsPerQ,
} from "../../piano-roll-grid.ts";
import {
  auditionClipNote,
  useArmedRollKeys,
} from "../../recording/armed-audition.ts";
import { useMidiPassActive } from "../../recording/record-source.ts";
import { chainHandlers } from "../../use-drag-scroll";
import { ZOOM_DEFAULT } from "../../zoom";
import { ContextMenu } from "../ContextMenu";
import { FxModulationClockContext } from "../fx/modulation-clock";
import type { FxEditMode } from "../fx/types";
import "../fx/fx-chain.css";
import "../fx/fx-device-title.css";
import "./midi-devices.css";
import { PianoRollHeader } from "./PianoRollHeader";
import { PianoRollHeldNote } from "./PianoRollHeldNotes";
import { PianoRollKeys, PianoRollPlayedRows } from "./PianoRollKeys";
import { isMidiControl } from "./PianoRollMidiControls";
import { PianoRollNotes } from "./PianoRollNotes";
import { PianoRollPlayhead, pianoRollPlayheadQ } from "./PianoRollPlayhead";
import { PianoRollRuler } from "./PianoRollRuler";
import { PianoRollVelocity, useVelocityLaneHeight } from "./PianoRollVelocity";
import { runNoteAction } from "./piano-roll-note-actions.ts";
import {
  PIANO_ROLL_PITCHES,
  PIANO_ROLL_QUARTER_PX,
  PIANO_ROLL_ROW_PX,
  PIANO_ROLL_RULER_PX,
  pianoRollRowTop,
} from "./piano-roll-rows.ts";
import { useComputerKeyboardEntry } from "./use-computer-keyboard-entry";
import { useMidiNoteCapture } from "./use-midi-note-capture";
import {
  noteDragFor,
  usePianoRollNoteDrag,
} from "./use-piano-roll-note-drag.ts";
import { usePianoRollPan } from "./use-piano-roll-pan";
import { usePianoRollStroke } from "./use-piano-roll-stroke";
import { usePianoRollView } from "./use-piano-roll-view";

export {
  PIANO_ROLL_QUARTER_PX,
  PIANO_ROLL_ROW_PX,
  PIANO_ROLL_RULER_PX,
} from "./piano-roll-rows.ts";

export type SetMidiClipNotes = (
  spanId: string,
  notes: readonly MidiNote[],
  label: string,
  mode?: FxEditMode,
) => void;

export type SetMidiClipTimeline = (
  spanId: string,
  timeline: MidiClipTimeline,
  label: string,
  mode?: FxEditMode,
) => void;

type PianoRollProps = {
  model: MidiClipModel;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onSetNotes: SetMidiClipNotes;
  onSetTimeline: SetMidiClipTimeline;
  // Plays a note through the clip's Synth; tests listen instead.
  onAudition?: (
    pitch: number,
    instrument: MidiInstrument,
    expression?: ExpressionSample,
    hold?: boolean,
    velocity?: number,
  ) => AuditionVoice | undefined;
  // Where MIDI keys come from; tests play a simulated device through it.
  midiHub?: MidiInputHub;
  // Whether the typing keyboard plays notes; tests keep their own.
  keyboardEntry?: ComputerKeyboardEntry;
};

const NO_SELECTION: ReadonlySet<string> = new Set();

// The index of the note an event's target is on, if any.
function noteIndexOf(target: EventTarget) {
  const noteElement = (target as Element).closest<HTMLElement>(
    "[data-note-index]",
  );
  return noteElement ? Number(noteElement.dataset.noteIndex) : undefined;
}

// The keys selected once Shift-clicking `key` toggles it.
function toggledKeys(selectedKeys: ReadonlySet<string>, key: string) {
  return selectedKeys.has(key)
    ? [...selectedKeys].filter((selected) => selected !== key)
    : [...selectedKeys, key];
}

// The pitch the roll opens on: its notes' average, or middle C when it has
// none.
function centerPitchOf(notes: readonly MidiNote[]) {
  return notes.length
    ? Math.round(
        notes.reduce((sum, note) => sum + note.pitch, 0) / notes.length,
      )
    : PIANO_ROLL_DEFAULT_PITCH;
}

// The selected notes' keys, for the clip they were selected in.
function useNoteSelection(spanId: string) {
  const [selection, setSelection] = useState({
    spanId,
    keys: NO_SELECTION,
  });
  const selectedKeys =
    selection.spanId === spanId ? selection.keys : NO_SELECTION;
  const select = (keys: Iterable<string>) =>
    setSelection({ spanId, keys: new Set(keys) });
  return { selectedKeys, select };
}

function PianoRollCollapsed({
  name,
  onToggleCollapsed,
  style,
}: {
  name: string;
  onToggleCollapsed: () => void;
  style: CSSProperties;
}) {
  return (
    <section
      aria-label={name}
      className="fx-device-panel fx-device-panel--collapsed piano-roll"
      style={style}
    >
      <button
        aria-expanded={false}
        aria-label="Expand Notes"
        className="fx-device-panel__strip"
        onClick={onToggleCollapsed}
        title="Expand Notes"
        type="button"
      >
        <span>Notes</span>
      </button>
    </section>
  );
}

function gridClassName(resizing: boolean, panning: boolean) {
  return `piano-roll__grid${resizing ? " piano-roll__grid--resizing" : ""}${panning ? " piano-roll__grid--panning" : ""}`;
}

// The selected MIDI clip's piano roll, after its Clip properties: a key for
// each pitch down the left and the clip's notes across, from its quarter 0,
// under its own ruler with the loop brace and Start marker (see
// PianoRollRuler). Pressing empty grid inside the clip's Length adds a note
// there and dragging on paints one in each cell crossed (see
// use-piano-roll-stroke.ts), dragging a note moves it in time and pitch,
// Ctrl/Cmd-dragging drops a copy instead, dragging either of its edges resizes
// it, and right-clicking a note deletes it while right-dragging deletes every
// note crossed; each edit is one undo step. Middle-dragging the grid pans the
// roll (see use-piano-roll-pan.ts), and dragging the ruler pans it left and
// right, zooming too when right-dragged up or down. A long press or the menu key opens the
// menu of note actions. A moved or copied note trims the notes of its pitch it
// lands on, the way clips do; painting or resizing over them removes them.
// Clicking a note selects it (Shift-click adds to the selection) and Escape
// clears the selection. The keys act on the selected notes (see
// piano-roll-actions.ts): the arrows nudge them a cell (Shift for half) or a
// semitone, Delete or Backspace deletes them, and Cmd/Ctrl+D, X, C and V
// duplicate, cut, copy and paste, pasting at the playhead. Clicking a note or a key
// auditions it through the clip's instrument. A read-only line follows the
// transport playhead to the note sounding (see PianoRollPlayhead), and a
// resizable velocity lane along the bottom edits the notes' velocities (see
// PianoRollVelocity). While the roll is open, MIDI keys audition their pitch
// and, while the transport plays, write notes at the playhead, each one undo
// step (see use-midi-note-capture.ts), once MIDI is on in the header. The
// header's other toggle has the typing keyboard do the same (see
// use-computer-keyboard-entry.ts).
export function PianoRoll({
  model,
  collapsed,
  onToggleCollapsed,
  onSetNotes,
  onSetTimeline,
  onAudition,
  midiHub = midiInputHub,
  keyboardEntry = computerKeyboardEntry,
}: PianoRollProps) {
  const { spanId, label, accent, notes, timeline, instrument } = model;
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const clock = useContext(FxModulationClockContext);
  const velocityLane = useVelocityLaneHeight();
  const [menuAnchor, setMenuAnchor] = useState<MenuPoint | null>(null);
  const { selectedKeys, select } = useNoteSelection(spanId);
  const { mac } = getShortcutLabels();
  const pan = usePianoRollPan(scrollRef);
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const quarterPx = PIANO_ROLL_QUARTER_PX * zoom;
  const [grid, setGrid] = useState<PianoRollGrid>("adaptive");
  const cellsPerQ = pianoRollCellsPerQ(grid, quarterPx);
  const { viewQ, fitWidth } = usePianoRollView({
    scrollRef,
    collapsed,
    notes,
    timeline,
    quarterPx,
    fitQuarterPx: PIANO_ROLL_QUARTER_PX,
  });
  const gridWidth = viewQ * quarterPx;
  const gridHeight = PIANO_ROLL_PITCHES.length * PIANO_ROLL_ROW_PX;
  const style = {
    "--fx-accent": accent,
    "--piano-roll-row": `${PIANO_ROLL_ROW_PX}px`,
    "--piano-roll-quarter": `${quarterPx}px`,
    "--piano-roll-cell": `${quarterPx / cellsPerQ}px`,
    "--piano-roll-ruler": `${PIANO_ROLL_RULER_PX}px`,
    "--piano-roll-velocity": `${velocityLane.height}px`,
    "--piano-roll-fit-width": `${fitWidth}px`,
  } as CSSProperties;

  // Opens on the clip's notes, or on middle C when it has none.
  const centerPitch = centerPitchOf(notes);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls once per clip and unfold, not on every note edit
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller) {
      scroller.scrollTop =
        PIANO_ROLL_RULER_PX +
        pianoRollRowTop(centerPitch) +
        0.5 * PIANO_ROLL_ROW_PX -
        (scroller.clientHeight - velocityLane.height) / 2;
    }
  }, [spanId, collapsed]);

  const audition = (
    pitch: number,
    expression?: ExpressionSample,
    hold = false,
    velocity?: number,
  ) =>
    onAudition
      ? onAudition(pitch, instrument, expression, hold, velocity)
      : auditionClipNote(spanId, pitch, instrument, expression, hold, velocity);
  // A note clicked on sounds as it starts.
  const auditionNoteFrom = ({ pitch, velocity, expression: curve }: MidiNote) =>
    audition(pitch, curve && expressionSampleAtStart(curve), false, velocity);
  const setNotes = (next: readonly MidiNote[], historyLabel: string) =>
    onSetNotes(spanId, next, historyLabel);

  const noteDrag = usePianoRollNoteDrag({
    quarterPx,
    cellsPerQ,
    onAudition: (pitch) => audition(pitch),
    onSelect: select,
    onSetNotes: setNotes,
  });
  const { drag } = noteDrag;
  const stroke = usePianoRollStroke({
    spanId,
    lengthQ: timeline.length,
    cellsPerQ,
    gridPoint,
    onAudition: (pitch) => audition(pitch),
    onPaint: select,
    onErase: (keys) =>
      select([...selectedKeys].filter((key) => !keys.includes(key))),
    onSetNotes,
  });
  const shownNotes = drag?.notes ?? stroke.notes ?? notes;

  // The clip's notes with the captures not yet back from the session, since
  // a chord's keys come up faster than the roll re-renders.
  const capturedNotes = useRef(notes);
  capturedNotes.current = notes;
  // A MIDI recording pass takes the keys for the clip it records.
  const midiPassActive = useMidiPassActive();
  const takesKeys = !collapsed && !midiPassActive;
  const withArmedTracks = useArmedRollKeys(takesKeys, spanId);
  const { heldNotes, playedPitches, midi, playKey, releaseKey } =
    useMidiNoteCapture({
      enabled: takesKeys,
      hub: midiHub,
      clip: model,
      clock,
      onAudition(pitch, velocity, expression, hold) {
        const voice = audition(pitch, expression, hold, velocity);
        return withArmedTracks(voice, pitch, expression, velocity);
      },
      onCapture(note) {
        const next = placeNote(
          [...capturedNotes.current, note],
          capturedNotes.current.length,
        );
        capturedNotes.current = next;
        // A drag's or a stroke's snapshot of the clip would overwrite the new
        // note.
        noteDrag.cancel();
        stroke.cancel();
        onSetNotes(spanId, next, midiHistoryLabels.recordNote);
      },
    });
  const keyboardEntryState = useComputerKeyboardEntry({
    active: takesKeys,
    entry: keyboardEntry,
    press: playKey,
    release: releaseKey,
  });

  // The pitch and quarter (from the clip's content start) under a point of
  // the grid.
  function gridPoint(event: { clientX: number; clientY: number }) {
    const bounds = gridRef.current?.getBoundingClientRect();
    if (!bounds) {
      return undefined;
    }
    const row = Math.floor((event.clientY - bounds.top) / PIANO_ROLL_ROW_PX);
    return {
      pitch: PIANO_ROLL_HIGH_PITCH - row,
      startQ: (event.clientX - bounds.left) / quarterPx,
    };
  }

  // Pressing a note auditions it and selects it, Shift toggling it in the
  // selection; otherwise the press drags it.
  function pressNote(event: ReactPointerEvent<HTMLDivElement>, index: number) {
    const from = notes[index];
    if (!from) {
      return;
    }
    auditionNoteFrom(from);
    const key = noteKey(from);
    if (event.shiftKey) {
      select(toggledKeys(selectedKeys, key));
      return;
    }
    select([key]);
    noteDrag.start(event, noteDragFor(event, notes, index, from));
  }

  function handleGridPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    // Right-clicks, and Ctrl-clicks, which macOS treats as right-clicks, erase.
    const erase = isContextMenuPress(event, mac);
    if ((event.button !== 0 && !erase) || stroke.isBusy(event.pointerId)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // The grid takes the focus so the panel hears Delete and Escape.
    gridRef.current?.focus({ preventScroll: true });
    if (erase) {
      stroke.startErase(event, notes);
      return;
    }
    const index = noteIndexOf(event.target);
    if (index !== undefined) {
      pressNote(event, index);
      return;
    }
    const point = gridPoint(event);
    if (!point || point.startQ >= timeline.length) {
      select([]);
      return;
    }
    stroke.start(event, notes);
  }

  function handleGridPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    stroke.move(event);
    noteDrag.move(event);
  }

  function endPointer(
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) {
    stroke.end(event, commit);
    noteDrag.end(event, commit);
  }

  function removeNote(index: number) {
    onSetNotes(spanId, deleteNote(notes, index), midiHistoryLabels.deleteNote);
  }

  // Where Paste puts the clipboard's first note: at the note the playhead
  // sounds, snapped to the grid, or at the clip's Start marker while the
  // playhead is outside the clip.
  function pasteQ() {
    const soundingQ = pianoRollPlayheadQ(
      model,
      clock?.signal.get() ?? Number.NaN,
    );
    return soundingQ === undefined
      ? timeline.start
      : snapQ(soundingQ, cellsPerQ);
  }

  const runAction = (action: NoteAction) =>
    runNoteAction(
      { notes, selectedKeys, cellsPerQ, pasteQ, select, setNotes },
      action,
    );

  // The note action keys act on the selected notes, and Escape clears the
  // selection, unless a note's own button handled the key.
  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    const busy = Boolean(drag || stroke.notes);
    if (event.defaultPrevented || busy || isMidiControl(event.target)) {
      return;
    }
    const action = noteActionForKey(event, mac);
    if (action) {
      if (runAction(action)) {
        event.preventDefault();
      }
    } else if (event.key === "Escape" && selectedKeys.size) {
      event.preventDefault();
      select([]);
    }
  }

  // A long press or the menu key on a note outside the selection selects it,
  // then the menu opens on the selection; on empty grid the selection stays.
  function handleGridContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (stroke.claimContextMenu() || drag) {
      return;
    }
    stroke.cancel();
    const index = noteIndexOf(event.target);
    const note = index === undefined ? undefined : notes[index];
    if (note && !selectedKeys.has(noteKey(note))) {
      select([noteKey(note)]);
    }
    gridRef.current?.focus({ preventScroll: true });
    setMenuAnchor({ x: event.clientX, y: event.clientY });
  }

  const name = `${label} notes`;

  if (collapsed) {
    return (
      <PianoRollCollapsed
        name={name}
        onToggleCollapsed={onToggleCollapsed}
        style={style}
      />
    );
  }

  return (
    <section
      aria-label={name}
      className="fx-device-panel piano-roll"
      onKeyDown={handlePanelKeyDown}
      style={style}
    >
      <PianoRollHeader
        grid={grid}
        keyboardEntry={keyboardEntry}
        keyboardEntryState={keyboardEntryState}
        midi={midi}
        midiHub={midiHub}
        onGridChange={setGrid}
        onToggleCollapsed={onToggleCollapsed}
        quarterPx={quarterPx}
      />
      <div className="piano-roll__scroll" data-fx-no-drag ref={scrollRef}>
        <div className="piano-roll__corner" />
        <PianoRollRuler
          onChange={(next, historyLabel, mode) =>
            onSetTimeline(spanId, next, historyLabel, mode)
          }
          quarterPx={quarterPx}
          onZoom={setZoom}
          scrollRef={scrollRef}
          timeline={timeline}
          viewQ={viewQ}
          zoom={zoom}
        />
        <PianoRollKeys
          height={gridHeight}
          onPlay={(pitch) => audition(pitch)}
          playedPitches={playedPitches}
        />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: painting and dragging notes are pointer gestures; each note's button deletes it from the keyboard */}
        <div
          className={gridClassName(Boolean(drag?.edge), pan.isGrabbing)}
          data-piano-roll-grid
          onContextMenu={handleGridContextMenu}
          {...chainHandlers(pan.handlers, {
            onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) =>
              endPointer(event, true),
            onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) =>
              endPointer(event, false),
            onPointerDown: handleGridPointerDown,
            onPointerMove: handleGridPointerMove,
            onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) =>
              endPointer(event, true),
          })}
          ref={gridRef}
          style={{ width: gridWidth, height: gridHeight }}
          tabIndex={-1}
        >
          <span
            className="piano-roll__beyond-end"
            style={{ left: timeline.length * quarterPx }}
          />
          <PianoRollPlayedRows playedPitches={playedPitches} />
          <PianoRollNotes
            drag={drag}
            gridWidth={gridWidth}
            notes={shownNotes}
            onAudition={auditionNoteFrom}
            onRemove={removeNote}
            quarterPx={quarterPx}
            selectedKeys={selectedKeys}
          />
          {heldNotes.map((note) => (
            <PianoRollHeldNote
              clip={model}
              key={`${note.pitch}:${note.startQ}`}
              note={note}
              quarterPx={quarterPx}
              top={pianoRollRowTop(note.pitch)}
            />
          ))}
          <PianoRollPlayhead model={model} quarterPx={quarterPx} />
        </div>
        <PianoRollVelocity
          lane={velocityLane}
          notes={shownNotes}
          onSetVelocities={(next) =>
            onSetNotes(spanId, next, midiHistoryLabels.setVelocity)
          }
          quarterPx={quarterPx}
          selectedKeys={selectedKeys}
          width={gridWidth}
        />
      </div>
      {/* The menu is portaled out of the panel, but React still bubbles its
          events here; stop them before the panel acts on its keys. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only stops the menu's events from reaching the panel */}
      <div
        className="piano-roll__menu"
        onContextMenu={stopMenuEvent}
        onKeyDown={stopMenuEvent}
        onPointerDown={stopMenuEvent}
      >
        <ContextMenu
          anchor={menuAnchor}
          entries={
            menuAnchor
              ? noteMenuEntries({
                  mac,
                  hasSelection: notes.some((note) =>
                    selectedKeys.has(noteKey(note)),
                  ),
                  canPaste: getNoteClipboard() !== undefined,
                  run: runAction,
                })
              : []
          }
          label="Note actions"
          onClose={() => setMenuAnchor(null)}
        />
      </div>
    </section>
  );
}

function stopMenuEvent(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}
