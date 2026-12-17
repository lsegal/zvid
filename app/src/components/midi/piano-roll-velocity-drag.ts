// Dragging over the piano roll's velocity lane: painting stems to the height
// under the pointer, or shifting the selected notes' velocities together.
import type { MidiNote } from "../../midi-clip.ts";
import { noteKey } from "../../midi-piano-roll.ts";
import {
  paintVelocities,
  shiftVelocities,
  stemsBetween,
} from "../../piano-roll-velocity.ts";

export type VelocityDrag = {
  pointerId: number;
  // The clip's notes before the drag.
  base: MidiNote[];
  // The notes during the drag.
  notes: MidiNote[];
} & (
  | // Paints each stem the pointer crosses to the height under it.
  { mode: "paint"; lastX: number; lastVelocity: number }
  // Shifts the selected notes by as much as the pressed stem moved.
  | { mode: "shift"; indexes: ReadonlySet<number>; anchor: number }
);

export type LanePoint = { x: number; velocity: number };

// The drag a press at `point` starts: a shift when it lands on one of
// several selected notes' stems, a paint otherwise.
export function startVelocityDrag(
  pointerId: number,
  notes: readonly MidiNote[],
  selectedKeys: ReadonlySet<string>,
  point: LanePoint,
  quarterPx: number,
): VelocityDrag {
  const base = [...notes];
  const hit = stemsBetween(base, point.x, point.x, quarterPx);
  const selected = new Set(
    base.flatMap((note, index) =>
      selectedKeys.has(noteKey(note)) ? [index] : [],
    ),
  );
  const anchor = hit.find((index) => selected.has(index));
  if (anchor !== undefined && selected.size > 1) {
    const delta = point.velocity - base[anchor].velocity;
    return {
      pointerId,
      base,
      notes: shiftVelocities(base, selected, delta),
      mode: "shift",
      indexes: selected,
      anchor,
    };
  }
  return {
    pointerId,
    base,
    notes: paintVelocities(base, point, point, quarterPx),
    mode: "paint",
    lastX: point.x,
    lastVelocity: point.velocity,
  };
}

// The `drag` after the pointer moves to `point`.
export function moveVelocityDrag(
  drag: VelocityDrag,
  point: LanePoint,
  quarterPx: number,
): VelocityDrag {
  if (drag.mode === "shift") {
    const delta = point.velocity - drag.base[drag.anchor].velocity;
    return {
      ...drag,
      notes: shiftVelocities(drag.base, drag.indexes, delta),
    };
  }
  return {
    ...drag,
    notes: paintVelocities(
      drag.notes,
      { x: drag.lastX, velocity: drag.lastVelocity },
      point,
      quarterPx,
    ),
    lastX: point.x,
    lastVelocity: point.velocity,
  };
}
