import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { MediaAnalysisOptions } from "./web-media-types.ts";

// The module imports its siblings without an extension, as Vite allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createMetadataFallbackItem } = await import(
  "./web-media-element-metadata.ts"
);

type Metadata = { duration: number; videoWidth?: number; videoHeight?: number };
// What a fake element does once its src is set: report metadata, fail, or
// never answer (so the timeout fires).
type Behavior = Metadata | "error" | "hang";

class FakeMediaElement {
  readonly tag: "video" | "audio";
  preload = "";
  duration = Number.NaN;
  videoWidth = 0;
  videoHeight = 0;
  loadCalls = 0;
  removedSrc = false;
  readonly listeners = new Map<string, () => void>();
  readonly behavior: Behavior;
  private currentSrc = "";

  constructor(tag: "video" | "audio", behavior: Behavior) {
    this.tag = tag;
    this.behavior = behavior;
  }

  get src() {
    return this.currentSrc;
  }

  set src(value: string) {
    this.currentSrc = value;
    const behavior = this.behavior;
    if (behavior === "hang") {
      return;
    }
    queueMicrotask(() => {
      if (behavior === "error") {
        this.dispatch("error");
        return;
      }
      this.duration = behavior.duration;
      this.videoWidth = behavior.videoWidth ?? 0;
      this.videoHeight = behavior.videoHeight ?? 0;
      this.dispatch("loadedmetadata");
    });
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }

  removeEventListener(type: string, listener: () => void) {
    if (this.listeners.get(type) === listener) {
      this.listeners.delete(type);
    }
  }

  removeAttribute(name: string) {
    if (name === "src") {
      this.currentSrc = "";
      this.removedSrc = true;
    }
  }

  load() {
    this.loadCalls += 1;
  }

  dispatch(type: string) {
    this.listeners.get(type)?.();
  }
}

class FakeVideoElement extends FakeMediaElement {}

type PendingTimer = { callback: () => void; delay: number; cleared: boolean };

const globals = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, unknown>();
let created: FakeMediaElement[] = [];
let timers: PendingTimer[] = [];
let behaviors: Record<"video" | "audio", Behavior[]>;

beforeEach(() => {
  created = [];
  timers = [];
  behaviors = { video: [], audio: [] };
  for (const name of ["document", "window", "HTMLVideoElement"]) {
    saved.set(name, globals[name]);
  }
  globals.HTMLVideoElement = FakeVideoElement;
  globals.document = {
    createElement(tag: "video" | "audio") {
      const behavior = behaviors[tag].shift() ?? "error";
      const element =
        tag === "video"
          ? new FakeVideoElement(tag, behavior)
          : new FakeMediaElement(tag, behavior);
      created.push(element);
      return element;
    },
  };
  globals.window = {
    setTimeout(callback: () => void, delay: number) {
      timers.push({ callback, delay, cleared: false });
      return timers.length;
    },
    clearTimeout(id: number) {
      const timer = timers[id - 1];
      if (timer) {
        timer.cleared = true;
      }
    },
  };
});

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete globals[name];
    } else {
      globals[name] = value;
    }
  }
  saved.clear();
});

function options(
  overrides: Partial<MediaAnalysisOptions> = {},
): MediaAnalysisOptions {
  return {
    id: "media-1",
    name: "clip.mp4",
    previewUrl: "blob:clip",
    palette: { color: "#112233", accent: "#445566" },
    sourcePath: "/media/clip.mp4",
    fileSizeBytes: 4096,
    lastModified: 1_700_000_000_000,
    ...overrides,
  };
}

function assertCleanedUp(element: FakeMediaElement) {
  assert.equal(element.preload, "metadata");
  assert.equal(element.removedSrc, true);
  assert.equal(element.src, "");
  assert.equal(element.loadCalls, 1);
  assert.equal(element.listeners.size, 0);
}

