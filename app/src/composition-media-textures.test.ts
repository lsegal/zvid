// Media clips' texture uploads, from video elements and decoded images,
// with a WebGL stand-in that records every upload.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  imageFrameOf,
  type MediaSource,
  uploadMediaTexture,
  uploadVideoTexture,
} from "./composition-media-textures.ts";
import {
  createSourceTextures,
  type SourceTextures,
} from "./composition-texture-store.ts";
import { loadImageFrame } from "./image-media-frames.ts";

type Allocation = { width: unknown; height: unknown; data: unknown };
type Upload = { source: unknown; flipY: unknown };

// A WebGLRenderingContext stand-in. Constants resolve to their own names,
// textures are numbered objects, and uploads are recorded by kind.
function createRecordingGl(maxTextureSize?: number) {
  let nextId = 1;
  const pixelStore = new Map<string, unknown>();
  // texImage2D calls with explicit dimensions, those sized by their source,
  // and texSubImage2D calls.
  const allocations: Allocation[] = [];
  const sourcedUploads: Upload[] = [];
  const subUploads: Upload[] = [];
  const bound: unknown[] = [];
  const methods: Record<string, (...args: never[]) => unknown> = {
    createTexture: () => ({ id: nextId++ }),
    getParameter: (name: string) =>
      name === "MAX_TEXTURE_SIZE" ? maxTextureSize : undefined,
    bindTexture: (_target: unknown, texture: unknown) => {
      bound.push(texture);
    },
    pixelStorei: (name: string, value: unknown) => {
      pixelStore.set(name, value);
    },
    texImage2D: (...args: unknown[]) => {
      if (args.length === 9) {
        allocations.push({ width: args[3], height: args[4], data: args[8] });
      } else {
        sourcedUploads.push({
          source: args[5],
          flipY: pixelStore.get("UNPACK_FLIP_Y_WEBGL"),
        });
      }
    },
    texSubImage2D: (...args: unknown[]) => {
      subUploads.push({
        source: args.at(-1),
        flipY: pixelStore.get("UNPACK_FLIP_Y_WEBGL"),
      });
    },
  };
  const gl = new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property in target) return target[property];
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
  return { gl, allocations, sourcedUploads, subUploads, bound };
}

type FrameCallback = (
  now: number,
  metadata: { presentedFrames: number; mediaTime: number },
) => void;

// Stands in for HTMLVideoElement, with frame callbacks run by presentFrame.
class FakeVideo {
  readyState = 4;
  paused = true;
  seeking = false;
  currentTime = 0;
  currentSrc = "blob:video";
  src = "blob:video";
  videoWidth = 1280;
  videoHeight = 720;
  presentedFrames = 0;
  callbacks: FrameCallback[] = [];

  requestVideoFrameCallback(callback: FrameCallback) {
    this.callbacks.push(callback);
    return this.callbacks.length;
  }

  presentFrame() {
    this.presentedFrames += 1;
    const callbacks = this.callbacks;
    this.callbacks = [];
    for (const callback of callbacks) {
      callback(performance.now(), {
        presentedFrames: this.presentedFrames,
        mediaTime: this.currentTime,
      });
    }
  }
}

// Stands in for HTMLImageElement; its size is set per test.
class FakeImage {
  static width = 640;
  static height = 360;
  crossOrigin = "";
  src = "";
  naturalWidth = FakeImage.width;
  naturalHeight = FakeImage.height;
  decode() {
    return Promise.resolve();
  }
}

