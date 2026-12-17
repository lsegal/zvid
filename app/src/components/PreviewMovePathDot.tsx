// One point of a Move's path on the preview (PreviewMovePath.tsx): its
// Start, a waypoint, or its End, as a dot to drag, select, or remove.

import type { MouseEvent, PointerEvent } from "react";
import type { Point } from "../composition-transform.ts";
import {
  describeMovePoint,
  type MovePoint,
} from "../fx/effects/move/move-edit.ts";
import type { Size } from "../preview-edit.ts";

// How far inside the preview's edge, in CSS pixels, a point off it is
// pinned: half a selected dot and a little more, so all of it shows.
const EDGE_INSET_PX = 12;

// Where a point's dot goes on the preview: at the point, or pinned to the
// nearest spot just inside the preview's edge when the point is past it, so
// the dot can still be seen and dragged back. The preview clips anything
// outside it.
function placeDot(screen: Point, monitor: Size) {
  const inset = (value: number, size: number) =>
    Math.min(
      Math.max(value, Math.min(EDGE_INSET_PX, size / 2)),
      Math.max(size - EDGE_INSET_PX, size / 2),
    );
  const placed = {
    x: inset(screen.x, monitor.width),
    y: inset(screen.y, monitor.height),
  };
  return {
    ...placed,
    pinned: placed.x !== screen.x || placed.y !== screen.y,
  };
}

type DotPointerEvent = PointerEvent<HTMLButtonElement>;

type PreviewMovePathDotProps = {
  point: MovePoint;
  /** Where the point is on the preview, in CSS pixels. */
  screen: Point;
  monitor: Size;
  selected: boolean;
  onSelect: () => void;
  onPress: (event: DotPointerEvent) => void;
  onDrag: (event: DotPointerEvent) => void;
  onRelease: (event: DotPointerEvent) => void;
  /** Removes the point, if it is a waypoint. */
  onRemove: () => void;
};

export function PreviewMovePathDot({
  point,
  screen,
  monitor,
  selected,
  onSelect,
  onPress,
  onDrag,
  onRelease,
  onRemove,
}: PreviewMovePathDotProps) {
  const dot = placeDot(screen, monitor);
  const name = describeMovePoint(point);
  const isWaypoint = typeof point === "number";
  const where = dot.pinned ? " is off the preview" : "";
  const kind = isWaypoint ? "waypoint" : point;
  const pinnedClass = dot.pinned ? " preview-move-path__dot--pinned" : "";
  const remove = isWaypoint ? ", right-click or Alt-click to remove it" : "";
  return (
    <button
      type="button"
      className={`preview-move-path__dot preview-move-path__dot--${kind}${pinnedClass}`}
      data-testid={`preview-move-point-${point}`}
      data-pinned={dot.pinned || undefined}
      aria-label={`${name} of the Move path`}
      aria-pressed={selected}
      title={`${name}${where}. Drag to move it${remove}.`}
      style={{ left: dot.x, top: dot.y }}
      onClick={(event) => {
        // An Alt-click removed the waypoint on press.
        if (!event.altKey) {
          onSelect();
        }
      }}
      onPointerDown={onPress}
      onPointerMove={onDrag}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        onRemove();
      }}
    >
      {isWaypoint ? point : null}
    </button>
  );
}
