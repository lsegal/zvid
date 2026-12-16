import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  animationFrameIndex,
  type ImageMediaRef,
  imageAnimationSeconds,
  imageFrameAt,
  imageFrameSpans,
  loadImageFrame,
  lottieMediaDetails,
  lottieThumbnailUrl,
  subscribeImageMedia,
} from "./image-media-frames.ts";

// The Lottie player loads lottie-web's canvas build, which needs a browser.
// This stand-in hands its options to the test's fake, set per test.
const FAKE_LOTTIE_SOURCE =
  "export default { loadAnimation: (options) => globalThis.fakeLottie.loadAnimation(options) };";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "lottie-web/build/player/lottie_light_canvas") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_LOTTIE_SOURCE)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const globals = globalThis as unknown as Record<string, unknown>;
const replaced = new Map<string, unknown>();

function stubGlobal(name: string, value: unknown) {
  if (!replaced.has(name)) {
    replaced.set(name, globals[name]);
  }
  globals[name] = value;
}

afterEach(() => {
  for (const [name, value] of replaced) {
    if (value === undefined) {
      delete globals[name];
    } else {
      globals[name] = value;
    }
  }
  replaced.clear();
});

// Every test loads its own URLs: the module keeps each image it loads.
let nextId = 0;
function media(name: string): ImageMediaRef {
  nextId += 1;
  return { previewUrl: `blob:test/${nextId}/${name}`, name };
}

// Serves `bodies` by URL, recording each fetch; others fail to fetch.
function serve(bodies: Record<string, Blob | string>) {
  const fetched: string[] = [];
  stubGlobal("fetch", async (url: string) => {
    fetched.push(url);
    const body = bodies[url];
    if (body === undefined) {
      throw new TypeError("Failed to fetch");
    }
    return new Response(body);
  });
  return fetched;
}

// Stands in for HTMLImageElement: it decodes any URL but those naming
// "broken" (an Error) or "thrown" (a non-Error).
class FakeImage {
  static created: FakeImage[] = [];
  crossOrigin = "";
  src = "";
  naturalWidth = 640;
  naturalHeight = 360;
  constructor() {
    FakeImage.created.push(this);
  }
  decode() {
    if (this.src.includes("broken")) {
      return Promise.reject(new Error(`Could not decode ${this.src}`));
    }
    if (this.src.includes("thrown")) {
      return Promise.reject("not an error");
    }
    return Promise.resolve();
  }
}

class FakeFrame {
  closed = false;
  readonly displayWidth = 320;
  readonly displayHeight = 240;
  readonly index: number;
  readonly duration: number | null;
  constructor(index: number, duration: number | null) {
    this.index = index;
    this.duration = duration;
  }
  close() {
    this.closed = true;
  }
}

type DecoderPlan = {
  supported?: boolean;
  animated?: boolean;
  // Each frame's length in microseconds, as ImageDecoder reports it.
  durations?: (number | null)[];
  failReady?: boolean;
  failDecodeAt?: number;
};

// Stands in for WebCodecs' ImageDecoder, decoding as `plan` says.
class FakeDecoder {
  static plan: DecoderPlan = {};
  static created: FakeDecoder[] = [];
  static async isTypeSupported(_type: string) {
    return FakeDecoder.plan.supported ?? true;
  }
  readonly type: string;
  readonly plan: DecoderPlan;
  readonly tracks: {
    ready: Promise<void>;
    selectedTrack: { animated: boolean; frameCount: number };
  };
  readonly completed = Promise.resolve();
  readonly failDecodes = new Set<number>();
  readonly decoded: number[] = [];
  readonly frames: FakeFrame[] = [];
  // While set, decodes wait for it.
  hold?: Promise<void>;
  closed = false;
  constructor({ type }: { data: ReadableStream; type: string }) {
    this.type = type;
    this.plan = FakeDecoder.plan;
    FakeDecoder.created.push(this);
    if (this.plan.failDecodeAt !== undefined) {
      this.failDecodes.add(this.plan.failDecodeAt);
    }
    this.tracks = {
      ready: this.plan.failReady
        ? Promise.reject(new Error("Unreadable header"))
        : Promise.resolve(),
      selectedTrack: {
        animated: this.plan.animated ?? true,
        frameCount: this.plan.durations?.length ?? 1,
      },
    };
  }
  async decode({ frameIndex }: { frameIndex: number }) {
    this.decoded.push(frameIndex);
    await this.hold;
    if (this.failDecodes.has(frameIndex)) {
      throw new Error(`Frame ${frameIndex} is corrupt`);
    }
    const frame = new FakeFrame(
      frameIndex,
      this.plan.durations?.[frameIndex] ?? null,
    );
    this.frames.push(frame);
    return { image: frame };
  }
  // The frame decoded last for `index`.
  frame(index: number) {
    return this.frames.findLast((frame) => frame.index === index);
  }
  close() {
    this.closed = true;
  }
}

