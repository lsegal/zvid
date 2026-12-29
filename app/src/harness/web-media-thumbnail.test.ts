import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  canvasToObjectUrl,
  generateThumbnailFromVideoElement,
} from "./web-media-thumbnail.ts";

type Listener = () => void;
type DrawCall = [string, ...unknown[]];

class FakeContext {
  calls: DrawCall[] = [];
  clearRect(...args: unknown[]) {
    this.calls.push(["clearRect", ...args]);
  }
  drawImage(_source: unknown, ...args: unknown[]) {
    this.calls.push(["drawImage", ...args]);
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  context: FakeContext | null = new FakeContext();
  blob: Blob | null = new Blob(["jpeg"], { type: "image/jpeg" });
  toBlobArgs: unknown[] = [];
  getContext(type: string) {
    assert.equal(type, "2d");
    return this.context;
  }
  toBlob(callback: (blob: Blob | null) => void, ...args: unknown[]) {
    this.toBlobArgs = args;
    queueMicrotask(() => callback(this.blob));
  }
}

class FakeVideo {
  preload = "";
  muted = false;
  playsInline = false;
  duration = Number.NaN;
  videoWidth = 0;
  videoHeight = 0;
  readyState = 0;
  paused = false;
  loads = 0;
  removedAttributes: string[] = [];
  seekError: Error | null = null;
  seeks: number[] = [];
  listeners = new Map<string, Set<Listener>>();
  private time = 0;
  private source = "";

  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    if (this.seekError) {
      throw this.seekError;
    }
    this.time = value;
    this.seeks.push(value);
  }
  get src() {
    return this.source;
  }
  set src(value: string) {
    this.source = value;
  }

  addEventListener(type: string, listener: Listener, options?: unknown) {
    const once =
      typeof options === "object" && options !== null && "once" in options
        ? Boolean((options as { once?: boolean }).once)
        : false;
    const wrapped: Listener = once
      ? () => {
          this.listeners.get(type)?.delete(wrapped);
          this.originals.delete(listener);
          listener();
        }
      : listener;
    this.originals.set(listener, wrapped);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(wrapped);
  }
  originals = new Map<Listener, Listener>();
  removeEventListener(type: string, listener: Listener) {
    const wrapped = this.originals.get(listener) ?? listener;
    this.listeners.get(type)?.delete(wrapped);
    this.originals.delete(listener);
  }
  dispatch(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }
  listenerCount(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
  pause() {
    this.paused = true;
  }
  load() {
    this.loads += 1;
  }
  removeAttribute(name: string) {
    this.removedAttributes.push(name);
    if (name === "src") {
      this.source = "";
    }
  }
}

const saved = {
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  HTMLMediaElement: Object.getOwnPropertyDescriptor(
    globalThis,
    "HTMLMediaElement",
  ),
  createObjectURL: URL.createObjectURL,
};

let video: FakeVideo;
let canvas: FakeCanvas;
let createdBlobs: Blob[];
let timers: { id: number; callback: () => void; delay: number }[];
let clearedTimers: number[];

function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
}

function restore(name: string, descriptor?: PropertyDescriptor) {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor);
  } else {
    delete (globalThis as Record<string, unknown>)[name];
  }
}

