// The test sources and session state the compositor layout smoke test
// (see composition-smoke.ts) renders.
import {
  BufferTarget,
  CanvasSource,
  Output,
  QUALITY_HIGH,
  WebMOutputFormat,
} from "mediabunny";
import { DEFAULT_FPS } from "./composition-active-clips.ts";
import type { LayoutAnchor } from "./composition-layout.ts";
import type { CompositionOrder } from "./composition-order.ts";
import type { CompositionRendererState } from "./composition-renderer-state.ts";

type MediaItem = CompositionRendererState["mediaItems"][number];
type SessionEffect = CompositionRendererState["effects"][number];
export type Rgb = [number, number, number];
type Orientation = "portrait" | "landscape";
type LayerEffectMode = "first-layer" | "all-layers";
export type EffectMode = "none" | LayerEffectMode | "global" | "zoom";

export type SourceVideo = { url: string; width: number; height: number };

// Each source is split into horizontal thirds so the sampled third shows
// which part of the source the Layout anchor put in the band. The primary
// channel names the layer; the secondary channel names the third.
export const LAYER_COLORS: Array<[Rgb, Rgb, Rgb]> = [
  [
    [255, 0, 0],
    [255, 128, 0],
    [255, 255, 0],
  ],
  [
    [0, 255, 0],
    [0, 255, 128],
    [0, 255, 255],
  ],
  [
    [0, 0, 255],
    [128, 0, 255],
    [255, 0, 255],
  ],
];
export const THIRDS = ["top", "middle", "bottom"] as const;
export const CANVAS_WIDTH = 360;
export const CANVAS_HEIGHT = 640;
const BPM = 120;
export const TOLERANCE = 48;
// Zoom & Pan used by the "zoom" cases: 2.5x, pinned to the bottom edge.
const ZOOM = 0.5;
export const ZOOM_SCALE = 1 / (1 + 3 * ZOOM);
export const ZOOM_Y = 1;

export async function createSourceVideo(
  layer: number,
  orientation: Orientation,
) {
  const canvas = document.createElement("canvas");
  canvas.width = orientation === "portrait" ? 180 : 320;
  canvas.height = orientation === "portrait" ? 320 : 180;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context is unavailable.");
  const third = canvas.height / 3;
  for (const [index, [r, g, b]] of LAYER_COLORS[layer].entries()) {
    context.fillStyle = `rgb(${r}, ${g}, ${b})`;
    context.fillRect(0, Math.round(index * third), canvas.width, third + 1);
  }

  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new CanvasSource(canvas, {
    codec: "vp9",
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 0.5,
  });
  output.addVideoTrack(source, { frameRate: 10 });
  await output.start();
  for (let frame = 0; frame < 20; frame++) {
    await source.add(frame / 10, 1 / 10);
  }
  source.close();
  await output.finalize();
  if (!target.buffer) throw new Error("VP9 encoder returned no output.");
  return {
    url: URL.createObjectURL(new Blob([target.buffer], { type: "video/webm" })),
    width: canvas.width,
    height: canvas.height,
  };
}

function chainEffect(trackId: string): SessionEffect {
  // Colorize at zero hue offset is an identity pass, so colors survive the
  // chain and any change in the band comes from the compositor itself.
  return {
    id: `colorize-${trackId}`,
    trackId,
    effectName: "Colorize",
    parameters: [{ key: "_HueOffset", value: "0", numericValue: 0 }],
  };
}

function zoomEffect(trackId: string): SessionEffect {
  const parameters = ["_Start", "_End"].flatMap((prefix) =>
    [
      ["Zoom", ZOOM],
      ["X", 0.5],
      ["Y", ZOOM_Y],
    ].map(([key, value]) => ({
      key: `${prefix}_${key}`,
      value: String(value),
      numericValue: value as number,
    })),
  );
  return {
    id: `zoom-${trackId}`,
    trackId,
    effectName: "ZoomAndPan",
    parameters,
  };
}

function orderEffect(order: CompositionOrder): SessionEffect {
  const arrangement =
    order.arrangement[0].toUpperCase() + order.arrangement.slice(1);
  return {
    id: "order",
    trackId: "__group_main",
    effectName: "Order",
    parameters: [
      { key: "Arrangement", value: arrangement },
      {
        key: "GridSize",
        value: String(order.gridSize),
        numericValue: order.gridSize,
      },
      {
        key: "Spacing",
        value: String(order.spacing),
        numericValue: order.spacing,
      },
    ],
  };
}

export function buildState(
  sources: SourceVideo[],
  anchor: LayoutAnchor,
  effectMode: EffectMode,
  order: CompositionOrder,
): CompositionRendererState {
  const lanes = sources.map((_, index) => ({
    id: `lane-${index}`,
    name: `Layer ${index + 1}`,
    colorIndex: index,
  }));
  const mediaItems = sources.map<MediaItem>((source, index) => ({
    id: `media-${index}`,
    name: `layer-${index}.webm`,
    kind: "video",
    durationSeconds: 2,
    width: source.width,
    height: source.height,
    hasAudio: false,
    hasVideo: true,
    previewUrl: source.url,
  }));
  const clips = sources.map((_, index) => ({
    id: `clip-${index}`,
    sourceTrackId: `lane-${index}`,
    laneId: `lane-${index}`,
    label: `Layer ${index + 1}`,
    mediaPath: `layer-${index}.webm`,
    mediaId: `media-${index}`,
    startQ: 0,
    durationSeconds: 2,
    trimStartSeconds: 0,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 2,
    tint: "#000",
    accent: "#fff",
  }));
  // Layout is per layer, so every layer carries its own.
  const effects: SessionEffect[] = lanes.map((lane) => ({
    id: `layout-${lane.id}`,
    trackId: lane.id,
    effectName: "Layout",
    parameters: [{ key: "Position", value: anchor }],
  }));
  // The first lane is drawn first (top band), so "first-layer" puts the chain
  // on the layer every other layer is drawn after.
  if (effectMode === "first-layer") {
    effects.push(chainEffect(lanes[0].id));
  } else if (effectMode === "all-layers") {
    effects.push(...lanes.map((lane) => chainEffect(lane.id)));
  } else if (effectMode === "global") {
    effects.push(chainEffect("__group_main"));
  } else if (effectMode === "zoom") {
    effects.push(...lanes.map((lane) => zoomEffect(lane.id)));
  }
  // Every session has an Order; without one the layers would overlap.
  effects.push(orderEffect(order));

  return {
    mediaItems,
    clips,
    lanes,
    effects,
    bpm: BPM,
    fps: DEFAULT_FPS,
    canvasWidth: CANVAS_WIDTH,
    canvasHeight: CANVAS_HEIGHT,
  };
}
