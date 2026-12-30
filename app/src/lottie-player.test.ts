// openLottie draws with lottie-web into canvases, faked here.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { AnimationItem } from "lottie-web";
import {
  type LottiePlayer,
  type LottieWeb,
  lottieDrawScale,
  lottieFrameUrl,
  MAX_DRAWN_EDGE,
  openLottie,
} from "./lottie-player.ts";
import { writeZip } from "./zip-test-utils.ts";

const LOTTIE = { v: "5.7.0", fr: 30, ip: 0, op: 12, w: 64, h: 32, layers: [] };

// A canvas that remembers what was drawn into it: the work canvas holds the
// frame the fake animation last went to, and copies hold what they drew.
class FakeCanvas {
  width = 0;
  height = 0;
  shows: number | undefined;
  dataUrl: string | undefined;
  hasContext = true;
  context = {
    canvas: this,
    drawImage: (source: FakeCanvas) => {
      this.shows = source.shows;
    },
  };
  getContext(kind: string) {
    assert.equal(kind, "2d");
    return this.hasContext ? this.context : null;
  }
  toDataURL(type: string) {
    assert.equal(type, "image/png");
    return (
      this.dataUrl ?? `data:image/png;base64,${btoa(`frame ${this.shows}`)}`
    );
  }
}

let canvases: FakeCanvas[];
let nextCanvasHasContext: boolean;
const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

beforeEach(() => {
  canvases = [];
  nextCanvasHasContext = true;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement(tag: string) {
        assert.equal(tag, "canvas");
        const canvas = new FakeCanvas();
        canvas.hasContext = nextCanvasHasContext;
        canvases.push(canvas);
        return canvas;
      },
    },
  });
});

afterEach(() => {
  if (realDocument) {
    Object.defineProperty(globalThis, "document", realDocument);
  } else {
    Reflect.deleteProperty(globalThis, "document");
  }
});

type Loaded = "loaded" | "later" | "failed";

// A fake lottie-web whose animations draw their current frame number into
// the context they were given.
function fakeLottie(loaded: Loaded = "loaded") {
  const calls: {
    params?: Parameters<LottieWeb["loadAnimation"]>[0];
    seeks: [number, boolean | undefined][];
  } = { seeks: [] };
  const lottie: LottieWeb = {
    loadAnimation(params) {
      calls.params = params;
      const work = (
        params.rendererSettings.context as unknown as FakeCanvas["context"]
      ).canvas;
      const listeners = new Map<string, () => void>();
      const animation = {
        isLoaded: loaded === "loaded",
        addEventListener(name: string, listener: () => void) {
          listeners.set(name, listener);
        },
        goToAndStop(frame: number, isFrame?: boolean) {
          calls.seeks.push([frame, isFrame]);
          work.shows = frame;
        },
      };
      if (loaded !== "loaded") {
        queueMicrotask(() =>
          listeners.get(loaded === "later" ? "DOMLoaded" : "data_failed")?.(),
        );
      }
      return animation as unknown as AnimationItem;
    },
  };
  return { load: async () => lottie, calls };
}

function jsonUrl(data: unknown) {
  return `data:application/json,${encodeURIComponent(JSON.stringify(data))}`;
}

async function dotLottieUrl() {
  const bytes = await writeZip([
    {
      name: "manifest.json",
      data: JSON.stringify({ animations: [{ id: "spin" }] }),
    },
    { name: "animations/spin.json", data: JSON.stringify(LOTTIE) },
  ]);
  return `data:application/zip;base64,${Buffer.from(bytes).toString("base64")}`;
}

function shown(canvas: HTMLCanvasElement) {
  return (canvas as unknown as FakeCanvas).shows;
}

