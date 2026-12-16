import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";
import {
  decodeWaveformPeaks,
  getPeakRange,
  PEAK_BUCKETS_PER_SECOND,
  PeakAccumulator,
  peaksOfChannels,
  type WaveformPeaks,
} from "./waveform-peaks.ts";

// decodeWaveformPeaks imports mediabunny, which decodes through WebCodecs.
// This stand-in forwards each export to the test's fake, set per test.
const FAKE_MEDIABUNNY_SOURCE = [
  "export const ALL_FORMATS = ['fake-format'];",
  "export class BlobSource { constructor(blob) { this.blob = blob; } }",
  "export class Input { constructor(options) { return globalThis.fakeMediabunny.input(options); } }",
  "export class AudioSampleSink { constructor(track) { return globalThis.fakeMediabunny.sink(track); } }",
].join("\n");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "mediabunny") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_MEDIABUNNY_SOURCE)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

type FakeSample = {
  timestamp: number;
  sampleRate: number;
  numberOfFrames: number;
  numberOfChannels: number;
  planes: number[][];
  closed: boolean;
  copyTo(destination: Float32Array, options: { planeIndex: number }): void;
  close(): void;
};

function sample(
  timestamp: number,
  sampleRate: number,
  planes: number[][],
): FakeSample {
  return {
    timestamp,
    sampleRate,
    numberOfFrames: planes[0]?.length ?? 0,
    numberOfChannels: planes.length,
    planes,
    closed: false,
    copyTo(destination, { planeIndex }) {
      destination.set(this.planes[planeIndex] ?? []);
    },
    close() {
      this.closed = true;
    },
  };
}

type FakeTrack = {
  decodable: boolean;
  duration: number;
};

type FakeOptions = {
  track?: FakeTrack | null;
  samples?: FakeSample[];
  failAfter?: number;
};

// Installs a fake mediabunny and records what decodeWaveformPeaks did with it.
function fakeMediabunny({
  track = null,
  samples = [],
  failAfter,
}: FakeOptions) {
  const record = {
    inputOptions: null as null | { formats: unknown; source: unknown },
    sinkTrack: null as unknown,
    disposed: false,
  };
  const trackObject = track && {
    canDecode: async () => track.decodable,
    computeDuration: async () => track.duration,
  };
  (globalThis as Record<string, unknown>).fakeMediabunny = {
    input(options: { formats: unknown; source: unknown }) {
      record.inputOptions = options;
      return {
        getPrimaryAudioTrack: async () => trackObject,
        dispose() {
          record.disposed = true;
        },
      };
    },
    sink(sinkTrack: unknown) {
      record.sinkTrack = sinkTrack;
      return {
        async *samples() {
          for (const [index, item] of samples.entries()) {
            if (index === failAfter) {
              throw new Error("decode failed");
            }
            yield item;
          }
        },
      };
    },
  };
  return { record, trackObject };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).fakeMediabunny;
});

function round(values: Float32Array): number[] {
  return Array.from(values, (value) => Math.round(value * 1000) / 1000);
}

