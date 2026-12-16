import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
  type AuditionStack,
  auditionChainSettings,
  auditionTailSeconds,
} from "./audio-mix/audition-chain.ts";
import type { MidiModulation } from "./audio-mix/midi-modulation.ts";
import {
  bendRate,
  pressureLevel,
  TIMBRE_CENTER,
  timbreCutoff,
} from "./audio-mix/note-expression.ts";
import { DEFAULT_TIME_SIGNATURE } from "./audio-mix/processor.ts";
import { noteFrequency } from "./audio-mix/synth.ts";
import { FIRST_PAD_NOTE } from "./fx/effects/drum-rack/banks.ts";
import { GAIN_EFFECT_NAME } from "./fx/effects/gain/gain.ts";
import { sourceTrackEffectTrackId } from "./fx/stack/clip-stacks.ts";
import { createEffect } from "./fx/stack/ops.ts";
import {
  AUDITION_HOLD_SECONDS,
  auditionDrumPad,
  auditionNote,
  setAuditionWorkletUrl,
  updateAuditionChains,
} from "./midi-audition.ts";
import {
  DEFAULT_GRANULAR_PARAMS,
  DEFAULT_SYNTH_PARAMS,
  type MidiInstrument,
} from "./midi-clip.ts";

// Stand-ins for the Web Audio nodes an audition builds, recording what is
// scheduled on them.

type ParamEvent = [kind: string, value: number, time: number];

class FakeParam {
  value: number;
  events: ParamEvent[] = [];
  constructor(value = 1) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number) {
    this.events.push(["set", value, time]);
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push(["ramp", value, time]);
  }
  setTargetAtTime(value: number, time: number) {
    this.events.push(["target", value, time]);
  }
  cancelScheduledValues(time: number) {
    this.events.push(["cancel", Number.NaN, time]);
  }
  targets() {
    return this.events
      .filter(([kind]) => kind === "target")
      .map(([, value]) => value);
  }
}

