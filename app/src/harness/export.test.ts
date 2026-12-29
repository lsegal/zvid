import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DEFAULT_TIME_SIGNATURE } from "../audio-mix/processor.ts";
import type { AudioMix, AudioMixClip } from "../audio-mix/resolve.ts";
import { gainStageAt } from "../fx/effects/gain/processor.ts";
import {
  DEFAULT_SESSION_SETTINGS,
  type SessionSettings,
  type VideoCodecChoice,
} from "../session-settings.ts";
import type { ExportProgress, ExportRequest, SaveTarget } from "./contracts.ts";

// The zvidlib bridge is a wasm build the unit tests don't have. This
// stand-in hands each call to the test's fake bridge, set per test.
const FAKE_BRIDGE_SOURCE = [
  "export default async () => { globalThis.fakeExportBridge.inits += 1; };",
  "export const canEncodeVideo = (...args) => globalThis.fakeExportBridge.canEncodeVideo(...args);",
  "export const canEncodeAac = (...args) => globalThis.fakeExportBridge.canEncodeAac(...args);",
  "export const createExportEncoder = (...args) => globalThis.fakeExportBridge.createExportEncoder(...args);",
].join("\n");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("export-bridge/pkg/zvid_export_bridge.js")) {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_BRIDGE_SOURCE)}`,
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

const { exportVideo, probeVideoCodecSupport } = await import("./export.ts");

type Call = [string, ...unknown[]];

class FakeEncoder {
  calls: Call[] = [];
  bytes = new Uint8Array([1, 2, 3, 4, 5]);
  onFinish?: () => void;
  async addFrame(canvas: unknown) {
    this.calls.push(["addFrame", canvas]);
  }
  async finish(...args: unknown[]) {
    this.calls.push(["finish", ...args]);
    this.onFinish?.();
    return this.bytes;
  }
  close() {
    this.calls.push(["close"]);
  }
  free() {
    this.calls.push(["free"]);
  }
}

class FakeBridge {
  inits = 0;
  calls: Call[] = [];
  encoder = new FakeEncoder();
  supported = new Set<string>(["h264", "hevc", "av1", "vp8", "vp9"]);
  aac = true;
  async canEncodeVideo(...args: unknown[]) {
    this.calls.push(["canEncodeVideo", ...args]);
    if (args[0] === "av1") throw new Error("probe crashed");
    return this.supported.has(args[0] as string);
  }
  async canEncodeAac(...args: unknown[]) {
    this.calls.push(["canEncodeAac", ...args]);
    return this.aac;
  }
  async createExportEncoder(...args: unknown[]) {
    this.calls.push(["createExportEncoder", ...args]);
    return this.encoder;
  }
}

// An AudioBuffer holding its channels, as the browser's does.
class FakeAudioBuffer {
  static created: FakeAudioBuffer[] = [];
  numberOfChannels: number;
  sampleRate: number;
  length: number;
  channels: Float32Array[];
  constructor(options: {
    numberOfChannels: number;
    sampleRate: number;
    length: number;
  }) {
    this.numberOfChannels = options.numberOfChannels;
    this.sampleRate = options.sampleRate;
    this.length = options.length;
    this.channels = Array.from(
      { length: options.numberOfChannels },
      () => new Float32Array(options.length),
    );
    FakeAudioBuffer.created.push(this);
  }
  copyToChannel(data: Float32Array, channel: number) {
    this.channels[channel].set(data);
  }
  getChannelData(channel: number) {
    return this.channels[channel];
  }
}

// Decodes every clip to a mono ramp, so each sample is distinct.
class FakeOfflineAudioContext {
  sampleRate: number;
  constructor(_channels: number, _length: number, sampleRate: number) {
    this.sampleRate = sampleRate;
  }
  async decodeAudioData() {
    const data = new Float32Array(this.sampleRate * 3);
    for (let index = 0; index < data.length; index++) {
      data[index] = (index % 100) / 400;
    }
    return {
      sampleRate: this.sampleRate,
      numberOfChannels: 1,
      getChannelData: () => data,
    };
  }
}

class FakeContext {
  fillStyle = "";
  calls: Call[] = [];
  fillRect(...args: unknown[]) {
    this.calls.push(["fillRect", ...args]);
  }
  drawImage(...args: unknown[]) {
    this.calls.push(["drawImage", ...args]);
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  context: FakeContext | null = new FakeContext();
  blob: Blob | null = new Blob([new Uint8Array([9, 8, 7])]);
  getContext() {
    return this.context;
  }
  toBlob(callback: (blob: Blob | null) => void) {
    callback(this.blob);
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
const replaced = new Map<string, PropertyDescriptor | undefined>();

function stubGlobal(name: string, value: unknown) {
  if (!replaced.has(name)) {
    replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

let bridge: FakeBridge;
let thumbnails: FakeCanvas[];
let nextThumbnail: (canvas: FakeCanvas) => void;
let fetched: string[];

beforeEach(() => {
  bridge = new FakeBridge();
  globals.fakeExportBridge = bridge;
  thumbnails = [];
  nextThumbnail = () => {};
  fetched = [];
  FakeAudioBuffer.created = [];
  stubGlobal("AudioBuffer", FakeAudioBuffer);
  stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
  stubGlobal("fetch", async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array([0]));
  });
  stubGlobal("document", {
    createElement(tag: string) {
      assert.equal(tag, "canvas");
      const canvas = new FakeCanvas();
      nextThumbnail(canvas);
      thumbnails.push(canvas);
      return canvas;
    },
  });
});

afterEach(() => {
  for (const [name, descriptor] of replaced) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globals[name];
    }
  }
  replaced.clear();
  delete globals.fakeExportBridge;
});

function settings(
  videoCodec: VideoCodecChoice,
  overrides: Partial<SessionSettings> = {},
): SessionSettings {
  return {
    ...DEFAULT_SESSION_SETTINGS,
    canvasWidth: 1280,
    canvasHeight: 720,
    fps: 10,
    ...overrides,
    encoding: { ...DEFAULT_SESSION_SETTINGS.encoding, videoCodec },
  };
}

function audibleMix(amplitude = 1): AudioMix {
  const clip: AudioMixClip = {
    id: "clip",
    mediaId: "media",
    startSeconds: 0,
    durationSeconds: 60,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 60,
    effects: [],
    hasGain: true,
    busId: "bus",
    amplitude,
    stages: [gainStageAt(amplitude)],
  };
  return {
    clips: [clip],
    buses: [{ id: "bus", stages: [] }],
    master: [gainStageAt(1)],
    masterAmplitude: 1,
    fromSourceTracks: true,
    bpm: 120,
    signature: DEFAULT_TIME_SIGNATURE,
  };
}

type Harness = {
  request: ExportRequest;
  canvas: FakeCanvas;
  progress: ExportProgress[];
  logs: [string, unknown][];
  frames: [number, number][];
  playheads: number[];
};

function harness(overrides: Partial<ExportRequest> = {}): Harness {
  const canvas = new FakeCanvas();
  canvas.width = 1280;
  canvas.height = 720;
  const result: Omit<Harness, "request"> = {
    canvas,
    progress: [],
    logs: [],
    frames: [],
    playheads: [],
  };
  const request: ExportRequest = {
    filename: "export.mp4",
    saveTarget: { kind: "download", filename: "export.mp4" } as SaveTarget,
    canvas: canvas as unknown as HTMLCanvasElement,
    settings: settings("h264"),
    durationSeconds: 0.3,
    frameCount: 3,
    bpm: 120,
    async renderFrameAt(quarters, seconds) {
      result.frames.push([quarters, seconds]);
    },
    setPlayheadQ(quarters) {
      result.playheads.push(quarters);
    },
    yieldBetweenFrames: async () => {},
    onProgress(update) {
      result.progress.push(update);
    },
    onLog(event, payload) {
      result.logs.push([event, payload]);
    },
    ...overrides,
  };
  return { ...result, request };
}

async function save(blob: Blob, target: SaveTarget) {
  savedCalls.push([blob, target]);
  return "download" as const;
}
let savedCalls: [Blob, SaveTarget][] = [];
beforeEach(() => {
  savedCalls = [];
});

function encoderCalls(name: string) {
  return bridge.encoder.calls.filter(([call]) => call === name);
}

describe("probeVideoCodecSupport", () => {
  it("reports each codec the bridge can encode at the size and bitrate", async () => {
    bridge.supported = new Set(["h264", "vp9"]);
    const support = await probeVideoCodecSupport(1920, 1080, 8_000_000.4);
    assert.deepEqual(support, {
      h264: true,
      hevc: false,
      av1: false,
      vp8: false,
      vp9: true,
    });
    assert.deepEqual(
      bridge.calls
        .filter(([call]) => call === "canEncodeVideo")
        .map(([, ...args]) => args)
        .sort(),
      [
        ["av1", 1920, 1080, 8_000_000],
        ["h264", 1920, 1080, 8_000_000],
        ["hevc", 1920, 1080, 8_000_000],
        ["vp8", 1920, 1080, 8_000_000],
        ["vp9", 1920, 1080, 8_000_000],
      ],
    );
  });
});

describe("exportVideo", () => {
  it("renders, encodes and saves an MP4 with its audio and cover", async () => {
    const run = harness({
      startSeconds: 2,
      audio: {
        mix: audibleMix(),
        mediaItems: [
          { id: "media", previewUrl: "blob:test/media" },
        ] as unknown as NonNullable<ExportRequest["audio"]>["mediaItems"],
      },
    });
    const result = await exportVideo(run.request, save);

    // Encoding is resolved and logged first.
    const encoding = {
      container: "mp4",
      videoCodec: "h264",
      videoBitrate: result.encoding.videoBitrate,
      audioCodec: "aac",
      audioBitrate: 192_000,
      audioSampleRate: 48_000,
    };
    assert.deepEqual(result.encoding, encoding);
    assert.equal(result.summary, "1280×720 · 10 fps · H.264 · 2.5 Mbps");
    assert.deepEqual(run.logs[0], [
      "export:encoding",
      { ...encoding, summary: result.summary },
    ]);

    // The mix covers the exported range, in stereo.
    assert.deepEqual(fetched, ["blob:test/media"]);
    assert.equal(FakeAudioBuffer.created.length, 1);
    const [audio] = FakeAudioBuffer.created;
    assert.equal(audio.numberOfChannels, 2);
    assert.equal(audio.sampleRate, 48_000);
    assert.equal(audio.length, Math.ceil((3 / 10) * 48_000));
    assert.ok(audio.channels[0].some((sample) => sample !== 0));
    assert.deepEqual(bridge.calls.at(-2), ["canEncodeAac", 48_000, 2, 192_000]);
    assert.deepEqual(bridge.calls.at(-1), [
      "createExportEncoder",
      "h264",
      1280,
      720,
      2_500_000,
      10,
    ]);

    // Each frame renders at its session time, offset by the start.
    assert.deepEqual(run.frames, [
      [4, 2],
      [4.2, 2.1],
      [4.4, 2.2],
    ]);
    assert.deepEqual(run.playheads, [4, 4.2, 4.4]);
    assert.equal(encoderCalls("addFrame").length, 3);
    assert.ok(encoderCalls("addFrame").every(([, c]) => c === run.canvas));

    // The middle frame of a short export becomes the cover.
    assert.equal(thumbnails.length, 1);
    assert.deepEqual(
      thumbnails[0].context?.calls.map(([call]) => call),
      ["fillRect", "drawImage"],
    );

    const [, samples, channels, sampleRate, bitrate, cover] =
      encoderCalls("finish")[0];
    const expected = new Float32Array(audio.length * 2);
    for (let index = 0; index < audio.length; index++) {
      expected[index * 2] = audio.channels[0][index];
      expected[index * 2 + 1] = audio.channels[1][index];
    }
    assert.deepEqual(samples, expected);
    assert.equal(channels, 2);
    assert.equal(sampleRate, 48_000);
    assert.equal(bitrate, 192_000);
    assert.deepEqual(cover, new Uint8Array([9, 8, 7]));

    assert.deepEqual(
      run.progress.map(({ phase, progress }) => [phase, progress]),
      [
        ["preparing", null],
        ["decoding-audio", null],
        ["rendering", 33],
        ["rendering", 67],
        ["rendering", 100],
        ["muxing", null],
      ],
    );
    assert.equal(
      run.progress[2].detail,
      `Rendering frame 1/3 · ${result.summary}...`,
    );
    assert.deepEqual(run.progress[5], {
      phase: "muxing",
      progress: null,
      detail: "Writing final MP4...",
      container: "mp4",
    });

    assert.equal(savedCalls.length, 1);
    const [blob, target] = savedCalls[0];
    assert.equal(target, run.request.saveTarget);
    assert.equal(blob.type, "video/mp4");
    assert.deepEqual(
      new Uint8Array(await blob.arrayBuffer()),
      bridge.encoder.bytes,
    );
    assert.equal(result.blob, blob);
    assert.equal(result.bytes, 5);
    assert.equal(result.mimeType, "video/mp4");
    assert.equal(result.muxedWith, "zvidlib");
    assert.equal(result.saveMethod, "download");
    assert.deepEqual(
      bridge.encoder.calls.slice(-2).map(([call]) => call),
      ["close", "free"],
    );
  });

  it("fails an audible MP4 export without an AAC encoder", async () => {
    bridge.aac = false;
    const run = harness({
      audio: {
        mix: audibleMix(),
        mediaItems: [
          { id: "media", previewUrl: "blob:test/media" },
        ] as unknown as NonNullable<ExportRequest["audio"]>["mediaItems"],
      },
    });
    await assert.rejects(exportVideo(run.request, save), {
      message:
        "This browser does not provide an AAC encoder for audible MP4 export.",
    });
    assert.ok(!bridge.calls.some(([call]) => call === "createExportEncoder"));
    assert.equal(savedCalls.length, 0);
  });

  it("exports a WebM without cover art or the device's AAC encoder", async () => {
    let yields = 0;
    const run = harness({
      settings: settings("vp9"),
      startSeconds: -5,
      frameCount: 2,
      audio: {
        mix: audibleMix(),
        mediaItems: [
          { id: "media", previewUrl: "blob:test/media" },
        ] as unknown as NonNullable<ExportRequest["audio"]>["mediaItems"],
      },
      yieldBetweenFrames: async () => {
        yields += 1;
      },
    });
    const result = await exportVideo(run.request, save);
    assert.equal(result.encoding.container, "webm");
    assert.equal(result.encoding.audioCodec, "opus");
    assert.equal(result.mimeType, "video/webm");
    assert.equal(savedCalls[0][0].type, "video/webm");
    assert.equal(run.progress.at(-1)?.detail, "Writing final WebM...");
    // A negative start clamps to the session start.
    assert.deepEqual(run.frames, [
      [0, 0],
      [0.2, 0.1],
    ]);
    assert.equal(yields, 2);
    assert.ok(!bridge.calls.some(([call]) => call === "canEncodeAac"));
    assert.equal(thumbnails.length, 0);
    const finish = encoderCalls("finish")[0];
    assert.ok(finish[1] instanceof Float32Array);
    assert.equal(finish[5], undefined);
  });

  it("exports silence when nothing in the mix sounds", async () => {
    const run = harness({
      audio: { mix: audibleMix(0), mediaItems: [] },
    });
    const result = await exportVideo(run.request, save);
    assert.equal(FakeAudioBuffer.created.length, 0);
    assert.ok(!bridge.calls.some(([call]) => call === "canEncodeAac"));
    const [, samples, channels, sampleRate, bitrate] =
      encoderCalls("finish")[0];
    assert.equal(samples, undefined);
    assert.equal(channels, 2);
    assert.equal(sampleRate, result.encoding.audioSampleRate);
    assert.equal(bitrate, result.encoding.audioBitrate);
    assert.deepEqual(
      run.progress.map(({ phase }) => phase),
      [
        "preparing",
        "decoding-audio",
        "rendering",
        "rendering",
        "rendering",
        "muxing",
      ],
    );
  });

  it("yields to the event loop between frames by default", async () => {
    const run = harness({ yieldBetweenFrames: undefined, frameCount: 2 });
    const result = await exportVideo(run.request, save);
    assert.equal(result.bytes, 5);
    assert.equal(encoderCalls("addFrame").length, 2);
  });

  it("exports without a cover when the thumbnail can't be drawn", async () => {
    nextThumbnail = (canvas) => {
      canvas.context = null;
    };
    const run = harness();
    const result = await exportVideo(run.request, save);
    assert.equal(result.saveMethod, "download");
    assert.deepEqual(run.logs.at(-1), [
      "export:thumbnail-failed",
      "Error: Canvas 2D context is unavailable.",
    ]);
    assert.equal(encoderCalls("finish")[0][5], undefined);
  });

  it("exports without a cover when the thumbnail can't be encoded", async () => {
    nextThumbnail = (canvas) => {
      canvas.blob = null;
    };
    const run = harness();
    const result = await exportVideo(run.request, save);
    assert.equal(result.saveMethod, "download");
    assert.deepEqual(run.logs.at(-1), [
      "export:thumbnail-failed",
      "Error: Cannot encode the export thumbnail.",
    ]);
    assert.equal(encoderCalls("finish")[0][5], undefined);
  });

  it("stops rendering when aborted and frees the encoder", async () => {
    const controller = new AbortController();
    const run = harness({
      signal: controller.signal,
      async renderFrameAt(quarters, seconds) {
        run.frames.push([quarters, seconds]);
        if (run.frames.length === 2) controller.abort();
      },
    });
    await assert.rejects(exportVideo(run.request, save), {
      name: "AbortError",
    });
    assert.equal(run.frames.length, 2);
    assert.equal(encoderCalls("finish").length, 0);
    assert.deepEqual(
      bridge.encoder.calls.slice(-2).map(([call]) => call),
      ["close", "free"],
    );
    assert.equal(savedCalls.length, 0);
  });

  it("doesn't save when aborted while muxing", async () => {
    const controller = new AbortController();
    bridge.encoder.onFinish = () => controller.abort();
    const run = harness({ signal: controller.signal });
    await assert.rejects(exportVideo(run.request, save), {
      name: "AbortError",
    });
    assert.equal(savedCalls.length, 0);
    assert.deepEqual(
      bridge.encoder.calls.slice(-2).map(([call]) => call),
      ["close", "free"],
    );
  });
});