beforeEach(() => {
  video = new FakeVideo();
  canvas = new FakeCanvas();
  createdBlobs = [];
  timers = [];
  clearedTimers = [];
  URL.createObjectURL = (blob: Blob) => {
    createdBlobs.push(blob);
    return `blob:thumb-${createdBlobs.length}`;
  };
  define("document", {
    createElement(tag: string) {
      if (tag === "video") return video;
      if (tag === "canvas") return canvas;
      throw new Error(`unexpected element ${tag}`);
    },
  });
  define("window", {
    setTimeout(callback: () => void, delay: number) {
      const id = timers.length + 1;
      timers.push({ id, callback, delay });
      return id;
    },
    clearTimeout(id: number) {
      clearedTimers.push(id);
    },
  });
  define("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
});

afterEach(() => {
  URL.createObjectURL = saved.createObjectURL;
  restore("document", saved.document);
  restore("window", saved.window);
  restore("HTMLMediaElement", saved.HTMLMediaElement);
});

function assertCleanedUp() {
  assert.equal(video.paused, true);
  assert.deepEqual(video.removedAttributes, ["src"]);
  assert.equal(video.loads, 1);
  assert.equal(video.listenerCount("loadedmetadata"), 0);
  assert.equal(video.listenerCount("seeked"), 0);
  assert.equal(video.listenerCount("error"), 0);
  assert.deepEqual(clearedTimers, [1]);
}

describe("canvasToObjectUrl", () => {
  it("encodes an OffscreenCanvas through convertToBlob as JPEG", async () => {
    const blob = new Blob(["offscreen"]);
    let options: unknown;
    const offscreen = {
      convertToBlob(value: unknown) {
        options = value;
        return Promise.resolve(blob);
      },
    } as unknown as OffscreenCanvas;

    assert.equal(await canvasToObjectUrl(offscreen), "blob:thumb-1");
    assert.deepEqual(options, { type: "image/jpeg", quality: 0.82 });
    assert.deepEqual(createdBlobs, [blob]);
  });

  it("encodes an HTMLCanvasElement through toBlob as JPEG", async () => {
    const url = await canvasToObjectUrl(canvas as unknown as HTMLCanvasElement);
    assert.equal(url, "blob:thumb-1");
    assert.deepEqual(canvas.toBlobArgs, ["image/jpeg", 0.82]);
    assert.deepEqual(createdBlobs, [canvas.blob]);
  });

  it("rejects when toBlob produces no blob", async () => {
    canvas.blob = null;
    await assert.rejects(
      canvasToObjectUrl(canvas as unknown as HTMLCanvasElement),
      /Failed to create thumbnail blob/,
    );
    assert.equal(createdBlobs.length, 0);
  });
});

describe("generateThumbnailFromVideoElement", () => {
  it("loads the URL muted and inline with an 8 second timeout", () => {
    void generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    assert.equal(video.src, "blob:clip");
    assert.equal(video.preload, "auto");
    assert.equal(video.muted, true);
    assert.equal(video.playsInline, true);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 8000);
  });

  it("seeks to the clamped time and draws a wider source as a cover crop", async () => {
    const result = generateThumbnailFromVideoElement("blob:clip", 10, {
      width: 160,
      height: 90,
    });
    video.duration = 4;
    video.videoWidth = 400;
    video.videoHeight = 100;
    video.dispatch("loadedmetadata");
    assert.deepEqual(video.seeks, [3.95]);

    video.dispatch("seeked");
    assert.equal(await result, "blob:thumb-1");
    assert.equal(canvas.width, 160);
    assert.equal(canvas.height, 90);
    assert.deepEqual(canvas.context?.calls, [
      ["clearRect", 0, 0, 160, 90],
      ["drawImage", -100, 0, 360, 90],
    ]);
    assertCleanedUp();
  });

  it("crops a taller source vertically", async () => {
    const result = generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    video.duration = 10;
    video.videoWidth = 100;
    video.videoHeight = 100;
    video.dispatch("loadedmetadata");
    assert.deepEqual(video.seeks, [1]);
    video.dispatch("seeked");
    assert.equal(await result, "blob:thumb-1");
    assert.deepEqual(canvas.context?.calls[1], ["drawImage", 0, -35, 160, 160]);
  });

  it("falls back to the target size when the video reports no dimensions", async () => {
    const result = generateThumbnailFromVideoElement("blob:clip", 2, {
      width: 160,
      height: 90,
    });
    video.dispatch("loadedmetadata");
    // Unknown duration: seek to the requested time without clamping.
    assert.deepEqual(video.seeks, [2]);
    video.dispatch("seeked");
    assert.equal(await result, "blob:thumb-1");
    assert.deepEqual(canvas.context?.calls[1], ["drawImage", 0, 0, 160, 90]);
  });

  it("clamps negative times to zero and draws at once when a frame is ready", async () => {
    video.readyState = 2;
    const result = generateThumbnailFromVideoElement("blob:clip", -3, {
      width: 160,
      height: 90,
    });
    video.duration = 5;
    video.dispatch("loadedmetadata");
    assert.deepEqual(video.seeks, []);
    assert.equal(await result, "blob:thumb-1");
    assertCleanedUp();
  });

  it("waits for loadeddata before drawing when no seek is needed", async () => {
    let resolved: string | undefined | null = null;
    const result = generateThumbnailFromVideoElement("blob:clip", 0, {
      width: 160,
      height: 90,
    }).then((value) => {
      resolved = value;
      return value;
    });
    video.dispatch("loadedmetadata");
    await Promise.resolve();
    assert.equal(resolved, null);
    assert.equal(createdBlobs.length, 0);
    assert.equal(video.listenerCount("loadeddata"), 1);

    video.dispatch("loadeddata");
    assert.equal(await result, "blob:thumb-1");
    assert.equal(video.listenerCount("loadeddata"), 0);
  });

  it("resolves undefined when seeking throws", async () => {
    video.seekError = new Error("seek failed");
    const result = generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    video.duration = 5;
    video.dispatch("loadedmetadata");
    assert.equal(await result, undefined);
    assertCleanedUp();
  });

  it("resolves undefined on a media error", async () => {
    const result = generateThumbnailFromVideoElement("blob:bad", 1, {
      width: 160,
      height: 90,
    });
    video.dispatch("error");
    assert.equal(await result, undefined);
    assertCleanedUp();
  });

  it("resolves undefined when the timeout fires", async () => {
    const result = generateThumbnailFromVideoElement("blob:slow", 1, {
      width: 160,
      height: 90,
    });
    timers[0].callback();
    assert.equal(await result, undefined);
    assertCleanedUp();
  });

  it("resolves undefined when no 2d context is available", async () => {
    canvas.context = null;
    const result = generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    video.duration = 5;
    video.dispatch("loadedmetadata");
    video.dispatch("seeked");
    assert.equal(await result, undefined);
    assert.equal(createdBlobs.length, 0);
  });

  it("resolves undefined when encoding fails", async () => {
    canvas.blob = null;
    const result = generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    video.duration = 5;
    video.dispatch("loadedmetadata");
    video.dispatch("seeked");
    assert.equal(await result, undefined);
    assertCleanedUp();
  });

  it("settles only once when events race after the result", async () => {
    const result = generateThumbnailFromVideoElement("blob:clip", 1, {
      width: 160,
      height: 90,
    });
    timers[0].callback();
    timers[0].callback();
    assert.equal(await result, undefined);
    assert.equal(video.loads, 1);
    assert.deepEqual(clearedTimers, [1]);
  });
});
