import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
  LIVE_PEAK_INTERVAL_SECONDS,
  LiveTakeMonitor,
} from "./live-take-monitor.ts";
import { analysisAudioContext } from "./shared-audio-context.ts";

// Stand-ins for the browser media, canvas, and Web Audio APIs the monitor
// reads, installed as globals for each test.

class FakeBitmap {
  closed = false;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  close() {
    this.closed = true;
  }
}

type Resize = { resizeWidth: number; resizeHeight: number };

class FakeStream {
  constructor(
    readonly tracks: { kind: string }[] = [],
    private readonly video = tracks.filter((track) => track.kind === "video"),
    private readonly audio = tracks.filter((track) => track.kind === "audio"),
  ) {}
  getVideoTracks() {
    return this.video;
  }
  getAudioTracks() {
    return this.audio;
  }
}

class FakeVideo {
  muted = false;
  playsInline = false;
  srcObject: FakeStream | null = null;
  videoWidth = 0;
  videoHeight = 0;
  onloadeddata: (() => void) | null = null;
  frameCallbacks = new Map<number, () => void>();
  cancelled: number[] = [];
  private nextCallback = 1;
  play() {
    return Promise.reject(new Error("autoplay blocked"));
  }
  requestVideoFrameCallback(callback: () => void) {
    const id = this.nextCallback++;
    this.frameCallbacks.set(id, callback);
    return id;
  }
  cancelVideoFrameCallback(id: number) {
    this.cancelled.push(id);
    this.frameCallbacks.delete(id);
  }
  // Shows the next frame: runs the pending frame callbacks.
  showFrame() {
    const callbacks = [...this.frameCallbacks.values()];
    this.frameCallbacks.clear();
    for (const callback of callbacks) callback();
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  drawn: unknown[][] = [];
  constructor(private readonly hasContext: boolean) {}
  getContext() {
    if (!this.hasContext) return null;
    return { drawImage: (...args: unknown[]) => this.drawn.push(args) };
  }
}

class FakeSource {
  connectedTo: unknown = null;
  disconnected = false;
  connect(node: unknown) {
    this.connectedTo = node;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeAnalyser {
  fftSize = 2048;
  values: number[] = [];
  getFloatTimeDomainData(samples: Float32Array) {
    samples.fill(0);
    samples.set(this.values.slice(0, samples.length));
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static failCreate = false;
  state = "suspended";
  analysers: FakeAnalyser[] = [];
  sources: FakeSource[] = [];
  failSource = false;
  constructor() {
    if (FakeAudioContext.failCreate) throw new Error("no Web Audio");
    FakeAudioContext.instances.push(this);
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  createAnalyser() {
    const analyser = new FakeAnalyser();
    this.analysers.push(analyser);
    return analyser;
  }
  createMediaStreamSource() {
    if (this.failSource) throw new Error("no source");
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
}

const GLOBALS = [
  "window",
  "document",
  "MediaStream",
  "HTMLVideoElement",
  "ImageCapture",
  "ImageBitmap",
  "createImageBitmap",
  "AudioContext",
] as const;

let saved: Map<string, PropertyDescriptor | undefined>;
let videos: FakeVideo[];
let canvases: FakeCanvas[];
let resizes: Resize[];
let canvasHasContext: boolean;
let elapsed: number;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

// The browser globals a monitor uses; `rVFC` adds requestVideoFrameCallback
// to the video prototype.
function installVideoElement(rVFC: boolean) {
  setGlobal(
    "HTMLVideoElement",
    rVFC
      ? class {
          requestVideoFrameCallback() {}
        }
      : class {},
  );
}

function installImageCapture(
  grab: (track: unknown) => Promise<FakeBitmap>,
  options: { throwOnCreate?: boolean } = {},
) {
  setGlobal(
    "ImageCapture",
    class {
      constructor(readonly track: unknown) {
        if (options.throwOnCreate) throw new Error("no ImageCapture");
      }
      grabFrame() {
        return grab(this.track);
      }
    },
  );
}

function installCreateImageBitmap() {
  setGlobal("createImageBitmap", (_source: unknown, options: Resize) => {
    resizes.push(options);
    return Promise.resolve(
      new FakeBitmap(options.resizeWidth, options.resizeHeight),
    );
  });
}

// Lets pending promise callbacks run.
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

function monitorFor(tracks: { kind: string }[]) {
  return new LiveTakeMonitor(
    new FakeStream(tracks) as unknown as MediaStream,
    () => elapsed,
  );
}

const videoTrack = { kind: "video" };
const audioTrack = { kind: "audio" };

beforeEach(() => {
  saved = new Map(
    GLOBALS.map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
  );
  videos = [];
  canvases = [];
  resizes = [];
  canvasHasContext = true;
  elapsed = 0;
  mock.timers.enable({ apis: ["setInterval"] });
  setGlobal("window", {
    setInterval: (callback: () => void, ms: number) =>
      setInterval(callback, ms),
    clearInterval: (timer: ReturnType<typeof setInterval>) =>
      clearInterval(timer),
  });
  setGlobal("document", {
    createElement(tag: string) {
      if (tag === "video") {
        const video = new FakeVideo();
        videos.push(video);
        return video;
      }
      const canvas = new FakeCanvas(canvasHasContext);
      canvases.push(canvas);
      return canvas;
    },
  });
  setGlobal("MediaStream", FakeStream);
  setGlobal("ImageBitmap", FakeBitmap);
  setGlobal("AudioContext", FakeAudioContext);
  installVideoElement(false);
  FakeAudioContext.failCreate = false;
});

afterEach(() => {
  mock.timers.reset();
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  // A closed context makes the next test's monitor open a fresh one.
  for (const context of FakeAudioContext.instances) context.state = "closed";
  FakeAudioContext.instances = [];
});

describe("LiveTakeMonitor camera frames through ImageCapture", () => {
  it("grabs a frame at once and one a second, shrunk to the filmstrip", async () => {
    const grabbed: FakeBitmap[] = [];
    installImageCapture(() => {
      const bitmap = new FakeBitmap(640, 480);
      grabbed.push(bitmap);
      return Promise.resolve(bitmap);
    });
    installCreateImageBitmap();
    const monitor = monitorFor([videoTrack]);
    await settle();

    assert.equal(monitor.frames.length, 1);
    assert.equal(monitor.frames[0]?.atSeconds, 0);
    assert.equal(monitor.aspect, 640 / 480);
    assert.deepEqual(resizes[0], {
      resizeWidth: 75,
      resizeHeight: 56,
      resizeQuality: "low",
    });
    assert.equal(grabbed[0]?.closed, true, "the full-size grab is closed");
    assert.equal(videos.length, 0, "no fallback video is made");

    elapsed = 1.2;
    mock.timers.tick(1000);
    await settle();
    assert.deepEqual(
      monitor.frames.map((frame) => frame.atSeconds),
      [0, 1.2],
    );

    const images = monitor.frames.map((frame) => frame.image as FakeBitmap);
    monitor.dispose();
    assert.ok(images.every((image) => image.closed));
    mock.timers.tick(5000);
    await settle();
    assert.equal(monitor.frames.length, 2, "no grabs after dispose");
    assert.equal(grabbed.length, 2);
  });

  it("skips a tick while the previous grab is still pending", async () => {
    let finish: ((bitmap: FakeBitmap) => void) | undefined;
    let calls = 0;
    installImageCapture(() => {
      calls += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    installCreateImageBitmap();
    const monitor = monitorFor([videoTrack]);
    mock.timers.tick(1000);
    mock.timers.tick(1000);
    assert.equal(calls, 1);

    finish?.(new FakeBitmap(100, 100));
    await settle();
    assert.equal(monitor.frames.length, 1);
    assert.equal(monitor.aspect, 1);

    mock.timers.tick(1000);
    assert.equal(calls, 2, "grabs resume once the pending one finishes");
    monitor.dispose();
  });

  it("tries again on the next tick when the camera has no frame yet", async () => {
    let fail = true;
    installImageCapture(() =>
      fail
        ? Promise.reject(new Error("no frame"))
        : Promise.resolve(new FakeBitmap(160, 90)),
    );
    installCreateImageBitmap();
    const monitor = monitorFor([videoTrack]);
    await settle();
    assert.equal(monitor.frames.length, 0);

    fail = false;
    mock.timers.tick(1000);
    await settle();
    assert.equal(monitor.frames.length, 1);
    monitor.dispose();
  });

  it("drops a frame that finishes shrinking after dispose", async () => {
    installImageCapture(() => Promise.resolve(new FakeBitmap(320, 240)));
    let shrink: ((bitmap: FakeBitmap) => void) | undefined;
    setGlobal(
      "createImageBitmap",
      () =>
        new Promise((resolve) => {
          shrink = resolve;
        }),
    );
    const monitor = monitorFor([videoTrack]);
    await settle();
    monitor.dispose();
    const late = new FakeBitmap(75, 56);
    shrink?.(late);
    await settle();
    assert.equal(monitor.frames.length, 0);
    assert.equal(late.closed, true);
  });

  it("falls back to a muted video when ImageCapture cannot take the track", () => {
    installImageCapture(() => Promise.resolve(new FakeBitmap(1, 1)), {
      throwOnCreate: true,
    });
    const monitor = monitorFor([videoTrack]);
    const [video] = videos;
    assert.ok(video);
    assert.equal(video.muted, true);
    assert.equal(video.playsInline, true);
    assert.deepEqual(video.srcObject?.tracks, [videoTrack]);
    monitor.dispose();
  });
});

describe("LiveTakeMonitor camera frames from a video", () => {
  it("grabs on new video frames, at most one a second", async () => {
    installVideoElement(true);
    installCreateImageBitmap();
    const monitor = monitorFor([videoTrack]);
    const [video] = videos;
    assert.ok(video);

    video.showFrame();
    await settle();
    assert.equal(monitor.frames.length, 0, "no frame before the video sizes");

    video.videoWidth = 1280;
    video.videoHeight = 720;
    video.showFrame();
    await settle();
    assert.equal(monitor.frames.length, 1);
    assert.equal(monitor.aspect, 16 / 9);
    assert.equal(resizes[0]?.resizeWidth, 100);

    elapsed = 0.5;
    video.showFrame();
    await settle();
    assert.equal(monitor.frames.length, 1, "not due within a second");

    elapsed = 1;
    video.showFrame();
    await settle();
    assert.equal(monitor.frames.length, 2);

    const pending = [...video.frameCallbacks.keys()];
    const callbacks = [...video.frameCallbacks.values()];
    monitor.dispose();
    assert.deepEqual(video.cancelled, pending);
    assert.equal(video.srcObject, null);
    for (const callback of callbacks) callback();
    assert.equal(video.frameCallbacks.size, 0, "stops after dispose");
  });

  it("grabs on loadeddata and every second without frame callbacks", async () => {
    installCreateImageBitmap();
    const monitor = monitorFor([videoTrack]);
    const [video] = videos;
    assert.ok(video);
    video.videoWidth = 56;
    video.videoHeight = 56;

    video.onloadeddata?.();
    await settle();
    assert.equal(monitor.frames.length, 1);

    elapsed = 1;
    mock.timers.tick(1000);
    await settle();
    assert.equal(monitor.frames.length, 2);

    monitor.dispose();
    assert.equal(video.onloadeddata, null);
    assert.deepEqual(video.cancelled, []);
    mock.timers.tick(1000);
    await settle();
    assert.equal(monitor.frames.length, 2);
  });

  it("draws to a canvas where createImageBitmap is missing", async () => {
    const monitor = monitorFor([videoTrack]);
    const [video] = videos;
    assert.ok(video);
    video.videoWidth = 400;
    video.videoHeight = 200;

    video.onloadeddata?.();
    await settle();
    const [canvas] = canvases;
    assert.equal(monitor.frames[0]?.image, canvas);
    assert.equal(canvas?.width, 112);
    assert.equal(canvas?.height, 56);
    assert.deepEqual(canvas?.drawn, [[video, 0, 0, 112, 56]]);
    monitor.dispose();
  });

  it("keeps no frame when the canvas has no 2D context", async () => {
    canvasHasContext = false;
    const monitor = monitorFor([videoTrack]);
    const [video] = videos;
    assert.ok(video);
    video.videoWidth = 400;
    video.videoHeight = 200;

    video.onloadeddata?.();
    await settle();
    assert.equal(canvases.length, 1);
    assert.equal(monitor.frames.length, 0);
    monitor.dispose();
  });
});

describe("LiveTakeMonitor microphone peaks", () => {
  it("takes a clamped peak every interval through the shared context", () => {
    const users = analysisAudioContext.userCount;
    const monitor = monitorFor([audioTrack]);
    assert.equal(analysisAudioContext.userCount, users + 1);
    const context = FakeAudioContext.instances.at(-1);
    const analyser = context?.analysers[0];
    const source = context?.sources[0];
    assert.ok(analyser && source);
    assert.equal(analyser.fftSize, 1024);
    assert.equal(source.connectedTo, analyser);

    analyser.values = [0.1, -0.4, 0.2];
    elapsed = 0;
    mock.timers.tick(LIVE_PEAK_INTERVAL_SECONDS * 1000);
    analyser.values = [-3, 0.5];
    elapsed = LIVE_PEAK_INTERVAL_SECONDS;
    mock.timers.tick(LIVE_PEAK_INTERVAL_SECONDS * 1000);
    assert.equal(monitor.peaks.length, 2);
    assert.ok(Math.abs((monitor.peaks[0] ?? 0) - 0.4) < 1e-6);
    assert.equal(monitor.peaks[1], 1);

    monitor.dispose();
    assert.equal(source.disconnected, true);
    assert.equal(analysisAudioContext.userCount, users);
    mock.timers.tick(1000);
    assert.equal(monitor.peaks.length, 2, "no peaks after dispose");
    monitor.dispose();
    assert.equal(analysisAudioContext.userCount, users, "released once");
  });

  it("fills the gap a throttled timer left", () => {
    const monitor = monitorFor([audioTrack]);
    const analyser = FakeAudioContext.instances.at(-1)?.analysers[0];
    assert.ok(analyser);
    analyser.values = [0.25];
    elapsed = LIVE_PEAK_INTERVAL_SECONDS * 3;
    mock.timers.tick(LIVE_PEAK_INTERVAL_SECONDS * 1000);
    assert.deepEqual(monitor.peaks, [0.25, 0.25, 0.25, 0.25]);
    monitor.dispose();
  });

  it("releases the context and shows no waveform when the source fails", () => {
    const users = analysisAudioContext.userCount;
    const context = new FakeAudioContext();
    context.failSource = true;
    setGlobal(
      "AudioContext",
      class {
        constructor() {
          // biome-ignore lint/correctness/noConstructorReturn: hands back the prepared fake.
          return context;
        }
      },
    );
    const monitor = monitorFor([audioTrack]);
    assert.equal(analysisAudioContext.userCount, users);
    mock.timers.tick(1000);
    assert.deepEqual(monitor.peaks, []);
    monitor.dispose();
    assert.equal(analysisAudioContext.userCount, users);
  });

  it("shows no waveform without Web Audio", () => {
    FakeAudioContext.failCreate = true;
    const monitor = monitorFor([audioTrack, videoTrack]);
    mock.timers.tick(1000);
    assert.deepEqual(monitor.peaks, []);
    assert.equal(videos.length, 1, "the camera is still watched");
    monitor.dispose();
  });

  it("watches nothing for a stream without tracks", () => {
    const monitor = monitorFor([]);
    mock.timers.tick(1000);
    assert.deepEqual(monitor.frames, []);
    assert.deepEqual(monitor.peaks, []);
    assert.equal(videos.length, 0);
    monitor.dispose();
  });
});