function fakeDecoder(plan: DecoderPlan) {
  FakeDecoder.plan = plan;
  stubGlobal("ImageDecoder", FakeDecoder);
}

// Resolves on the next image media notification.
function nextNotification() {
  return new Promise<void>((resolve) => {
    const unsubscribe = subscribeImageMedia(() => {
      unsubscribe();
      resolve();
    });
  });
}

function gifBlob() {
  return new Blob([new Uint8Array([71, 73, 70])], { type: "image/gif" });
}

// An animated image of `durations`, loaded and its decoder.
async function loadAnimated(durations: (number | null)[], name = "a.gif") {
  const ref = media(name);
  serve({ [ref.previewUrl]: gifBlob() });
  fakeDecoder({ durations });
  await loadImageFrame(ref, 0);
  const decoder = FakeDecoder.created.at(-1);
  assert.ok(decoder);
  return { ref, decoder };
}

beforeEach(() => {
  FakeImage.created = [];
  FakeDecoder.created = [];
  FakeDecoder.plan = {};
  stubGlobal("Image", FakeImage);
});

describe("animationFrameIndex", () => {
  // Frames 0.1 s, 0.2 s and 0.1 s long: a 0.4 s loop.
  const frameEnds = [0.1, 0.3, 0.4];

  it("picks the frame showing at a time into the animation", () => {
    assert.equal(animationFrameIndex(frameEnds, 0), 0);
    assert.equal(animationFrameIndex(frameEnds, 0.099), 0);
    assert.equal(animationFrameIndex(frameEnds, 0.1), 1);
    assert.equal(animationFrameIndex(frameEnds, 0.25), 1);
    assert.equal(animationFrameIndex(frameEnds, 0.35), 2);
  });

  it("loops past the animation's end", () => {
    assert.equal(animationFrameIndex(frameEnds, 0.4), 0);
    assert.equal(animationFrameIndex(frameEnds, 0.55), 1);
    assert.equal(animationFrameIndex(frameEnds, 4.38), 2);
  });

  it("loops backward before the animation's start", () => {
    assert.equal(animationFrameIndex(frameEnds, -0.05), 2);
  });

  it("shows the first frame of an animation with no length", () => {
    assert.equal(animationFrameIndex([], 3), 0);
  });
});

