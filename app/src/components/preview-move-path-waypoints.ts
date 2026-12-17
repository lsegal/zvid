// Adding and removing a Move's waypoints from its path on the preview
// (PreviewMovePath.tsx).

import type { MoveSource, Point } from "../composition-transform.ts";
import {
  insertMoveWaypoint,
  removeMoveWaypoint,
} from "../fx/effects/move/move-edit.ts";
import { selectMovePoint } from "../fx/effects/move/move-point-selection.ts";
import { type MovePath, nearestAlongPath } from "../move-path.ts";
import type { PreviewMovePathEditing } from "./PreviewMovePath";

// Removes waypoint `point`, selecting the point before it.
export function removePathWaypoint(
  editing: PreviewMovePathEditing,
  source: MoveSource | undefined,
  point: number,
) {
  const move = source && editing.getMove(source.effectId);
  if (!source || !move) {
    return;
  }
  editing.onEdit({
    effectId: source.effectId,
    values: removeMoveWaypoint(move, point),
    mode: "commit",
  });
  selectMovePoint(source.effectId, point > 1 ? point - 1 : "start");
}

// Adds a waypoint where the path passes nearest `at`, in canvas pixels,
// and selects it.
export function addPathWaypoint(
  editing: PreviewMovePathEditing,
  source: MoveSource,
  path: MovePath,
  at: Point,
) {
  const move = editing.getMove(source.effectId);
  const inserted =
    move && insertMoveWaypoint(move, nearestAlongPath(path.samples, at).along);
  if (!inserted) {
    return;
  }
  editing.onEdit({
    effectId: source.effectId,
    values: inserted.parameters,
    mode: "commit",
  });
  selectMovePoint(source.effectId, inserted.point);
}
