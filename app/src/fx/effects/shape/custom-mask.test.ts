import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { MediaItem } from "../../../media.ts";
import {
  bindShapeMask,
  getShapeImageMedia,
  getShapeImagesVersion,
  getShapeSvgUrl,
  isShapeSvgReady,
  loadShapeSvgs,
  setShapeImageMedia,
  shapeMediaPath,
  subscribeShapeImages,
} from "./custom-mask.ts";

// The module keeps loaded SVGs by media URL for the whole process, so every
// test names its own URLs.

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 2"></svg>';

function svgMedia(
  name: string,
  previewUrl: string,
  availability: MediaItem["availability"] = "ready",
): MediaItem {
  return {
    id: name,
    name,
    kind: "image",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: false,
    color: "#000",
    accent: "#fff",
    previewUrl,
    availability,
  };
}

// Fetch, blob URLs and image decoding, as the browser has them.
const bodies = new Map<string, string>();
const fetched: string[] = [];
let blobs = 0;
const decoded: string[] = [];

class FakeImage {
  src = "";
  async decode() {
    decoded.push(this.src);
  }
}

// The 2D canvas the mask is drawn on, reporting the alpha at each pixel
// as its index.
type Draw = { width: number; height: number; image: unknown };
const draws: Draw[] = [];
let hasContext = true;

class FakeCanvas {
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext(kind: string, options: { willReadFrequently?: boolean }) {
    assert.equal(kind, "2d");
    assert.equal(options.willReadFrequently, true);
    if (!hasContext) {
      return null;
    }
    const canvas = this;
    return {
      clearRect(_x: number, _y: number, width: number, height: number) {
        assert.deepEqual([width, height], [canvas.width, canvas.height]);
      },
      drawImage(
        image: unknown,
        _x: number,
        _y: number,
        width: number,
        height: number,
      ) {
        draws.push({ width, height, image });
      },
      getImageData(_x: number, _y: number, width: number, height: number) {
        const data = new Uint8ClampedArray(width * height * 4);
        for (let index = 0; index < width * height; index++) {
          data[index * 4 + 3] = index;
        }
        return { data };
      },
    };
  }
}

const saved = {
  fetch: globalThis.fetch,
  createObjectURL: URL.createObjectURL,
  Image: (globalThis as { Image?: unknown }).Image,
  OffscreenCanvas: (globalThis as { OffscreenCanvas?: unknown })
    .OffscreenCanvas,
};

beforeEach(() => {
  fetched.length = 0;
  draws.length = 0;
  hasContext = true;
  globalThis.fetch = (async (input: string) => {
    fetched.push(input);
    return { text: async () => bodies.get(input) ?? "" };
  }) as unknown as typeof fetch;
  URL.createObjectURL = (blob: Blob) => {
    assert.equal(blob.type, "image/svg+xml");
    return `blob:stretched-${++blobs}`;
  };
  Object.assign(globalThis, {
    Image: FakeImage,
    OffscreenCanvas: FakeCanvas,
  });
});

afterEach(() => {
  globalThis.fetch = saved.fetch;
  URL.createObjectURL = saved.createObjectURL;
  Object.assign(globalThis, {
    Image: saved.Image,
    OffscreenCanvas: saved.OffscreenCanvas,
  });
});

// Records the WebGL calls a mask makes.
function fakeGl(options: { noTexture?: boolean } = {}) {
  const calls: unknown[][] = [];
  let textures = 0;
  const gl = {
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_ALIGNMENT: 0x0cf5,
    ALPHA: 0x1906,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    activeTexture: (unit: number) => calls.push(["activeTexture", unit]),
    createTexture: () => {
      calls.push(["createTexture"]);
      return options.noTexture ? null : { id: ++textures };
    },
    bindTexture: (target: number, texture: unknown) =>
      calls.push(["bindTexture", target, texture]),
    pixelStorei: (name: number, value: number) =>
      calls.push(["pixelStorei", name, value]),
    texImage2D: (...args: unknown[]) => calls.push(["texImage2D", ...args]),
    texParameteri: (...args: unknown[]) =>
      calls.push(["texParameteri", ...args]),
  };
  return { gl: gl as unknown as WebGLRenderingContext, calls, raw: gl };
}

function names(calls: unknown[][]) {
  return calls.map((call) => call[0]);
}

describe("Shape ▸ Custom media", () => {
  it("counts each change to the SVG media and notifies listeners", () => {
    let heard = 0;
    const unsubscribe = subscribeShapeImages(() => heard++);
    const before = getShapeImagesVersion();
    setShapeImageMedia([svgMedia("version.svg", "mem://version")]);
    assert.equal(getShapeImagesVersion(), before + 1);
    assert.equal(heard, 1);
    assert.deepEqual(
      getShapeImageMedia().map((item) => item.id),
      ["version.svg"],
    );
    assert.equal(
      shapeMediaPath({ name: "version.svg", sourcePath: "/art/version.svg" }),
      "/art/version.svg",
    );
    setShapeImageMedia([svgMedia("version.svg", "mem://version")]);
    assert.equal(getShapeImagesVersion(), before + 1);
    unsubscribe();
    setShapeImageMedia([]);
    assert.equal(getShapeImagesVersion(), before + 2);
    assert.equal(heard, 1);
  });
});

