import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SourceSpan } from "./app/types.ts";
import { noteOnsets } from "./audio-mix/midi-modulation.ts";
import { DEFAULT_TIME_SIGNATURE } from "./audio-mix/processor.ts";
import { DRUM_RACK_EFFECT_NAME } from "./fx/effects/drum-rack/drum-rack.ts";
import { GAIN_EFFECT_NAME } from "./fx/effects/gain/gain.ts";
import {
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "./fx/stack/clip-stacks.ts";
import { createEffect } from "./fx/stack/ops.ts";
import type { SessionEffect } from "./fx/stack/types.ts";
import {
  createDefaultModulation,
  type EffectModulation,
} from "./fx-modulation-defaults.ts";
import {
  DEFAULT_INSTRUMENT,
  DEFAULT_SYNTH_PARAMS,
  type MidiNote,
} from "./midi-clip.ts";
import {
  defaultMidiTimeline,
  type MidiClipTimeline,
} from "./midi-clip-timeline.ts";
import {
  createArpeggiatorEffect,
  createSynthEffect,
  midiChainOf,
} from "./midi-effects.ts";
import {
  getMidiPanelModel,
  midiReactiveOnsets,
  midiTimelineOf,
  PIANO_ROLL_COLLAPSE_KEY,
} from "./midi-panel-model.ts";
import { arpeggiate, DEFAULT_ARPEGGIATOR } from "./note-generators.ts";

const TRACK_STACK = sourceTrackEffectTrackId("t");
const CLIP_STACK = sourceClipEffectTrackId("a");

const note = (pitch: number, start: number, length = 1): MidiNote => ({
  pitch,
  start,
  length,
  velocity: 127,
});

const CHORD = [note(60, 0), note(64, 0), note(67, 0)];

function span(overrides: Partial<SourceSpan> = {}): SourceSpan {
  return {
    id: "a",
    sourceTrackId: "t",
    label: "Keys",
    mediaPath: "",
    startQ: 0,
    durationSeconds: 1,
    trimStartSeconds: 0,
    notes: [note(60, 0)],
    tint: "#111111",
    accent: "#ff0000",
    ...overrides,
  };
}

function modulated(
  effect: SessionEffect,
  mode: "transient" | "lfo" = "transient",
  enabled = true,
): SessionEffect {
  return {
    ...effect,
    modulation: {
      ...(createDefaultModulation(effect.effectName) as EffectModulation),
      enabled,
      mode,
    },
  };
}

const synth = (stack = TRACK_STACK, id = "synth") =>
  createSynthEffect(stack, undefined, id);
const arp = (enabled = true, stack = TRACK_STACK) => ({
  ...createArpeggiatorEffect(stack, DEFAULT_ARPEGGIATOR, "arp"),
  enabled,
});

describe("midiReactiveOnsets", () => {
  it("is empty without an enabled Reactive MIDI effect", () => {
    const spans = [span()];
    assert.equal(midiReactiveOnsets(spans, [synth()], 60).size, 0);
    assert.equal(
      midiReactiveOnsets(spans, [modulated(synth(), "transient", false)], 60)
        .size,
      0,
    );
    assert.equal(
      midiReactiveOnsets(
        spans,
        [modulated(createEffect(TRACK_STACK, GAIN_EFFECT_NAME, "gain"))],
        60,
      ).size,
      0,
    );
  });

  it("skips clips without notes or without an instrument", () => {
    const reactiveArp = modulated(arp());
    assert.equal(
      midiReactiveOnsets(
        [span({ notes: undefined }), span({ notes: [] })],
        [reactiveArp, synth()],
        60,
      ).size,
      0,
    );
    // An Arpeggiator with no instrument after it makes no sound.
    assert.equal(midiReactiveOnsets([span()], [reactiveArp], 60).size, 0);
    // Nor does a bypassed instrument.
    assert.equal(
      midiReactiveOnsets(
        [span()],
        [reactiveArp, { ...synth(), enabled: false }],
        60,
      ).size,
      0,
    );
  });

  it("gives an Arpeggiator the clip's notes and its Synth the arpeggiated ones", () => {
    const effects = [modulated(arp()), modulated(synth())];
    const bpm = 120;
    const clip = span({ notes: CHORD, startQ: 2, durationSeconds: 1 });
    const onsets = midiReactiveOnsets([clip], effects, bpm);

    const offsetSeconds = (clip.startQ * 60) / bpm;
    assert.deepEqual(onsets.get("arp"), noteOnsets(CHORD, bpm, offsetSeconds));

    const chain = midiChainOf(effects);
    assert.ok(chain);
    const arpeggiated = arpeggiate(CHORD, chain.generators[0], clip.startQ, {
      offsetSeconds,
      signature: DEFAULT_TIME_SIGNATURE,
      bpm,
    });
    assert.ok(arpeggiated.length > 1);
    assert.deepEqual(
      onsets.get("synth"),
      noteOnsets(arpeggiated, bpm, offsetSeconds),
    );
  });

  it("passes notes through a bypassed Arpeggiator, which still hears them", () => {
    const onsets = midiReactiveOnsets(
      [span({ notes: CHORD })],
      [modulated(arp(false)), modulated(synth())],
      60,
    );
    const heard = noteOnsets(CHORD, 60, 0);
    assert.deepEqual(onsets.get("arp"), heard);
    assert.deepEqual(onsets.get("synth"), heard);
  });

  it("offsets hits by the clip's trim", () => {
    const onsets = midiReactiveOnsets(
      [span({ notes: [note(60, 1)], startQ: 4, trimStartSeconds: 1 })],
      [modulated(synth())],
      60,
    );
    assert.deepEqual(onsets.get("synth"), noteOnsets([note(60, 1)], 60, 3));
  });

  it("gives no hits to a Drum Rack, only the Arpeggiator before it", () => {
    const drums = createEffect(TRACK_STACK, DRUM_RACK_EFFECT_NAME, "drums");
    const onsets = midiReactiveOnsets(
      [span({ notes: CHORD })],
      [modulated(arp(false)), drums],
      60,
    );
    assert.deepEqual([...onsets.keys()], ["arp"]);
  });

  it("plays a clip through its own instrument instead of its track's", () => {
    const onsets = midiReactiveOnsets(
      [span()],
      [modulated(synth(CLIP_STACK, "own")), modulated(synth())],
      60,
    );
    assert.deepEqual([...onsets.keys()], ["own"]);
  });

  it("merges hits from every clip in time order", () => {
    const onsets = midiReactiveOnsets(
      [span({ id: "b", startQ: 3 }), span({ id: "a", startQ: 1 })],
      [modulated(synth())],
      60,
    );
    assert.deepEqual(
      onsets.get("synth")?.map(({ time }) => time),
      [1, 3],
    );
  });
});

describe("getMidiPanelModel", () => {
  it("has no MIDI clip without a selected MIDI span", () => {
    const spans = [span(), span({ id: "audio", notes: undefined })];
    assert.deepEqual(getMidiPanelModel(undefined, spans, [], 60), {});
    assert.deepEqual(
      getMidiPanelModel({ sourceTrackId: "t" }, spans, [], 60),
      {},
    );
    assert.deepEqual(
      getMidiPanelModel(
        { sourceTrackId: "t", sourceSpanId: "missing" },
        spans,
        [],
        60,
      ),
      {},
    );
    assert.deepEqual(
      getMidiPanelModel(
        { sourceTrackId: "t", sourceSpanId: "audio" },
        spans,
        [],
        60,
      ),
      {},
    );
  });

  it("describes the selected MIDI clip with the default Synth", () => {
    const clip = span({ startQ: 3, trimStartSeconds: 0.5, durationSeconds: 2 });
    const { fxMidiClip } = getMidiPanelModel(
      { sourceTrackId: "t", sourceSpanId: "a" },
      [span({ id: "other" }), clip],
      [createEffect(TRACK_STACK, GAIN_EFFECT_NAME, "gain")],
      120,
    );
    assert.deepEqual(fxMidiClip, {
      spanId: "a",
      label: "Keys",
      accent: "#ff0000",
      notes: clip.notes,
      startQ: 3,
      trimStartQ: 1,
      lengthQ: 4,
      timeline: defaultMidiTimeline(5),
      instrument: DEFAULT_INSTRUMENT,
    });
  });

  it("auditions with the track's instrument, or the clip's own", () => {
    const selection = { sourceTrackId: "t", sourceSpanId: "a" };
    const trackSynth = createSynthEffect(
      TRACK_STACK,
      { ...DEFAULT_SYNTH_PARAMS, cutoff: 900 },
      "track",
    );
    const fromTrack = getMidiPanelModel(selection, [span()], [trackSynth], 60);
    assert.equal(fromTrack.fxMidiClip?.instrument.kind, "synth");
    assert.deepEqual(fromTrack.fxMidiClip?.instrument, {
      kind: "synth",
      params: { ...DEFAULT_SYNTH_PARAMS, cutoff: 900 },
    });

    const drums = createEffect(CLIP_STACK, DRUM_RACK_EFFECT_NAME, "drums");
    const own = getMidiPanelModel(selection, [span()], [trackSynth, drums], 60);
    assert.equal(own.fxMidiClip?.instrument.kind, "drums");
  });

  it("auditions with a bypassed instrument when it is the only one", () => {
    const bypassed = {
      ...createEffect(TRACK_STACK, DRUM_RACK_EFFECT_NAME),
      enabled: false,
    };
    const { fxMidiClip } = getMidiPanelModel(
      { sourceTrackId: "t", sourceSpanId: "a" },
      [span()],
      [bypassed],
      60,
    );
    assert.equal(fxMidiClip?.instrument.kind, "drums");
  });
});

describe("midiTimelineOf", () => {
  it("is the span's own timeline when it set one", () => {
    const timeline: MidiClipTimeline = {
      length: 8,
      start: 1,
      loopStart: 0,
      loopEnd: 4,
      loop: true,
    };
    assert.equal(
      midiTimelineOf(
        { midiTimeline: timeline, trimStartSeconds: 0, durationSeconds: 1 },
        60,
      ),
      timeline,
    );
  });

  it("defaults to one as long as the span's content", () => {
    assert.deepEqual(
      midiTimelineOf({ trimStartSeconds: 1, durationSeconds: 2 }, 120),
      defaultMidiTimeline(6),
    );
  });
});

describe("PIANO_ROLL_COLLAPSE_KEY", () => {
  it("names the piano roll's fold", () => {
    assert.equal(PIANO_ROLL_COLLAPSE_KEY, "midi-notes");
  });
});
