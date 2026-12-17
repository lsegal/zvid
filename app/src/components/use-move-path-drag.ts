// Dragging a Move's points by their dots on the preview
// (PreviewMovePath.tsx): each drag edits the point transiently and commits
// once as one undo step.

import { type PointerEvent, useRef } from "react";
import type { LayerMove, MoveSource, Point } from "../composition-transform.ts";
import {
  type MovePoint,
  movePointParameters,
  movePointTransform,
} from "../fx/effects/move/move-edit.ts";
import { selectMovePoint } from "../fx/effects/move/move-point-selection.ts";
import type { MovePath } from "../move-path.ts";
import {
  constrainDragDelta,
  offsetTransformPosition,
  type Size,
  toParentDelta,
} from "../preview-edit.ts";
import type { PreviewMovePathEditing } from "./PreviewMovePath";
import { removePathWaypoint } from "./preview-move-path-waypoints.ts";

type DragState = {
  pointerId: number;
  point: MovePoint;
  startClient: Point;
  startPosition: Point;
  // Canvas pixels per CSS pixel when the drag started.
  scale: Point;
  path: MovePath;
  moved: boolean;
};

type DotEvent = PointerEvent<HTMLButtonElement>;

// Pointer travel, in CSS pixels, before a press on a point drags it.
const DRAG_THRESHOLD_PX = 3;

// Where a drag has moved its point to, in the Move's position space, or
// undefined while the pointer has not yet traveled far enough to drag.
function dragPosition(drag: DragState, event: DotEvent) {
  const travel = {
    x: event.clientX - drag.startClient.x,
    y: event.clientY - drag.startClient.y,
  };
  if (!drag.moved && Math.hypot(travel.x, travel.y) < DRAG_THRESHOLD_PX) {
    return undefined;
  }
  return offsetTransformPosition(
    drag.startPosition,
    toParentDelta(
      drag.path.parent,
      constrainDragDelta(
        { x: travel.x * drag.scale.x, y: travel.y * drag.scale.y },
        event.shiftKey,
      ),
    ),
    drag.path.surface,
  );
}

// A drag of `point` from where `move` has it.
function createDrag(
  event: DotEvent,
  point: MovePoint,
  move: LayerMove,
  path: MovePath,
  scale: Point,
): DragState {
  const start = movePointTransform(move, point);
  return {
    pointerId: event.pointerId,
    point,
    startClient: { x: event.clientX, y: event.clientY },
    startPosition: { x: start.positionX, y: start.positionY },
    scale,
    path,
    moved: false,
  };
}

function releaseCapture(event: DotEvent) {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  }
}

type MovePathDragOptions = {
  editing: PreviewMovePathEditing;
  path: MovePath | null;
  source: MoveSource | undefined;
  canvas: Size;
  /** The video's size on screen, in CSS pixels. */
  video: Size;
};

export function useMovePathDrag({
  editing,
  path,
  source,
  canvas,
  video,
}: MovePathDragOptions) {
  const dragRef = useRef<DragState | null>(null);

  // The drag of this pointer, if it is the one dragging.
  const dragOf = (event: DotEvent) => {
    const drag = dragRef.current;
    return drag?.pointerId === event.pointerId ? drag : null;
  };

  const startDrag = (
    event: DotEvent,
    point: MovePoint,
    effectId: string,
    dragPath: MovePath,
  ) => {
    const move = editing.getMove(effectId);
    if (move) {
      selectMovePoint(effectId, point);
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = createDrag(event, point, move, dragPath, {
        x: canvas.width / Math.max(1, video.width),
        y: canvas.height / Math.max(1, video.height),
      });
    }
  };

  // A press on a dot drags its point; an Alt-press removes a waypoint.
  const pressDot = (event: DotEvent, point: MovePoint) => {
    event.stopPropagation();
    if (!path || !source || event.button !== 0) {
      return;
    }
    event.preventDefault();
    if (!event.altKey) {
      startDrag(event, point, source.effectId, path);
    } else if (typeof point === "number") {
      removePathWaypoint(editing, source, point);
    }
  };

  const moveDot = (event: DotEvent) => {
    event.stopPropagation();
    const drag = dragOf(event);
    const position = drag ? dragPosition(drag, event) : undefined;
    if (drag && position) {
      drag.moved = true;
      editing.onEdit({
        effectId: drag.path.source.effectId,
        values: movePointParameters(drag.point, {
          positionX: position.x,
          positionY: position.y,
        }),
        mode: "transient",
      });
    }
  };

  const endDrag = (event: DotEvent) => {
    event.stopPropagation();
    const drag = dragOf(event);
    if (drag) {
      dragRef.current = null;
      releaseCapture(event);
      if (drag.moved) {
        // Ends the gesture as one undo step, at the last transient values.
        editing.onEdit({
          effectId: drag.path.source.effectId,
          values: {},
          mode: "commit",
        });
      }
    }
  };

  return { pressDot, moveDot, endDrag };
}
