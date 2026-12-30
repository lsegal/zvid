import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { MediaAnalysisOptions } from "./web-media-types.ts";

// Decoding images and drawing Lottie frames needs a browser, so the module
// that does it is a stand-in answering what each test describes. It records
// every image it was asked about.
const FAKE_FRAMES_SOURCE = `
const fake = () => globalThis.fakeImageFrames;
export async function lottieMediaDetails(media) {
  fake().lottieCalls.push(media);
  return fake().lottie(media);
}
export async function imageAnimationSeconds(media) {
  fake().animationCalls.push(media);
  return fake().animationSeconds(media);
}
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../image-media-frames.ts") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_FRAMES_SOURCE)}`,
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
const { analyzeImageMedia, analyzeLutMedia } = await import(
  "./web-media-still.ts"
);

type ImageMediaRef = { previewUrl: string; name: string };
type LottieDetails = {
  width: number;
  height: number;
  durationSeconds: number;
  thumbnailUrl?: string;
};
type FakeImageFrames = {
  lottie(media: ImageMediaRef): Promise<LottieDetails>;
  animationSeconds(media: ImageMediaRef): Promise<number>;
  lottieCalls: ImageMediaRef[];
  animationCalls: ImageMediaRef[];
};

// An <img> that decodes to the size `imageSizes` gives its URL, and fails to
// load a URL it has no size for.
const imageSizes = new Map<string, { width: number; height: number }>();
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;

  set src(url: string) {
    const size = imageSizes.get(url);
    queueMicrotask(() => {
      if (!size) {
        this.onerror?.();
        return;
      }
      this.naturalWidth = size.width;
      this.naturalHeight = size.height;
      this.onload?.();
    });
  }
}

const globals = globalThis as unknown as Record<string, unknown> & {
  fakeImageFrames?: FakeImageFrames;
};
const savedGlobals = {
  window: globals.window,
  Image: globals.Image,
  fetch: globals.fetch,
};
let fetchResponses = new Map<string, Response>();
let frames: FakeImageFrames;

function options(
  name: string,
  overrides: Partial<MediaAnalysisOptions> = {},
): MediaAnalysisOptions {
  return {
    id: `media-${name}`,
    name,
    previewUrl: `blob:${name}`,
    palette: { color: "#123456", accent: "#abcdef" },
    sourcePath: `/media/${name}`,
    fileSizeBytes: 2048,
    lastModified: 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  imageSizes.clear();
  fetchResponses = new Map();
  frames = {
    lottie: async () => {
      throw new Error("No Lottie described");
    },
    animationSeconds: async () => 0,
    lottieCalls: [],
    animationCalls: [],
  };
  globals.fakeImageFrames = frames;
  globals.window = globalThis;
  globals.Image = FakeImage;
  globals.fetch = async (url: string) =>
    fetchResponses.get(url) ?? new Response("missing", { status: 404 });
});

afterEach(() => {
  delete globals.fakeImageFrames;
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) {
      delete globals[key];
    } else {
      globals[key] = value;
    }
  }
});

