// What the preview transform overlay draws over the monitor: the selected
// layer's outline, slot, snap guides, origin marker, rotation handle and
// resize handles, the text editor and the angle readout.
import type { Point } from "../composition-transform.ts";
import {
  canvasToScreen,
  resolveLayerSpace,
  type Size,
} from "../preview-edit.ts";
import {
  handleName,
  RESIZE_HANDLES,
  type ResizeResult,
  resizeCursor,
} from "../preview-resize.ts";
import { resolveTextEditorPlacement } from "../preview-text-edit.ts";
import { PreviewTextEditor } from "./PreviewTextEditor";
import type { PreviewTextEdit } from "./PreviewTransformOverlay";
import {
  type OverlayFrame,
  outlinePoints,
  rotationHandleOf,
  slotOutlinePoints,
} from "./PreviewTransformOverlay-frame.ts";
import {
  ROTATE_CURSOR,
  type RotationReadout,
  readoutTransform,
} from "./PreviewTransformOverlay-model.ts";

type RotationHandle = ReturnType<typeof rotationHandleOf>;

type ControlsProps = {
  frame: OverlayFrame;
  canvas: Size;
  monitor: Size;
  guides: ResizeResult["guides"];
  readout: RotationReadout | undefined;
  textEdit: PreviewTextEdit | undefined;
};

function GuideLines({
  frame,
  canvas,
  monitor,
  guides,
}: Pick<ControlsProps, "frame" | "canvas" | "monitor" | "guides">) {
  const { video } = frame;
  const videoBottom = video.top + video.height;
  const videoRight = video.left + video.width;
  return (
    <>
      {guides.x.map((line) => {
        const x = canvasToScreen({ x: line, y: 0 }, video, canvas).x;
        return (
          <line
            key={`x${line}`}
            className="preview-transform-overlay__guide"
            data-testid="preview-transform-guide"
            x1={x}
            x2={x}
            y1={Math.min(0, video.top)}
            y2={Math.max(monitor.height, videoBottom)}
          />
        );
      })}
      {guides.y.map((line) => {
        const y = canvasToScreen({ x: 0, y: line }, video, canvas).y;
        return (
          <line
            key={`y${line}`}
            className="preview-transform-overlay__guide"
            data-testid="preview-transform-guide"
            x1={Math.min(0, video.left)}
            x2={Math.max(monitor.width, videoRight)}
            y1={y}
            y2={y}
          />
        );
      })}
    </>
  );
}

function RotationStem({ handle }: { handle: NonNullable<RotationHandle> }) {
  return (
    <g>
      <line
        className="preview-transform-overlay__halo"
        x1={handle.stemStart.x}
        y1={handle.stemStart.y}
        x2={handle.handle.x}
        y2={handle.handle.y}
      />
      <line
        className="preview-transform-overlay__box"
        x1={handle.stemStart.x}
        y1={handle.stemStart.y}
        x2={handle.handle.x}
        y2={handle.handle.y}
      />
    </g>
  );
}

function OriginMark({ origin }: { origin: Point }) {
  return (
    <g
      className="preview-transform-overlay__origin-mark"
      transform={`translate(${origin.x} ${origin.y})`}
    >
      <circle r={5.5} />
      <line x1={-9} x2={9} y1={0} y2={0} />
      <line x1={0} x2={0} y1={-9} y2={9} />
    </g>
  );
}

function OutlineSvg({
  outline,
  rotationHandle,
  ...props
}: Pick<ControlsProps, "frame" | "canvas" | "monitor" | "guides"> & {
  outline: string;
  rotationHandle: RotationHandle;
}) {
  const { frame, canvas, monitor } = props;
  const slotOutline = slotOutlinePoints(frame, canvas);
  return (
    <svg
      className="preview-transform-overlay__outline"
      width={monitor.width}
      height={monitor.height}
      aria-hidden="true"
    >
      <GuideLines {...props} />
      {slotOutline ? (
        <polygon
          className="preview-transform-overlay__slot"
          data-testid="preview-transform-slot"
          points={slotOutline}
        />
      ) : null}
      <polygon className="preview-transform-overlay__halo" points={outline} />
      <polygon
        className="preview-transform-overlay__box"
        data-testid="preview-transform-outline"
        points={outline}
      />
      {rotationHandle ? <RotationStem handle={rotationHandle} /> : null}
      {frame.originScreen ? <OriginMark origin={frame.originScreen} /> : null}
    </svg>
  );
}

function ResizeHandles({ frame }: { frame: OverlayFrame }) {
  const { rotationDeg } = frame;
  return RESIZE_HANDLES.map((handle) => {
    const point = frame.toScreen(handle);
    if (!point) {
      return null;
    }

    const name = handleName(handle);
    return (
      <div
        key={name}
        className="preview-transform-overlay__handle"
        data-transform-handle={name}
        data-testid={`preview-transform-handle-${name}`}
        style={{
          left: point.x,
          top: point.y,
          cursor: resizeCursor(handle, rotationDeg),
          transform: `translate(-50%, -50%) rotate(${rotationDeg}deg)`,
        }}
      />
    );
  });
}

function TextEditor({
  frame,
  canvas,
  monitor,
  textEdit,
}: Pick<ControlsProps, "frame" | "canvas" | "monitor" | "textEdit">) {
  const { editedLayer } = frame;
  if (!textEdit || !editedLayer || monitor.width <= 0) {
    return null;
  }
  return (
    <PreviewTextEditor
      canvas={resolveLayerSpace(editedLayer, canvas).canvas}
      placement={resolveTextEditorPlacement(editedLayer, frame.video, canvas)}
      style={textEdit.style}
      onChangeText={textEdit.onChangeText}
      onAction={textEdit.onAction}
    />
  );
}

function Readout({
  readout,
  monitor,
}: {
  readout: RotationReadout;
  monitor: Size;
}) {
  return (
    <div
      className="preview-transform-overlay__readout"
      data-testid="preview-rotation-readout"
      style={{
        left: readout.x,
        top: readout.y,
        transform: readoutTransform(readout, monitor),
      }}
    >
      {readout.text}
    </div>
  );
}

export function PreviewTransformControls(props: ControlsProps) {
  const { frame, monitor, readout } = props;
  const outline = outlinePoints(frame);
  const rotationHandle = rotationHandleOf(frame);
  const showControls = Boolean(outline && monitor.width > 0);
  const { originScreen } = frame;
  const showHandles = showControls && !frame.editedLayer;
  return (
    <>
      {showControls && outline ? (
        <OutlineSvg
          {...props}
          outline={outline}
          rotationHandle={rotationHandle}
        />
      ) : null}
      {showControls && rotationHandle ? (
        <div
          className="preview-transform-overlay__rotate-handle"
          data-transform-rotate=""
          data-testid="preview-rotation-handle"
          title="Rotate. Drag to turn about the origin, Shift for 15° steps, double-click to straighten."
          style={{
            left: rotationHandle.handle.x,
            top: rotationHandle.handle.y,
            cursor: ROTATE_CURSOR,
          }}
        />
      ) : null}
      {showControls && originScreen ? (
        <div
          className="preview-transform-overlay__origin"
          data-transform-origin=""
          data-testid="preview-transform-origin"
          title="Origin. Drag to move the pivot, double-click to center it."
          style={{ left: originScreen.x, top: originScreen.y }}
        />
      ) : null}
      {showHandles ? <ResizeHandles frame={frame} /> : null}
      <TextEditor {...props} />
      {readout ? <Readout monitor={monitor} readout={readout} /> : null}
    </>
  );
}
