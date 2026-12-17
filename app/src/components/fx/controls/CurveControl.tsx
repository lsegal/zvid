import { ArrowPathIcon } from "@heroicons/react/24/solid";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  CURVE_CHANNELS,
  type CurveChannel,
  type CurvePoint,
  formatCurves,
  IDENTITY_POINTS,
  isIdentityPoints,
  type LevelsCurves,
  parseCurves,
} from "../../../fx/effects/levels/curve.ts";
import {
  type CurveHistogram,
  curveHistogram,
} from "../../../fx/effects/levels/histogram.ts";
import { previewFrameAnalysis } from "../../../fx-shaders/frame-analysis.ts";
import type { FxDevice } from "../../../fx-stack";
import { positionKey } from "../../position-key.ts";
import { useOnScreen } from "../FxTraceGraph";
import type { FxParameterControlProps } from "../types";
import {
  curvePath,
  histogramPath,
  keyMove,
  movePoint,
  WIDTH,
} from "./curve-plot-geometry.ts";
import { useCurveDrag } from "./use-curve-drag.ts";
import "./curve-control.css";

// The plot's height by the device's layout.
const HEIGHTS = [140, 116, 92];

const CHANNEL_LABELS: Record<CurveChannel, string> = {
  master: "Master",
  red: "R",
  green: "G",
  blue: "B",
};

const HISTOGRAM_CHANNEL: Record<CurveChannel, keyof CurveHistogram> = {
  master: "luma",
  red: "red",
  green: "green",
  blue: "blue",
};

// The latest histogram of the picture reaching `device`'s effect, read back
// by the preview while `plot` is on screen and the device is on.
function useCurveHistogram(
  device: FxDevice,
  plot: RefObject<SVGSVGElement | null>,
) {
  const [histogram, setHistogram] = useState<CurveHistogram | null>(null);
  const sampling = useOnScreen(plot) && device.enabled;
  useEffect(
    () =>
      sampling
        ? previewFrameAnalysis.subscribe(device.id, (sample) =>
            setHistogram(curveHistogram(sample)),
          )
        : undefined,
    [device.id, sampling],
  );
  return histogram;
}

// Levels' tone curves: a tab for the master curve and each of red, green
// and blue, and a plot of the shown curve over a histogram of the picture
// reaching the effect. Pressing on the plot adds a point there, or grabs
// the point under it, and drags it; double-clicking or pressing Delete on a
// point removes it. Each drag is one undo step.
export function CurveControl({
  device,
  parameter,
  onSetParameter,
  layout = 0,
}: FxParameterControlProps) {
  const height = HEIGHTS[layout] ?? HEIGHTS[0];
  const [channel, setChannel] = useState<CurveChannel>("master");
  const curves = parseCurves(parameter.stringValue);
  const points = curves[channel];
  const svg = useRef<SVGSVGElement | null>(null);
  const histogram = useCurveHistogram(device, svg);
  const store = (next: readonly CurvePoint[], mode: "commit" | "transient") => {
    const nextCurves: LevelsCurves = { ...curves, [channel]: next };
    onSetParameter(device, parameter.key, formatCurves(nextCurves), mode);
  };
  const { dragPoints, handlers } = useCurveDrag({ svg, points, height, store });
  const shownPoints = dragPoints ?? points;

  const removePoint = (index: number) => {
    if (index <= 0 || index >= points.length - 1) {
      return;
    }
    store(
      points.filter((_, at) => at !== index),
      "commit",
    );
  };

  const onPointKeyDown = (
    event: ReactKeyboardEvent<SVGCircleElement>,
    index: number,
  ) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removePoint(index);
      return;
    }
    const move = keyMove(event.key, event.shiftKey);
    if (!move) {
      return;
    }
    event.preventDefault();
    const [x, y] = points[index];
    store(movePoint(points, index, x + move[0], y + move[1]), "commit");
  };

  const bins = histogram?.[HISTOGRAM_CHANNEL[channel]];

  return (
    <div className={`fx-curve fx-curve--${channel}`} data-fx-no-drag>
      <div className="fx-curve__header">
        <span className="fx-curve__label">{parameter.label}</span>
        <div className="fx-curve__tabs">
          {CURVE_CHANNELS.map((option) => (
            <button
              aria-label={`${CHANNEL_LABELS[option]} curve`}
              aria-pressed={option === channel}
              className={`fx-curve__tab fx-curve__tab--${option}`}
              key={option}
              onClick={() => setChannel(option)}
              type="button"
            >
              {CHANNEL_LABELS[option]}
              {isIdentityPoints(curves[option]) ? null : (
                <span aria-hidden="true" className="fx-curve__edited" />
              )}
            </button>
          ))}
        </div>
        <button
          aria-label={`Reset ${CHANNEL_LABELS[channel]} curve`}
          className="fx-curve__reset"
          onClick={() => store(IDENTITY_POINTS, "commit")}
          title={`Reset ${CHANNEL_LABELS[channel]} curve`}
          type="button"
        >
          <ArrowPathIcon aria-hidden="true" />
        </button>
      </div>
      <svg
        aria-label={`${CHANNEL_LABELS[channel]} curve plot`}
        className="fx-curve__plot"
        data-fx-curve={channel}
        height={height}
        {...handlers}
        ref={svg}
        viewBox={`0 0 ${WIDTH} ${height}`}
        width={WIDTH}
      >
        <title>{`${CHANNEL_LABELS[channel]} curve`}</title>
        {[0.25, 0.5, 0.75].map((line) => (
          <g className="fx-curve__grid" key={line}>
            <line x1={line * WIDTH} x2={line * WIDTH} y1={0} y2={height} />
            <line x1={0} x2={WIDTH} y1={line * height} y2={line * height} />
          </g>
        ))}
        {bins ? (
          <path
            className="fx-curve__histogram"
            d={histogramPath(bins, height)}
            data-fx-histogram
          />
        ) : null}
        <line
          className="fx-curve__diagonal"
          x1={0}
          x2={WIDTH}
          y1={height}
          y2={0}
        />
        <path className="fx-curve__line" d={curvePath(shownPoints, height)} />
        {shownPoints.map(([x, y], index) => (
          <circle
            aria-label={`${CHANNEL_LABELS[channel]} curve point ${index + 1}`}
            aria-valuemax={1}
            aria-valuemin={0}
            aria-valuenow={y}
            aria-valuetext={`in ${x.toFixed(2)}, out ${y.toFixed(2)}`}
            className="fx-curve__point"
            cx={x * WIDTH}
            cy={(1 - y) * height}
            data-curve-point={index}
            key={positionKey(index)}
            onDoubleClick={() => removePoint(index)}
            onKeyDown={(event) => onPointKeyDown(event, index)}
            r={4}
            role="slider"
            tabIndex={0}
          />
        ))}
      </svg>
    </div>
  );
}