describe("openLottie", () => {
  it("draws a .json animation's frames scaled up for sharpness", async () => {
    const { load, calls } = fakeLottie();
    const player = await openLottie(jsonUrl(LOTTIE), "spin.json", load);
    assert.deepEqual(player.data, LOTTIE);
    assert.equal(player.width, 64);
    assert.equal(player.height, 32);
    const work = canvases[0];
    assert.equal(work?.width, 1920);
    assert.equal(work?.height, 960);
    assert.equal(calls.params?.renderer, "canvas");
    assert.equal(calls.params?.animationData, player.data);
    assert.equal(calls.params?.autoplay, false);
    assert.equal(calls.params?.loop, false);
    assert.deepEqual(
      { ...calls.params?.rendererSettings, context: undefined },
      { context: undefined, clearCanvas: true, dpr: 1 },
    );

    const frame = player.frame(3.7);
    assert.equal(shown(frame), 3);
    assert.equal(frame.width, 1920);
    assert.equal(frame.height, 960);
    assert.notEqual(frame, work);
    assert.deepEqual(calls.seeks, [[3, true]]);
  });

  it("keeps large animations at their own size", async () => {
    const { load } = fakeLottie();
    const big = { ...LOTTIE, w: 3840.4, h: 2160.6 };
    const player = await openLottie(jsonUrl(big), "big.json", load);
    assert.equal(player.width, 3840);
    assert.equal(player.height, 2161);
    assert.equal(canvases[0]?.width, 3840);
    assert.equal(canvases[0]?.height, 2161);
  });

  it("draws animations past the texture limit scaled down (#2439)", async () => {
    const { load } = fakeLottie();
    const huge = { ...LOTTIE, w: 16000, h: 4000 };
    const player = await openLottie(jsonUrl(huge), "huge.json", load);
    assert.equal(player.width, 16000);
    assert.equal(player.height, 4000);
    assert.equal(canvases[0]?.width, MAX_DRAWN_EDGE);
    assert.equal(canvases[0]?.height, 1024);
    const frame = player.frame(0);
    assert.equal(frame.width, MAX_DRAWN_EDGE);
    assert.equal(frame.height, 1024);
  });

  it("opens .lottie archives", async () => {
    const { load } = fakeLottie();
    const player = await openLottie(await dotLottieUrl(), "spin.lottie", load);
    assert.deepEqual(player.data, LOTTIE);
  });

  it("clamps frame indexes to the animation", async () => {
    const { load } = fakeLottie();
    const player = await openLottie(jsonUrl(LOTTIE), "spin.json", load);
    assert.equal(shown(player.frame(-5)), 0);
    assert.equal(shown(player.frame(500)), 11);
  });

  it("keeps the 8 most recently used frames", async () => {
    const { load, calls } = fakeLottie();
    const player = await openLottie(jsonUrl(LOTTIE), "spin.json", load);
    const first = player.frame(0);
    for (let index = 1; index < 8; index++) {
      player.frame(index);
    }
    // Using frame 0 again keeps it over frame 1, the next oldest.
    assert.equal(player.frame(0), first);
    assert.equal(calls.seeks.length, 8);
    player.frame(8);
    assert.equal(player.frame(0), first);
    assert.equal(calls.seeks.length, 9);
    const redrawn = player.frame(1);
    assert.equal(shown(redrawn), 1);
    assert.deepEqual(calls.seeks.at(-1), [1, true]);
    // Frame 1 was dropped, so it is drawn again, which drops frame 2.
    assert.equal(calls.seeks.length, 10);
    player.frame(2);
    assert.equal(calls.seeks.length, 11);
  });

  it("waits for an animation that loads later", async () => {
    const { load } = fakeLottie("later");
    const player = await openLottie(jsonUrl(LOTTIE), "spin.json", load);
    assert.equal(shown(player.frame(2)), 2);
  });

  it("throws when the animation fails to load", async () => {
    const { load } = fakeLottie("failed");
    await assert.rejects(openLottie(jsonUrl(LOTTIE), "spin.json", load), {
      message: "The Lottie animation failed to load.",
    });
  });

  it("throws why a file holds no animation", async () => {
    const { load, calls } = fakeLottie();
    await assert.rejects(openLottie(jsonUrl({ hello: 1 }), "a.json", load), {
      message: "Not a Lottie animation",
    });
    await assert.rejects(
      openLottie("data:application/zip,not%20a%20zip", "a.lottie", load),
      (error: Error) => error.message.length > 0,
    );
    assert.equal(calls.params, undefined);
    assert.equal(canvases.length, 0);
  });

  it("throws when 2D canvases are unavailable", async () => {
    const { load, calls } = fakeLottie();
    nextCanvasHasContext = false;
    await assert.rejects(openLottie(jsonUrl(LOTTIE), "spin.json", load), {
      message: "2D canvas is unavailable",
    });
    assert.equal(calls.params, undefined);
  });
});

describe("lottieDrawScale", () => {
  it("scales small animations up, keeps mid sizes, and caps large ones", () => {
    assert.equal(lottieDrawScale(64, 32), 30);
    assert.equal(lottieDrawScale(1920, 1080), 1);
    assert.equal(lottieDrawScale(4096, 100), 1);
    assert.equal(lottieDrawScale(8192, 8192), 0.5);
    assert.equal(lottieDrawScale(0, 0), 1920);
  });
});

describe("lottieFrameUrl", () => {
  async function player(): Promise<LottiePlayer> {
    const { load } = fakeLottie();
    return openLottie(jsonUrl(LOTTIE), "spin.json", load);
  }

  it("encodes the frame as a PNG object URL", async () => {
    const url = await lottieFrameUrl(await player(), 4);
    assert.match(url, /^blob:/);
    try {
      const blob = resolveObjectURL(url);
      assert.equal(blob?.type, "image/png");
      assert.equal(await blob?.text(), "frame 4");
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it("throws when the frame yields no image", async () => {
    const lottie = await player();
    (lottie.frame(5) as unknown as FakeCanvas).dataUrl = "data:,";
    await assert.rejects(lottieFrameUrl(lottie, 5), {
      message: "The Lottie frame could not be captured.",
    });
  });
});
