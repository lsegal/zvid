import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Palette } from "../media.ts";
import type { ServerMediaRef } from "../session.ts";

// mediabunny is loaded on demand. This stand-in opens whatever media each
// test describes for a source, and records every input and sink it builds.
const FAKE_MEDIABUNNY_SOURCE = `
const fake = () => globalThis.fakeMediabunny;
export const ALL_FORMATS = ["all"];
export class BlobSource {
  constructor(blob) { this.kind = "blob"; this.blob = blob; }
  async getSizeOrNull() { return this.blob.size; }
}
export class UrlSource {
  constructor(url) { this.kind = "url"; this.url = url; }
  async getSizeOrNull() { return null; }
}
export class Input {
  constructor(options) {
    this.options = options;
    this.source = options.source;
    this.disposed = 0;
    this.media = fake().open(options.source);
    fake().inputs.push(this);
  }
  async computeDuration() {
    if (this.media.error) throw this.media.error;
    return this.media.durationSeconds;
  }
  async getPrimaryVideoTrack() { return this.media.video ?? null; }
  async getPrimaryAudioTrack() { return this.media.audio ?? null; }
  async getFormat() { return { name: this.media.format ?? "MP4" }; }
  dispose() { this.disposed += 1; }
}
export class CanvasSink {
  constructor(track, options) {
    this.track = track;
    this.options = options;
    this.times = [];
    fake().sinks.push(this);
  }
  async getCanvas(time) {
    this.times.push(time);
    return fake().frame(time, this);
  }
}
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "mediabunny") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_MEDIABUNNY_SOURCE)}`,
        shortCircuit: true,
      };
    }
    // The harness imports its siblings without an extension, as Vite
    // allows.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}/index.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

// Imported once the hooks are in place.
const {
  analyzeMediaSelection,
  destroyWebMediaRuntime,
  generateThumbnailFromUrlAtTime,
  probeRecordingFrames,
} = await import("./web-media.ts");

type FakeCanvas = { convertToBlob(): Promise<Blob> };
type FakeTrack = {
  displayWidth?: number;
  displayHeight?: number;
  squarePixelWidth?: number;
  squarePixelHeight?: number;
  rotation?: number;
  codec?: string;
  sampleRate?: number;
  numberOfChannels?: number;
  canDecode?(): Promise<boolean>;
  getFirstTimestamp?(): Promise<number>;
  computeDuration?(): Promise<number>;
  computePacketStats(count?: number): Promise<{
    averagePacketRate: number;
    averageBitrate: number;
    packetCount: number;
  }>;
};
type FakeMedia = {
  durationSeconds?: number;
  video?: FakeTrack;
  audio?: FakeTrack;
  format?: string;
  error?: Error;
};
type FakeSource = { kind: "url" | "blob"; url?: string; blob?: Blob };
type FakeInput = {
  options: { formats: unknown };
  source: FakeSource;
  disposed: number;
};
type FakeSink = {
  track: FakeTrack;
  options: Record<string, unknown>;
  times: number[];
};
type FakeMediabunny = {
  open(source: FakeSource): FakeMedia;
  frame(time: number, sink: FakeSink): { canvas: FakeCanvas } | null;
  inputs: FakeInput[];
  sinks: FakeSink[];
};

// A detached <video>, <audio> or <canvas>. A media element loads the
// metadata `elementMetadata` gives its tag and URL, or just its tag, and fails
// to load when it gives none.
class FakeElement {
  tagName: string;
  duration = Number.NaN;
  videoWidth = 0;
  videoHeight = 0;
  preload = "";
  srcValue = "";
  listeners = new Map<string, () => void>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }

  removeEventListener(type: string) {
    this.listeners.delete(type);
  }

  removeAttribute() {}
  load() {}
  pause() {}

  get src() {
    return this.srcValue;
  }

  set src(url: string) {
    this.srcValue = url;
    const metadata =
      elementMetadata.get(`${this.tagName} ${url}`) ??
      elementMetadata.get(this.tagName);
    queueMicrotask(() => {
      if (!metadata) {
        this.listeners.get("error")?.();
        return;
      }
      this.duration = metadata.duration;
      this.videoWidth = metadata.width ?? 0;
      this.videoHeight = metadata.height ?? 0;
      this.listeners.get("loadedmetadata")?.();
    });
  }
}

// An <img> that never decodes, as for a file that isn't an image.
class BrokenImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;

  set src(_url: string) {
    queueMicrotask(() => this.onerror?.());
  }
}

