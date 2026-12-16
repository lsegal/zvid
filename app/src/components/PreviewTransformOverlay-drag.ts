// The preview transform overlay's drags: pressing picks what to drag,
// pointer moves update it as transient edits, and releasing commits it.
import {
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  applyMatrix,
  type LayerTransform,
  type Point,
} from "../composition-transform.ts";
import {
  canvasToScreen,
  constrainDragDelta,
  offsetTransformPosition,
  type PreviewEditTarget,
  type PreviewLayer,
  resolvePreviewEditFrame,
  type Size,
} from "../preview-edit.ts";
import { moveOrigin, snapOriginPoint } from "../preview-resize.ts";
import { isInRotateZone } from "../preview-rotate.ts";
import type {
  PreviewLayerMove,
  PreviewLayerTransformEdit,
} from "./PreviewTransformOverlay";
import {
  controlDrag,
  type DragPress,
  type DragSelection,
  moveDrag,
  originOnSurface,
  pressedControl,
  pressRotates,
  rotateDrag,
} from "./PreviewTransformOverlay-drag-start.ts";
import {
  type DragUpdateContext,
  useModifierUpdates,
} from "./PreviewTransformOverlay-drag-update.ts";
import type { OverlayFrame } from "./PreviewTransformOverlay-frame.ts";
import {
  type DragState,
  dragDelta,
  dragValues,
  editTarget,
  isPastDragThreshold,
  matrixScale,
  NO_GUIDES,
  originValues,
  ROTATE_CURSOR,
  type RotationReadout,
  SNAP_PX,
} from "./PreviewTransformOverlay-model.ts";

export type CanvasPoint = { screen: Point; canvas: Point };

type TransformDragOptions = {
  rootRef: RefObject<HTMLDivElement | null>;
  frame: OverlayFrame;
  canvas: Size;
  // Whether the layer pressed is the one selected on its own, whose drag
  // moves the layer rather than its clip.
  movesLayer: (layer: PreviewLayer | undefined) => boolean;
  toCanvas: (event: { clientX: number; clientY: number }) => CanvasPoint;
  pickLayer: (point: Point) => PreviewLayer | undefined;
  selectShownClip: (layer: PreviewLayer) => void;
  getLayerPosition: (target: PreviewEditTarget) => Point;
  getLayerTransform: (target: PreviewEditTarget) => LayerTransform;
  onSelect: (layer: PreviewLayer | undefined) => void;
  onMove: (move: PreviewLayerMove) => void;
  onTransform: (edit: PreviewLayerTransformEdit) => void;
};

function capturePointer(event: PointerEvent<HTMLDivElement>) {
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
}

function releasePointer(event: PointerEvent<HTMLDivElement>) {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  }
}

