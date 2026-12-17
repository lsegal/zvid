import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  DEFAULT_GRANULAR_PARAMS,
  DEFAULT_SYNTH_PARAMS,
  type MidiNote,
} from "../midi-clip.ts";
import type { MidiModulation } from "./midi-modulation.ts";
import { DEFAULT_TIME_SIGNATURE } from "./processor.ts";
import {
  noteFrequency,
  renderSynthClip,
  SYNTH_VOICE_LEVEL,
  synthEnvelope,
  synthMediaId,
  synthVoices,
} from "./synth.ts";

const ADSR = { attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3 };

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
}

function assertPoints(
  actual: { seconds: number; level: number }[],
  expected: [number, number][],
) {
  assert.equal(actual.length, expected.length);
  actual.forEach((point, index) => {
    close(point.seconds, expected[index][0]);
    close(point.level, expected[index][1]);
  });
}

describe("noteFrequency", () => {
  it("tunes A4 to 440 Hz and shifts by octaves", () => {
    close(noteFrequency(69), 440);
    close(noteFrequency(81), 880);
    close(noteFrequency(69, -1), 220);
    close(noteFrequency(60), 261.6255653005986);
  });
});

describe("synthEnvelope", () => {
  it("attacks, decays to the sustain level, holds and releases", () => {
    assertPoints(synthEnvelope(ADSR, 1, 2, 3), [
      [2, 0],
      [2.1, 1],
      [2.3, 0.5],
      [3, 0.5],
      [3.3, 0],
    ]);
  });

  it("releases a note let go during its decay from where it got to", () => {
    assertPoints(synthEnvelope(ADSR, 1, 0, 0.2), [
      [0, 0],
      [0.1, 1],
      [0.2, 0.75],
      [0.5, 0],
    ]);
  });

  it("releases a note let go during its attack from where it got to", () => {
    assertPoints(synthEnvelope(ADSR, 0.8, 0, 0.05), [
      [0, 0],
      [0.05, 0.4],
      [0.35, 0],
    ]);
  });
});

describe("synthVoices", () => {
  const notes: MidiNote[] = [
    { pitch: 69, start: 0, length: 1, velocity: 127 },
    { pitch: 57, start: 2, length: 0.5, velocity: 64 },
    { pitch: 60, start: 8, length: 1, velocity: 100 },
  ];
  const params = { ...DEFAULT_SYNTH_PARAMS, ...ADSR, octave: 1 };

  it("places each note in seconds at the tempo", () => {
    const voices = synthVoices(notes, params, 120);
    assert.deepEqual(
      voices.map((voice) => voice.startSeconds),
      [0, 1, 4],
    );
    close(voices[0].frequency, 880);
    close(voices[1].frequency, 440);
    // Released half a second in, silent 0.3 seconds later.
    close(voices[0].stopSeconds, 0.8);
    close(voices[1].stopSeconds, 1.55);
  });

  it("scales each note's peak by its velocity", () => {
    const [loud, soft] = synthVoices(notes, params, 120);
    close(loud.envelope[1].level, SYNTH_VOICE_LEVEL);
    close(soft.envelope[1].level, (SYNTH_VOICE_LEVEL * 64) / 127);
  });

  it("follows the tempo", () => {
    assert.deepEqual(
      synthVoices(notes, params, 60).map((voice) => voice.startSeconds),
      [0, 2, 8],
    );
  });

  it("leaves out notes starting after the clip's audio ends", () => {
    assert.equal(synthVoices(notes, params, 120, 4).length, 2);
  });
});