describe("Shape ▸ Custom SVG loading", () => {
  it("loads an SVG once, stretched, and reports it once it is ready", async () => {
    bodies.set("mem://logo", SVG);
    setShapeImageMedia([svgMedia("logo.svg", "mem://logo")]);
    let heard = 0;
    const unsubscribe = subscribeShapeImages(() => heard++);

    assert.equal(getShapeSvgUrl("logo.svg"), undefined);
    assert.equal(isShapeSvgReady("logo.svg"), false);
    await loadShapeSvgs(["logo.svg"]);
    unsubscribe();

    const url = getShapeSvgUrl("logo.svg");
    assert.match(url ?? "", /^blob:stretched-\d+$/);
    assert.equal(isShapeSvgReady("logo.svg"), true);
    assert.deepEqual(fetched, ["mem://logo"]);
    assert.deepEqual(decoded.slice(-1), [url]);
    assert.equal(heard, 1);

    // Already loaded: nothing more to wait for or fetch.
    await loadShapeSvgs(["logo.svg"]);
    assert.deepEqual(fetched, ["mem://logo"]);
  });

  it("gives up on a file that isn't an SVG, without fetching it again", async () => {
    bodies.set("mem://not-svg", "<html></html>");
    setShapeImageMedia([svgMedia("broken.svg", "mem://not-svg")]);
    await loadShapeSvgs(["broken.svg"]);
    assert.equal(getShapeSvgUrl("broken.svg"), undefined);
    assert.equal(isShapeSvgReady("broken.svg"), false);
    await loadShapeSvgs(["broken.svg"]);
    assert.deepEqual(fetched, ["mem://not-svg"]);
  });

  it("gives up when the fetch fails", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    setShapeImageMedia([svgMedia("unreachable.svg", "mem://unreachable")]);
    await loadShapeSvgs(["unreachable.svg"]);
    assert.equal(isShapeSvgReady("unreachable.svg"), false);
  });

  it("loads nothing for offline, missing or unnamed media", async () => {
    setShapeImageMedia([
      svgMedia("offline.svg", "mem://offline", "offline"),
      svgMedia("no-url.svg", ""),
    ]);
    await loadShapeSvgs(["offline.svg", "no-url.svg", "unknown.svg"]);
    assert.equal(getShapeSvgUrl("offline.svg"), undefined);
    assert.equal(getShapeSvgUrl(undefined), undefined);
    assert.equal(isShapeSvgReady("no-url.svg"), false);
    assert.equal(isShapeSvgReady(undefined), false);
    assert.deepEqual(fetched, []);
  });

  it("waits for every named SVG together", async () => {
    bodies.set("mem://a", SVG);
    bodies.set("mem://b", SVG);
    setShapeImageMedia([
      svgMedia("a.svg", "mem://a"),
      svgMedia("b.svg", "mem://b"),
    ]);
    await loadShapeSvgs(new Set(["a.svg", "b.svg"]));
    assert.deepEqual(fetched.sort(), ["mem://a", "mem://b"]);
    assert.equal(isShapeSvgReady("a.svg"), true);
    assert.equal(isShapeSvgReady("b.svg"), true);
  });
});

