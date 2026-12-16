// The preview transform overlay's drag state, constants and the geometry its
// drags and controls share.
import type {
  Box,
  BoxCorners,
  LayerTransform,
  Matrix2D,
  Point,
} from "../composition-transform.ts";
import {
  type PreviewEditTarget,
  type PreviewLayer,
  type Size,
  toParentDelta,
} from "../preview-edit.ts";
import type { ResizeHandle, ResizeResult } from "../preview-resize.ts";

export type Modifiers = {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
};

export type DragState = {
  pointerId: number;
  target: PreviewEditTarget;
  // The matrix above the edited Transform: the layer's Transform when a
  // clip's is edited, in the FX clip arrangement the layer is drawn in.
  // Pointer moves are measured in its input space.
  parent: Matrix2D;
  // The surface the edited Transform is measured on: the canvas, or the
  // layer's arrangement.
  surface: Size;
  // Page coordinates, so the drag is unaffected if the monitor moves or
  // resizes under it (adding a Transform can grow the FX panel).
  startClient: Point;
  // Canvas pixels per CSS pixel when the drag started.
  scale: Point;
  newEffectId: string;
} & (
  | { kind: "move"; startPosition: Point; position?: Point }
  | {
      kind: "resize";
      handle: ResizeHandle;
      box: Box;
      startTransform: LayerTransform;
      lastClient: Point;
      transform?: LayerTransform;
    }
  | {
      kind: "origin";
      box: Box;
      startTransform: LayerTransform;
      startOrigin: Point;
      transform?: LayerTransform;
    }
  | {
      kind: "rotate";
      startTransform: LayerTransform;
      // Where the origin was on the page when the drag began.
      originClient: Point;
      lastClient: Point;
      transform?: LayerTransform;
    }
);

// The angle readout shown beside the pointer while rotating, in monitor
// pixels.
export type RotationReadout = { x: number; y: number; text: string };

// Pointer travel, in CSS pixels, before a press on a layer becomes a move.
// Below it a press only selects.
export const DRAG_THRESHOLD_PX = 3;
// Screen distance, in CSS pixels, within which resized edges and a dragged
// origin snap.
export const SNAP_PX = 6;
// Radius, in CSS pixels, of the origin marker's hit area.
export const ORIGIN_HIT_RADIUS_PX = 9;
// The angle readout sits below and right of the pointer, clear of the cursor,
// or on the other side of it within this far of the monitor's edge.
const READOUT_OFFSET_PX = 16;
const READOUT_FLIP_PX = 64;
// A curved double arrow, white on a dark halo like the system cursors, for
// the rotation handle and the rotate zones just outside the corners.
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g fill='none' stroke-linecap='round' stroke-linejoin='round'><path d='M5 15a8 8 0 0 1 14 0M5 15l-1-5M5 15l5-1M19 15l1-5M19 15l-5-1' stroke='#07080f' stroke-width='4'/><path d='M5 15a8 8 0 0 1 14 0M5 15l-1-5M5 15l5-1M19 15l1-5M19 15l-5-1' stroke='#fff' stroke-width='1.75'/></g></svg>",
)}") 12 12, crosshair`;

export const NO_GUIDES: ResizeResult["guides"] = { x: [], y: [] };

export function isMacPlatform() {
  const navigatorWithPlatform = window.navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  return /mac/i.test(
    navigatorWithPlatform.userAgentData?.platform ??
      window.navigator.platform ??
      "",
  );
}

// Whether `a` and `b` are at least `distance` apart.
export function isFartherThan(a: Point, b: Point, distance: number) {
  return Math.hypot(a.x - b.x, a.y - b.y) > distance;
}

// Whether the pointer at `client` has traveled far enough from where `drag`
// began to start changing the layer.
export function isPastDragThreshold(drag: DragState, client: Point) {
  return (
    Math.hypot(client.x - drag.startClient.x, client.y - drag.startClient.y) >=
    DRAG_THRESHOLD_PX
  );
}

// A drag measures the pointer's travel on the page at the zoom it started
// at, so a preview that moves or resizes mid-drag doesn't make it jump.
// The travel is in the edited Transform's own space, inside its parent.
export function dragDelta(drag: DragState, client: Point) {
  return toParentDelta(drag.parent, {
    x: (client.x - drag.startClient.x) * drag.scale.x,
    y: (client.y - drag.startClient.y) * drag.scale.y,
  });
}