describe("still images", () => {
  it("loads once on first draw and notifies subscribers", async () => {
    const fetched = serve({});
    const ref = media("photo.jpg");
    const loaded = nextNotification();
    assert.equal(imageFrameAt(ref, 0), undefined);
    assert.equal(imageFrameAt(ref, 0), undefined);
    await loaded;

    const frame = imageFrameAt(ref, 1.5);
    assert.equal(FakeImage.created.length, 1);
    assert.ok(frame);
    assert.equal(frame.image, FakeImage.created[0]);
    assert.equal(frame.width, 640);
    assert.equal(frame.height, 360);
    assert.equal(FakeImage.created[0].src, ref.previewUrl);
    assert.equal(FakeImage.created[0].crossOrigin, "anonymous");
    // A JPEG never animates, so it isn't fetched to look.
    assert.deepEqual(fetched, []);
  });

  it("shares one load between concurrent callers", async () => {
    serve({});
    const ref = media("logo.svg");
    const lengths = await Promise.all([
      imageAnimationSeconds(ref),
      imageAnimationSeconds(ref),
      loadImageFrame(ref, 0),
    ]);
    assert.deepEqual(lengths, [0, 0, undefined]);
    assert.equal(FakeImage.created.length, 1);
    assert.equal(imageFrameSpans(ref, 0), undefined);
  });

  it("loads a file with no known image type as a still", async () => {
    const fetched = serve({});
    const ref = media("scan.bmp");
    await loadImageFrame(ref, 0);
    assert.equal(imageFrameAt(ref, 0)?.width, 640);
    assert.deepEqual(fetched, []);
  });

  it("shows an animated image's first frame without ImageDecoder", async () => {
    const ref = media("loop.gif");
    const fetched = serve({ [ref.previewUrl]: gifBlob() });
    assert.equal(await imageAnimationSeconds(ref), 0);
    assert.deepEqual(fetched, [ref.previewUrl]);
    assert.equal(imageFrameAt(ref, 2)?.image, FakeImage.created[0]);
  });

  it("is a still when ImageDecoder can't decode its type", async () => {
    const ref = media("loop.avif");
    serve({ [ref.previewUrl]: gifBlob() });
    fakeDecoder({ supported: false, durations: [100_000, 100_000] });
    assert.equal(await imageAnimationSeconds(ref), 0);
    assert.equal(FakeDecoder.created.length, 0);
    assert.equal(imageFrameAt(ref, 0)?.image, FakeImage.created[0]);
  });

  for (const [what, plan] of [
    ["is not animated", { animated: false, durations: [100_000, 100_000] }],
    ["holds a single frame", { durations: [100_000] }],
    ["has an unreadable header", { failReady: true, durations: [100_000] }],
    [
      "has a frame that fails to decode",
      { durations: [1, 2], failDecodeAt: 1 },
    ],
  ] satisfies [string, DecoderPlan][]) {
    it(`is a still when the image ${what}`, async () => {
      const ref = media("photo.png");
      serve({ [ref.previewUrl]: gifBlob() });
      fakeDecoder(plan);
      assert.equal(await imageAnimationSeconds(ref), 0);
      assert.equal(FakeDecoder.created.length, 1);
      assert.ok(FakeDecoder.created[0].closed);
      assert.equal(imageFrameAt(ref, 0)?.image, FakeImage.created[0]);
      assert.equal(imageFrameSpans(ref, 0), undefined);
    });
  }
});

describe("images that fail to load", () => {
  it("draws nothing and has no length", async () => {
    serve({});
    const ref = media("broken.png");
    assert.equal(await imageAnimationSeconds(ref), 0);
    assert.equal(imageFrameAt(ref, 0), undefined);
    assert.equal(imageFrameSpans(ref, 0), undefined);
    await assert.rejects(lottieThumbnailUrl(ref, 0), {
      message: "Failed to fetch",
    });
  });

  it("reports why a still failed when asked for a Lottie frame", async () => {
    const ref = media("broken.jpg");
    await assert.rejects(lottieMediaDetails(ref), {
      message: `Could not decode ${ref.previewUrl}`,
    });
  });

  it("falls back to a generic reason for a non-Error failure", async () => {
    const ref = media("thrown.jpg");
    await assert.rejects(lottieThumbnailUrl(ref, 0), {
      message: "Not a Lottie animation",
    });
  });

  it("says a loaded still is not a Lottie animation", async () => {
    const ref = media("photo.jpg");
    await assert.rejects(lottieMediaDetails(ref), {
      message: "Not a Lottie animation",
    });
  });
});

