import {
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from "react";
import type { CurvePoint } from "../../../fx/effects/levels/curve.ts";
import {
  clampUnit,
  insertPoint,
  movePoint,
  nearestPointIndex,
  WIDTH,
} from "./curve-plot-geometry.ts";

type StoreCurve = (
  next: readonly CurvePoint[],
  mode: "commit" | "transient",
) => void;

// Drags on the curve plot: pressing adds a point there, or grabs the point
// under it, and drags it, storing each step as a transient update and the
// drag's end as a commit. Returns the points of a drag in progress, which
// the stored value catches up to, and the plot's pointer handlers.
export function useCurveDrag({
  svg,
  points,
  height,
  store,
}: {
  svg: { current: SVGSVGElement | null };
  points: readonly CurvePoint[];
  height: number;
  store: StoreCurve;
}) {
  const drag = useRef<{ pointerId: number; index: number } | null>(null);
  const [dragPoints, setDragPoints] = useState<CurvePoint[] | null>(null);

  const plotPosition = (event: { clientX: number; clientY: number }) => {
    const bounds = svg.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) {
      return null;
    }
    return [
      clampUnit((event.clientX - bounds.left) / bounds.width),
      clampUnit(1 - (event.clientY - bounds.top) / bounds.height),
    ] as const;
  };

  const pressedPoints = (position: readonly [number, number]) => {
    const bounds = svg.current?.getBoundingClientRect();
    const index = nearestPointIndex(points, position, [
      bounds?.width ?? WIDTH,
      bounds?.height ?? height,
    ]);
    if (index < 0) {
      return insertPoint(points, position[0], position[1]);
    }
    return { index, next: movePoint(points, index, position[0], position[1]) };
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const position = plotPosition(event);
    if (event.button !== 0 || !position) {
      return;
    }
    event.preventDefault();
    const pressed = pressedPoints(position);
    if (!pressed) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, index: pressed.index };
    setDragPoints(pressed.next);
    store(pressed.next, "transient");
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const state = drag.current;
    const position = plotPosition(event);
    if (!state || !position || !dragPoints) {
      return;
    }
    if (state.pointerId !== event.pointerId) {
      return;
    }
    const next = movePoint(dragPoints, state.index, position[0], position[1]);
    setDragPoints(next);
    store(next, "transient");
  };

  const endDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    const state = drag.current;
    drag.current = null;
    if (state?.pointerId === event.pointerId && dragPoints) {
      store(dragPoints, "commit");
    }
    setDragPoints(null);
  };

  const onLostPointerCapture = () => {
    drag.current = null;
    setDragPoints(null);
  };

  return {
    dragPoints,
    handlers: {
      onLostPointerCapture,
      onPointerCancel: endDrag,
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
    },
  };
}
