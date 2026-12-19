import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DecodedAudio } from "./audio-mix/mix.ts";
import type { SynthClip } from "./audio-mix/synth.ts";
import { DEFAULT_SYNTH_PARAMS } from "./midi-clip.ts";
import type { SynthWaveformRequest } from "./synth-waveform.worker.ts";
import {
  SYNTH_WAVEFORM_SAMPLE_RATE,
  SynthWaveformLoader,
  sharedSynthWaveformLoader,
} from "./synth-waveform-loader.ts";
import { peaksOfChannels } from "./waveform-peaks.ts";

const SYNTH: SynthClip = {
  notes: [{ pitch: 60, start: 0, length: 1, velocity: 100 }],
  instrument: { kind: "synth", params: DEFAULT_SYNTH_PARAMS },
  durationSeconds: 1,
};

// A second of a half-level square at `sampleRate`.
function squareAudio(sampleRate: number): DecodedAudio {
  const channel = new Float32Array(sampleRate).map((_, index) =>
    index % 2 ? 0.5 : -0.5,
  );
  return { sampleRate, channels: [channel] };
}

// Answers like synth-waveform.worker.ts, a task later, or fails to start
// once asked.
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { preventDefault(): void }) => void) | null = null;
  private readonly fails: boolean;
  constructor(fails = false) {
    this.fails = fails;
  }
  postMessage({ id, sampleRate, channels }: SynthWaveformRequest) {
    setTimeout(() => {
      if (this.fails) {
        this.onerror?.({ preventDefault() {} });
        return;
      }
      this.onmessage?.({
        data: { id, result: peaksOfChannels(sampleRate, channels) },
      });
    });
  }
  terminate() {}
}

