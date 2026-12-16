// Where the preview transform overlay draws the selected layer's outline,
// handles, origin marker and rotation handle on the monitor.
import {
  applyMatrix,
  type BoxCorners,
  type Point,
} from "../composition-transform.ts";
import {
  canvasToScreen,
  matrixRotationDeg,
  type PreviewEditFrame,
  type PreviewEditTarget,
  type PreviewLayer,
  resolvePreviewEditFrame,
  resolveSlotCorners,
  resolveVideoRect,
  type Size,
} from "../preview-edit.ts";
import { layerPointInCanvas } from "../preview-resize.ts";
import { rotationHandleGeometry } from "../preview-rotate.ts";
import { editTarget, isCanvasBox } from "./PreviewTransformOverlay-model.ts";

type VideoRect = ReturnType<typeof resolveVideoRect>;

export type OverlayFrame = {
  video: VideoRect;
  selected: PreviewLayer | undefined;
  // A selected clip is edited in its own Transform; a layer selected on its
  // own, in the layer's.
  editsClip: boolean;
  selectedFrame: PreviewEditFrame | undefined;
  selectedTarget: PreviewEditTarget | undefined;
  // The layer of the text clip typed on the canvas, if any.
  editedLayer: PreviewLayer | undefined;
  selectedCorners: BoxCorners | undefined;
  // The rotation handle and rotate zones step aside, like the other handles,
  // while text is typed on the canvas.
  rotateCorners: BoxCorners | undefined;
  // Canvas pixels per CSS pixel at the current zoom.
  scale: Point;
  // A point in the selected Transform's own space, on the monitor.
  toScreen: (local: Point) => Point | undefined;
  originScreen: Point | undefined;
  rotationDeg: number;
};

type OverlayFrameInput = {
  canvas: Size;
  monitor: Size;
  layers: readonly PreviewLayer[];
  selectedLaneId: string | undefined;
  selectedClipId: string | undefined;
  editedClipId: string | undefined;
};

function findEditedLayer(
  layers: readonly PreviewLayer[],
  editedClipId: string | undefined,
) {
  return editedClipId === undefined
    ? undefined
    : layers.find((layer) => layer.clipId === editedClipId);
}

function screenPointOf(
  frame: PreviewEditFrame | undefined,
  video: VideoRect,
  canvas: Size,
) {
  return (local: Point) =>
    frame
      ? canvasToScreen(
          applyMatrix(
            frame.parent,
            layerPointInCanvas(local, frame.transform, frame.box, frame.canvas),
          ),
          video,
          canvas,
        )
      : undefined;
}

export function resolveOverlayFrame({
  canvas,
  monitor,
  layers,
  selectedLaneId,
  selectedClipId,
  editedClipId,
}: OverlayFrameInput): OverlayFrame {
  const video = resolveVideoRect(monitor, canvas);
  const selected = layers.find((layer) => layer.laneId === selectedLaneId);
  const editsClip = selectedClipId !== undefined;
  const selectedFrame = selected
    ? resolvePreviewEditFrame(selected, editsClip, canvas)
    : undefined;
  const editedLayer = findEditedLayer(layers, editedClipId);
  const selectedCorners = selectedFrame?.corners.map((corner) =>
    canvasToScreen(corner, video, canvas),
  ) as BoxCorners | undefined;
  const toScreen = screenPointOf(selectedFrame, video, canvas);
  // The handles and origin marker step aside while text is typed on the
  // canvas, so they don't cover the editor.
  const originScreen =
    selectedFrame && !editedLayer
      ? toScreen({
          x: selectedFrame.transform.originX,
          y: selectedFrame.transform.originY,
        })
      : undefined;
  return {
    video,
    selected,
    editsClip,
    selectedFrame,
    selectedTarget: selected ? editTarget(selected, editsClip) : undefined,
    editedLayer,
    selectedCorners,
    rotateCorners: editedLayer ? undefined : selectedCorners,
    scale: {
      x: canvas.width / Math.max(1, video.width),
      y: canvas.height / Math.max(1, video.height),
    },
    toScreen,
    originScreen,
    rotationDeg: selectedFrame
      ? selectedFrame.transform.rotationDeg +
        matrixRotationDeg(selectedFrame.parent)
      : 0,
  };
}

function pointsAttribute(points: readonly Point[]) {
  return points.map((point) => `${point.x},${point.y}`).join(" ");
}

// The selected box's outline on the monitor, as SVG points.
export function outlinePoints(frame: OverlayFrame) {
  return frame.selectedCorners
    ? pointsAttribute(frame.selectedCorners)
    : undefined;
}

export function rotationHandleOf(frame: OverlayFrame) {
  return frame.rotateCorners
    ? rotationHandleGeometry(frame.rotateCorners)
    : undefined;
}

// The slot the compositor crops the selected layer to, so the crop shows
// while its outline and handles reach past it. Without an Order the slot
// is the whole canvas, whose edge needs no marking.
export function slotOutlinePoints(frame: OverlayFrame, canvas: Size) {
  const slotCorners = frame.selected
    ? resolveSlotCorners(frame.selected, canvas)
    : undefined;
  if (!slotCorners || isCanvasBox(slotCorners, canvas)) {
    return undefined;
  }
  return pointsAttribute(
    slotCorners.map((corner) => canvasToScreen(corner, frame.video, canvas)),
  );
}