type ElementMetadata = { duration: number; width?: number; height?: number };
const elementMetadata = new Map<string, ElementMetadata>();
const createdElements: FakeElement[] = [];
const fetched: string[] = [];
let fetchResponses = new Map<string, Response>();

const globals = globalThis as unknown as Record<string, unknown> & {
  fakeMediabunny?: FakeMediabunny;
};
const savedGlobals = {
  window: globals.window,
  document: globals.document,
  Image: globals.Image,
  HTMLVideoElement: globals.HTMLVideoElement,
  fetch: globals.fetch,
};

let media = new Map<string, FakeMedia>();
let frames: (time: number, sink: FakeSink) => FakeCanvas | null;
let fake: FakeMediabunny;

const canvas = (): FakeCanvas => ({
  convertToBlob: async () => new Blob(["frame"], { type: "image/jpeg" }),
});

const sourceKey = (source: FakeSource) =>
  source.url ?? `blob ${source.blob?.size ?? 0}`;

beforeEach(() => {
  media = new Map();
  frames = () => canvas();
  fake = {
    open: (source) => media.get(sourceKey(source)) ?? {},
    frame: (time, sink) => {
      const frame = frames(time, sink);
      return frame ? { canvas: frame } : null;
    },
    inputs: [],
    sinks: [],
  };
  globals.fakeMediabunny = fake;
  elementMetadata.clear();
  createdElements.length = 0;
  fetched.length = 0;
  fetchResponses = new Map();
  globals.window = globalThis;
  globals.document = {
    createElement(tagName: string) {
      const element = new FakeElement(tagName);
      createdElements.push(element);
      return element;
    },
  };
  globals.Image = BrokenImage;
  globals.HTMLVideoElement = FakeElement;
  globals.fetch = async (url: string) => {
    fetched.push(url);
    return fetchResponses.get(url) ?? new Response(null, { status: 404 });
  };
});

afterEach(() => {
  delete globals.fakeMediabunny;
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) {
      delete globals[key];
    } else {
      globals[key] = value;
    }
  }
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

function videoTrack(overrides: Partial<FakeTrack> = {}): FakeTrack {
  return {
    displayWidth: 1920,
    displayHeight: 1080,
    squarePixelWidth: 1440,
    squarePixelHeight: 1080,
    rotation: 90,
    codec: "avc",
    canDecode: async () => true,
    getFirstTimestamp: async () => 0,
    computeDuration: async () => 10,
    computePacketStats: async () => ({
      averagePacketRate: 30,
      averageBitrate: 4_000_000,
      packetCount: 300,
    }),
    ...overrides,
  };
}

function audioTrack(overrides: Partial<FakeTrack> = {}): FakeTrack {
  return {
    codec: "aac",
    sampleRate: 48_000,
    numberOfChannels: 2,
    computePacketStats: async () => ({
      averagePacketRate: 47,
      averageBitrate: 128_000,
      packetCount: 470,
    }),
    ...overrides,
  };
}

const palettes: Palette[] = [
  { color: "#100", accent: "#f00" },
  { color: "#010", accent: "#0f0" },
];

function serverRef(name: string): ServerMediaRef {
  return {
    id: `ref:${name}`,
    path: `/media/${name}`,
    name,
    url: `https://media.test/${name}`,
    exists: true,
  };
}