class FakeNode {
  readonly kind: string;
  connections: FakeNode[] = [];
  disconnected = false;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect<Node extends FakeNode>(node: Node) {
    this.connections.push(node);
    return node;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeScheduled extends FakeNode {
  starts: number[] = [];
  stops: number[] = [];
  onended: (() => void) | null = null;
  start(time = 0) {
    this.starts.push(time);
  }
  stop(time: number) {
    this.stops.push(time);
  }
  end() {
    this.onended?.();
  }
}

class FakeOscillator extends FakeScheduled {
  type = "sine";
  frequency = new FakeParam(440);
  detune = new FakeParam(0);
}

class FakeBufferSource extends FakeScheduled {
  buffer: FakeBuffer | null = null;
  loop = false;
  playbackRate = new FakeParam(1);
}

class FakeBuffer {
  readonly length: number;
  data: Float32Array | null = null;
  constructor(length: number) {
    this.length = length;
  }
  copyToChannel(samples: Float32Array) {
    this.data = samples;
  }
}

class FakeWorkletNode extends FakeNode {
  readonly options: unknown;
  readonly messages: unknown[] = [];
  readonly port = {
    postMessage: (message: unknown) => this.messages.push(message),
  };
  constructor(context: FakeContext, _name: string, options: unknown) {
    super("worklet");
    this.options = options;
    context.nodes.push(this);
  }
}

const SAMPLE_RATE = 8000;

class FakeContext {
  state = "running";
  currentTime = 0;
  readonly sampleRate = SAMPLE_RATE;
  readonly destination = new FakeNode("destination");
  readonly nodes: FakeNode[] = [];
  resumes = 0;
  suspends = 0;
  readonly modules: string[] = [];
  readonly audioWorklet = {
    addModule: async (url: string) => {
      this.modules.push(url);
    },
  };
  constructor() {
    contexts.push(this);
  }
  async resume() {
    this.resumes++;
  }
  async suspend() {
    this.suspends++;
  }
  private made<Node extends FakeNode>(node: Node) {
    this.nodes.push(node);
    return node;
  }
  createOscillator() {
    return this.made(new FakeOscillator("oscillator"));
  }
  createBiquadFilter() {
    return this.made(
      Object.assign(new FakeNode("filter"), {
        type: "allpass",
        frequency: new FakeParam(350),
        Q: new FakeParam(1),
      }),
    );
  }
  createGain() {
    return this.made(
      Object.assign(new FakeNode("gain"), { gain: new FakeParam(1) }),
    );
  }
  createWaveShaper() {
    return this.made(
      Object.assign(new FakeNode("shaper"), {
        curve: null as Float32Array | null,
      }),
    );
  }
  createBufferSource() {
    return this.made(new FakeBufferSource("source"));
  }
  createBuffer(_channels: number, length: number) {
    return new FakeBuffer(length);
  }
  of<Kind extends string>(kind: Kind) {
    return this.nodes.filter((node) => node.kind === kind);
  }
  oscillator() {
    return this.of("oscillator")[0] as FakeOscillator;
  }
  sources() {
    return this.of("source") as FakeBufferSource[];
  }
  filter() {
    return this.of("filter")[0] as FakeNode & {
      type: string;
      frequency: FakeParam;
      Q: FakeParam;
    };
  }
  gains() {
    return this.of("gain") as (FakeNode & { gain: FakeParam })[];
  }
}

const contexts: FakeContext[] = [];
const globals = globalThis as Record<string, unknown>;
globals.AudioContext = FakeContext;
globals.AudioWorkletNode = FakeWorkletNode;

// The context the next audition opens: each test starts on a fresh one, so
// what it finds on it is its own.
function freshContext() {
  const last = contexts.at(-1);
  if (last) {
    last.state = "closed";
  }
  return () => contexts.at(-1) as FakeContext;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const synth = (params = {}, modulation?: MidiModulation): MidiInstrument => ({
  kind: "synth",
  params: { ...DEFAULT_SYNTH_PARAMS, ...params },
  modulation,
});

const granular = (
  params = {},
  modulation?: MidiModulation,
): MidiInstrument => ({
  kind: "granular",
  params: { ...DEFAULT_GRANULAR_PARAMS, ...params },
  modulation,
});

// A free-running 1 Hz square LFO, so a knob is up for half a second then down.
function lfo(...keys: string[]): MidiModulation {
  return {
    mode: "lfo",
    seed: `lfo-${keys.join()}`,
    shape: "Square",
    sync: false,
    rate: 1,
    syncRate: "1/8",
    depth: 1,
    phase: 0,
    parameters: keys.map((key) => ({ key, min: 0, max: 1 })),
  };
}

function reactive(key: string, seed: string): MidiModulation {
  return {
    mode: "transient",
    seed,
    motion: "Single",
    reactivity: 1,
    amplitude: 1,
    lengthFrames: 12,
    parameters: [{ key, min: 200, max: 8000 }],
  };
}

const TEMPO = { bpm: 120, signature: DEFAULT_TIME_SIGNATURE };

function stack(
  effectNames: string[],
  trackId = "track",
  playheadSeconds = 4,
): AuditionStack {
  const stackId = sourceTrackEffectTrackId(trackId);
  return {
    settings: auditionChainSettings(
      effectNames.map((name, index) =>
        createEffect(stackId, name, `${trackId}-${index}`),
      ),
      trackId,
      undefined,
      true,
    ),
    trackId,
    tempo: TEMPO,
    playheadSeconds,
  };
}

const close = (actual: number, expected: number, epsilon = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) < epsilon,
    `${actual} is not ${expected}`,
  );

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
});

afterEach(() => {
  mock.timers.reset();
  setAuditionWorkletUrl("");
});

