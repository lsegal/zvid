import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import type { LayerTransform, Point } from "../composition-transform.ts";
import {
  hitTestLayers,
  isPointOnLayer,
  offsetTransformPosition,
  type PreviewEditTarget,
  type PreviewLayer,
  resolveNudgeDelta,
  type Size,
  screenToCanvas,
  toParentDelta,
} from "../preview-edit.ts";
import { setOrigin } from "../preview-resize.ts";
import { isOnRotationHandle } from "../preview-rotate.ts";
import type { TextEditorKeyAction } from "../preview-text-edit.ts";
import type { TextStyle } from "../text-style.ts";
import { PreviewTransformControls } from "./PreviewTransformOverlay-controls.tsx";
import { useTransformDrag } from "./PreviewTransformOverlay-drag.ts";
import { resolveOverlayFrame } from "./PreviewTransformOverlay-frame.ts";
import {
  isFartherThan,
  ORIGIN_HIT_RADIUS_PX,
  originValues,
  ROTATE_CURSOR,
} from "./PreviewTransformOverlay-model.ts";
import "./preview-transform-overlay.css";

// The text clip being edited on the canvas, and where its edits go.
export type PreviewTextEdit = {
  clipId: string;
  style: TextStyle;
  onChangeText: (text: string) => void;
  onAction: (action: TextEditorKeyAction) => void;
};

// A move of the target's Transform: the clip's own when `clipId` is set,
// else the layer's.
export type PreviewLayerMove = PreviewEditTarget & {
  position: Point;
  mode: "transient" | "commit";
  // Id for the Transform the move adds when the layer has none. One gesture
  // keeps the same id, so its updates land on the Transform it added.
  newEffectId: string;
};

// A resize, origin or rotate drag: the Transform fields it sets on the
// target.
export type PreviewLayerTransformEdit = PreviewEditTarget & {
  kind: "resize" | "origin" | "rotate";
  values: Partial<LayerTransform>;
  mode: "transient" | "commit";
  newEffectId: string;
};

function hasCommandModifier(event: KeyboardEvent<HTMLDivElement>) {
  return event.altKey || event.ctrlKey || event.metaKey;
}

// Whether a point on the monitor presses the origin marker of a Transform
// whose origin was moved from the center.
function pressesMovedOrigin(
  screen: Point,
  originScreen: Point | undefined,
  transform: LayerTransform | undefined,
) {
  if (!originScreen || !transform) {
    return false;
  }
  if (transform.originX === 0 && transform.originY === 0) {
    return false;
  }
  return !isFartherThan(screen, originScreen, ORIGIN_HIT_RADIUS_PX);
}

