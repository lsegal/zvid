// The readback drives WebGL.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { EffectChainRenderer, wholeTexture } from "./chain.ts";
import {
  FRAME_LEVELS,
  FrameAnalysisHub,
  type FrameSample,
  frameSampleSize,
  histogramCounts,
  MEDIA_FRAME_ID,
  PROGRAM_FRAME_ID,
  publishFrame,
  waveformCounts,
} from "./frame-analysis.ts";
import { resolveEffectChain } from "./registry.ts";

// A WebGLRenderingContext stand-in that records the framebuffer each draw
// goes to and every readPixels. Constants resolve to their own names, and
// calls it doesn't model are accepted and ignored.
function createReadbackGl() {
  let nextId = 1;
  let framebuffer: unknown = null;
  const draws: unknown[] = [];
  const reads: Array<[number, number]> = [];
  const methods: Record<string, (...args: never[]) => unknown> = {
    createTexture: () => ({ kind: "texture", id: nextId++ }),
    createFramebuffer: () => ({ kind: "framebuffer", id: nextId++ }),
    createShader: () => ({ kind: "shader", id: nextId++ }),
    createProgram: () => ({ kind: "program", id: nextId++ }),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    checkFramebufferStatus: () => "FRAMEBUFFER_COMPLETE",
    getParameter: () => 4096,
    bindFramebuffer: (_target: unknown, bound: unknown) => {
      framebuffer = bound;
    },
    drawArrays: () => {
      draws.push(framebuffer);
    },
    readPixels: (...args: never[]) => {
      const [, , width, height, , , pixels] = args as unknown as [
        number,
        number,
        number,
        number,
        unknown,
        unknown,
        Uint8Array,
      ];
      reads.push([width, height]);
      pixels.fill(128);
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
  return { gl, draws, reads };
}

function createRenderer(analysis: FrameAnalysisHub | null) {
  const fake = createReadbackGl();
  const renderer = new EffectChainRenderer(fake.gl, {} as WebGLBuffer);
  renderer.analysis = analysis;
  return { ...fake, renderer };
}

const SOURCE = wholeTexture({} as WebGLTexture);

const CONTEXT = {
  time: 0,
  clipProgress: 0,
  resolution: [1920, 1080] as [number, number],
  bottomUp: true,
};

function chain(effects: Array<[string, string, Record<string, number>]>) {
  return resolveEffectChain(
    effects.map(([id, effectName, values]) => ({
      id,
      trackId: "lane",
      effectName,
      parameters: Object.entries(values).map(([key, value]) => ({
        key,
        value: String(value),
        numericValue: value,
      })),
    })),
    "lane",
  );
}

// A hub whose clock the test moves.
function createHub() {
  const clock = { now: 0 };
  const hub = new FrameAnalysisHub({ rate: 10, now: () => clock.now });
  return { hub, clock };
}

// A `width` × `height` sample with every pixel at `rgb`, but for the
// pixels `overrides` sets by index.
function sampleOf(
  width: number,
  height: number,
  rgb: [number, number, number],
  overrides: Record<number, [number, number, number]> = {},
): FrameSample {
  const pixels = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    pixels.set([...(overrides[pixel] ?? rgb), 255], pixel * 4);
  }
  return { width, height, pixels };
}

describe("frameSampleSize", () => {
  it("reads a frame back at 256 columns, keeping its aspect", () => {
    assert.deepEqual(frameSampleSize(1920, 1080), { width: 256, height: 144 });
    assert.deepEqual(frameSampleSize(1080, 1920), { width: 256, height: 256 });
  });

  it("never reads back more than the picture has", () => {
    assert.deepEqual(frameSampleSize(100, 50), { width: 100, height: 50 });
  });
});

describe("waveformCounts", () => {
  it("bins each column's pixels at their levels, per channel", () => {
    // Column 0 is red at 255, column 1 gray at 64 but for one pixel at 0.
    const sample = sampleOf(2, 3, [0, 0, 0], {
      0: [255, 0, 0],
      2: [255, 0, 0],
      4: [255, 0, 0],
      1: [64, 64, 64],
      3: [64, 64, 64],
    });
    const counts = waveformCounts(sample);
    const at = (channel: number, column: number, level: number) =>
      counts[(channel * 2 + column) * FRAME_LEVELS + level];
    assert.equal(at(0, 0, 255), 3);
    assert.equal(at(1, 0, 0), 3);
    assert.equal(at(2, 0, 0), 3);
    for (const channel of [0, 1, 2]) {
      assert.equal(at(channel, 1, 64), 2);
      assert.equal(at(channel, 1, 0), 1);
    }
    assert.equal(
      counts.reduce((sum, count) => sum + count, 0),
      3 * 2 * 3,
    );
  });
});

describe("histogramCounts", () => {
  it("counts the whole sample's pixels at each level, per channel", () => {
    const counts = histogramCounts(
      sampleOf(4, 2, [10, 20, 30], { 0: [0, 0, 0] }),
    );
    assert.equal(counts[10], 7);
    assert.equal(counts[FRAME_LEVELS + 20], 7);
    assert.equal(counts[2 * FRAME_LEVELS + 30], 7);
    assert.equal(counts[0], 1);
  });
});

describe("FrameAnalysisHub", () => {
  it("wants an effect only while something is subscribed to it", () => {
    const { hub } = createHub();
    assert.equal(hub.wants("scopes"), false);
    const unsubscribe = hub.subscribe("scopes", () => {});
    assert.equal(hub.wants("scopes"), true);
    assert.equal(hub.wants("other"), false);
    unsubscribe();
    assert.equal(hub.active, false);
    assert.equal(hub.wants("scopes"), false);
  });

  it("samples an effect at most at its rate", () => {
    const { hub, clock } = createHub();
    hub.subscribe("scopes", () => {});
    assert.equal(hub.wants("scopes"), true);
    clock.now = 50;
    assert.equal(hub.wants("scopes"), false);
    clock.now = 100;
    assert.equal(hub.wants("scopes"), true);
  });

  it("asks a paused preview for a frame when a panel subscribes", async () => {
    const { hub } = createHub();
    let requests = 0;
    const stop = hub.onFrameRequest(() => {
      requests++;
    });
    hub.subscribe("scopes", () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(requests, 1);
    stop();
  });

  it("publishes a sample to the effect's listeners alone", () => {
    const { hub } = createHub();
    const received: string[] = [];
    hub.subscribe("a", () => received.push("a"));
    hub.subscribe("b", () => received.push("b"));
    hub.publish("a", sampleOf(1, 1, [0, 0, 0]));
    assert.deepEqual(received, ["a"]);
  });
});

describe("Scopes in the effect chain", () => {
  it("is skipped without a hub, as in export, and reads nothing back", () => {
    const { renderer, draws, reads } = createRenderer(null);
    const steps = renderer.prepare(chain([["s", "Scopes", {}]]));
    assert.equal(steps.length, 0);
    assert.equal(renderer.run(SOURCE, 1920, 1080, steps, CONTEXT), SOURCE);
    assert.equal(draws.length, 0);
    assert.equal(reads.length, 0);
  });

  it("is skipped while no panel shows it", () => {
    const { hub } = createHub();
    const { renderer, reads } = createRenderer(hub);
    const steps = renderer.prepare(
      chain([
        ["c", "Colorize", { _HueOffset: 0.25 }],
        ["s", "Scopes", {}],
      ]),
    );
    assert.equal(steps.length, 1);
    renderer.run(SOURCE, 1920, 1080, steps, CONTEXT);
    assert.equal(reads.length, 0);
  });

  it("reads back the picture at its position, leaving it unchanged", () => {
    const { hub } = createHub();
    const samples: FrameSample[] = [];
    hub.subscribe("s", (sample) => samples.push(sample));
    const { renderer, draws, reads } = createRenderer(hub);
    const withScopes = renderer.prepare(
      chain([
        ["c", "Colorize", { _HueOffset: 0.25 }],
        ["s", "Scopes", {}],
      ]),
    );
    const output = renderer.run(SOURCE, 1920, 1080, withScopes, CONTEXT);

    assert.deepEqual(reads, [[256, 144]]);
    assert.equal(samples.length, 1);
    assert.equal(samples[0].width, 256);
    assert.equal(samples[0].pixels.length, 256 * 144 * 4);
    // Colorize draws, then the readback; the result is Colorize's.
    assert.equal(draws.length, 2);
    assert.notEqual(output, SOURCE);
    assert.notEqual(draws[1], draws[0]);
  });

  it("keeps the passes around it from merging across it", () => {
    const { hub } = createHub();
    hub.subscribe("s", () => {});
    const { renderer } = createRenderer(hub);
    const steps = renderer.prepare(
      chain([
        ["a", "Colorize", { _HueOffset: 0.25 }],
        ["s", "Scopes", {}],
        ["b", "Colorize", { _HueOffset: -0.25 }],
      ]),
    );
    assert.deepEqual(
      steps.map((step) => step.analysis ?? step.compiled.pass.effectName),
      ["Colorize", "s", "Colorize"],
    );
  });

  it("copies its input to the screen when it is last on the way there", () => {
    const { hub } = createHub();
    hub.subscribe("s", () => {});
    const { renderer, draws, reads } = createRenderer(hub);
    const steps = renderer.prepare(chain([["s", "Scopes", {}]]));
    renderer.run(SOURCE, 1920, 1080, steps, CONTEXT, "screen");
    assert.equal(reads.length, 1);
    assert.equal(draws.length, 2);
    assert.equal(draws[1], null);
  });
});

describe("Levels in the effect chain", () => {
  it("reads back the picture reaching it, then grades it", () => {
    const { hub } = createHub();
    const samples: FrameSample[] = [];
    hub.subscribe("levels", (sample) => samples.push(sample));
    const { renderer, draws, reads } = createRenderer(hub);
    const steps = renderer.prepare(
      chain([
        ["c", "Colorize", { _HueOffset: 0.25 }],
        ["levels", "Levels", { GainY: 2 }],
      ]),
    );
    assert.deepEqual(
      steps.map((step) => step.analysis ?? step.compiled.pass.effectName),
      ["Colorize", "levels", "Levels"],
    );
    renderer.run(SOURCE, 1920, 1080, steps, CONTEXT);
    assert.deepEqual(reads, [[256, 144]]);
    assert.equal(samples.length, 1);
    // Colorize, the readback, then Levels.
    assert.equal(draws.length, 3);
  });

  it("grades into a different target than the one it reads", () => {
    const { hub } = createHub();
    hub.subscribe("levels", () => {});
    const { renderer, draws } = createRenderer(hub);
    const steps = renderer.prepare(
      chain([
        ["c", "Colorize", { _HueOffset: 0.25 }],
        ["levels", "Levels", { GainY: 2 }],
        ["d", "Colorize", { _HueOffset: -0.25 }],
      ]),
    );
    renderer.run(SOURCE, 1920, 1080, steps, CONTEXT);
    // Colorize, the readback, Levels, then the second Colorize. Levels reads
    // Colorize's target, so drawing into it too would leave the frame
    // ungraded.
    assert.equal(draws.length, 4);
    assert.notEqual(draws[2], draws[0]);
    assert.notEqual(draws[3], draws[2]);
  });

  it("still reads back its input at its defaults, where it draws nothing", () => {
    const { hub } = createHub();
    hub.subscribe("levels", () => {});
    const { renderer } = createRenderer(hub);
    const steps = renderer.prepare(chain([["levels", "Levels", {}]]));
    assert.deepEqual(
      steps.map((step) => step.analysis ?? step.compiled.pass.effectName),
      ["levels"],
    );
  });

  it("reads nothing back while no panel shows it, or without a hub", () => {
    const { hub } = createHub();
    const effects = chain([
      ["c", "Colorize", { _HueOffset: 0.25 }],
      ["levels", "Levels", { GainY: 2 }],
    ]);
    for (const analysis of [hub, null]) {
      const { renderer, reads } = createRenderer(analysis);
      const steps = renderer.prepare(effects);
      assert.ok(steps.every((step) => step.analysis === undefined));
      renderer.run(SOURCE, 1920, 1080, steps, CONTEXT);
      assert.equal(reads.length, 0);
    }
  });
});

// A 2D context stand-in for `publishFrame`'s readback canvas. Each row of
// what it reads back has every byte at the row's index plus one, so a test
// can tell the rows apart; `fail` makes drawing throw, as a cross-origin
// picture does.
function createReadbackContext() {
  const canvas = { width: 0, height: 0 };
  const draws: Array<{ source: unknown; width: number; height: number }> = [];
  const context = {
    canvas,
    draws,
    fail: false,
    drawImage(source: unknown, _x: number, _y: number, w: number, h: number) {
      if (context.fail) {
        throw new DOMException("tainted", "SecurityError");
      }
      draws.push({ source, width: w, height: h });
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) {
        data.fill(row + 1, row * w * 4, (row + 1) * w * 4);
      }
      return { data };
    },
  };
  return context;
}

describe("publishFrame", () => {
  const readback = createReadbackContext();
  const contextOptions: unknown[] = [];
  let context: typeof readback | null = null;
  const globals = globalThis as { document?: unknown };
  const previousDocument = globals.document;
  globals.document = {
    createElement: (tag: string) => {
      assert.equal(tag, "canvas");
      return {
        getContext: (kind: string, options: unknown) => {
          assert.equal(kind, "2d");
          contextOptions.push(options);
          return context;
        },
      };
    },
  };
  after(() => {
    globals.document = previousDocument;
  });

  const canvasOf = (width: number, height: number) =>
    ({ width, height }) as HTMLCanvasElement;

  function subscribed(id: string) {
    const { hub, clock } = createHub();
    const samples: FrameSample[] = [];
    hub.subscribe(id, (sample) => samples.push(sample));
    return { hub, clock, samples };
  }

  it("does nothing without a hub or while nothing is subscribed", () => {
    publishFrame(null, PROGRAM_FRAME_ID, canvasOf(4, 4));
    publishFrame(createHub().hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    // A hub busy with another id doesn't want this one.
    const { hub } = createHub();
    const samples: FrameSample[] = [];
    hub.subscribe("other", (sample) => samples.push(sample));
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    assert.equal(contextOptions.length, 0);
    assert.equal(samples.length, 0);
  });

  it("publishes nothing when no 2D context is available, and asks again", () => {
    const first = subscribed(PROGRAM_FRAME_ID);
    publishFrame(first.hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    assert.equal(first.samples.length, 0);
    assert.deepEqual(contextOptions, [{ willReadFrequently: true }]);
    // The failed context isn't kept, so the next frame tries again.
    context = readback;
    const second = subscribed(PROGRAM_FRAME_ID);
    publishFrame(second.hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    assert.equal(contextOptions.length, 2);
    assert.equal(second.samples.length, 1);
  });

  it("reads a canvas back at sample size, bottom row first", () => {
    const { hub, samples } = subscribed(PROGRAM_FRAME_ID);
    const source = canvasOf(2, 3);
    readback.draws.length = 0;
    publishFrame(hub, PROGRAM_FRAME_ID, source);
    assert.deepEqual(readback.draws, [{ source, width: 2, height: 3 }]);
    assert.deepEqual(
      { width: readback.canvas.width, height: readback.canvas.height },
      { width: 2, height: 3 },
    );
    assert.equal(samples.length, 1);
    const [sample] = samples;
    assert.equal(sample.width, 2);
    assert.equal(sample.height, 3);
    // Rows 3, 2, 1 of the 2D readback (top first) land bottom-up.
    assert.deepEqual(
      [...sample.pixels],
      [3, 2, 1].flatMap((level) => new Array(2 * 4).fill(level)),
    );
    // The context is made once and reused.
    assert.equal(contextOptions.length, 2);
  });

  it("reads a large picture back at a reduced size", () => {
    const { hub, samples } = subscribed(PROGRAM_FRAME_ID);
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(1920, 1080));
    assert.equal(samples[0].width, 256);
    assert.equal(samples[0].height, 144);
    assert.equal(samples[0].pixels.length, 256 * 144 * 4);
  });

  it("sizes a video by its frame, and skips one without a frame yet", () => {
    const { hub, clock, samples } = subscribed(MEDIA_FRAME_ID);
    const video = { videoWidth: 0, videoHeight: 0, width: 640, height: 360 };
    publishFrame(hub, MEDIA_FRAME_ID, video as unknown as HTMLVideoElement);
    assert.equal(samples.length, 0);
    video.videoWidth = 4;
    video.videoHeight = 2;
    clock.now = 1000;
    publishFrame(hub, MEDIA_FRAME_ID, video as unknown as HTMLVideoElement);
    assert.equal(samples.length, 1);
    assert.equal(samples[0].width, 4);
    assert.equal(samples[0].height, 2);
  });

  it("skips an empty canvas without taking the hub's sample", () => {
    const { hub, samples } = subscribed(PROGRAM_FRAME_ID);
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(0, 10));
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(10, 0));
    assert.equal(samples.length, 0);
    // The skipped frames didn't use up the sample that's due.
    assert.equal(hub.wants(PROGRAM_FRAME_ID), true);
  });

  it("publishes at most at the hub's rate", () => {
    const { hub, clock, samples } = subscribed(PROGRAM_FRAME_ID);
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    clock.now = 50;
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    assert.equal(samples.length, 1);
    clock.now = 100;
    publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    assert.equal(samples.length, 2);
  });

  it("publishes nothing for a picture that can't be read back", () => {
    const { hub, samples } = subscribed(PROGRAM_FRAME_ID);
    readback.fail = true;
    try {
      publishFrame(hub, PROGRAM_FRAME_ID, canvasOf(4, 4));
    } finally {
      readback.fail = false;
    }
    assert.equal(samples.length, 0);
  });
});