describe("auditionNote through a Synth", () => {
  it("plays the note for a moment at its pitch, then lets the context go", () => {
    const context = freshContext();
    const voice = auditionNote(60, synth({ octave: 1, detune: 7 }));
    const ctx = context();
    assert.ok(voice);
    const oscillator = ctx.oscillator();
    assert.equal(oscillator.type, "sawtooth");
    assert.equal(oscillator.frequency.value, noteFrequency(60, 1));
    assert.equal(oscillator.detune.value, 7);
    assert.equal(ctx.filter().type, "lowpass");
    assert.equal(ctx.filter().frequency.value, DEFAULT_SYNTH_PARAMS.cutoff);
    assert.equal(ctx.filter().Q.value, DEFAULT_SYNTH_PARAMS.resonance);
    const [pressure, gain] = ctx.gains();
    assert.equal(pressure.gain.value, 1);
    assert.deepEqual(oscillator.starts, [0.01]);
    // It plays to the speakers, held for the audition's time then released.
    assert.deepEqual(pressure.connections, [ctx.destination]);
    const [first] = gain.gain.events;
    assert.deepEqual(first, ["set", 0, 0.01]);
    const peak = Math.max(...gain.gain.events.map(([, level]) => level));
    close(peak, 0.2);
    const end = 0.01 + AUDITION_HOLD_SECONDS + DEFAULT_SYNTH_PARAMS.release;
    assert.equal(oscillator.stops.length, 1);
    close(oscillator.stops[0], end);
    assert.deepEqual(gain.gain.events.at(-1)?.slice(0, 2), ["ramp", 0]);
    // A voice that isn't held ignores a release.
    voice.release();
    assert.equal(oscillator.stops.length, 1);
    assert.equal(ctx.suspends, 0);
    oscillator.end();
    assert.ok(ctx.nodes.every((node) => node.disconnected));
    assert.equal(ctx.suspends, 1);
  });

  it("sounds as hard as its velocity", () => {
    const context = freshContext();
    auditionNote(60, synth(), undefined, false, undefined, 127 / 2);
    const ctx = context();
    const [, gain] = ctx.gains();
    close(Math.max(...gain.gain.events.map(([, level]) => level)), 0.1);
    ctx.oscillator().end();
  });

  it("starts from the expression it is given", () => {
    const context = freshContext();
    const expression = { bend: 2, pressure: 0.5, timbre: 1 };
    auditionNote(60, synth(), expression, false, undefined, 64);
    const ctx = context();
    assert.equal(ctx.oscillator().detune.value, 200);
    assert.equal(
      ctx.filter().frequency.value,
      timbreCutoff(DEFAULT_SYNTH_PARAMS.cutoff, 1),
    );
    assert.equal(ctx.gains()[0].gain.value, pressureLevel(0.5, 64));
    ctx.oscillator().end();
  });

  it("holds a held note until it is released, through the instrument's release", () => {
    const context = freshContext();
    const voice = auditionNote(64, synth(), undefined, true);
    const ctx = context();
    assert.ok(voice);
    const oscillator = ctx.oscillator();
    const [, gain] = ctx.gains();
    assert.deepEqual(oscillator.stops, []);
    // It rises to its sustain and stays there.
    const last = gain.gain.events.at(-1);
    assert.equal(last?.[0], "ramp");
    close(last?.[1] ?? 0, 0.2 * DEFAULT_SYNTH_PARAMS.sustain);
    // Holding again changes nothing.
    voice.hold();
    assert.deepEqual(oscillator.stops, []);
    ctx.currentTime = 2;
    voice.release();
    assert.equal(oscillator.stops.length, 1);
    close(oscillator.stops[0], 2 + DEFAULT_SYNTH_PARAMS.release);
    assert.deepEqual(gain.gain.events.at(-1)?.slice(0, 2), ["ramp", 0]);
    oscillator.end();
    assert.equal(ctx.suspends, 1);
  });

  it("starts holding a sounding note once told to, but not one already past", () => {
    const context = freshContext();
    const voice = auditionNote(64, synth());
    const ctx = context();
    assert.ok(voice);
    const oscillator = ctx.oscillator();
    ctx.currentTime = 0.1;
    voice.hold();
    // The stop it had is pushed far off until the release replaces it.
    assert.equal(oscillator.stops.length, 2);
    assert.ok(oscillator.stops[1] > 1e7);
    ctx.currentTime = 1;
    voice.release();
    close(oscillator.stops[2], 1 + DEFAULT_SYNTH_PARAMS.release);
    oscillator.end();

    const late = freshContext();
    const past = auditionNote(64, synth());
    const lateCtx = late();
    lateCtx.currentTime = 1;
    past?.hold();
    assert.equal(lateCtx.oscillator().stops.length, 1);
    lateCtx.oscillator().end();
  });

  it("follows the player's expression as it changes", () => {
    const context = freshContext();
    const voice = auditionNote(60, synth({ detune: 5 }), undefined, true);
    const ctx = context();
    assert.ok(voice);
    voice.update({ bend: 1, pressure: 1 });
    assert.deepEqual(ctx.oscillator().detune.targets(), [105]);
    assert.deepEqual(ctx.gains()[0].gain.targets(), [1]);
    // Without a Timbre the cutoff stays put.
    assert.deepEqual(ctx.filter().frequency.targets(), []);
    voice.update({ bend: 0, timbre: 0 });
    assert.deepEqual(ctx.filter().frequency.targets(), [
      timbreCutoff(DEFAULT_SYNTH_PARAMS.cutoff, 0),
    ]);
    voice.release();
    ctx.oscillator().end();
  });

  it("moves Detune, Cutoff and Resonance with its Modulation as it sounds", () => {
    const context = freshContext();
    const voice = auditionNote(
      60,
      synth({}, lfo("Detune", "Cutoff", "Resonance")),
      undefined,
      true,
    );
    const ctx = context();
    assert.ok(voice);
    ctx.currentTime = 0.6;
    mock.timers.tick(20);
    assert.equal(ctx.oscillator().detune.targets().length, 1);
    assert.equal(ctx.filter().frequency.targets().length, 1);
    assert.equal(ctx.filter().Q.targets().length, 1);
    // The square LFO is down for the second half of each second.
    const [up] = ctx.filter().frequency.targets();
    ctx.currentTime = 0.2;
    mock.timers.tick(20);
    assert.notEqual(ctx.filter().frequency.targets()[1], up);
    voice.release();
    ctx.oscillator().end();
    // Once it has ended, it stops following.
    mock.timers.tick(200);
    assert.equal(ctx.filter().frequency.targets().length, 2);
  });

  it("leaves the knobs its Modulation doesn't move alone", () => {
    const context = freshContext();
    auditionNote(60, synth({}, lfo("Attack")), undefined, true)?.release();
    const ctx = context();
    mock.timers.tick(40);
    assert.deepEqual(ctx.oscillator().detune.targets(), []);
    assert.deepEqual(ctx.filter().frequency.targets(), []);
    assert.deepEqual(ctx.filter().Q.targets(), []);
    ctx.oscillator().end();
  });

  it("strikes a Reactive hit for each key, which moves the knob", () => {
    const modulation = reactive("Cutoff", "reactive-synth");
    // Later keys forget hits from long ago, or from after a playhead that has
    // since moved back.
    for (const playhead of [10, 20, 3]) {
      const context = freshContext();
      auditionNote(
        60,
        synth({}, modulation),
        undefined,
        true,
        stack([GAIN_EFFECT_NAME], "reactive", playhead),
      )?.release();
      const ctx = context();
      mock.timers.tick(20);
      const [moved] = ctx.filter().frequency.targets();
      assert.ok(moved > 200 && moved < 8000, `${moved}`);
      ctx.oscillator().end();
    }
  });
});