describe("generateThumbnailFromUrlAtTime", () => {
  it("decodes the frame at the time, clamped to the track, with a sink per size", async () => {
    const url = "https://media.test/clamped.mp4";
    media.set(url, {
      video: videoTrack({
        getFirstTimestamp: async () => 0.5,
        computeDuration: async () => 10,
      }),
    });

    const late = await generateThumbnailFromUrlAtTime(url, 20, {
      width: 100,
      height: 50,
    });
    const early = await generateThumbnailFromUrlAtTime(url, -1, {
      width: 100,
      height: 50,
    });
    await generateThumbnailFromUrlAtTime(url, 3);

    assert.match(late ?? "", /^blob:/);
    assert.match(early ?? "", /^blob:/);
    assert.equal(fake.inputs.length, 1, "one decoder serves every thumbnail");
    assert.deepEqual({ ...fake.inputs[0]?.source }, { kind: "url", url });
    assert.deepEqual(
      fake.sinks.map((sink) => [sink.options, sink.times]),
      [
        [{ width: 100, height: 50, fit: "cover" }, [9.95, 0.5]],
        [{ width: 240, height: 420, fit: "cover" }, [3]],
      ],
    );
  });

  it("never seeks before the first frame of a track shorter than its trim", async () => {
    const url = "https://media.test/short.mp4";
    media.set(url, {
      video: videoTrack({
        getFirstTimestamp: async () => 1,
        computeDuration: async () => 1,
      }),
    });

    await generateThumbnailFromUrlAtTime(url, 5);

    assert.deepEqual(fake.sinks[0]?.times, [1]);
  });

  it("falls back to the first frame when there is none at the time", async () => {
    const url = "https://media.test/gap.mp4";
    media.set(url, { video: videoTrack() });
    frames = (time) => (time === 0 ? canvas() : null);

    const thumbnail = await generateThumbnailFromUrlAtTime(url, 4);

    assert.match(thumbnail ?? "", /^blob:/);
    assert.deepEqual(fake.sinks[0]?.times, [4, 0]);
    assert.equal(createdElements.length, 0);
  });

  it("falls back to a <video> when the track has no frames at all", async () => {
    const url = "https://media.test/empty.mp4";
    media.set(url, { video: videoTrack() });
    frames = () => null;

    const thumbnail = await generateThumbnailFromUrlAtTime(url, 4);

    assert.equal(thumbnail, undefined);
    assert.deepEqual(fake.sinks[0]?.times, [4, 0]);
    assert.deepEqual(
      createdElements.map((element) => [element.tagName, element.src]),
      [
        ["video", url],
        ["canvas", ""],
      ],
    );
  });

  it("closes the input and uses a <video> when there is no video track", async () => {
    const url = "https://media.test/audio-only.mp3";
    media.set(url, { audio: audioTrack() });

    const thumbnail = await generateThumbnailFromUrlAtTime(url, 1);

    assert.equal(thumbnail, undefined);
    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.equal(fake.sinks.length, 0);
    assert.equal(createdElements[0]?.tagName, "video");
  });

  it("closes the input and uses a <video> when the track can't be decoded", async () => {
    const url = "https://media.test/prores.mov";
    media.set(url, { video: videoTrack({ canDecode: async () => false }) });

    await generateThumbnailFromUrlAtTime(url, 1);

    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.equal(fake.sinks.length, 0);
    assert.equal(createdElements[0]?.tagName, "video");
  });

  it("closes the input and uses a <video> when reading the track fails", async () => {
    const url = "https://media.test/broken.mp4";
    media.set(url, {
      video: videoTrack({
        getFirstTimestamp: async () => {
          throw new Error("corrupt index");
        },
      }),
    });

    const thumbnail = await generateThumbnailFromUrlAtTime(url, 1);

    assert.equal(thumbnail, undefined);
    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.equal(createdElements[0]?.tagName, "video");
  });

  it("reads a blob URL whole instead of by ranges", async () => {
    const url = "blob:https://app.test/0001";
    fetchResponses.set(url, new Response("abc"));
    media.set("blob 3", { video: videoTrack() });

    const thumbnail = await generateThumbnailFromUrlAtTime(url, 1);

    assert.match(thumbnail ?? "", /^blob:/);
    assert.deepEqual(fetched, [url]);
    assert.equal(fake.inputs[0]?.source.kind, "blob");
    assert.equal(fake.inputs[0]?.source.blob?.size, 3);
  });

  it("closes the least recently used decoder once too many are open", async () => {
    const urls = [1, 2, 3, 4, 5].map((n) => `https://media.test/lru-${n}.mp4`);
    for (const url of urls) {
      media.set(url, { video: videoTrack() });
    }

    for (const url of urls) {
      await generateThumbnailFromUrlAtTime(url, 1);
    }
    await settle();

    const disposed = new Map(
      fake.inputs.map((input) => [input.source.url, input.disposed]),
    );
    assert.equal(disposed.get(urls[0]), 1);
    for (const url of urls.slice(1)) {
      assert.equal(disposed.get(url), 0, url);
    }
  });
});

