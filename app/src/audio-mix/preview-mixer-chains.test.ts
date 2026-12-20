/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { gainStageAt } from "../fx/effects/gain/processor.ts";
import type { ChainMessage } from "./chain-node.ts";
import { TEST_PROCESSORS } from "./chain-test-utils.ts";
import {
  ChainWorklet,
  MixChains,
  type MixVoice,
  mixTailSeconds,
} from "./preview-mixer-chains.ts";
import { DEFAULT_TIME_SIGNATURE } from "./processor.ts";
import type { AudioMix, AudioMixBus, AudioMixClip } from "./resolve.ts";

class FakeWorkletNode {
  static made: FakeWorkletNode[] = [];
  readonly messages: ChainMessage[] = [];
  readonly port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: ChainMessage) => {
      this.messages.push(message);
    },
  };
  connections: unknown[] = [];
  disconnects = 0;

  constructor() {
    FakeWorkletNode.made.push(this);
  }

  connect(node: unknown) {
    this.connections.push(node);
  }

  disconnect() {
    this.disconnects += 1;
    this.connections = [];
  }
}

type FakeParam = {
  value: number;
  scheduled: Array<[number, number, number]>;
  cancelled: number[];
  setTargetAtTime(value: number, time: number, constant: number): void;
  cancelScheduledValues(time: number): void;
};

function fakeParam(value: number): FakeParam {
  return {
    value,
    scheduled: [],
    cancelled: [],
    setTargetAtTime(target, time, constant) {
      this.scheduled.push([target, time, constant]);
    },
    cancelScheduledValues(time) {
      this.cancelled.push(time);
    },
  };
}

function fakeGain(value = 1) {
  return {
    gain: fakeParam(value),
    connections: [] as unknown[],
    connect(node: unknown) {
      this.connections.push(node);
    },
    disconnect() {
      this.connections = [];
    },
  };
}

function fakeContext() {
  return { currentTime: 0, sampleRate: 48_000 };
}

function mixWith(buses: AudioMixBus[]): AudioMix {
  return {
    clips: [],
    buses,
    master: [],
    masterAmplitude: 1,
    fromSourceTracks: false,
    bpm: 120,
    signature: DEFAULT_TIME_SIGNATURE,
  };
}

function clip(busId: string, amplitude: number): AudioMixClip {
  return {
    id: "clip",
    busId,
    hasGain: true,
    stages: [gainStageAt(amplitude)],
  } as unknown as AudioMixClip;
}

describe("preview mixer chains", () => {
  const originalNode = globalThis.AudioWorkletNode;

  beforeEach(() => {
    FakeWorkletNode.made = [];
    globalThis.AudioWorkletNode =
      FakeWorkletNode as unknown as typeof AudioWorkletNode;
  });

  afterEach(() => {
    globalThis.AudioWorkletNode = originalNode;
  });

  function chains(mix: { current: AudioMix }) {
    const context = fakeContext();
    const output = fakeGain();
    const made = new MixChains(
      context as unknown as AudioContext,
      TEST_PROCESSORS,
      { mix: () => mix.current, timing: () => null, voiceChains: () => [] },
      output as unknown as AudioNode,
    );
    return { made, context };
  }

  it("reports no tail without a timing", () => {
    assert.equal(mixTailSeconds(null, 48_000), 0);
    assert.equal(
      mixTailSeconds(
        { clipDelayFrames: new Map(), latencyFrames: 4800, tailSeconds: 1 },
        48_000,
      ),
      1.1,
    );
  });

  it("gives up on the chains when the worklet module fails to load", async () => {
    const warn = mock.method(console, "warn", () => {});
    let settled = 0;
    const worklet = new ChainWorklet("chain.js", () => {
      settled += 1;
    });
    const failure = new Error("no worklet");
    const context = {
      audioWorklet: { addModule: () => Promise.reject(failure) },
    } as unknown as AudioContext;
    try {
      assert.equal(worklet.runs(true, context), false);
      assert.equal(worklet.loading, true);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(settled, 1);
      assert.equal(worklet.loading, false);
      assert.equal(warn.mock.callCount(), 1);
      assert.deepEqual(warn.mock.calls[0]?.arguments, [
        "The preview plays audio without its effects.",
        failure,
      ]);
      // A failed worklet is not loaded again.
      assert.equal(worklet.runs(true, context), false);
      assert.equal(settled, 1);
    } finally {
      warn.mock.restore();
    }
  });

  it("tells the chains the timeline stopped where it is on pause", () => {
    const { made, context } = chains({ current: mixWith([]) });
    const master = FakeWorkletNode.made[0];
    assert.ok(master);
    // Nothing to stop before the chains know where the timeline is.
    made.pause();
    assert.deepEqual(master.messages, []);

    made.syncTransport(2, true);
    context.currentTime = 1.5;
    made.pause();
    assert.deepEqual(master.messages.at(-1), {
      type: "transport",
      contextTime: 1.5,
      timelineSeconds: 3.5,
      rate: 0,
    });
  });

  it("drops a bus the mix no longer has", () => {
    const mix = { current: mixWith([{ id: "a", stages: [] }]) };
    const { made } = chains(mix);
    const gain = fakeGain();
    assert.equal(
      made.connectVoice(gain as unknown as GainNode, clip("a", 0.5)),
      null,
    );
    const bus = FakeWorkletNode.made[1];
    assert.ok(bus);
    assert.deepEqual(gain.connections, [bus]);

    mix.current = mixWith([]);
    made.configureAll();
    assert.equal(bus.disconnects, 1);

    // The bus is made anew when a voice needs it again.
    made.connectVoice(fakeGain() as unknown as GainNode, clip("a", 0.5));
    assert.equal(FakeWorkletNode.made.length, 3);
  });

  it("ramps a chainless voice's gain to its clip's new amplitude", () => {
    const { made, context } = chains({
      current: mixWith([{ id: "a", stages: [] }]),
    });
    context.currentTime = 2;
    const gain = fakeGain(0.5);
    const voice = {
      gain,
      chain: null,
      retireAt: null,
    } as unknown as MixVoice;
    made.retune(voice, clip("a", 0.25), 0);
    assert.equal(voice.chain, null);
    assert.deepEqual(gain.gain.cancelled, [2]);
    assert.equal(gain.gain.scheduled.length, 1);
    const [target, time] = gain.gain.scheduled[0] ?? [];
    assert.ok(Math.abs((target ?? 0) - 0.25) < 1e-9);
    assert.equal(time, 2);
  });
});