describe("animated images", () => {
  it("reads each frame's length, clamping short ones", async () => {
    // 50 ms, unknown, 10 ms (too short, so 100 ms) and 200 ms.
    const { ref, decoder } = await loadAnimated([
      50_000,
      null,
      10_000,
      200_000,
    ]);
    const ends = [0.05, 0.05 + 0.1, 0.05 + 0.1 + 0.1, 0.05 + 0.1 + 0.1 + 0.2];

    assert.equal(decoder.type, "image/gif");
    assert.equal(await imageAnimationSeconds(ref), ends[3]);
    // Every frame was decoded once to read its length, then let go.
    assert.deepEqual(decoder.decoded.slice(0, 4), [0, 1, 2, 3]);
    assert.ok(decoder.frames.slice(0, 4).every((frame) => frame.closed));
    assert.deepEqual(imageFrameSpans(ref, 0.2), {
      current: { start: ends[1], end: ends[2] },
      next: { start: ends[2], end: ends[3] },
    });
    assert.deepEqual(imageFrameSpans(ref, 0.3), {
      current: { start: ends[2], end: ends[3] },
      next: { start: 0, end: ends[0] },
    });
  });

  it("decodes by the name's type when the blob has none", async () => {
    const ref = media("loop.webp");
    serve({ [ref.previewUrl]: new Blob([new Uint8Array([1, 2])]) });
    fakeDecoder({ durations: [100_000, 100_000] });
    assert.equal(await imageAnimationSeconds(ref), 0.2);
    assert.equal(FakeDecoder.created[0].type, "image/webp");
  });

  it("decodes a frame on demand and notifies when it is ready", async () => {
    const { ref, decoder } = await loadAnimated([250_000, 250_000, 250_000]);
    const frame0 = decoder.frame(0);
    assert.ok(frame0 && !frame0.closed);
    const frame = imageFrameAt(ref, 0);
    assert.equal(frame?.image, frame0);
    assert.equal(frame?.width, 320);
    assert.equal(frame?.height, 240);

    const notified = nextNotification();
    // Frame 1 hasn't been decoded yet, so frame 0 stands in.
    assert.equal(imageFrameAt(ref, 0.3)?.image, frame0);
    await notified;
    const frame1 = decoder.frame(1);
    assert.ok(frame1);
    assert.equal(imageFrameAt(ref, 0.3)?.image, frame1);
    // Frame 0 is still kept, so showing frame 1 doesn't close it.
    assert.equal(frame0.closed, false);
  });

  it("draws nothing before its first frame decodes", async () => {
    const ref = media("first.gif");
    serve({ [ref.previewUrl]: gifBlob() });
    fakeDecoder({ durations: [250_000, 250_000] });
    assert.equal(await imageAnimationSeconds(ref), 0.5);
    const notified = nextNotification();
    assert.equal(imageFrameAt(ref, 0), undefined);
    await notified;
    assert.equal(imageFrameAt(ref, 0)?.image, FakeDecoder.created[0].frame(0));
  });

  it("decodes a frame once while it is pending", async () => {
    const { ref, decoder } = await loadAnimated([250_000, 250_000]);
    let release = () => {};
    decoder.hold = new Promise((resolve) => {
      release = resolve;
    });
    assert.equal(imageFrameAt(ref, 0)?.image, decoder.frame(0));
    const before = decoder.decoded.length;
    assert.equal(imageFrameAt(ref, 0.3)?.image, decoder.frame(0));
    assert.equal(imageFrameAt(ref, 0.4)?.image, decoder.frame(0));
    const loading = loadImageFrame(ref, 0.3);
    release();
    await loading;
    assert.deepEqual(decoder.decoded.slice(before), [1]);
    assert.equal(imageFrameAt(ref, 0.3)?.image, decoder.frame(1));
  });

  it("retries a frame that failed to decode, without notifying", async () => {
    const { ref, decoder } = await loadAnimated([250_000, 250_000]);
    decoder.failDecodes.add(1);
    const before = decoder.decoded.length;
    let notifications = 0;
    const unsubscribe = subscribeImageMedia(() => {
      notifications += 1;
    });
    try {
      assert.equal(imageFrameAt(ref, 0.3), undefined);
      await loadImageFrame(ref, 0.3);
      assert.equal(notifications, 0);

      decoder.failDecodes.clear();
      await loadImageFrame(ref, 0.3);
      assert.equal(imageFrameAt(ref, 0.3)?.image, decoder.frame(1));
      // The failed decode, then the retry.
      assert.deepEqual(decoder.decoded.slice(before), [1, 1]);
    } finally {
      unsubscribe();
    }
  });

  it("keeps the 16 frames used last, closing the rest", async () => {
    const { ref, decoder } = await loadAnimated(Array(20).fill(250_000));
    const at = (index: number) => index * 0.25;
    assert.equal(imageFrameAt(ref, at(0))?.image, decoder.frame(0));

    for (let index = 1; index <= 16; index++) {
      await loadImageFrame(ref, at(index));
    }
    // Frame 0 dropped out but is still shown, so it stays open.
    assert.equal(decoder.frame(0)?.closed, false);
    await loadImageFrame(ref, at(17));
    assert.equal(decoder.frame(1)?.closed, true);

    // Showing another frame lets go of the dropped one shown before.
    assert.equal(imageFrameAt(ref, at(2))?.image, decoder.frame(2));
    assert.equal(decoder.frame(0)?.closed, true);

    // Drawing frame 2 made it the newest, so frame 3 goes next.
    await loadImageFrame(ref, at(18));
    assert.equal(decoder.frame(3)?.closed, true);
    assert.equal(decoder.frame(2)?.closed, false);
  });
});