describe("Shape ▸ Custom mask textures", () => {
  async function ready(name: string, url: string) {
    bodies.set(url, SVG);
    setShapeImageMedia([svgMedia(name, url)]);
    await loadShapeSvgs([name]);
  }

  it("binds nothing until the SVG is loaded, or for an empty box", async () => {
    setShapeImageMedia([svgMedia("later.svg", "mem://later")]);
    const { gl, calls } = fakeGl();
    assert.equal(bindShapeMask(gl, "later.svg", 4, 2, 3), false);
    assert.equal(bindShapeMask(gl, undefined, 4, 2, 3), false);
    bodies.set("mem://later", SVG);
    await loadShapeSvgs(["later.svg"]);
    assert.equal(bindShapeMask(gl, "later.svg", 0, 2, 3), false);
    assert.equal(bindShapeMask(gl, "later.svg", 4, 0.5, 3), false);
    assert.deepEqual(calls, []);
  });

  it("draws the SVG's alpha into a texture at the box size", async () => {
    await ready("mask.svg", "mem://mask");
    const { gl, calls, raw } = fakeGl();

    assert.equal(bindShapeMask(gl, "mask.svg", 3, 2, 2), true);
    assert.equal(draws.length, 1);
    assert.deepEqual([draws[0].width, draws[0].height], [3, 2]);
    assert.ok(draws[0].image instanceof FakeImage);
    assert.deepEqual(names(calls), [
      "activeTexture",
      "createTexture",
      "bindTexture",
      "pixelStorei",
      "pixelStorei",
      "texImage2D",
      "texParameteri",
      "texParameteri",
      "texParameteri",
      "texParameteri",
      "activeTexture",
    ]);
    assert.deepEqual(calls[0], ["activeTexture", raw.TEXTURE0 + 2]);
    assert.deepEqual(calls[3], ["pixelStorei", raw.UNPACK_FLIP_Y_WEBGL, 0]);
    assert.deepEqual(calls[4], ["pixelStorei", raw.UNPACK_ALIGNMENT, 1]);
    const upload = calls[5];
    assert.deepEqual(upload.slice(1, 9), [
      raw.TEXTURE_2D,
      0,
      raw.ALPHA,
      3,
      2,
      0,
      raw.ALPHA,
      raw.UNSIGNED_BYTE,
    ]);
    assert.deepEqual([...(upload[9] as Uint8Array)], [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(calls.slice(6, 10), [
      ["texParameteri", raw.TEXTURE_2D, raw.TEXTURE_WRAP_S, raw.CLAMP_TO_EDGE],
      ["texParameteri", raw.TEXTURE_2D, raw.TEXTURE_WRAP_T, raw.CLAMP_TO_EDGE],
      ["texParameteri", raw.TEXTURE_2D, raw.TEXTURE_MIN_FILTER, raw.LINEAR],
      ["texParameteri", raw.TEXTURE_2D, raw.TEXTURE_MAG_FILTER, raw.LINEAR],
    ]);
    assert.deepEqual(calls.at(-1), ["activeTexture", raw.TEXTURE0]);
  });

  it("rebinds a mask unchanged, and redraws it into the same texture when the box resizes", async () => {
    await ready("reuse.svg", "mem://reuse");
    const { gl, calls, raw } = fakeGl();
    assert.equal(bindShapeMask(gl, "reuse.svg", 2, 2, 1), true);
    const texture = calls.find((call) => call[0] === "bindTexture")?.[2];
    calls.length = 0;
    draws.length = 0;

    assert.equal(bindShapeMask(gl, "reuse.svg", 2, 2, 1), true);
    assert.deepEqual(draws, []);
    assert.deepEqual(calls, [
      ["activeTexture", raw.TEXTURE0 + 1],
      ["bindTexture", raw.TEXTURE_2D, texture],
      ["activeTexture", raw.TEXTURE0],
    ]);
    calls.length = 0;

    assert.equal(bindShapeMask(gl, "reuse.svg", 5, 1, 1), true);
    assert.equal(draws.length, 1);
    assert.ok(!names(calls).includes("createTexture"));
    assert.deepEqual(calls[1], ["bindTexture", raw.TEXTURE_2D, texture]);
    const upload = calls.find((call) => call[0] === "texImage2D");
    assert.deepEqual(upload?.slice(4, 6), [5, 1]);

    // Another context keeps masks of its own.
    const other = fakeGl();
    assert.equal(bindShapeMask(other.gl, "reuse.svg", 5, 1, 1), true);
    assert.ok(names(other.calls).includes("createTexture"));
  });

  it("redraws a mask when its SVG reloads from a new URL", async () => {
    await ready("relink.svg", "mem://relink-1");
    const { gl, calls } = fakeGl();
    assert.equal(bindShapeMask(gl, "relink.svg", 2, 2, 1), true);
    draws.length = 0;
    calls.length = 0;

    await ready("relink.svg", "mem://relink-2");
    assert.equal(bindShapeMask(gl, "relink.svg", 2, 2, 1), true);
    assert.equal(draws.length, 1);
    assert.ok(!names(calls).includes("createTexture"));
  });

  it("fails without a 2D context, leaving unit 0 active", async () => {
    await ready("no-context.svg", "mem://no-context");
    hasContext = false;
    const { gl, calls, raw } = fakeGl();
    assert.equal(bindShapeMask(gl, "no-context.svg", 2, 2, 4), false);
    assert.deepEqual(calls, [
      ["activeTexture", raw.TEXTURE0 + 4],
      ["activeTexture", raw.TEXTURE0],
    ]);
  });

  it("fails when WebGL can't create a texture, leaving unit 0 active", async () => {
    await ready("no-texture.svg", "mem://no-texture");
    const { gl, calls, raw } = fakeGl({ noTexture: true });
    assert.equal(bindShapeMask(gl, "no-texture.svg", 2, 2, 4), false);
    assert.deepEqual(calls, [
      ["activeTexture", raw.TEXTURE0 + 4],
      ["createTexture"],
      ["activeTexture", raw.TEXTURE0],
    ]);
  });
});