// A loader whose renders are recorded, with the most of them seen running
// at once.
function loader(createWorker = () => new FakeWorker() as unknown as Worker) {
  const renders: { synth: SynthClip; bpm: number; sampleRate: number }[] = [];
  let running = 0;
  const seen = { concurrent: 0 };
  const instance = new SynthWaveformLoader(async (synth, bpm, sampleRate) => {
    renders.push({ synth, bpm, sampleRate });
    running += 1;
    seen.concurrent = Math.max(seen.concurrent, running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    running -= 1;
    return squareAudio(sampleRate);
  }, createWorker);
  return { instance, renders, seen };
}

describe("SynthWaveformLoader", () => {
  it("renders a performance once into peaks, at export's rate", async () => {
    const { instance, renders } = loader();
    const first = instance.load("synth:a:1", SYNTH, 120);
    assert.equal(instance.load("synth:a:1", SYNTH, 120), first);
    const result = await first;
    assert.equal(result.status, "ready");
    if (result.status === "ready") {
      assert.ok(Math.abs(result.peaks.durationSeconds - 1) < 1e-6);
      assert.equal(Math.max(...result.peaks.max), 0.5);
      assert.equal(Math.min(...result.peaks.min), -0.5);
    }
    assert.deepEqual(renders, [
      { synth: SYNTH, bpm: 120, sampleRate: SYNTH_WAVEFORM_SAMPLE_RATE },
    ]);
    await instance.load("synth:a:1", SYNTH, 120);
    assert.equal(renders.length, 1);
  });

  it("renders a changed performance again, one clip at a time", async () => {
    const { instance, renders, seen } = loader();
    await Promise.all([
      instance.load("synth:a:1", SYNTH, 120),
      instance.load("synth:a:2", SYNTH, 120),
      instance.load("synth:b:1", SYNTH, 120),
    ]);
    assert.equal(renders.length, 3);
    assert.equal(seen.concurrent, 1);
  });

  it("does not keep a failed render", async () => {
    let fail = true;
    const instance = new SynthWaveformLoader(
      async (_synth, _bpm, sampleRate) => {
        if (fail) {
          throw new Error("Sample fetch failed");
        }
        return squareAudio(sampleRate);
      },
      () => new FakeWorker() as unknown as Worker,
    );
    await assert.rejects(instance.load("synth:a:1", SYNTH, 120));
    fail = false;
    assert.equal(
      (await instance.load("synth:a:1", SYNTH, 120)).status,
      "ready",
    );
  });

  it("draws no waveform and renders nothing without workers", async () => {
    const { instance, renders } = loader(() => {
      throw new Error("Workers are disabled");
    });
    const result = await instance.load("synth:a:1", SYNTH, 120);
    assert.deepEqual(result, { status: "no-audio" });
    assert.equal(renders.length, 0);
  });

  it("draws no waveform when the worker fails to start", async () => {
    const { instance } = loader(
      () => new FakeWorker(true) as unknown as Worker,
    );
    const result = await instance.load("synth:a:1", SYNTH, 120);
    assert.deepEqual(result, { status: "no-audio" });
  });
});

describe("SynthWaveformLoader's kept peaks", () => {
  it("drops the least recently used performance past 64", async () => {
    const { instance, renders } = loader();
    await instance.load("synth:0:1", SYNTH, 120);
    for (let index = 1; index <= 64; index += 1) {
      await instance.load(`synth:${index}:1`, SYNTH, 120);
    }
    assert.equal(renders.length, 65);
    // The newest is still kept; the oldest was dropped and renders again.
    await instance.load("synth:64:1", SYNTH, 120);
    assert.equal(renders.length, 65);
    await instance.load("synth:0:1", SYNTH, 120);
    assert.equal(renders.length, 66);
  });

  it("keeps a performance used again from being dropped", async () => {
    const { instance, renders } = loader();
    await instance.load("synth:0:1", SYNTH, 120);
    await instance.load("synth:1:1", SYNTH, 120);
    // Using the first again makes the second the least recently used.
    await instance.load("synth:0:1", SYNTH, 120);
    for (let index = 2; index <= 64; index += 1) {
      await instance.load(`synth:${index}:1`, SYNTH, 120);
    }
    await instance.load("synth:0:1", SYNTH, 120);
    assert.equal(renders.length, 65);
    await instance.load("synth:1:1", SYNTH, 120);
    assert.equal(renders.length, 66);
  });
});

describe("SynthWaveformLoader's worker", () => {
  it("draws no waveform when the worker fails while a clip renders", async () => {
    let worker: FakeWorker | null = null;
    let renders = 0;
    const instance = new SynthWaveformLoader(
      async (_synth, _bpm, sampleRate) => {
        renders += 1;
        worker?.onerror?.({ preventDefault() {} });
        return squareAudio(sampleRate);
      },
      () => {
        worker = new FakeWorker();
        return worker as unknown as Worker;
      },
    );
    assert.deepEqual(await instance.load("synth:a:1", SYNTH, 120), {
      status: "no-audio",
    });
    assert.equal(renders, 1);
    // The worker stays unavailable, so later clips do not render.
    assert.deepEqual(await instance.load("synth:b:1", SYNTH, 120), {
      status: "no-audio",
    });
    assert.equal(renders, 1);
  });
});

describe("sharedSynthWaveformLoader", () => {
  it("is one loader whose worker is the module worker", async (t) => {
    const created: { url: unknown; options: unknown }[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
    t.after(() => {
      if (original) {
        Object.defineProperty(globalThis, "Worker", original);
      } else {
        Reflect.deleteProperty(globalThis, "Worker");
      }
    });
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      writable: true,
      value: class {
        constructor(url: unknown, options: unknown) {
          created.push({ url, options });
          throw new Error("Workers are disabled");
        }
      },
    });
    const shared = sharedSynthWaveformLoader();
    assert.equal(sharedSynthWaveformLoader(), shared);
    assert.deepEqual(await shared.load("synth:a:1", SYNTH, 120), {
      status: "no-audio",
    });
    assert.equal(created.length, 1);
    const [{ url, options }] = created;
    assert.ok(url instanceof URL);
    assert.ok(url.href.endsWith("/synth-waveform.worker.ts"));
    assert.deepEqual(options, { type: "module" });
  });
});