describe("Lottie animations", () => {
  const data = { fr: 30, ip: 0, op: 60, w: 100.4, h: 50, layers: [] };
  let blankCanvas = false;
  let shownFrames: number[] = [];

  function fakeCanvas() {
    return {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage() {} }),
      toDataURL: () =>
        blankCanvas ? "data:," : `data:image/png;base64,${btoa("png")}`,
    };
  }

  beforeEach(() => {
    blankCanvas = false;
    shownFrames = [];
    stubGlobal("document", { createElement: fakeCanvas });
    stubGlobal("fakeLottie", {
      loadAnimation: () => ({
        isLoaded: true,
        addEventListener() {},
        goToAndStop(frame: number) {
          shownFrames.push(frame);
        },
      }),
    });
  });

  function lottie(name = "wave.json") {
    const ref = media(name);
    serve({ [ref.previewUrl]: JSON.stringify(data) });
    return ref;
  }

  it("has the animation's length and draws its frames", async () => {
    const ref = lottie();
    assert.equal(await imageAnimationSeconds(ref), 2);
    const frame = imageFrameAt(ref, 0.5);
    assert.ok(frame);
    assert.equal(frame.width, 100);
    assert.equal(frame.height, 50);
    assert.deepEqual(shownFrames, [15]);
    await loadImageFrame(ref, 1);
    assert.deepEqual(shownFrames, [15]);
  });

  it("spans one frame at its frame rate, looping past its end", async () => {
    const ref = lottie();
    await loadImageFrame(ref, 0);
    assert.deepEqual(imageFrameSpans(ref, 0.5), {
      current: { start: 15 / 30, end: 16 / 30 },
      next: { start: 16 / 30, end: 17 / 30 },
    });
    assert.deepEqual(imageFrameSpans(ref, 1.99), {
      current: { start: 59 / 30, end: 60 / 30 },
      next: { start: 0, end: 1 / 30 },
    });
  });

  it("captures a frame as a PNG object URL", async () => {
    const ref = lottie();
    const url = await lottieThumbnailUrl(ref, 1);
    assert.match(url, /^blob:/);
    assert.deepEqual(shownFrames, [30]);
  });

  it("describes its size, length and middle frame", async () => {
    const ref = lottie();
    const details = await lottieMediaDetails(ref);
    assert.equal(details.width, 100);
    assert.equal(details.height, 50);
    assert.equal(details.durationSeconds, 2);
    assert.match(details.thumbnailUrl ?? "", /^blob:/);
    assert.deepEqual(shownFrames, [30]);
  });

  it("leaves out a middle frame that can't be captured", async () => {
    blankCanvas = true;
    const details = await lottieMediaDetails(lottie());
    assert.equal(details.thumbnailUrl, undefined);
    assert.equal(details.durationSeconds, 2);
  });

  it("reports why a JSON file is not a Lottie animation", async () => {
    const ref = media("session.json");
    serve({ [ref.previewUrl]: JSON.stringify({ tracks: [] }) });
    await assert.rejects(lottieThumbnailUrl(ref, 0), {
      message: "Not a Lottie animation",
    });
    assert.equal(imageFrameAt(ref, 0), undefined);
  });
});

describe("subscribeImageMedia", () => {
  it("stops notifying a listener once it unsubscribes", async () => {
    serve({});
    const calls: string[] = [];
    const unsubscribe = subscribeImageMedia(() => calls.push("first"));
    const unsubscribeSecond = subscribeImageMedia(() => calls.push("second"));
    await loadImageFrame(media("one.jpg"), 0);
    assert.deepEqual(calls, ["first", "second"]);

    unsubscribe();
    await loadImageFrame(media("two.jpg"), 0);
    assert.deepEqual(calls, ["first", "second", "second"]);
    unsubscribeSecond();
  });
});
