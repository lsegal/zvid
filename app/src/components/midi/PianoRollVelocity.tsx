import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from "react";
import type { MidiNote } from "../../midi-clip.ts";
import { noteKey, pitchName, sameNotes } from "../../midi-piano-roll.ts";
import {
  clampVelocity,
  VELOCITY_MAX,
  VELOCITY_MIN,
  velocityAt,
} from "../../piano-roll-velocity.ts";
import { positionKey } from "../position-key.ts";
import {
  PianoRollVelocityResize,
  type VelocityLane,
} from "./PianoRollVelocityResize.tsx";
import {
  moveVelocityDrag,
  startVelocityDrag,
  type VelocityDrag,
} from "./piano-roll-velocity-drag.ts";

export { useVelocityLaneHeight } from "./PianoRollVelocityResize.tsx";

// The lane's top edge, which resizes it, and the room it leaves above the
// tallest stem.
const HANDLE_PX = 5;
// How far an arrow key moves a stem, and Shift+arrow.
const KEY_STEP = 1;
const SHIFT_KEY_STEP = 10;

type PianoRollVelocityProps = {
  notes: readonly MidiNote[];
  selectedKeys: ReadonlySet<string>;
  quarterPx: number;
  width: number;
  lane: VelocityLane;
  onSetVelocities: (notes: MidiNote[]) => void;
};

// The piano roll's velocity lane, docked along the bottom of its grid and
// scrolling across with it: a stem at each note's start as tall as its
// velocity. Dragging over the stems paints them to the height under the
// pointer; pressing a selected note's stem moves every selected note's
// velocity with it. Each drag is one undo step. Dragging the lane's top
// edge resizes it.
export function PianoRollVelocity({
  notes,
  selectedKeys,
  quarterPx,
  width,
  lane,
  onSetVelocities,
}: PianoRollVelocityProps) {
  const laneRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<VelocityDrag | null>(null);
  const shownNotes = drag?.notes ?? notes;
  const stemsPx = lane.height - HANDLE_PX;

  function lanePoint(event: { clientX: number; clientY: number }) {
    const bounds = laneRef.current?.getBoundingClientRect();
    if (!bounds) {
      return undefined;
    }
    return {
      x: event.clientX - bounds.left,
      velocity: velocityAt(event.clientY - bounds.top - HANDLE_PX, stemsPx),
    };
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as Element).closest("hr")) {
      return;
    }
    const point = lanePoint(event);
    if (!point) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag(
      startVelocityDrag(event.pointerId, notes, selectedKeys, point, quarterPx),
    );
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    const point = lanePoint(event);
    if (!point) {
      return;
    }
    setDrag(moveVelocityDrag(drag, point, quarterPx));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    setDrag(null);
    if (commit && !sameNotes(drag.notes, drag.base)) {
      onSetVelocities(drag.notes);
    }
  }

  function handleStemKeyDown(
    event: ReactKeyboardEvent<HTMLElement>,
    index: number,
  ) {
    const step = event.shiftKey ? SHIFT_KEY_STEP : KEY_STEP;
    const delta =
      event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0;
    if (!delta || drag) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const note = notes[index];
    const velocity = clampVelocity(note.velocity + delta);
    if (velocity !== note.velocity) {
      onSetVelocities(
        notes.map((other, at) =>
          at === index ? { ...note, velocity } : other,
        ),
      );
    }
  }

  return (
    <>
      <div className="piano-roll__velocity-corner">Vel</div>
      <div
        className="piano-roll__velocity"
        data-piano-roll-velocity
        onLostPointerCapture={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => endDrag(event, true)}
        ref={laneRef}
        style={{ width }}
      >
        <PianoRollVelocityResize lane={lane} />
        {shownNotes.map((note, index) => (
          <div
            aria-label={`${pitchName(note.pitch)} at beat ${+(note.start + 1).toFixed(2)} velocity`}
            aria-valuemax={VELOCITY_MAX}
            aria-valuemin={VELOCITY_MIN}
            aria-valuenow={note.velocity}
            className={`piano-roll__stem${selectedKeys.has(noteKey(note)) ? " piano-roll__stem--selected" : ""}`}
            data-stem-index={index}
            // Notes have no ids; a drag keeps each note's index.
            key={positionKey(index)}
            onKeyDown={(event) => handleStemKeyDown(event, index)}
            role="slider"
            style={{
              left: note.start * quarterPx,
              height: (note.velocity / VELOCITY_MAX) * stemsPx,
            }}
            tabIndex={-1}
            title={`Velocity ${note.velocity}`}
          />
        ))}
      </div>
    </>
  );
}
