// Which active clips take a slot in the composite: FX clips by their chain,
// Order or transition, picture clips by having something to draw.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { CompositeLayer } from "./composition-draw.ts";
import { takesCompositeSlot } from "./composition-draw-slots.ts";
import { loadImageFrame } from "./image-media-frames.ts";

// Stands in for HTMLVideoElement, which Node lacks.
class FakeVideo {}

// Stands in for HTMLImageElement, so an image clip's frame can load.
class FakeImage {
  crossOrigin = "";
  src = "";
  naturalWidth = 64;
  naturalHeight = 36;
  decode() {
    return Promise.resolve();
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
let saved: Record<string, unknown> = {};

beforeEach(() => {
  saved = { HTMLVideoElement: globals.HTMLVideoElement, Image: globals.Image };
  globals.HTMLVideoElement = FakeVideo;
  globals.Image = FakeImage;
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete globals[name];
    } else {
      globals[name] = value;
    }
  }
});

function layer(fields: Partial<CompositeLayer> = {}): CompositeLayer {
  return {
    clip: { startQ: 0 },
    media: { id: "m", kind: "video" },
    sourceKey: "source",
    isInBounds: true,
    laneRank: 0,
    clipProgress: 0,
    visual: {},
    effectChain: [],
    ...fields,
  } as CompositeLayer;
}

const NO_STEPS: ReadonlyMap<CompositeLayer, unknown> = new Map();
const NO_MEDIA = new Map<string, HTMLMediaElement>();

describe("takesCompositeSlot", () => {
  it("gives an FX clip with a chain to apply a slot, even out of bounds", () => {
    const entry = layer({ fx: true, isInBounds: false });
    const steps = new Map<CompositeLayer, unknown>([[entry, {}]]);
    assert.equal(takesCompositeSlot(entry, steps, NO_MEDIA), true);
  });

  it("gives an in-bounds FX clip with an Order or transition a slot", () => {
    const ordered = layer({
      fx: true,
      order: {} as CompositeLayer["order"],
    });
    const transitioned = layer({
      fx: true,
      transition: {} as CompositeLayer["transition"],
    });
    assert.equal(takesCompositeSlot(ordered, NO_STEPS, NO_MEDIA), true);
    assert.equal(takesCompositeSlot(transitioned, NO_STEPS, NO_MEDIA), true);
  });

  it("gives an FX clip without a chain, Order or transition no slot", () => {
    assert.equal(
      takesCompositeSlot(layer({ fx: true }), NO_STEPS, NO_MEDIA),
      false,
    );
    assert.equal(
      takesCompositeSlot(
        layer({
          fx: true,
          isInBounds: false,
          order: {} as CompositeLayer["order"],
        }),
        NO_STEPS,
        NO_MEDIA,
      ),
      false,
    );
  });

  it("gives in-bounds fill and text clips a slot", () => {
    const fill = layer({ fill: {} as CompositeLayer["fill"] });
    const text = layer({ text: {} as CompositeLayer["text"] });
    assert.equal(takesCompositeSlot(fill, NO_STEPS, NO_MEDIA), true);
    assert.equal(takesCompositeSlot(text, NO_STEPS, NO_MEDIA), true);
  });

  it("gives an out-of-bounds picture clip no slot", () => {
    const fill = layer({
      fill: {} as CompositeLayer["fill"],
      isInBounds: false,
    });
    assert.equal(takesCompositeSlot(fill, NO_STEPS, NO_MEDIA), false);
  });

  it("gives a video clip a slot once its video element exists", () => {
    const media = new Map([
      ["source", new FakeVideo() as unknown as HTMLMediaElement],
    ]);
    assert.equal(takesCompositeSlot(layer(), NO_STEPS, media), true);
  });

  it("gives a media clip with no video element or image frame no slot", () => {
    const audio = new Map([["source", {} as HTMLMediaElement]]);
    assert.equal(takesCompositeSlot(layer(), NO_STEPS, NO_MEDIA), false);
    assert.equal(takesCompositeSlot(layer(), NO_STEPS, audio), false);
    const unloaded = layer({
      media: {
        id: "i",
        kind: "image",
        previewUrl: "blob:slots/unloaded",
        name: "still.png",
      },
    });
    assert.equal(takesCompositeSlot(unloaded, NO_STEPS, NO_MEDIA), false);
  });

  it("gives an image clip a slot once its frame has loaded", async () => {
    const previewUrl = "blob:slots/loaded";
    await loadImageFrame({ previewUrl, name: "photo.jpg" }, 0);
    const image = layer({
      media: { id: "i", kind: "image", previewUrl, name: "photo.jpg" },
      mediaTime: 0,
    });
    assert.equal(takesCompositeSlot(image, NO_STEPS, NO_MEDIA), true);
  });
});