describe("auditionNote through an effect chain", () => {
  it("plays into the track's chain, which plays on its Gains while it has no worklet", async () => {
    const context = freshContext();
    const chain = stack([GAIN_EFFECT_NAME]);
    const voice = auditionNote(60, synth(), undefined, false, chain);
    const ctx = context();
    assert.ok(voice);
    const [input, pressure] = ctx.gains();
    assert.deepEqual(pressure.connections, [input]);
    await settle();
    // The worklet couldn't load, so the chain's input goes straight out, and
    // the context is woken for the voice still sounding.
    assert.ok(input.connections.every((node) => node === ctx.destination));
    assert.ok(input.connections.length);
    assert.equal(input.gain.value, 1);
    assert.ok(ctx.resumes >= 2);
    ctx.oscillator().end();
    assert.equal(ctx.suspends, 1);
  });

  it("keeps the context for the chain's tail once the voice has ended", async () => {
    const context = freshContext();
    const chain = stack(["Delay"]);
    assert.ok(auditionTailSeconds(chain) > 0);
    auditionNote(60, synth(), undefined, false, chain);
    const ctx = context();
    await settle();
    // Silent without a Gain, as in the mix.
    assert.equal(ctx.gains()[0].gain.value, 0);
    const suspended = ctx.suspends;
    ctx.oscillator().end();
    assert.equal(ctx.suspends, suspended);
    mock.timers.tick(auditionTailSeconds(chain) * 1000);
    assert.equal(ctx.suspends, suspended + 1);
  });

  it("runs the knobs' LFOs on the chain's clock", () => {
    const context = freshContext();
    const voice = auditionNote(
      60,
      synth({}, lfo("Cutoff")),
      undefined,
      true,
      stack([GAIN_EFFECT_NAME], "track", 0.6),
    );
    const ctx = context();
    // The chain's playhead is 0.6 s in, where the square LFO is down.
    const down = ctx.filter().frequency.value;
    const free = freshContext();
    auditionNote(60, synth({}, lfo("Cutoff")), undefined, true)?.release();
    const freeCtx = free();
    assert.notEqual(down, freeCtx.filter().frequency.value);
    freeCtx.oscillator().end();
    voice?.release();
    ctx.oscillator().end();
  });

  it("strikes Reactive hits on the chain's clock", () => {
    const context = freshContext();
    const modulation = reactive("Cutoff", "reactive-chain");
    const chain = stack([GAIN_EFFECT_NAME], "track", 3);
    auditionNote(60, synth({}, modulation), undefined, true, chain)?.release();
    const ctx = context();
    mock.timers.tick(20);
    assert.ok(ctx.filter().frequency.targets()[0] > 200);
    ctx.oscillator().end();
  });

  it("plays through the chain's worklet once it loads", async () => {
    const context = freshContext();
    setAuditionWorkletUrl("/chain-worklet.js");
    auditionNote(60, synth(), undefined, true, stack([GAIN_EFFECT_NAME]));
    const ctx = context();
    await settle();
    assert.deepEqual(ctx.modules, ["/chain-worklet.js"]);
    const [chain] = ctx.of("worklet") as FakeWorkletNode[];
    assert.ok(chain);
    assert.deepEqual(ctx.gains()[0].connections, [chain]);
    // An edit to the stack reaches the chain.
    updateAuditionChains(() => ({
      ...stack([GAIN_EFFECT_NAME]),
      tempo: { ...TEMPO, bpm: 90 },
    }));
    assert.equal(
      (chain.messages.at(-1) as { type: string } | undefined)?.type,
      "configure",
    );
    // A stack that's gone takes its chain apart.
    updateAuditionChains(() => undefined);
    assert.ok(chain.disconnected);
    ctx.oscillator().stop(0);
    ctx.oscillator().end();
  });
});