describe("PeakAccumulator", () => {
  it("folds every channel's samples into min/max buckets", () => {
    const accumulator = new PeakAccumulator(2, 2);
    accumulator.add({
      timestamp: 0,
      sampleRate: 4,
      frameCount: 4,
      channels: [
        new Float32Array([0.5, -0.25, 0.1, 0.2]),
        new Float32Array([-0.5, 0.75, -0.3, 0.4]),
      ],
    });

    const peaks = accumulator.finish();
    assert.equal(peaks.bucketsPerSecond, 2);
    assert.equal(peaks.durationSeconds, 1);
    assert.deepEqual(round(peaks.min), [-0.5, -0.3]);
    assert.deepEqual(round(peaks.max), [0.75, 0.4]);
  });

  it("defaults to the shared bucket rate", () => {
    const peaks = new PeakAccumulator().finish();
    assert.equal(peaks.bucketsPerSecond, PEAK_BUCKETS_PER_SECOND);
    assert.equal(peaks.durationSeconds, 0);
    assert.equal(peaks.min.length, 0);
    assert.equal(peaks.max.length, 0);
  });

  it("ignores empty chunks and invalid sample rates", () => {
    const accumulator = new PeakAccumulator(10, 1);
    const channels = [new Float32Array([1])];
    accumulator.add({ timestamp: 0, sampleRate: 10, frameCount: 0, channels });
    accumulator.add({
      timestamp: 0,
      sampleRate: 10,
      frameCount: 1,
      channels: [],
    });
    accumulator.add({ timestamp: 0, sampleRate: 0, frameCount: 1, channels });
    accumulator.add({ timestamp: 0, sampleRate: -5, frameCount: 1, channels });

    const peaks = accumulator.finish();
    assert.equal(peaks.durationSeconds, 0);
    assert.equal(peaks.min.length, 0);
  });

  it("skips frames that land before time zero", () => {
    const accumulator = new PeakAccumulator(1, 0);
    accumulator.add({
      timestamp: -1,
      sampleRate: 1,
      frameCount: 3,
      channels: [new Float32Array([-0.9, 0.9, -0.4])],
    });

    const peaks = accumulator.finish();
    // Frame 0 sits at -1 s and is dropped; frames 1 and 2 fill buckets 0, 1.
    assert.deepEqual(round(peaks.min), [0, -0.4]);
    assert.deepEqual(round(peaks.max), [0.9, 0]);
    assert.equal(peaks.durationSeconds, 2);
  });

  it("grows past its estimate, keeping earlier buckets", () => {
    const accumulator = new PeakAccumulator(1, 0);
    accumulator.add({
      timestamp: 0,
      sampleRate: 1,
      frameCount: 1,
      channels: [new Float32Array([0.25])],
    });
    accumulator.add({
      timestamp: 5,
      sampleRate: 1,
      frameCount: 2,
      channels: [new Float32Array([-0.5, 0.5])],
    });

    const peaks = accumulator.finish();
    assert.deepEqual(round(peaks.max), [0.25, 0, 0, 0, 0, 0, 0.5]);
    assert.deepEqual(round(peaks.min), [0, 0, 0, 0, 0, -0.5, 0]);
    assert.equal(peaks.durationSeconds, 7);
  });

  it("doubles its capacity when a chunk only needs a little more", () => {
    const accumulator = new PeakAccumulator(1, 3);
    for (let second = 0; second < 6; second += 1) {
      accumulator.add({
        timestamp: second,
        sampleRate: 1,
        frameCount: 1,
        channels: [new Float32Array([second / 10])],
      });
    }

    const peaks = accumulator.finish();
    assert.deepEqual(round(peaks.max), [0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  });

  it("treats missing channel samples as silence", () => {
    const accumulator = new PeakAccumulator(1, 1);
    accumulator.add({
      timestamp: 0,
      sampleRate: 1,
      frameCount: 2,
      channels: [new Float32Array([0.5])],
    });
    assert.deepEqual(round(accumulator.finish().max), [0.5, 0]);
  });

  it("keeps the latest chunk end as the duration", () => {
    const accumulator = new PeakAccumulator(1, 0);
    const channels = [new Float32Array([0.1, 0.2])];
    accumulator.add({ timestamp: 3, sampleRate: 1, frameCount: 2, channels });
    accumulator.add({ timestamp: 0, sampleRate: 1, frameCount: 2, channels });
    assert.equal(accumulator.finish().durationSeconds, 5);
  });
});

describe("peaksOfChannels", () => {
  it("returns ready peaks for decoded channels", () => {
    const sampleRate = PEAK_BUCKETS_PER_SECOND * 2;
    const result = peaksOfChannels(sampleRate, [
      new Float32Array([0.5, -0.5, 0.25, -0.75]),
    ]);
    assert.equal(result.status, "ready");
    if (result.status !== "ready") {
      return;
    }
    assert.equal(result.peaks.durationSeconds, 4 / sampleRate);
    assert.deepEqual(round(result.peaks.min), [-0.5, -0.75]);
    assert.deepEqual(round(result.peaks.max), [0.5, 0.25]);
  });

  it("reports no audio when there are no samples", () => {
    assert.deepEqual(peaksOfChannels(48_000, []), { status: "no-audio" });
    assert.deepEqual(peaksOfChannels(48_000, [new Float32Array(0)]), {
      status: "no-audio",
    });
  });
});

describe("decodeWaveformPeaks", () => {
  const blob = new Blob(["fake media"]);

  it("reports no audio when the file has no audio track", async () => {
    const { record } = fakeMediabunny({ track: null });
    assert.deepEqual(await decodeWaveformPeaks(blob), { status: "no-audio" });
    assert.deepEqual(record.inputOptions?.formats, ["fake-format"]);
    assert.equal(
      (record.inputOptions?.source as { blob: Blob } | undefined)?.blob,
      blob,
    );
    assert.equal(record.disposed, true);
    assert.equal(record.sinkTrack, null);
  });

  it("reports no audio when the track cannot be decoded", async () => {
    const { record } = fakeMediabunny({
      track: { decodable: false, duration: 1 },
    });
    assert.deepEqual(await decodeWaveformPeaks(blob), { status: "no-audio" });
    assert.equal(record.disposed, true);
    assert.equal(record.sinkTrack, null);
  });

  it("reports no audio when the track yields no samples", async () => {
    const { record } = fakeMediabunny({
      track: { decodable: true, duration: 0 },
    });
    assert.deepEqual(await decodeWaveformPeaks(blob), { status: "no-audio" });
    assert.equal(record.disposed, true);
  });

  it("folds every decoded sample into peaks and closes each one", async () => {
    const rate = PEAK_BUCKETS_PER_SECOND;
    const samples = [
      // Stereo chunk at 0 s.
      sample(0, rate, [
        [0.5, -0.25],
        [-0.5, 0.75],
      ]),
      // A shorter stereo chunk reuses the existing buffers.
      sample(2 / rate, rate, [[0.1], [-0.1]]),
      // A mono chunk reallocates for the new channel count.
      sample(3 / rate, rate, [[0.9, -0.9]]),
      // A longer mono chunk reallocates for the larger frame count.
      sample(5 / rate, rate, [[0.2, 0.3, -0.4]]),
    ];
    const { record, trackObject } = fakeMediabunny({
      track: { decodable: true, duration: 8 / rate },
      samples,
    });

    const result = await decodeWaveformPeaks(blob);
    assert.equal(result.status, "ready");
    if (result.status !== "ready") {
      return;
    }
    assert.equal(record.sinkTrack, trackObject);
    assert.equal(result.peaks.bucketsPerSecond, rate);
    assert.ok(Math.abs(result.peaks.durationSeconds - 8 / rate) < 1e-9);
    assert.deepEqual(
      round(result.peaks.min),
      [-0.5, -0.25, -0.1, 0, -0.9, 0, 0, -0.4],
    );
    assert.deepEqual(
      round(result.peaks.max),
      [0.5, 0.75, 0.1, 0.9, 0, 0.2, 0.3, 0],
    );
    assert.ok(samples.every((item) => item.closed));
    assert.equal(record.disposed, true);
  });

  it("yields to the event loop every few chunks when asked", async () => {
    const rate = PEAK_BUCKETS_PER_SECOND;
    const samples = [0, 1, 2, 3, 4].map((index) =>
      sample(index / rate, rate, [[index / 10]]),
    );
    fakeMediabunny({
      track: { decodable: true, duration: 5 / rate },
      samples,
    });

    const realSetTimeout = globalThis.setTimeout;
    let yields = 0;
    globalThis.setTimeout = ((
      callback: () => void,
      delay?: number,
    ): ReturnType<typeof setTimeout> => {
      yields += 1;
      return realSetTimeout(callback, delay);
    }) as typeof setTimeout;
    try {
      const result = await decodeWaveformPeaks(blob, { yieldEvery: 2 });
      assert.equal(result.status, "ready");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.equal(yields, 2);
  });

  it("does not yield by default", async () => {
    const rate = PEAK_BUCKETS_PER_SECOND;
    fakeMediabunny({
      track: { decodable: true, duration: 3 / rate },
      samples: [0, 1, 2].map((index) => sample(index / rate, rate, [[0.1]])),
    });

    const realSetTimeout = globalThis.setTimeout;
    let yields = 0;
    globalThis.setTimeout = ((
      callback: () => void,
      delay?: number,
    ): ReturnType<typeof setTimeout> => {
      yields += 1;
      return realSetTimeout(callback, delay);
    }) as typeof setTimeout;
    try {
      assert.equal((await decodeWaveformPeaks(blob)).status, "ready");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.equal(yields, 0);
  });

  it("closes the sample and disposes the input when copying fails", async () => {
    const rate = PEAK_BUCKETS_PER_SECOND;
    const broken = sample(0, rate, [[0.5]]);
    broken.copyTo = () => {
      throw new Error("copy failed");
    };
    const { record } = fakeMediabunny({
      track: { decodable: true, duration: 1 / rate },
      samples: [broken],
    });

    await assert.rejects(decodeWaveformPeaks(blob), /copy failed/);
    assert.equal(broken.closed, true);
    assert.equal(record.disposed, true);
  });

  it("disposes the input when decoding fails", async () => {
    const rate = PEAK_BUCKETS_PER_SECOND;
    const first = sample(0, rate, [[0.5]]);
    const { record } = fakeMediabunny({
      track: { decodable: true, duration: 2 / rate },
      samples: [first, sample(1 / rate, rate, [[0.5]])],
      failAfter: 1,
    });

    await assert.rejects(decodeWaveformPeaks(blob), /decode failed/);
    assert.equal(first.closed, true);
    assert.equal(record.disposed, true);
  });
});

describe("getPeakRange", () => {
  const peaks: WaveformPeaks = {
    bucketsPerSecond: 10,
    durationSeconds: 0.4,
    min: new Float32Array([-0.1, -0.6, -0.3, -0.2]),
    max: new Float32Array([0.2, 0.4, 0.8, 0.1]),
  };

  it("returns the envelope of every overlapping bucket", () => {
    const range = getPeakRange(peaks, 0.1, 0.3);
    assert.ok(range);
    assert.deepEqual(
      range.map((value) => Math.round(value * 1000) / 1000),
      [-0.6, 0.8],
    );
  });

  it("covers at least one bucket for an empty or reversed range", () => {
    const range = getPeakRange(peaks, 0.25, 0.2);
    assert.ok(range);
    assert.deepEqual(
      range.map((value) => Math.round(value * 1000) / 1000),
      [-0.3, 0.8],
    );
  });

  it("clamps ranges that start before or end after the audio", () => {
    const range = getPeakRange(peaks, -1, 10);
    assert.ok(range);
    assert.deepEqual(
      range.map((value) => Math.round(value * 1000) / 1000),
      [-0.6, 0.8],
    );
  });

  it("includes zero in the envelope", () => {
    const positive: WaveformPeaks = {
      bucketsPerSecond: 1,
      durationSeconds: 1,
      min: new Float32Array([0.2]),
      max: new Float32Array([0.5]),
    };
    assert.deepEqual(
      getPeakRange(positive, 0, 1)?.map(
        (value) => Math.round(value * 1000) / 1000,
      ),
      [0, 0.5],
    );
  });

  it("returns null outside the decoded audio", () => {
    assert.equal(getPeakRange(peaks, 0.4, 0.5), null);
    assert.equal(getPeakRange(peaks, 5, 6), null);
    const empty: WaveformPeaks = {
      bucketsPerSecond: 10,
      durationSeconds: 0,
      min: new Float32Array(0),
      max: new Float32Array(0),
    };
    assert.equal(getPeakRange(empty, 0, 1), null);
  });
});