// Stands in for OffscreenCanvas, recording what is drawn into it.
class FakeCanvas {
  drawn: unknown[][] = [];
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext(kind: string) {
    assert.equal(kind, "2d");
    return {
      drawImage: (...args: unknown[]) => {
        this.drawn.push(args);
      },
    };
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
let saved: Record<string, unknown> = {};

beforeEach(() => {
  saved = {
    HTMLVideoElement: globals.HTMLVideoElement,
    HTMLMediaElement: globals.HTMLMediaElement,
    Image: globals.Image,
    OffscreenCanvas: globals.OffscreenCanvas,
  };
  globals.HTMLVideoElement = FakeVideo;
  globals.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };
  globals.Image = FakeImage;
  globals.OffscreenCanvas = FakeCanvas;
  FakeImage.width = 640;
  FakeImage.height = 360;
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

function setup(maxTextureSize?: number) {
  const recorder = createRecordingGl(maxTextureSize);
  const textures: SourceTextures = createSourceTextures(recorder.gl);
  return { ...recorder, textures };
}

function video(fields: Partial<FakeVideo> = {}) {
  return Object.assign(new FakeVideo(), fields) as unknown as FakeVideo &
    HTMLVideoElement;
}

// Every test loads its own URLs: the image module keeps each it loads.
let nextImage = 0;
async function loadedImage(name: string | undefined, mediaTime?: number) {
  nextImage += 1;
  const previewUrl = `blob:test/${nextImage}`;
  await loadImageFrame({ previewUrl, name: name ?? "" }, mediaTime ?? 0);
  const entry: MediaSource = {
    sourceKey: `image-${nextImage}`,
    media: { kind: "image", previewUrl, name },
    mediaTime,
  };
  return entry;
}

const FALLBACK = { width: 1080, height: 1920 };

describe("imageFrameOf", () => {
  it("has no frame for media that isn't a loaded image", () => {
    assert.equal(
      imageFrameOf({ sourceKey: "v", media: { kind: "video" } }),
      undefined,
    );
    assert.equal(
      imageFrameOf({ sourceKey: "i", media: { kind: "image" } }),
      undefined,
    );
    assert.equal(
      imageFrameOf({
        sourceKey: "i",
        media: { kind: "image", previewUrl: "blob:test/never-loaded" },
      }),
      undefined,
    );
  });

  it("is the loaded image's frame, with or without a name or time", async () => {
    const named = await loadedImage("photo.jpg", 2);
    const frame = imageFrameOf(named);
    assert.ok(frame);
    assert.ok(frame.image instanceof FakeImage);
    assert.equal(frame.width, 640);
    assert.equal(frame.height, 360);

    const unnamed = await loadedImage(undefined);
    assert.ok(imageFrameOf(unnamed)?.image instanceof FakeImage);
  });
});

describe("uploadMediaTexture with an image", () => {
  it("uploads the frame once and reports its size", async () => {
    const { textures, sourcedUploads, bound } = setup();
    const entry = await loadedImage("photo.jpg");
    const frame = imageFrameOf(entry);

    const first = uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.ok(first);
    assert.equal(first.texture, textures.textureMap.get(entry.sourceKey));
    assert.equal(first.width, 640);
    assert.equal(first.height, 360);
    assert.deepEqual(sourcedUploads, [{ source: frame?.image, flipY: 0 }]);
    assert.equal(textures.imageUploads.get(entry.sourceKey), frame?.image);

    const second = uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.equal(second?.texture, first.texture);
    assert.equal(sourcedUploads.length, 1);
    assert.equal(bound.at(-1), first.texture);
  });

  it("sizes a frame without a size from the media, else the fallback", async () => {
    FakeImage.width = 0;
    FakeImage.height = 0;
    const { textures } = setup();
    const entry = await loadedImage("vector.svg");

    assert.deepEqual(
      pick(uploadMediaTexture(textures, entry, undefined, FALLBACK)),
      FALLBACK,
    );
    entry.media.width = 300;
    entry.media.height = 200;
    assert.deepEqual(
      pick(uploadMediaTexture(textures, entry, undefined, FALLBACK)),
      { width: 300, height: 200 },
    );
  });
});

describe("uploadMediaTexture with an image past the texture limit", () => {
  it("uploads a copy scaled down to fit and reports the image's size", async () => {
    FakeImage.width = 9000;
    FakeImage.height = 3000;
    const { textures, sourcedUploads } = setup(8192);
    const entry = await loadedImage("pano.jpg");
    const frame = imageFrameOf(entry);

    const result = uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.deepEqual(pick(result), { width: 9000, height: 3000 });
    assert.equal(sourcedUploads.length, 1);
    const canvas = sourcedUploads[0]?.source as FakeCanvas;
    assert.ok(canvas instanceof FakeCanvas);
    assert.equal(canvas.width, 8192);
    assert.equal(canvas.height, 2731);
    assert.deepEqual(canvas.drawn, [[frame?.image, 0, 0, 8192, 2731]]);
    assert.equal(textures.imageUploads.get(entry.sourceKey), frame?.image);

    uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.equal(sourcedUploads.length, 1);
  });

  it("uploads an image at the limit as it is", async () => {
    FakeImage.width = 8192;
    FakeImage.height = 3000;
    const { textures, sourcedUploads } = setup(8192);
    const entry = await loadedImage("pano.jpg");
    uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.deepEqual(sourcedUploads, [
      { source: imageFrameOf(entry)?.image, flipY: 0 },
    ]);
  });

  it("uploads the image as it is when no canvas can scale it", async () => {
    globals.OffscreenCanvas = undefined;
    FakeImage.width = 9000;
    FakeImage.height = 3000;
    const { textures, sourcedUploads } = setup(8192);
    const entry = await loadedImage("pano.jpg");
    uploadMediaTexture(textures, entry, undefined, FALLBACK);
    assert.deepEqual(sourcedUploads, [
      { source: imageFrameOf(entry)?.image, flipY: 0 },
    ]);
  });
});

function pick(result: { width: number; height: number } | undefined) {
  assert.ok(result);
  return { width: result.width, height: result.height };
}

describe("uploadMediaTexture with a video", () => {
  const entry: MediaSource = { sourceKey: "video", media: {} };

  it("has no texture without a video element", () => {
    const { textures } = setup();
    assert.equal(
      uploadMediaTexture(textures, entry, undefined, FALLBACK),
      undefined,
    );
    const audio = {} as HTMLMediaElement;
    assert.equal(
      uploadMediaTexture(textures, entry, audio, FALLBACK),
      undefined,
    );
  });

  it("has no texture until the video has a frame", () => {
    const { textures, subUploads } = setup();
    const element = video({ readyState: 1 });
    assert.equal(
      uploadMediaTexture(textures, entry, element, FALLBACK),
      undefined,
    );
    assert.equal(subUploads.length, 0);
  });

  it("uploads the video's frame and reports its size", () => {
    const { textures, allocations, subUploads } = setup();
    const element = video();
    const result = uploadMediaTexture(textures, entry, element, FALLBACK);
    assert.ok(result);
    assert.equal(result.texture, textures.textureMap.get("video"));
    assert.equal(result.width, 1280);
    assert.equal(result.height, 720);
    assert.deepEqual(allocations, [{ width: 1280, height: 720, data: null }]);
    assert.deepEqual(subUploads, [{ source: element, flipY: 0 }]);
  });

  it("lets the frame size storage when the video's size isn't known", () => {
    const { textures, allocations, sourcedUploads, subUploads } = setup();
    const element = video({ videoWidth: 0, videoHeight: 0 });
    const sized = { sourceKey: "video", media: { width: 640, height: 480 } };

    assert.deepEqual(
      pick(uploadMediaTexture(textures, sized, element, FALLBACK)),
      { width: 640, height: 480 },
    );
    assert.deepEqual(allocations, []);
    assert.deepEqual(subUploads, []);
    assert.deepEqual(sourcedUploads, [{ source: element, flipY: 0 }]);
  });

  it("falls back to the given size once the video loses its size", () => {
    const { textures } = setup();
    const element = video();
    uploadMediaTexture(textures, entry, element, FALLBACK);
    element.videoWidth = 0;
    element.videoHeight = 0;
    element.readyState = 1;
    assert.deepEqual(
      pick(uploadMediaTexture(textures, entry, element, FALLBACK)),
      FALLBACK,
    );
  });
});

describe("uploadVideoTexture", () => {
  it("skips the upload while a paused video shows the same frame", () => {
    const { textures, allocations, subUploads } = setup();
    const element = video({ currentTime: 1 });
    const texture = uploadVideoTexture(textures, "v", {}, element);
    assert.ok(texture);
    assert.equal(uploadVideoTexture(textures, "v", {}, element), texture);
    assert.equal(allocations.length, 1);
    assert.equal(subUploads.length, 1);

    element.currentTime = 2;
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 2);
    // A new source at the same time is a new frame.
    element.currentSrc = "blob:other";
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 3);
    assert.equal(allocations.length, 1);
  });

  it("reallocates storage when the video's size changes", () => {
    const { textures, allocations, subUploads } = setup();
    const element = video();
    uploadVideoTexture(textures, "v", {}, element);
    element.videoWidth = 640;
    element.videoHeight = 360;
    uploadVideoTexture(textures, "v", {}, element);
    assert.deepEqual(
      allocations.map(({ width, height }) => [width, height]),
      [
        [1280, 720],
        [640, 360],
      ],
    );
    assert.equal(subUploads.length, 2);
  });

  it("names a playing video's frames by its frame callbacks", () => {
    const { textures, subUploads } = setup();
    const element = video({ paused: false });
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 1);

    element.presentFrame();
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 2);
    // Its time moving between two presented frames names the same frame.
    element.currentTime = 0.01;
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 2);
    // The callback re-registers for the next frame.
    element.presentFrame();
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 3);
    assert.equal(textures.videoUploads.get("v")?.count, 2);
  });

  it("uploads again after a draw mid-seek", () => {
    const { textures, subUploads } = setup();
    const element = video({ seeking: true });
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(textures.videoUploads.get("v")?.source, null);
    element.seeking = false;
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(textures.videoUploads.get("v")?.source, "blob:video");
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 2);
  });

  it("names frames by time for a video without frame callbacks", () => {
    const { textures, subUploads } = setup();
    // As in browsers without requestVideoFrameCallback.
    const element = video({ paused: false });
    Object.defineProperty(element, "requestVideoFrameCallback", {
      value: undefined,
    });
    uploadVideoTexture(textures, "v", {}, element);
    uploadVideoTexture(textures, "v", {}, element);
    assert.equal(subUploads.length, 1);
    assert.equal(textures.videoUploads.get("v")?.time, 0);
  });

  it("keeps drawing the last frame while the video has none", () => {
    const { textures, subUploads, bound } = setup();
    const element = video();
    const texture = uploadVideoTexture(textures, "v", {}, element);
    element.readyState = 1;
    assert.equal(uploadVideoTexture(textures, "v", {}, element), texture);
    assert.equal(bound.at(-1), texture);
    assert.equal(subUploads.length, 1);
  });

  it("treats a video sized only by its media as having a frame", () => {
    const { textures, sourcedUploads } = setup();
    const element = video({ videoWidth: 0, videoHeight: 0 });
    assert.equal(uploadVideoTexture(textures, "v", {}, element), undefined);
    assert.ok(
      uploadVideoTexture(textures, "v", { width: 10, height: 10 }, element),
    );
    assert.ok(textures.readyTextureIds.has("v"));
    assert.equal(sourcedUploads.length, 1);
    // The unknown size is remembered, so the same frame isn't sent again.
    uploadVideoTexture(textures, "v", { width: 10, height: 10 }, element);
    assert.equal(sourcedUploads.length, 1);
  });
});