describe("auditionNote through a Granular", () => {
  it("plays a fixed grain cloud for a moment, then lets the context go", () => {
    const context = freshContext();
    const voice = auditionNote(60, granular(), { bend: 12 });
    const ctx = context();
    assert.ok(voice);
    const [source] = ctx.sources();
    assert.equal(source.loop, false);
    assert.equal(source.playbackRate.value, 2);
    assert.deepEqual(source.starts, [0.01]);
    const length = source.buffer?.length ?? 0;
    assert.ok(
      length >=
        (AUDITION_HOLD_SECONDS +
          DEFAULT_GRANULAR_PARAMS.release +
          DEFAULT_GRANULAR_PARAMS.grainSize) *
          SAMPLE_RATE,
    );
    assert.ok(source.buffer?.data?.some((sample) => sample !== 0));
    assert.equal(ctx.filter().frequency.value, DEFAULT_GRANULAR_PARAMS.cutoff);
    assert.equal(ctx.filter().Q.value, DEFAULT_GRANULAR_PARAMS.resonance);
    // A fixed cloud ignores a release, and one past its time a hold.
    voice.release();
    assert.deepEqual(source.stops, []);
    ctx.currentTime = 1;
    voice.hold();
    assert.equal(ctx.sources().length, 1);
    source.end();
    assert.ok(ctx.nodes.every((node) => node.disconnected));
    assert.equal(ctx.suspends, 1);
  });

  it("loops a held cloud until it is released", () => {
    const context = freshContext();
    const voice = auditionNote(60, granular(), undefined, true);
    const ctx = context();
    assert.ok(voice);
    const [source] = ctx.sources();
    assert.equal(source.loop, true);
    // A held cloud is already looping, so holding it again does nothing.
    voice.hold();
    assert.equal(ctx.sources().length, 1);
    ctx.currentTime = 3;
    voice.release();
    close(source.stops[0], 3 + DEFAULT_GRANULAR_PARAMS.release);
    source.end();
    assert.equal(ctx.suspends, 1);
  });

  it("fades a fixed cloud into a loop once it starts holding", () => {
    const context = freshContext();
    const voice = auditionNote(60, granular(), { bend: -12 });
    const ctx = context();
    assert.ok(voice);
    ctx.currentTime = 0.1;
    voice.hold();
    const [fixed, loop] = ctx.sources();
    close(fixed.stops[0], 0.14);
    assert.equal(loop.loop, true);
    assert.equal(loop.playbackRate.value, 0.5);
    assert.deepEqual(loop.starts, [0.11]);
    // Ending the fixed cloud leaves the loop sounding.
    fixed.end();
    assert.equal(ctx.suspends, 0);
    ctx.currentTime = 2;
    voice.release();
    close(loop.stops[0], 2 + DEFAULT_GRANULAR_PARAMS.release);
    loop.end();
    assert.equal(ctx.suspends, 1);
  });

  it("follows the player's bend, pressure and slide", () => {
    const context = freshContext();
    const voice = auditionNote(
      60,
      granular(),
      { bend: 0, timbre: 0.2 },
      true,
      undefined,
      100,
    );
    const ctx = context();
    assert.ok(voice);
    const [source] = ctx.sources();
    voice.update({ bend: 12, pressure: 1 });
    assert.deepEqual(source.playbackRate.targets(), [bendRate(12)]);
    assert.deepEqual(ctx.gains()[0].gain.targets(), [pressureLevel(1, 100)]);
    assert.deepEqual(ctx.filter().frequency.targets(), []);
    // The slide moves the cutoff by how far it has gone since the press.
    voice.update({ bend: 0, timbre: 0.7 });
    close(
      ctx.filter().frequency.targets()[0],
      timbreCutoff(DEFAULT_GRANULAR_PARAMS.cutoff, TIMBRE_CENTER + 0.5),
    );
    voice.release();
    source.end();
  });

  it("moves Cutoff and Resonance with its Modulation as it sounds", () => {
    const context = freshContext();
    const voice = auditionNote(
      60,
      granular({}, lfo("Cutoff", "Resonance")),
      undefined,
      true,
    );
    const ctx = context();
    ctx.currentTime = 0.6;
    mock.timers.tick(20);
    assert.equal(ctx.filter().frequency.targets().length, 1);
    assert.equal(ctx.filter().Q.targets().length, 1);
    // The grains themselves don't move, so the loop is never mixed anew.
    ctx.currentTime = 2;
    mock.timers.tick(20);
    assert.equal(ctx.sources().length, 1);
    voice?.release();
    ctx.sources()[0].end();
  });

  it("mixes a held loop anew as Modulation moves its grains", () => {
    const context = freshContext();
    const voice = auditionNote(
      60,
      granular({}, lfo("Position", "Transpose")),
      undefined,
      true,
    );
    const ctx = context();
    assert.ok(voice);
    ctx.currentTime = 0.1;
    mock.timers.tick(20);
    assert.equal(ctx.sources().length, 1);
    ctx.currentTime = 0.3;
    mock.timers.tick(20);
    const [first, second] = ctx.sources();
    assert.ok(second);
    close(first.stops[0], 0.34);
    assert.deepEqual(second.starts, [0.31]);
    // Not again until a while later.
    ctx.currentTime = 0.4;
    mock.timers.tick(20);
    assert.equal(ctx.sources().length, 2);
    // Nor once released.
    voice.release();
    ctx.currentTime = 2;
    mock.timers.tick(20);
    assert.equal(ctx.sources().length, 2);
    first.end();
    second.end();
    assert.equal(ctx.suspends, 1);
    mock.timers.tick(200);
    assert.equal(ctx.sources().length, 2);
  });

  it("mixes a fixed cloud with its Modulation ahead of time", () => {
    const context = freshContext();
    auditionNote(60, granular({}, lfo("Grain Size")), { bend: 0, timbre: 0.9 });
    const ctx = context();
    const [source] = ctx.sources();
    assert.ok(source.buffer?.data?.some((sample) => sample !== 0));
    // A fixed cloud isn't remixed while it plays.
    ctx.currentTime = 0.3;
    mock.timers.tick(20);
    assert.equal(ctx.sources().length, 1);
    source.end();
  });
});