describe("analyzeMediaSelection with local files", () => {
  it("reads a video's tracks, details and thumbnail, then closes it", async () => {
    const file = new File(["0123456789"], "clip.mp4", {
      type: "video/mp4",
      lastModified: 1234,
    });
    media.set("blob 10", {
      durationSeconds: 10,
      video: videoTrack(),
      audio: audioTrack(),
      format: "MP4",
    });

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.ok(item);
    assert.match(item.thumbnailUrl ?? "", /^blob:/);
    assert.match(item.previewUrl, /^blob:/);
    assert.deepEqual(
      { ...item, previewUrl: undefined, thumbnailUrl: undefined },
      {
        id: "clip.mp4:10:1234",
        name: "clip.mp4",
        kind: "video",
        durationSeconds: 10,
        width: 1920,
        height: 1080,
        fps: 30,
        sampleRate: 48_000,
        channels: 2,
        hasAudio: true,
        hasVideo: true,
        fileSizeBytes: 10,
        container: "MP4",
        videoCodec: "H.264",
        audioCodec: "AAC",
        bitrate: 8,
        lastModified: 1234,
        color: "#100",
        accent: "#f00",
        previewUrl: undefined,
        thumbnailUrl: undefined,
        sourcePath: undefined,
        availability: "ready",
      },
    );
    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.deepEqual(fake.inputs[0]?.options.formats, ["all"]);
    assert.deepEqual(fake.sinks[0]?.options, {
      width: 240,
      height: 420,
      fit: "cover",
      poolSize: 1,
    });
    // 18% of the way in.
    assert.deepEqual(fake.sinks[0]?.times, [10 * 0.18]);
  });

  it("thumbnails a very short video no earlier than 0.1 s", async () => {
    const file = new File(["01"], "blip.webm", { type: "video/webm" });
    media.set("blob 2", { durationSeconds: 0.04, video: videoTrack() });

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.deepEqual(fake.sinks[0]?.times, [0.1]);
    assert.equal(item?.kind, "video");
  });

  it("leaves a video without a decodable frame unthumbnailed", async () => {
    const file = new File(["012"], "dark.mp4", { type: "video/mp4" });
    media.set("blob 3", { durationSeconds: 2, video: videoTrack() });
    frames = () => null;

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "video");
    assert.equal(item?.thumbnailUrl, undefined);
  });

  it("reads audio-only media as audio, giving each file the next palette", async () => {
    const files = [
      new File(["0123"], "a.wav", { type: "audio/wav" }),
      new File(["01234"], "b.wav", { type: "audio/wav" }),
    ];
    media.set("blob 4", { durationSeconds: 4, audio: audioTrack() });
    media.set("blob 5", { durationSeconds: 5, audio: audioTrack() });

    const items = await analyzeMediaSelection(
      { kind: "files", files },
      palettes,
      1,
    );

    assert.deepEqual(
      items.map((item) => [
        item.name,
        item.kind,
        item.hasVideo,
        item.hasAudio,
        item.fps,
        item.thumbnailUrl,
        item.color,
      ]),
      [
        ["a.wav", "audio", false, true, undefined, undefined, "#010"],
        ["b.wav", "audio", false, true, undefined, undefined, "#100"],
      ],
    );
    assert.equal(fake.sinks.length, 0);
  });

  it("falls back to <audio> metadata when the file can't be read", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const file = new File(["0123456"], "song.mp3", {
      type: "audio/mpeg",
      lastModified: 99,
    });
    media.set("blob 7", { error: new Error("unsupported container") });
    elementMetadata.set("audio", { duration: 7 });

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "audio");
    assert.equal(item?.durationSeconds, 7);
    assert.equal(item?.hasAudio, true);
    assert.equal(item?.fileSizeBytes, 7);
    assert.equal(item?.lastModified, 99);
    assert.equal(item?.availability, "ready");
    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.equal(createdElements[0]?.src, item?.previewUrl);
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(
      warn.mock.calls[0]?.arguments[0],
      "[zvid] Falling back to HTML media metadata for local file analysis.",
    );
    assert.deepEqual(warn.mock.calls[0]?.arguments[1], {
      name: "song.mp3",
      error: new Error("unsupported container"),
    });
  });

  it("analyzes an image as a still without opening it as media", async () => {
    const file = new File(["png"], "photo.png", { type: "image/png" });

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "image");
    assert.equal(item?.container, "PNG");
    assert.equal(item?.availability, "offline");
    assert.equal(item?.lastError, "Not an image or unsupported format");
    assert.equal(fake.inputs.length, 0);
  });

  it("recognizes an untyped image by its extension", async () => {
    const file = new File(["svg"], "logo.svg");

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "image");
    assert.equal(item?.container, "SVG");
    assert.equal(fake.inputs.length, 0);
  });

  it("checks a LUT without opening it as media", async () => {
    const file = new File(["bad"], "grade.cube");

    const [item] = await analyzeMediaSelection(
      { kind: "files", files: [file] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "lut");
    assert.equal(item?.availability, "offline");
    assert.match(item?.lastError ?? "", /^Not a valid \.cube LUT: /);
    assert.equal(fake.inputs.length, 0);
  });
});