// Whether `key` is a modifier that changes the `drag` in progress: any of
// Shift, Ctrl and Cmd for a resize, Shift for a rotation.
export function isDragModifierKey(
  drag: DragState | null,
  key: string,
): drag is Extract<DragState, { kind: "resize" | "rotate" }> {
  if (drag?.kind === "rotate") {
    return key === "Shift";
  }
  return drag?.kind === "resize" && ["Shift", "Control", "Meta"].includes(key);
}

// Whether `corners` are the canvas's own, to within half a pixel.
export function isCanvasBox(corners: BoxCorners, canvas: Size) {
  const expected = [
    { x: 0, y: 0 },
    { x: canvas.width, y: 0 },
    { x: canvas.width, y: canvas.height },
    { x: 0, y: canvas.height },
  ];
  return corners.every(
    (corner, index) =>
      Math.abs(corner.x - expected[index].x) <= 0.5 &&
      Math.abs(corner.y - expected[index].y) <= 0.5,
  );
}

export function editTarget(
  layer: PreviewLayer,
  editsClip: boolean,
): PreviewEditTarget {
  return editsClip
    ? { laneId: layer.laneId, clipId: layer.clipId }
    : { laneId: layer.laneId };
}

// How much `parent` scales a length, on average over its two axes.
export function matrixScale(parent: Matrix2D) {
  return Math.max(
    1e-6,
    (Math.hypot(parent.a, parent.b) + Math.hypot(parent.c, parent.d)) / 2,
  );
}

function isAxisAligned(parent: Matrix2D) {
  return Math.abs(parent.b) < 1e-9 && Math.abs(parent.c) < 1e-9;
}

// Resized edges snap to the canvas edges and center lines. For a clip inside
// a moved or scaled layer, the lines are taken into the clip's space; inside
// a turned layer they no longer line up with its edges, so nothing snaps.
export function resolveResizeSnap(
  parent: Matrix2D,
  canvas: Size,
  threshold: number,
) {
  const xLines = [0, canvas.width / 2, canvas.width];
  const yLines = [0, canvas.height / 2, canvas.height];
  if (!isAxisAligned(parent)) {
    return undefined;
  }

  return {
    xLines: xLines.map((x) => (x - parent.e) / parent.a),
    yLines: yLines.map((y) => (y - parent.f) / parent.d),
    threshold: threshold / matrixScale(parent),
  };
}

// Snapped lines from the edited Transform's space, back on the canvas.
export function guidesInCanvas(
  parent: Matrix2D,
  guides: ResizeResult["guides"],
): ResizeResult["guides"] {
  return {
    x: guides.x.map((x) => parent.a * x + parent.e),
    y: guides.y.map((y) => parent.d * y + parent.f),
  };
}

export function resizeValues(
  transform: LayerTransform,
): Partial<LayerTransform> {
  return {
    scaleX: transform.scaleX,
    scaleY: transform.scaleY,
    positionX: transform.positionX,
    positionY: transform.positionY,
  };
}

export function originValues(
  transform: LayerTransform,
): Partial<LayerTransform> {
  return {
    originX: transform.originX,
    originY: transform.originY,
    positionX: transform.positionX,
    positionY: transform.positionY,
  };
}

export function rotateValues(
  transform: LayerTransform,
): Partial<LayerTransform> {
  return { rotationDeg: transform.rotationDeg };
}

// The Transform fields a resize, origin or rotate drag sets.
export function dragValues(
  kind: "resize" | "origin" | "rotate",
  transform: LayerTransform,
) {
  if (kind === "resize") {
    return resizeValues(transform);
  }
  return kind === "rotate" ? rotateValues(transform) : originValues(transform);
}

// One axis of the readout's offset from the pointer: past it, or before it
// near the monitor's far edge.
function readoutOffset(at: number, size: number) {
  return at > size - READOUT_FLIP_PX
    ? `calc(-100% - ${READOUT_OFFSET_PX}px)`
    : `${READOUT_OFFSET_PX}px`;
}

export function readoutTransform(readout: RotationReadout, monitor: Size) {
  return `translate(${readoutOffset(readout.x, monitor.width)}, ${readoutOffset(
    readout.y,
    monitor.height,
  )})`;
}