describe("auditioning a Drum Rack", () => {
  const SAMPLE_URL = "blob:kick";
  let fetched: string[] = [];

  beforeEach(() => {
    fetched = [];
    globals.fetch = async (url: string) => {
      fetched.push(url);
      return {
        ok: !url.includes("missing"),
        status: 404,
        arrayBuffer: async () => new ArrayBuffer(8),
      };
    };
    globals.OfflineAudioContext = class {
      async decodeAudioData() {
        const data = new Float32Array([0.5, -0.5, 0.25]);
        return {
          length: data.length,
          numberOfChannels: 1,
          getChannelData: () => data,
        };
      }
    };
  });

  const drums = (samples: (string | null)[]): MidiInstrument => ({
    kind: "drums",
    params: { samples },
  });

  it("plays nothing for a note off the pads", () => {
    assert.equal(
      auditionNote(FIRST_PAD_NOTE - 1, drums([SAMPLE_URL])),
      undefined,
    );
  });

  it("plays a pad's sample once it has loaded, following the player's expression", async () => {
    const context = freshContext();
    const voice = auditionNote(
      FIRST_PAD_NOTE + 1,
      drums([null, `${SAMPLE_URL}-1`]),
      { bend: 12, pressure: 0.5 },
      true,
      undefined,
      64,
    );
    assert.ok(voice);
    // The pad's sample is still loading: what the player does meanwhile is
    // where it starts from, and a held pad doesn't wait for its release.
    voice.update({ bend: 0, pressure: 1 });
    voice.hold();
    voice.release();
    await settle();
    const ctx = context();
    assert.deepEqual(fetched, [`${SAMPLE_URL}-1`]);
    const [source] = ctx.sources();
    assert.deepEqual(Array.from(source.buffer?.data ?? []), [0.5, -0.5, 0.25]);
    assert.equal(source.playbackRate.value, 1);
    const [gain] = ctx.gains();
    const level = gain.gain.value;
    assert.ok(level > 0);
    assert.deepEqual(source.starts, [0]);
    assert.deepEqual(gain.connections, [ctx.destination]);
    voice.update({ bend: 12, pressure: 0 });
    assert.deepEqual(source.playbackRate.targets(), [2]);
    close(gain.gain.targets()[0], level / pressureLevel(1, 64));
    source.end();
    assert.ok(source.disconnected && gain.disconnected);
    assert.equal(ctx.suspends, 1);
  });

  it("plays a pad straight from its Drum Rack", async () => {
    const context = freshContext();
    const quiet = auditionDrumPad(
      0,
      { samples: [SAMPLE_URL] },
      undefined,
      undefined,
      127 / 2,
    );
    assert.equal(await quiet, true);
    const ctx = context();
    const [source] = ctx.sources();
    const half = ctx.gains()[0].gain.value;
    source.end();
    assert.equal(await auditionDrumPad(0, { samples: [SAMPLE_URL] }), true);
    // The sample was loaded once.
    assert.deepEqual(fetched, [SAMPLE_URL]);
    close(ctx.gains()[1].gain.value, half * 2);
    ctx.sources()[1].end();
  });

  it("plays into the track's chain", async () => {
    const context = freshContext();
    const chain = stack([GAIN_EFFECT_NAME], "drums");
    assert.equal(
      await auditionDrumPad(0, { samples: [SAMPLE_URL] }, undefined, chain),
      true,
    );
    const ctx = context();
    const [input, gain] = ctx.gains();
    assert.deepEqual(gain.connections, [input]);
    ctx.sources()[0].end();
    assert.equal(ctx.suspends, 1);
  });

  it("resolves false for a silent pad or a sample that can't be read", async () => {
    const context = freshContext();
    assert.equal(
      await auditionDrumPad(1, { samples: [SAMPLE_URL, null] }),
      false,
    );
    const warn = mock.method(console, "warn", () => {});
    try {
      assert.equal(
        await auditionDrumPad(0, { samples: ["blob:missing"] }),
        false,
      );
    } finally {
      warn.mock.restore();
    }
    const ctx = context();
    assert.deepEqual(ctx.sources(), []);
    assert.equal(ctx.suspends, 1);
  });
});