describe("analyzeMediaSelection with session media", () => {
  it("reads media over its URL, measuring the bitrate when the size is unknown", async () => {
    const ref = serverRef("take.mov");
    media.set(ref.url, {
      durationSeconds: 8,
      video: videoTrack({ codec: "hevc" }),
      audio: audioTrack({ codec: "opus" }),
      format: "QuickTime File Format",
    });

    const [item] = await analyzeMediaSelection(
      { kind: "refs", refs: [ref] },
      palettes,
      3,
    );

    assert.equal(item?.id, ref.id);
    assert.equal(item?.previewUrl, ref.url);
    assert.equal(item?.sourcePath, ref.path);
    assert.equal(item?.kind, "video");
    assert.equal(item?.container, "QuickTime / MOV");
    assert.equal(item?.videoCodec, "HEVC");
    assert.equal(item?.audioCodec, "Opus");
    assert.equal(item?.bitrate, 4_128_000);
    assert.equal(item?.fileSizeBytes, undefined);
    assert.equal(item?.color, "#010");
    assert.deepEqual(
      { ...fake.inputs[0]?.source },
      { kind: "url", url: ref.url },
    );
    assert.equal(fake.inputs[0]?.disposed, 1);
  });

  it("falls back to <video> metadata when the media can't be read", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const ref = serverRef("cam.mp4");
    media.set(ref.url, { error: new Error("network") });
    elementMetadata.set(`video ${ref.url}`, {
      duration: 12,
      width: 640,
      height: 360,
    });

    const [item] = await analyzeMediaSelection(
      { kind: "refs", refs: [ref] },
      palettes,
      0,
    );

    assert.equal(item?.kind, "video");
    assert.equal(item?.durationSeconds, 12);
    assert.equal(item?.width, 640);
    assert.equal(item?.height, 360);
    assert.equal(item?.sourcePath, ref.path);
    assert.equal(fake.inputs[0]?.disposed, 1);
    assert.equal(
      warn.mock.calls[0]?.arguments[0],
      "[zvid] Falling back to HTML media metadata for session media analysis.",
    );
    assert.deepEqual(warn.mock.calls[0]?.arguments[1], {
      path: ref.path,
      error: new Error("network"),
    });
  });

  it("analyzes images and LUTs without opening them as media", async () => {
    const image = serverRef("still.webp");
    const lut = serverRef("look.cube");
    fetchResponses.set(
      lut.url,
      new Response(
        [
          "LUT_3D_SIZE 2",
          "0 0 0",
          "1 0 0",
          "0 1 0",
          "1 1 0",
          "0 0 1",
          "1 0 1",
          "0 1 1",
          "1 1 1",
        ].join("\n"),
      ),
    );

    const items = await analyzeMediaSelection(
      { kind: "refs", refs: [image, lut] },
      palettes,
      0,
    );

    assert.deepEqual(
      items.map((item) => [item.kind, item.container, item.availability]),
      [
        ["image", "WebP", "offline"],
        ["lut", "Cube LUT", "ready"],
      ],
    );
    assert.deepEqual(fetched, [lut.url]);
    assert.equal(fake.inputs.length, 0);
  });
});

describe("probeRecordingFrames", () => {
  it("reads the frame count, rate and size of a recording, then closes it", async () => {
    const url = "https://media.test/recording.webm";
    media.set(url, { video: videoTrack() });

    const probe = await probeRecordingFrames(url);

    assert.deepEqual(probe, {
      numFrames: 300,
      frameRate: 30,
      width: 1440,
      height: 1080,
      rotation: 90,
    });
    assert.deepEqual({ ...fake.inputs[0]?.source }, { kind: "url", url });
    assert.equal(fake.inputs[0]?.disposed, 1);
  });

  it("resolves null for a recording without video, still closing it", async () => {
    const url = "https://media.test/voice.webm";
    media.set(url, { audio: audioTrack() });

    assert.equal(await probeRecordingFrames(url), null);
    assert.equal(fake.inputs[0]?.disposed, 1);
  });
});

describe("destroyWebMediaRuntime", () => {
  it("lets media be analyzed again after the runtime is dropped", async () => {
    await destroyWebMediaRuntime();
    const url = "https://media.test/after-destroy.webm";
    media.set(url, { video: videoTrack() });

    const probe = await probeRecordingFrames(url);

    assert.equal(probe?.numFrames, 300);
  });
});
