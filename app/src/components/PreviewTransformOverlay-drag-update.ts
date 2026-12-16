// Resizes and rotations on the preview transform overlay, which follow the
// modifier keys held right now, so pressing or releasing one mid-drag
// switches behavior at once.
import { type RefObject, useEffect, useRef } from "react";
import type { Point } from "../composition-transform.ts";
import {
  constrainDragDelta,
  offsetTransformPosition,
  type Size,
} from "../preview-edit.ts";
import {
  moveOrigin,
  type ResizeResult,
  resizeTransform,
  snapOriginPoint,
} from "../preview-resize.ts";
import { formatRotation, rotateTransform } from "../preview-rotate.ts";
import type {
  PreviewLayerMove,
  PreviewLayerTransformEdit,
} from "./PreviewTransformOverlay";
import {
  type DragState,
  dragDelta,
  dragValues,
  guidesInCanvas,
  isDragModifierKey,
  isMacPlatform,
  isPastDragThreshold,
  type Modifiers,
  matrixScale,
  NO_GUIDES,
  originValues,
  type RotationReadout,
  resizeValues,
  resolveResizeSnap,
  rotateValues,
  SNAP_PX,
} from "./PreviewTransformOverlay-model.ts";

export type DragUpdateContext = {
  dragRef: RefObject<DragState | null>;
  rootRef: RefObject<HTMLDivElement | null>;
  canvas: Size;
  setGuides: (guides: ResizeResult["guides"]) => void;
  setReadout: (readout: RotationReadout | undefined) => void;
  onTransform: (edit: PreviewLayerTransformEdit) => void;
};

function hasGuides(guides: ResizeResult["guides"]) {
  return guides.x.length > 0 || guides.y.length > 0;
}

// Recomputes a resize from the pointer and the modifiers held right now.
function updateResize(
  ctx: DragUpdateContext,
  pointerClient: Point,
  modifiers: Modifiers,
) {
  const drag = ctx.dragRef.current;
  if (drag?.kind !== "resize") {
    return;
  }

  drag.lastClient = pointerClient;
  const delta = dragDelta(drag, pointerClient);
  if (!drag.transform && delta.x === 0 && delta.y === 0) {
    return;
  }

  const fromCenter = isMacPlatform() ? modifiers.metaKey : modifiers.ctrlKey;
  const result = resizeTransform(
    drag.startTransform,
    drag.handle,
    delta,
    drag.box,
    drag.surface,
    { proportional: modifiers.shiftKey, fromCenter },
    resolveResizeSnap(drag.parent, ctx.canvas, SNAP_PX * drag.scale.x),
  );
  drag.transform = result.transform;
  const guides = guidesInCanvas(drag.parent, result.guides);
  ctx.setGuides(hasGuides(guides) ? guides : NO_GUIDES);
  ctx.onTransform({
    ...drag.target,
    kind: "resize",
    values: resizeValues(result.transform),
    mode: "transient",
    newEffectId: drag.newEffectId,
  });
}

// A rotation is the pointer's turn about the origin, measured on the page
// from where both were when the drag began, so a preview that moves or
// resizes mid-drag doesn't make it jump.
function updateRotate(
  ctx: DragUpdateContext,
  pointerClient: Point,
  modifiers: Modifiers,
) {
  const drag = ctx.dragRef.current;
  if (drag?.kind !== "rotate") {
    return;
  }

  drag.lastClient = pointerClient;
  if (!drag.transform && !isPastDragThreshold(drag, pointerClient)) {
    return;
  }

  drag.transform = rotateTransform(
    drag.startTransform,
    drag.originClient,
    drag.startClient,
    pointerClient,
    { snap15: modifiers.shiftKey },
  );
  const bounds = ctx.rootRef.current?.getBoundingClientRect();
  ctx.setReadout({
    x: pointerClient.x - (bounds?.left ?? 0),
    y: pointerClient.y - (bounds?.top ?? 0),
    text: formatRotation(drag.transform.rotationDeg),
  });
  ctx.onTransform({
    ...drag.target,
    kind: "rotate",
    values: rotateValues(drag.transform),
    mode: "transient",
    newEffectId: drag.newEffectId,
  });
}

// The transient edit moving the origin by the pointer's travel `delta`,
// snapping it to the box's edges and center.
export function originEdit(
  drag: Extract<DragState, { kind: "origin" }>,
  delta: Point,
): PreviewLayerTransformEdit {
  const origin = snapOriginPoint(
    { x: drag.startOrigin.x + delta.x, y: drag.startOrigin.y + delta.y },
    drag.startTransform,
    drag.box,
    drag.surface,
    (SNAP_PX * drag.scale.x) / matrixScale(drag.parent),
  );
  drag.transform = moveOrigin(
    drag.startTransform,
    origin,
    drag.box,
    drag.surface,
  );
  return {
    ...drag.target,
    kind: "origin",
    values: originValues(drag.transform),
    mode: "transient",
    newEffectId: drag.newEffectId,
  };
}

// The transient move by the pointer's travel `delta`, Shift keeping it to
// one axis.
export function moveEdit(
  drag: Extract<DragState, { kind: "move" }>,
  delta: Point,
  shiftKey: boolean,
): PreviewLayerMove {
  drag.position = offsetTransformPosition(
    drag.startPosition,
    constrainDragDelta(delta, shiftKey),
    drag.surface,
  );
  return {
    ...drag.target,
    position: drag.position,
    mode: "transient",
    newEffectId: drag.newEffectId,
  };
}

// The edit committing `drag` as it ends, if it changed anything.
export function commitEdit(
  drag: DragState,
):
  | { kind: "move"; edit: PreviewLayerMove }
  | { kind: "transform"; edit: PreviewLayerTransformEdit }
  | undefined {
  if (drag.kind === "move") {
    return drag.position
      ? {
          kind: "move",
          edit: {
            ...drag.target,
            position: drag.position,
            mode: "commit",
            newEffectId: drag.newEffectId,
          },
        }
      : undefined;
  }
  if (!drag.transform) {
    return undefined;
  }
  return {
    kind: "transform",
    edit: {
      ...drag.target,
      kind: drag.kind,
      values: dragValues(drag.kind, drag.transform),
      mode: "commit",
      newEffectId: drag.newEffectId,
    },
  };
}

// The resize and rotate updates, rerun on a modifier key pressed or released
// while a resize or rotation is in progress (`dragCursor` set but not the
// grabbing hand of a move).
export function useModifierUpdates(
  ctx: DragUpdateContext,
  dragCursor: string | undefined,
) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const tracksModifiers = dragCursor !== undefined && dragCursor !== "grabbing";
  useEffect(() => {
    if (!tracksModifiers) {
      return;
    }

    const onModifier = (event: globalThis.KeyboardEvent) => {
      const current = ctxRef.current;
      const drag = current.dragRef.current;
      if (!isDragModifierKey(drag, event.key)) {
        return;
      }
      const update = drag.kind === "resize" ? updateResize : updateRotate;
      update(current, drag.lastClient, event);
    };
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    return () => {
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
    };
  }, [tracksModifiers]);

  return {
    updateResize: (pointerClient: Point, modifiers: Modifiers) =>
      updateResize(ctx, pointerClient, modifiers),
    updateRotate: (pointerClient: Point, modifiers: Modifiers) =>
      updateRotate(ctx, pointerClient, modifiers),
  };
}
