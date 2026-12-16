import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { signatureById } from "../app/constants.ts";
import type { ArrangementClip } from "../app/types.ts";
import type { MediaItem, MediaKind } from "../composition-active-clips.ts";
import {
  resolvePreviewLayersAt,
  usePreviewLayers,
} from "./usePreviewLayers.ts";

const BPM = 120;

function media(id: string, kind: MediaKind): MediaItem {
  return {
    id,
    name: id,
    kind,
    durationSeconds: kind === "image" ? 0 : 4,
    width: 1080,
    height: 1920,
    hasAudio: kind === "audio",
    hasVideo: kind === "video",
    previewUrl: `/${id}`,
  };
}

function clipOf(item: MediaItem, laneId: string): ArrangementClip {
  return {
    id: `clip-${item.id}`,
    sourceSpanId: `span-${item.id}`,
    sourceTrackId: "source-1",
    laneId,
    label: item.name,
    mediaPath: item.name,
    mediaId: item.id,
    startQ: 0,
    durationSeconds: 4,
    trimStartSeconds: 0,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 4,
    tint: "#000",
    accent: "#fff",
  };
}

describe("resolvePreviewLayersAt", () => {
  it("outlines image clips, such as a Lottie, as it does video clips", () => {
    const items = [
      media("video", "video"),
      media("lottie", "image"),
      media("tone", "audio"),
    ];
    const lanes = ["1", "2", "3"].map((id) => ({
      id,
      name: `Layer ${id}`,
      colorIndex: -1,
    }));
    const layers = resolvePreviewLayersAt(
      {
        clips: items.map((item, index) => clipOf(item, lanes[index].id)),
        mediaItemsById: new Map(items.map((item) => [item.id, item])),
        bpm: BPM,
        fps: 30,
        signature: signatureById("4/4"),
        projectDurationFrames: undefined,
        lanes,
        lanePriority: new Map(lanes.map((lane, index) => [lane.id, index])),
        effects: [],
        canvasWidth: 1920,
        canvasHeight: 1080,
      },
      1,
    );
    assert.deepEqual(layers.map((layer) => layer.clipId).sort(), [
      "clip-lottie",
      "clip-video",
    ]);
  });
});

// React DOM renders a component that returns null without touching the DOM,
// so a stub container and the few globals its update path reads are enough
// to drive the real hook under the node test runner.
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};

function stubContainer() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  return {
    ...listeners,
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    textContent: "",
    ownerDocument: { ...listeners, activeElement: null },
  } as unknown as HTMLElement;
}

type HookProps = Parameters<typeof usePreviewLayers>[0];
type HookResult = ReturnType<typeof usePreviewLayers>;

// A video clip on the first lane, from the start of the timeline for 4 s.
function hookProps(overrides: Partial<HookProps> = {}): HookProps {
  const video = media("video", "video");
  const lanes = [{ id: "1", name: "Layer 1", colorIndex: -1 }];
  return {
    clips: [clipOf(video, "1")],
    mediaItemsById: new Map([[video.id, video]]),
    playheadQ: 1,
    bpm: BPM,
    fps: 30,
    signature: signatureById("4/4"),
    projectDurationFrames: undefined,
    lanes,
    lanePriority: new Map([["1", 0]]),
    effects: [],
    canvasWidth: 1920,
    canvasHeight: 1080,
    ...overrides,
  };
}

describe("usePreviewLayers", () => {
  let root: Root | undefined;
  const results: HookResult[] = [];

  function Overlay(props: HookProps) {
    results.push(usePreviewLayers(props));
    return null;
  }

  async function render(props: HookProps) {
    root ??= createRoot(stubContainer());
    await act(async () => root?.render(createElement(Overlay, props)));
    return results[results.length - 1];
  }

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    results.length = 0;
  });

  it("resolves the layers at the playhead as resolvePreviewLayersAt does", async () => {
    const props = hookProps();
    const { layers } = await render(props);
    const { playheadQ, ...inputs } = props;
    assert.deepEqual(layers, resolvePreviewLayersAt(inputs, playheadQ));
    assert.deepEqual(
      layers.map((layer) => layer.clipId),
      ["clip-video"],
    );
  });

  it("resolves the same layers at any other playhead", async () => {
    const props = hookProps();
    const { resolveLayersAt } = await render(props);
    const { playheadQ: _playheadQ, ...inputs } = props;
    assert.deepEqual(resolveLayersAt(2), resolvePreviewLayersAt(inputs, 2));
    // Past the clip's end (4 s is 8 beats at 120 BPM) nothing is outlined.
    assert.deepEqual(resolveLayersAt(20), []);
  });

  it("keeps its results while the inputs are unchanged", async () => {
    const props = hookProps();
    const first = await render(props);
    const second = await render({ ...props });
    assert.equal(second.resolveLayersAt, first.resolveLayersAt);
    assert.equal(second.layers, first.layers);
  });

  it("re-resolves the layers when only the playhead moves", async () => {
    const props = hookProps();
    const first = await render(props);
    const moved = await render({ ...props, playheadQ: 20 });
    assert.equal(moved.resolveLayersAt, first.resolveLayersAt);
    assert.notEqual(moved.layers, first.layers);
    assert.deepEqual(moved.layers, []);
  });

  it("follows a change to the composition inputs", async () => {
    const props = hookProps();
    const first = await render(props);
    const resized = await render({ ...props, canvasWidth: 1080 });
    assert.notEqual(resized.resolveLayersAt, first.resolveLayersAt);
    const { playheadQ, ...inputs } = props;
    assert.deepEqual(
      resized.layers,
      resolvePreviewLayersAt({ ...inputs, canvasWidth: 1080 }, playheadQ),
    );
    const emptied = await render({ ...props, clips: [] });
    assert.notEqual(emptied.resolveLayersAt, resized.resolveLayersAt);
    assert.deepEqual(emptied.layers, []);
  });
});