describe("synthMediaId", () => {
  const notes: MidiNote[] = [{ pitch: 60, start: 0, length: 1, velocity: 100 }];
  const synthClipOf = (
    clipNotes: MidiNote[],
    params = DEFAULT_SYNTH_PARAMS,
    durationSeconds = 4,
  ) => ({
    notes: clipNotes,
    instrument: { kind: "synth" as const, params },
    durationSeconds,
  });
  const synth = synthClipOf(notes);

  it("changes with what the clip renders", () => {
    const id = synthMediaId("span", synth, 120);
    assert.equal(synthMediaId("span", synthClipOf(notes), 120), id);
    for (const other of [
      synthMediaId("other", synth, 120),
      synthMediaId("span", synth, 90),
      synthMediaId("span", synthClipOf([{ ...notes[0], pitch: 62 }]), 120),
      synthMediaId(
        "span",
        synthClipOf(notes, { ...DEFAULT_SYNTH_PARAMS, cutoff: 300 }),
        120,
      ),
      synthMediaId("span", synthClipOf(notes, DEFAULT_SYNTH_PARAMS, 5), 120),
    ]) {
      assert.notEqual(other, id);
    }
  });
});

describe("synthVoices, with expression", () => {
  const plain: MidiNote = { pitch: 60, start: 0, length: 2, velocity: 127 };
  const expressive: MidiNote = {
    ...plain,
    pitch: 64,
    expression: {
      bend: [
        { at: 0, value: 0 },
        { at: 1, value: 2 },
      ],
      pressure: [{ at: 0, value: 1 }],
      timbre: [{ at: 0, value: 64 / 127 }],
    },
  };

  it("shapes only the note that has it", () => {
    // At 120 bpm a quarter note lasts half a second.
    const params = { ...DEFAULT_SYNTH_PARAMS, detune: 10 };
    const [first, second] = synthVoices([plain, expressive], params, 120);
    assert.equal("detune" in first, false);
    assert.equal("level" in first, false);
    assert.equal("cutoff" in first, false);
    assert.deepEqual(second.detune, [
      { seconds: 0, value: 10 },
      { seconds: 0.5, value: 210 },
    ]);
    assert.deepEqual(second.level, [{ seconds: 0, value: 1 }]);
    assert.deepEqual(second.cutoff, [{ seconds: 0, value: params.cutoff }]);
  });

  it("renders again when a note's expression changes", () => {
    const clip = (notes: MidiNote[]) => ({
      notes,
      instrument: { kind: "synth" as const, params: DEFAULT_SYNTH_PARAMS },
      durationSeconds: 1,
    });
    assert.notEqual(
      synthMediaId("a", clip([plain]), 120),
      synthMediaId(
        "a",
        clip([{ ...plain, expression: expressive.expression }]),
        120,
      ),
    );
  });
});

// A Web Audio param that records what is scheduled on it.
class FakeParam {
  value = 0;
  calls: [string, number, number][] = [];
  setValueAtTime(value: number, seconds: number) {
    this.calls.push(["set", value, seconds]);
  }
  linearRampToValueAtTime(value: number, seconds: number) {
    this.calls.push(["ramp", value, seconds]);
  }
}

class FakeNode {
  kind: string;
  outputs: FakeNode[] = [];
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(target: FakeNode) {
    this.outputs.push(target);
    return target;
  }
}

class FakeOscillator extends FakeNode {
  type = "";
  frequency = new FakeParam();
  detune = new FakeParam();
  started?: number;
  stopped?: number;
  constructor() {
    super("oscillator");
  }
  start(seconds: number) {
    this.started = seconds;
  }
  stop(seconds: number) {
    this.stopped = seconds;
  }
}