// Covers the whole preview monitor, not just the letterboxed video, so the
// selected layer's outline, resize handles and origin marker stay visible and
// usable where they extend past the frame. Clicks pick the topmost layer under
// the pointer; dragging moves it. The handles resize it (Shift keeps the
// aspect ratio, Ctrl/Cmd resizes from the center) and the origin marker moves
// its pivot. The rotation handle above the box, and the zones just outside its
// corners, turn it about its origin (Shift snaps to 15 degrees).
// Double-clicking a layer, or Enter on the selected one, activates it, which
// for a text clip starts typing on the canvas (`textEdit`).
//
// With a clip selected, the edits go to that clip's own Transform, nested in
// its layer's (added on the first edit). With only a layer selected, they go
// to the layer's Transform.
export function PreviewTransformOverlay({
  canvas,
  layers,
  selectedLaneId,
  selectedClipId,
  textEdit,
  getLayerPosition,
  getLayerTransform,
  onSelect,
  onMove,
  onTransform,
  onActivate,
}: {
  canvas: Size;
  layers: readonly PreviewLayer[];
  selectedLaneId: string | undefined;
  // The selected clip, whose own Transform the edits go to; undefined when
  // only a layer is selected.
  selectedClipId?: string;
  textEdit?: PreviewTextEdit;
  getLayerPosition: (target: PreviewEditTarget) => Point;
  getLayerTransform: (target: PreviewEditTarget) => LayerTransform;
  onSelect: (layer: PreviewLayer | undefined) => void;
  onMove: (move: PreviewLayerMove) => void;
  onTransform: (edit: PreviewLayerTransformEdit) => void;
  onActivate?: (layer: PreviewLayer) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [monitor, setMonitor] = useState<Size>({ width: 0, height: 0 });

  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }

    const measure = () =>
      setMonitor({ width: root.clientWidth, height: root.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const frame = resolveOverlayFrame({
    canvas,
    monitor,
    layers,
    selectedLaneId,
    selectedClipId,
    editedClipId: textEdit?.clipId,
  });
  const { video, selected, editsClip, selectedFrame, selectedTarget } = frame;

  const toCanvas = (event: { clientX: number; clientY: number }) => {
    const bounds = rootRef.current?.getBoundingClientRect();
    const screen = {
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
    };
    return { screen, canvas: screenToCanvas(screen, video, canvas) };
  };

  // The selected layer keeps the press anywhere inside its outline (its
  // clip's box, or the layer's own box when only the layer is selected)
  // where it shows in its slot, even where another layer is drawn over it.
  const pickLayer = (point: Point) =>
    selected &&
    isPointOnLayer(
      point,
      editsClip
        ? selected
        : {
            placement: selected.placement,
            transform: selected.transform,
            arrangement: selected.arrangement,
          },
      canvas,
    )
      ? selected
      : hitTestLayers(layers, point, canvas);

  const drag = useTransformDrag({
    rootRef,
    frame,
    canvas,
    movesLayer: (layer) =>
      layer !== undefined &&
      layer.laneId === selectedLaneId &&
      selectedClipId === undefined,
    toCanvas,
    pickLayer,
    // Editing a selected clip's Transform from a handle selects the clip the
    // preview shows on its layer, if another clip on the layer was selected.
    selectShownClip: (layer) => {
      if (editsClip && selectedClipId !== layer.clipId) {
        onSelect(layer);
      }
    },
    getLayerPosition,
    getLayerTransform,
    onSelect,
    onMove,
    onTransform,
  });
  const { dragRef, dragCursor } = drag;

  // Double-clicking the rotation handle straightens the layer.
  const straighten = (target: PreviewEditTarget) => {
    if (getLayerTransform(target).rotationDeg !== 0) {
      onTransform({
        ...target,
        kind: "rotate",
        values: { rotationDeg: 0 },
        mode: "commit",
        newEffectId: crypto.randomUUID(),
      });
    }
  };

  // Double-clicking the rotation handle straightens the layer. Double-clicking
  // a moved origin marker puts the origin back at the center; anywhere else,
  // including a marker already at the center, it activates the layer under the
  // pointer. The pointer is captured by the overlay while pressed, so the
  // handle and marker are found by position rather than by the event target.
  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    const point = toCanvas(event);
    const { rotateCorners, originScreen } = frame;
    if (
      selectedTarget &&
      rotateCorners &&
      isOnRotationHandle(point.screen, rotateCorners)
    ) {
      event.preventDefault();
      straighten(selectedTarget);
      return;
    }

    const start =
      selectedTarget && selectedFrame && originScreen
        ? getLayerTransform(selectedTarget)
        : undefined;
    if (
      !selectedTarget ||
      !selectedFrame ||
      !start ||
      !pressesMovedOrigin(point.screen, originScreen, start)
    ) {
      const target = onActivate ? pickLayer(point.canvas) : undefined;
      if (target) {
        event.preventDefault();
        onActivate?.(target);
      }
      return;
    }

    event.preventDefault();
    onTransform({
      ...selectedTarget,
      kind: "origin",
      values: originValues(
        setOrigin(
          start,
          { x: 0, y: 0 },
          selectedFrame.box,
          selectedFrame.canvas,
        ),
      ),
      mode: "commit",
      newEffectId: crypto.randomUUID(),
    });
  };

  // The arrow keys nudge the selected layer, Shift by more.
  const nudge = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = resolveNudgeDelta(event.key, event.shiftKey);
    if (!delta || !selectedTarget || !selectedFrame) {
      return;
    }

    event.preventDefault();
    onMove({
      ...selectedTarget,
      position: offsetTransformPosition(
        getLayerPosition(selectedTarget),
        toParentDelta(selectedFrame.parent, delta),
        selectedFrame.canvas,
      ),
      mode: "commit",
      newEffectId: crypto.randomUUID(),
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idle = !dragRef.current && !hasCommandModifier(event);
    if (event.key === "Enter" && selected && onActivate && idle) {
      event.preventDefault();
      onActivate(selected);
      return;
    }

    if (event.key === "Escape" && selected) {
      event.preventDefault();
      onSelect(undefined);
      return;
    }

    if (idle) {
      nudge(event);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`preview-transform-overlay${
        dragCursor ? " preview-transform-overlay--dragging" : ""
      }`}
      style={
        dragCursor || drag.isRotateHover
          ? { cursor: dragCursor ?? ROTATE_CURSOR }
          : undefined
      }
      data-testid="preview-transform-overlay"
      // A canvas surface: layers are picked by position, and the arrow keys
      // nudge the selected one.
      role="application"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focus is how the arrow keys reach the selected layer
      tabIndex={0}
      aria-label="Preview. Click a layer to select it, drag or use the arrow keys to move it, drag a handle to resize it, drag the rotation handle or just outside a corner to rotate it. Double-click a text clip or press Enter to edit its text."
      onPointerDown={drag.handlePointerDown}
      onPointerMove={drag.handlePointerMove}
      onPointerUp={drag.endDrag}
      onPointerCancel={drag.endDrag}
      onPointerLeave={() => drag.setIsRotateHover(false)}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
    >
      <PreviewTransformControls
        canvas={canvas}
        frame={frame}
        guides={drag.guides}
        monitor={monitor}
        readout={drag.readout}
        textEdit={textEdit}
      />
    </div>
  );
}