describe("analyzeImageMedia", () => {
  it("analyzes a Lottie with its player's size, length and middle frame", async () => {
    frames.lottie = async () => ({
      width: 512,
      height: 288,
      durationSeconds: 3.5,
      thumbnailUrl: "blob:lottie-frame",
    });

    const item = await analyzeImageMedia(options("intro.json"));

    assert.deepEqual(frames.lottieCalls, [
      { previewUrl: "blob:intro.json", name: "intro.json" },
    ]);
    // A Lottie is never probed as an <img>.
    assert.deepEqual(frames.animationCalls, []);
    assert.deepEqual(item, {
      id: "media-intro.json",
      name: "intro.json",
      kind: "image",
      durationSeconds: 3.5,
      width: 512,
      height: 288,
      hasAudio: false,
      hasVideo: false,
      fileSizeBytes: 2048,
      container: "Lottie",
      lastModified: 1_700_000_000_000,
      color: "#123456",
      accent: "#abcdef",
      previewUrl: "blob:intro.json",
      thumbnailUrl: "blob:lottie-frame",
      sourcePath: "/media/intro.json",
      availability: "ready",
    });
    assert.equal("lastError" in item, false);
  });

  it("recognizes a dotLottie archive by its extension", async () => {
    frames.lottie = async () => ({
      width: 100,
      height: 100,
      durationSeconds: 1,
    });

    const item = await analyzeImageMedia(options("Badge.LOTTIE"));

    assert.equal(frames.lottieCalls.length, 1);
    assert.equal(item.container, "Lottie");
    assert.equal(item.availability, "ready");
    assert.equal(item.thumbnailUrl, undefined);
  });

  it("keeps JSON that isn't a Lottie offline with the player's reason", async () => {
    frames.lottie = async () => {
      throw new Error("The archive holds no animation");
    };

    const item = await analyzeImageMedia(options("session.json"));

    assert.equal(item.kind, "image");
    assert.equal(item.availability, "offline");
    assert.equal(item.lastError, "The archive holds no animation");
    assert.equal(item.container, undefined);
    assert.equal(item.durationSeconds, 0);
    assert.equal(item.width, undefined);
    assert.equal(item.height, undefined);
    assert.equal(item.thumbnailUrl, undefined);
    // Its details survive the failed analysis.
    assert.equal(item.fileSizeBytes, 2048);
    assert.equal(item.sourcePath, "/media/session.json");
    assert.equal(item.previewUrl, "blob:session.json");
  });

  it("falls back to a generic reason when the Lottie fails with a non-Error", async () => {
    frames.lottie = () => Promise.reject("bad data");

    const item = await analyzeImageMedia(options("broken.json"));

    assert.equal(item.availability, "offline");
    assert.equal(item.lastError, "Not a Lottie animation");
  });

  it("analyzes an animated image with its size, loop length and own thumbnail", async () => {
    imageSizes.set("blob:loop.gif", { width: 320, height: 240 });
    frames.animationSeconds = async () => 2.25;

    const item = await analyzeImageMedia(options("loop.gif"));

    assert.deepEqual(frames.animationCalls, [
      { previewUrl: "blob:loop.gif", name: "loop.gif" },
    ]);
    assert.deepEqual(frames.lottieCalls, []);
    assert.equal(item.kind, "image");
    assert.equal(item.durationSeconds, 2.25);
    assert.equal(item.width, 320);
    assert.equal(item.height, 240);
    assert.equal(item.container, "GIF");
    assert.equal(item.thumbnailUrl, "blob:loop.gif");
    assert.equal(item.availability, "ready");
    assert.equal("lastError" in item, false);
  });

  it("gives a still image no length", async () => {
    imageSizes.set("blob:photo.jpg", { width: 1920, height: 1080 });

    const item = await analyzeImageMedia(options("photo.jpg"));

    assert.equal(item.durationSeconds, 0);
    assert.equal(item.container, "JPEG");
    assert.equal(item.width, 1920);
    assert.equal(item.availability, "ready");
  });

  it("keeps an image that won't decode offline without reading its animation", async () => {
    const item = await analyzeImageMedia(options("corrupt.png"));

    assert.deepEqual(frames.animationCalls, []);
    assert.equal(item.availability, "offline");
    assert.equal(item.lastError, "Not an image or unsupported format");
    assert.equal(item.durationSeconds, 0);
    assert.equal(item.thumbnailUrl, undefined);
    assert.equal(item.container, "PNG");
  });

  it("names no container for an image type it doesn't know", async () => {
    imageSizes.set("blob:scan.bmp", { width: 10, height: 10 });

    const item = await analyzeImageMedia(options("scan.bmp"));

    assert.equal(item.container, undefined);
    assert.equal(item.availability, "ready");
  });
});

describe("analyzeLutMedia", () => {
  it("analyzes a valid .cube LUT as ready", async () => {
    fetchResponses.set(
      "blob:look.cube",
      new Response(
        "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
      ),
    );

    const item = await analyzeLutMedia(options("look.cube"));

    assert.equal(item.kind, "lut");
    assert.equal(item.container, "Cube LUT");
    assert.equal(item.availability, "ready");
    assert.equal(item.durationSeconds, 0);
    assert.equal("lastError" in item, false);
  });

  it("keeps a LUT that can't be read offline with the reason", async () => {
    const item = await analyzeLutMedia(options("missing.cube"));

    assert.equal(item.kind, "lut");
    assert.equal(item.availability, "offline");
    assert.equal(
      item.lastError,
      "Not a valid .cube LUT: The file could not be read (404).",
    );
    assert.equal(item.fileSizeBytes, 2048);
  });

  it("reports a non-Error failure as text", async () => {
    globals.fetch = () => Promise.reject("network down");

    const item = await analyzeLutMedia(options("look.cube"));

    assert.equal(item.lastError, "Not a valid .cube LUT: network down");
  });
});