class FakeFilter extends FakeNode {
  type = "";
  frequency = new FakeParam();
  Q = new FakeParam();
  constructor() {
    super("filter");
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
  constructor() {
    super("gain");
  }
}

class FakeBufferSource extends FakeNode {
  buffer: unknown;
  constructor() {
    super("source");
  }
  start() {}
}

// An OfflineAudioContext that records the graph built on it and renders
// silence of its length.
class FakeOfflineAudioContext {
  static created: FakeOfflineAudioContext[] = [];
  length: number;
  sampleRate: number;
  destination = new FakeNode("destination");
  oscillators: FakeOscillator[] = [];
  filters: FakeFilter[] = [];
  gains: FakeGain[] = [];
  constructor(_channels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    FakeOfflineAudioContext.created.push(this);
  }
  createOscillator() {
    const node = new FakeOscillator();
    this.oscillators.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeFilter();
    this.filters.push(node);
    return node;
  }
  createGain() {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createBuffer() {
    return { copyToChannel() {} };
  }
  createBufferSource() {
    return new FakeBufferSource();
  }
  async startRendering() {
    const data = new Float32Array(this.length).fill(0.5);
    return { sampleRate: this.sampleRate, getChannelData: () => data };
  }
}

describe("renderSynthClip", () => {
  const globals = globalThis as Record<string, unknown>;
  let saved: unknown;
  beforeEach(() => {
    saved = globals.OfflineAudioContext;
    globals.OfflineAudioContext = FakeOfflineAudioContext;
    FakeOfflineAudioContext.created = [];
  });
  afterEach(() => {
    globals.OfflineAudioContext = saved;
  });

  const params = { ...DEFAULT_SYNTH_PARAMS, ...ADSR, detune: 5 };
  const synthClip = (
    notes: MidiNote[],
    durationSeconds = 2,
    modulation?: MidiModulation,
  ) => ({
    notes,
    instrument: { kind: "synth" as const, params, modulation },
    durationSeconds,
    modulationClock: { offsetSeconds: 0, signature: DEFAULT_TIME_SIGNATURE },
  });

  it("renders each note as an oscillator through a lowpass into its envelope", async () => {
    const notes: MidiNote[] = [
      { pitch: 69, start: 0, length: 1, velocity: 127 },
      { pitch: 57, start: 1, length: 1, velocity: 127 },
      // After the clip's audio ends, so never played.
      { pitch: 60, start: 8, length: 1, velocity: 127 },
    ];
    const rendered = await renderSynthClip(synthClip(notes, 1.5), 120, 100);
    const [context] = FakeOfflineAudioContext.created;
    assert.equal(context.length, 150);
    assert.equal(rendered.sampleRate, 100);
    assert.equal(rendered.channels.length, 1);
    assert.equal(rendered.channels[0].length, 150);
    assert.equal(rendered.channels[0][0], 0.5);

    assert.equal(context.oscillators.length, 2);
    const [first, second] = context.oscillators;
    assert.equal(first.type, params.wave);
    assert.equal(first.frequency.value, 440);
    assert.equal(second.frequency.value, 220);
    assert.equal(first.detune.value, 5);
    // Nothing moves the detune without a bend or modulation.
    assert.deepEqual(first.detune.calls, []);
    assert.equal(first.started, 0);
    close(first.stopped as number, 0.8);
    assert.equal(second.started, 0.5);
    close(second.stopped as number, 1.3);

    const [filter] = context.filters;
    assert.equal(filter.type, "lowpass");
    assert.equal(filter.frequency.value, params.cutoff);
    assert.equal(filter.Q.value, params.resonance);
    assert.deepEqual(filter.frequency.calls, []);
    assert.deepEqual(filter.Q.calls, []);

    const [gain] = context.gains;
    assert.equal(gain.gain.value, 0);
    const envelope = synthEnvelope(params, SYNTH_VOICE_LEVEL, 0, 0.5);
    assert.deepEqual(gain.gain.calls, [
      ["set", envelope[0].level, envelope[0].seconds],
      ...envelope.slice(1).map((point) => ["ramp", point.level, point.seconds]),
    ]);
    // Oscillator, filter, envelope, then straight out.
    assert.deepEqual(first.outputs, [filter]);
    assert.deepEqual(filter.outputs, [gain]);
    assert.deepEqual(gain.outputs, [context.destination]);
  });

  it("renders at least one sample of an empty clip", async () => {
    const rendered = await renderSynthClip(synthClip([], 0), 120, 48_000);
    assert.equal(FakeOfflineAudioContext.created[0].length, 1);
    assert.equal(FakeOfflineAudioContext.created[0].oscillators.length, 0);
    assert.equal(rendered.channels[0].length, 1);
  });

  it("bends, presses and brightens a note with expression", async () => {
    const note: MidiNote = {
      pitch: 60,
      start: 0,
      length: 2,
      velocity: 127,
      expression: {
        bend: [
          { at: 0, value: 0 },
          { at: 1, value: 2 },
        ],
        pressure: [{ at: 0, value: 1 }],
        timbre: [{ at: 0, value: 64 / 127 }],
      },
    };
    await renderSynthClip(synthClip([note]), 120, 100);
    const [context] = FakeOfflineAudioContext.created;
    const [oscillator] = context.oscillators;
    const [voice] = synthVoices([note], params, 120);
    assert.deepEqual(
      oscillator.detune.calls,
      voice.detune?.map((point, index) => [
        index === 0 ? "set" : "ramp",
        point.value,
        point.seconds,
      ]),
    );
    const [filter] = context.filters;
    assert.deepEqual(filter.frequency.calls, [
      ["set", voice.cutoff?.[0].value, 0],
    ]);
    // The pressure goes through a gain of its own after the envelope.
    assert.equal(context.gains.length, 2);
    const [envelope, pressure] = context.gains;
    assert.deepEqual(pressure.gain.calls, [["set", voice.level?.[0].value, 0]]);
    assert.deepEqual(envelope.outputs, [pressure]);
    assert.deepEqual(pressure.outputs, [context.destination]);
  });

  it("moves the filter and detune where modulation moves their knobs", async () => {
    const modulation: MidiModulation = {
      mode: "lfo",
      seed: "effect",
      shape: "Square",
      sync: false,
      rate: 1,
      syncRate: "1/8",
      depth: 1,
      phase: 0,
      parameters: [
        { key: "Detune", min: -50, max: 50 },
        { key: "Cutoff", min: 200, max: 4000 },
        { key: "Resonance", min: 1, max: 10 },
      ],
    };
    const note: MidiNote = { pitch: 60, start: 0, length: 4, velocity: 127 };
    await renderSynthClip(synthClip([note], 2, modulation), 120, 100);
    const [context] = FakeOfflineAudioContext.created;
    const [oscillator] = context.oscillators;
    const [filter] = context.filters;
    for (const param of [oscillator.detune, filter.frequency, filter.Q]) {
      assert.ok(param.calls.length > 1);
      assert.equal(param.calls[0][0], "set");
      // A square LFO swings the knob between its ends.
      assert.ok(new Set(param.calls.map(([, value]) => value)).size > 1);
    }
  });

  it("renders a Granular clip through the granular instrument", async () => {
    const rendered = await renderSynthClip(
      {
        notes: [],
        instrument: { kind: "granular", params: DEFAULT_GRANULAR_PARAMS },
        durationSeconds: 0.5,
      },
      120,
      100,
    );
    assert.equal(rendered.sampleRate, 100);
    assert.equal(rendered.channels[0].length, 50);
    // Only the granular filter pass renders; no synth voices.
    assert.equal(FakeOfflineAudioContext.created.length, 1);
    assert.equal(FakeOfflineAudioContext.created[0].oscillators.length, 0);
  });

  it("renders a Drum Rack clip through its pads", async () => {
    const rendered = await renderSynthClip(
      {
        notes: [],
        instrument: { kind: "drums", params: { samples: [] } },
        durationSeconds: 0.25,
      },
      120,
      100,
    );
    assert.equal(rendered.sampleRate, 100);
    assert.equal(rendered.channels[0].length, 25);
    assert.equal(FakeOfflineAudioContext.created.length, 0);
  });
});
