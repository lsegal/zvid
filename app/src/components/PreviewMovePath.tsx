import { type PointerEvent, useRef } from "react";
import type { LayerMove, Point } from "../composition-transform.ts";
import { MOVE_WAYPOINT_LIMIT } from "../fx/effects/move/move.ts";
import {
  clampMovePoint,
  type MoveParameterValues,
  movePoints,
} from "../fx/effects/move/move-edit.ts";
import { useMovePointSelection } from "../fx/effects/move/move-point-selection.ts";
import {
  canvasToScreen,
  type PreviewLayer,
  resolveVideoRect,
  type Size,
  screenToCanvas,
} from "../preview-edit.ts";
import { PreviewMovePathDot } from "./PreviewMovePathDot";
import "./preview-move-path.css";
import {
  addPathWaypoint,
  removePathWaypoint,
} from "./preview-move-path-waypoints.ts";
import { useMovePathDrag } from "./use-move-path-drag.ts";
import {
  resolveShownMove,
  useElementSize,
  useTimedHint,
} from "./use-preview-move-path-view.ts";

// An edit of a Move's parameters from its path on the preview.
export type PreviewMoveEdit = {
  effectId: string;
  values: MoveParameterValues;
  mode: "transient" | "commit";
};

// Reads and edits a Move's stored parameters, by effect id.
export type PreviewMovePathEditing = {
  getMove: (effectId: string) => LayerMove | undefined;
  onEdit: (edit: PreviewMoveEdit) => void;
};

// The selected clip's Move path over the preview: its Start, waypoints and
// End as dots joined by the path the clip takes between them, with its other
// Transforms and Moves where the playhead has them. Dragging a dot
// moves that point, clicking the path adds a waypoint there, and
// right-clicking (or Alt-clicking) a waypoint removes it. A point past the
// preview's edge keeps its dot pinned just inside the edge, so it can be
// dragged back. Only the dots and
// the path itself take the pointer; everywhere else reaches the transform
// overlay beneath.
export function PreviewMovePath({
  canvas,
  layers,
  selectedLaneId,
  selectedClipId,
  editing,
}: {
  canvas: Size;
  layers: readonly PreviewLayer[];
  selectedLaneId: string | undefined;
  selectedClipId: string | undefined;
  editing: PreviewMovePathEditing;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const monitor = useElementSize(rootRef);
  const [hint, setHint] = useTimedHint();
  const selection = useMovePointSelection();

  const { source, path } = resolveShownMove({
    canvas,
    layers,
    selectedLaneId,
    selectedClipId,
    editing,
    activeEffectId: selection.activeEffectId,
  });
  const video = resolveVideoRect(monitor, canvas);
  const toScreen = (point: Point) => canvasToScreen(point, video, canvas);
  const waypointCount = source?.move.waypoints?.length ?? 0;
  const atLimit = waypointCount >= MOVE_WAYPOINT_LIMIT;
  const selectedPoint = source
    ? clampMovePoint(selection.read(source.effectId), waypointCount)
    : undefined;
  const { pressDot, moveDot, endDrag } = useMovePathDrag({
    editing,
    path,
    source,
    canvas,
    video,
  });

  const local = (event: { clientX: number; clientY: number }) => {
    const bounds = rootRef.current?.getBoundingClientRect();
    return {
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
    };
  };

  const handlePathPointerDown = (event: PointerEvent<SVGPolylineElement>) => {
    event.stopPropagation();
    if (!path || !source || event.button !== 0) {
      return;
    }
    event.preventDefault();
    const screen = local(event);
    if (atLimit) {
      setHint(screen);
    } else {
      addPathWaypoint(
        editing,
        source,
        path,
        screenToCanvas(screen, video, canvas),
      );
    }
  };

  const line = path?.samples
    .map(({ point }) => {
      const screen = toScreen(point);
      return `${screen.x},${screen.y}`;
    })
    .join(" ");
  return (
    <div
      ref={rootRef}
      className="preview-move-path"
      data-testid="preview-move-path"
    >
      {path && source && monitor.width > 0 ? (
        <>
          {/* Clicking the path is a pointer shortcut; the Move device's
              point chips add waypoints from the keyboard. */}
          <svg
            className="preview-move-path__svg"
            width={monitor.width}
            height={monitor.height}
            aria-hidden="true"
          >
            <polyline className="preview-move-path__halo" points={line} />
            <polyline className="preview-move-path__line" points={line} />
            <polyline
              className="preview-move-path__hit"
              data-testid="preview-move-path-line"
              points={line}
              onPointerDown={handlePathPointerDown}
            >
              <title>
                {atLimit
                  ? `Motion path. A Move has at most ${MOVE_WAYPOINT_LIMIT} waypoints.`
                  : "Motion path. Click to add a waypoint here."}
              </title>
            </polyline>
          </svg>
          {movePoints(waypointCount).map((point, index) => (
            <PreviewMovePathDot
              key={String(point)}
              point={point}
              screen={toScreen(path.points[index])}
              monitor={monitor}
              selected={point === selectedPoint}
              onSelect={() => selection.select(source.effectId, point)}
              onPress={(event) => pressDot(event, point)}
              onDrag={moveDot}
              onRelease={endDrag}
              onRemove={() => {
                if (typeof point === "number") {
                  removePathWaypoint(editing, source, point);
                }
              }}
            />
          ))}
        </>
      ) : null}
      {hint ? (
        <div
          className="preview-move-path__hint"
          role="status"
          style={{ left: hint.x, top: hint.y }}
        >
          {`A Move has at most ${MOVE_WAYPOINT_LIMIT} waypoints`}
        </div>
      ) : null}
    </div>
  );
}