describe("createMetadataFallbackItem", () => {
  it("reads a video's duration and size through a video element", async () => {
    behaviors.video.push({ duration: 12.5, videoWidth: 1920, videoHeight: 1080 });

    const item = await createMetadataFallbackItem(options());

    assert.deepEqual(item, {
      id: "media-1",
      name: "clip.mp4",
      kind: "video",
      durationSeconds: 12.5,
      width: 1920,
      height: 1080,
      hasAudio: false,
      hasVideo: true,
      fileSizeBytes: 4096,
      lastModified: 1_700_000_000_000,
      color: "#112233",
      accent: "#445566",
      previewUrl: "blob:clip",
      sourcePath: "/media/clip.mp4",
      availability: "ready",
    });
    assert.deepEqual(
      created.map((element) => element.tag),
      ["video"],
    );
    assertCleanedUp(created[0]);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 5000);
    assert.equal(timers[0].cleared, true);
  });

  it("treats a video element with no picture as audio", async () => {
    behaviors.video.push({ duration: 3, videoWidth: 0, videoHeight: 0 });

    const item = await createMetadataFallbackItem(options());

    assert.equal(item.kind, "audio");
    assert.equal(item.durationSeconds, 3);
    assert.equal(item.width, undefined);
    assert.equal(item.height, undefined);
    assert.equal(item.hasAudio, true);
    assert.equal(item.hasVideo, false);
  });

  it("needs both a width and a height to count a video as visible", async () => {
    behaviors.video.push({ duration: 3, videoWidth: 640, videoHeight: 0 });

    const item = await createMetadataFallbackItem(options());

    assert.equal(item.kind, "audio");
    assert.equal(item.width, undefined);
  });

  it("tries an audio element first for an audio file name", async () => {
    behaviors.audio.push({ duration: 42 });

    const item = await createMetadataFallbackItem(
      options({ name: "song.mp3" }),
    );

    assert.equal(item.kind, "audio");
    assert.equal(item.durationSeconds, 42);
    assert.equal(item.hasAudio, true);
    assert.equal(item.hasVideo, false);
    assert.equal("width" in item && item.width !== undefined, false);
    assert.deepEqual(
      created.map((element) => element.tag),
      ["audio"],
    );
    assertCleanedUp(created[0]);
  });

  it("reports an unknown or negative duration as zero", async () => {
    behaviors.audio.push({ duration: Number.POSITIVE_INFINITY });
    const unknown = await createMetadataFallbackItem(
      options({ name: "stream.ogg" }),
    );
    assert.equal(unknown.durationSeconds, 0);

    behaviors.audio.push({ duration: -4 });
    const negative = await createMetadataFallbackItem(
      options({ name: "odd.wav" }),
    );
    assert.equal(negative.durationSeconds, 0);
  });

  it("falls back to an audio element when the video element fails", async () => {
    behaviors.video.push("error");
    behaviors.audio.push({ duration: 7 });

    const item = await createMetadataFallbackItem(options());

    assert.equal(item.kind, "audio");
    assert.equal(item.durationSeconds, 7);
    assert.deepEqual(
      created.map((element) => element.tag),
      ["video", "audio"],
    );
    for (const element of created) {
      assertCleanedUp(element);
    }
  });

  it("falls back to a video element when the audio element fails", async () => {
    behaviors.audio.push("error");
    behaviors.video.push({ duration: 9, videoWidth: 320, videoHeight: 240 });

    const item = await createMetadataFallbackItem(
      options({ name: "mislabelled.m4a" }),
    );

    assert.equal(item.kind, "video");
    assert.equal(item.width, 320);
    assert.equal(item.height, 240);
    assert.deepEqual(
      created.map((element) => element.tag),
      ["audio", "video"],
    );
  });

  it("tries audio before video for a name that guesses neither", async () => {
    behaviors.audio.push("error");
    behaviors.video.push("error");

    const item = await createMetadataFallbackItem(
      options({ name: "picture.png" }),
    );

    assert.deepEqual(
      created.map((element) => element.tag),
      ["audio", "video"],
    );
    assert.equal(item.kind, "image");
    assert.equal(item.hasAudio, false);
    assert.equal(item.hasVideo, false);
  });

  it("keeps the guessed kind with no duration when every element fails", async () => {
    behaviors.video.push("error");
    behaviors.audio.push("error");

    const item = await createMetadataFallbackItem(options());

    assert.deepEqual(item, {
      id: "media-1",
      name: "clip.mp4",
      kind: "video",
      durationSeconds: 0,
      hasAudio: false,
      hasVideo: true,
      fileSizeBytes: 4096,
      lastModified: 1_700_000_000_000,
      color: "#112233",
      accent: "#445566",
      previewUrl: "blob:clip",
      sourcePath: "/media/clip.mp4",
      availability: "ready",
    });
    for (const element of created) {
      assertCleanedUp(element);
    }
  });

  it("gives up on an element that never loads after five seconds", async () => {
    behaviors.audio.push("hang");
    behaviors.video.push({ duration: 2, videoWidth: 16, videoHeight: 9 });

    const pending = createMetadataFallbackItem(options({ name: "slow.flac" }));
    await Promise.resolve();
    assert.equal(created.length, 1);
    assert.equal(created[0].src, "blob:clip");
    assert.equal(timers[0].delay, 5000);

    timers[0].callback();
    const item = await pending;

    assert.equal(item.kind, "video");
    assert.equal(item.durationSeconds, 2);
    assertCleanedUp(created[0]);
  });

  it("ignores events that arrive after the element has settled", async () => {
    behaviors.audio.push({ duration: 5 });

    const item = await createMetadataFallbackItem(
      options({ name: "song.mp3" }),
    );
    const [element] = created;
    // A late timeout settles nothing again: no second load or result.
    timers[0].callback();

    assert.equal(item.durationSeconds, 5);
    assert.equal(element.loadCalls, 1);
  });
});
