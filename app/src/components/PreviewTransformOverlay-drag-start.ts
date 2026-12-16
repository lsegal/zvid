// The drags a press on the preview transform overlay starts: a rotation from
// the rotation handle or a zone outside a corner, a resize from a handle, an
// origin move from the origin marker, or a move of the layer pressed.
import type {
  Box,
  BoxCorners,
  LayerTransform,
  Point,
} from "../composition-transform.ts";
import {
  matrixRotationDeg,
  type PreviewEditFrame,
  type PreviewEditTarget,
  type Size,
} from "../preview-edit.ts";
import {
  handleName,
  layerPointInCanvas,
  RESIZE_HANDLES,
  resizeCursor,
} from "../preview-resize.ts";
import { isInRotateZone } from "../preview-rotate.ts";
import { didPressEndTextEdit } from "./PreviewTextEditor";
import type { DragState } from "./PreviewTransformOverlay-model.ts";

// The pointer that pressed, where on the page, and the zoom it pressed at.
export type DragPress = { pointerId: number; client: Point; scale: Point };

// The Transform a drag edits, where it is measured, and its value as the
// drag starts.
export type DragSelection = {
  target: PreviewEditTarget;
  frame: PreviewEditFrame;
  startTransform: LayerTransform;
};

// The handle, origin marker or rotation handle under a press, if any.
export function pressedControl(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest<HTMLElement>(
        "[data-transform-handle], [data-transform-origin], [data-transform-rotate]",
      )
    : null;
}

// Whether a press rotates the selected layer. Handles on the box win over
// the rotate zones around its corners. A press that just finished editing
// text never rotates, as the zones were hidden when it landed.
export function pressRotates(
  event: Event,
  control: HTMLElement | null,
  screen: Point,
  rotateCorners: BoxCorners | undefined,
) {
  if (!rotateCorners || didPressEndTextEdit(event)) {
    return false;
  }
  if (control) {
    return control.dataset.transformRotate !== undefined;
  }
  return isInRotateZone(screen, rotateCorners);
}

// The Transform's origin, on the surface it is measured on.
export function originOnSurface(
  transform: LayerTransform,
  box: Box,
  surface: Size,
) {
  return layerPointInCanvas(
    { x: transform.originX, y: transform.originY },
    transform,
    box,
    surface,
  );
}

function dragBase(
  press: DragPress,
  target: PreviewEditTarget,
  frame: PreviewEditFrame,
) {
  return {
    pointerId: press.pointerId,
    target,
    parent: frame.parent,
    surface: frame.canvas,
    startClient: press.client,
    scale: press.scale,
    newEffectId: crypto.randomUUID(),
  };
}

// A rotation about the origin, which was `originOffset` from the press on
// the page.
export function rotateDrag(
  press: DragPress,
  { target, frame, startTransform }: DragSelection,
  originOffset: Point,
): DragState {
  const { client } = press;
  return {
    ...dragBase(press, target, frame),
    kind: "rotate",
    startTransform,
    originClient: {
      x: client.x + originOffset.x,
      y: client.y + originOffset.y,
    },
    lastClient: client,
  };
}

// A resize from the handle `control` is, or else a move of the origin, and
// the cursor a resize shows.
export function controlDrag(
  press: DragPress,
  { target, frame, startTransform }: DragSelection,
  control: HTMLElement,
): { drag: DragState; cursor?: string } {
  const common = {
    ...dragBase(press, target, frame),
    box: frame.box,
    startTransform,
  };
  const handle = RESIZE_HANDLES.find(
    (candidate) => handleName(candidate) === control.dataset.transformHandle,
  );
  if (!handle) {
    return {
      drag: {
        ...common,
        kind: "origin",
        startOrigin: originOnSurface(startTransform, frame.box, frame.canvas),
      },
    };
  }
  return {
    drag: { ...common, kind: "resize", handle, lastClient: press.client },
    cursor: resizeCursor(
      handle,
      startTransform.rotationDeg + matrixRotationDeg(frame.parent),
    ),
  };
}

export function moveDrag(
  press: DragPress,
  target: PreviewEditTarget,
  frame: PreviewEditFrame,
  startPosition: Point,
): DragState {
  return {
    ...dragBase(press, target, frame),
    kind: "move",
    startPosition,
  };
}