export function useTransformDrag(options: TransformDragOptions) {
  const { rootRef, frame, canvas, toCanvas, onMove, onTransform } = options;
  const dragRef = useRef<DragState | null>(null);
  const [dragCursor, setDragCursor] = useState<string>();
  const [guides, setGuides] = useState(NO_GUIDES);
  const [isRotateHover, setIsRotateHover] = useState(false);
  const [readout, setReadout] = useState<RotationReadout | undefined>();
  const updates: DragUpdateContext = {
    dragRef,
    rootRef,
    canvas,
    setGuides,
    setReadout,
    onTransform,
  };
  const { updateResize, updateRotate } = useModifierUpdates(
    updates,
    dragCursor,
  );

  // The selected layer's Transform as a drag of it starts.
  const selection = (): DragSelection | undefined => {
    const { selectedTarget, selectedFrame } = frame;
    if (!selectedTarget || !selectedFrame) {
      return undefined;
    }
    return {
      target: selectedTarget,
      frame: selectedFrame,
      startTransform: options.getLayerTransform(selectedTarget),
    };
  };

  const startRotate = (
    event: PointerEvent<HTMLDivElement>,
    press: DragPress,
    start: DragSelection,
    point: CanvasPoint,
  ) => {
    capturePointer(event);
    const { frame: edit, startTransform } = start;
    const originScreen = canvasToScreen(
      applyMatrix(
        edit.parent,
        originOnSurface(startTransform, edit.box, edit.canvas),
      ),
      frame.video,
      canvas,
    );
    dragRef.current = rotateDrag(press, start, {
      x: originScreen.x - point.screen.x,
      y: originScreen.y - point.screen.y,
    });
    setIsRotateHover(false);
    setDragCursor(ROTATE_CURSOR);
  };

  const startControl = (
    event: PointerEvent<HTMLDivElement>,
    press: DragPress,
    control: HTMLElement,
  ) => {
    capturePointer(event);
    const { selected } = frame;
    if (selected) {
      options.selectShownClip(selected);
    }
    const start = selection();
    if (!start) {
      return;
    }
    const { drag, cursor } = controlDrag(press, start, control);
    dragRef.current = drag;
    if (cursor) {
      setDragCursor(cursor);
    }
  };

  // Pressing a layer selects its clip, whose own Transform the drag then
  // moves, unless the layer is already selected on its own: then the drag
  // moves the layer.
  const startMove = (
    event: PointerEvent<HTMLDivElement>,
    press: DragPress,
    point: CanvasPoint,
  ) => {
    const layer = options.pickLayer(point.canvas);
    const movesLayer = options.movesLayer(layer);
    if (!movesLayer) {
      options.onSelect(layer);
    }
    if (!layer) {
      return;
    }

    capturePointer(event);
    const target = editTarget(layer, !movesLayer);
    const edit = resolvePreviewEditFrame(layer, !movesLayer, canvas);
    dragRef.current = moveDrag(
      press,
      target,
      edit,
      options.getLayerPosition(target),
    );
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    event.currentTarget.focus({ preventScroll: true });
    const press = {
      pointerId: event.pointerId,
      client: { x: event.clientX, y: event.clientY },
      scale: frame.scale,
    };
    const point = toCanvas(event);
    const control = pressedControl(event.target);
    const { selected } = frame;
    const hasSelection = !!selected && !!frame.selectedTarget;
    const rotates =
      hasSelection &&
      pressRotates(event.nativeEvent, control, point.screen, frame.rotateCorners);
    if (rotates) {
      options.selectShownClip(selected as PreviewLayer);
      const start = selection();
      if (start) {
        startRotate(event, press, start, point);
      }
      return;
    }
    if (hasSelection && control) {
      startControl(event, press, control);
      return;
    }
    startMove(event, press, point);
  };

  // Moves the origin by the pointer's travel, snapping it to the box's
  // edges and center.
  const updateOrigin = (
    drag: Extract<DragState, { kind: "origin" }>,
    delta: Point,
  ) => {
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
    setDragCursor("grabbing");
    onTransform({
      ...drag.target,
      kind: "origin",
      values: originValues(drag.transform),
      mode: "transient",
      newEffectId: drag.newEffectId,
    });
  };

  const updateMove = (
    drag: Extract<DragState, { kind: "move" }>,
    delta: Point,
    shiftKey: boolean,
  ) => {
    drag.position = offsetTransformPosition(
      drag.startPosition,
      constrainDragDelta(delta, shiftKey),
      drag.surface,
    );
    setDragCursor("grabbing");
    onMove({
      ...drag.target,
      position: drag.position,
      mode: "transient",
      newEffectId: drag.newEffectId,
    });
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      const { rotateCorners } = frame;
      setIsRotateHover(
        rotateCorners !== undefined &&
          isInRotateZone(toCanvas(event).screen, rotateCorners),
      );
      return;
    }

    if (drag.pointerId !== event.pointerId) {
      return;
    }

    const client = { x: event.clientX, y: event.clientY };
    if (drag.kind === "resize") {
      updateResize(client, event);
      return;
    }

    if (drag.kind === "rotate") {
      updateRotate(client, event);
      return;
    }

    const moved = drag.kind === "move" ? drag.position : drag.transform;
    if (!moved && !isPastDragThreshold(drag, client)) {
      return;
    }

    const delta = dragDelta(drag, client);
    if (drag.kind === "origin") {
      updateOrigin(drag, delta);
    } else {
      updateMove(drag, delta, event.shiftKey);
    }
  };

  const commit = (drag: DragState) => {
    if (drag.kind === "move") {
      if (drag.position) {
        onMove({
          ...drag.target,
          position: drag.position,
          mode: "commit",
          newEffectId: drag.newEffectId,
        });
      }
      return;
    }

    if (drag.transform) {
      onTransform({
        ...drag.target,
        kind: drag.kind,
        values: dragValues(drag.kind, drag.transform),
        mode: "commit",
        newEffectId: drag.newEffectId,
      });
    }
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) {
      return;
    }

    dragRef.current = null;
    setDragCursor(undefined);
    setGuides(NO_GUIDES);
    setReadout(undefined);
    releasePointer(event);
    commit(drag);
  };

  return {
    dragRef,
    dragCursor,
    guides,
    readout,
    isRotateHover,
    setIsRotateHover,
    handlePointerDown,
    handlePointerMove,
    endDrag,
  };
}
