import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { gainStageAt } from "../fx/effects/gain/processor.ts";
import { renderAudioMixOffline } from "./offline.ts";
import { DEFAULT_TIME_SIGNATURE } from "./processor.ts";
import type { AudioMix, AudioMixClip } from "./resolve.ts";

const SAMPLE_RATE = 8000;
const OPTIONS = {
  sampleRate: SAMPLE_RATE,
  numberOfChannels: 1,
  startSeconds: 0,
  length: SAMPLE_RATE,
};

function clip(overrides: Partial<AudioMixClip> = {}): AudioMixClip {
  return {
    id: "clip",
    mediaId: "media",
    startSeconds: 0,
    durationSeconds: 1,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 1,
    effects: [],
    hasGain: true,
    busId: "bus",
    amplitude: 1,
    stages: [gainStageAt(1)],
    ...overrides,
  };
}

function mixOf(...clips: AudioMixClip[]): AudioMix {
  return {
    clips,
    buses: [{ id: "bus", stages: [] }],
    master: [],
    masterAmplitude: 1,
    fromSourceTracks: false,
    bpm: 120,
    signature: DEFAULT_TIME_SIGNATURE,
  };
}

const MEDIA = [{ id: "media", previewUrl: "blob:media" }];

// A decoder that hands back one channel of a constant 0.5.
class FakeOfflineAudioContext {
  readonly sampleRate: number;

  constructor(_channels: number, _length: number, sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  async decodeAudioData(_data: ArrayBuffer) {
    const data = new Float32Array(this.sampleRate).fill(0.5);
    return {
      sampleRate: this.sampleRate,
      numberOfChannels: 1,
      getChannelData: () => data,
    };
  }
}

describe("renderAudioMixOffline", () => {
  const original = {
    fetch: globalThis.fetch,
    OfflineAudioContext: (globalThis as Record<string, unknown>)
      .OfflineAudioContext,
  };
  let fetched: string[];

  function fakeFetch(status: number) {
    globalThis.fetch = (async (url: string) => {
      fetched.push(url);
      return new Response(new ArrayBuffer(8), { status });
    }) as typeof fetch;
  }

  beforeEach(() => {
    fetched = [];
    (globalThis as Record<string, unknown>).OfflineAudioContext =
      FakeOfflineAudioContext;
  });

  afterEach(() => {
    globalThis.fetch = original.fetch;
    (globalThis as Record<string, unknown>).OfflineAudioContext =
      original.OfflineAudioContext;
  });

  it("returns null for an inaudible mix or an empty render", async () => {
    fakeFetch(200);
    assert.equal(
      await renderAudioMixOffline(
        mixOf(clip({ amplitude: 0 })),
        MEDIA,
        OPTIONS,
      ),
      null,
    );
    assert.equal(
      await renderAudioMixOffline(mixOf(clip()), MEDIA, {
        ...OPTIONS,
        length: 0,
      }),
      null,
    );
    assert.deepEqual(fetched, []);
  });

  it("returns null when no audible clip has media or a synth", async () => {
    fakeFetch(200);
    assert.equal(
      await renderAudioMixOffline(
        mixOf(clip({ mediaId: "missing" })),
        MEDIA,
        OPTIONS,
      ),
      null,
    );
    assert.deepEqual(fetched, []);
  });

  it("decodes each media once and mixes it", async () => {
    fakeFetch(200);
    const rendered = await renderAudioMixOffline(
      mixOf(clip({ id: "a" }), clip({ id: "b", startSeconds: 0.5 })),
      MEDIA,
      OPTIONS,
    );
    assert.deepEqual(fetched, ["blob:media"]);
    assert.ok(rendered);
    const [left] = rendered;
    assert.equal(left.length, SAMPLE_RATE);
    assert.ok(Math.abs(left[100]) > 0);
  });

  it("rejects when a clip's media cannot be read", async () => {
    fakeFetch(404);
    await assert.rejects(renderAudioMixOffline(mixOf(clip()), MEDIA, OPTIONS), {
      message: "Cannot read clip audio (404).",
    });
  });
});
