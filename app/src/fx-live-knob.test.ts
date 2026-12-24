import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AudioStageModulation } from "./audio-mix/modulation.ts";
import { createDefaultAnimation } from "./fx-animation-defaults.ts";
import { animatedKnobValue, modulatedKnobValue } from "./fx-live-knob.ts";
import type { LiveDevice, LiveTime } from "./fx-live-values.ts";
import {
  createEffect,
  GLOBAL_EFFECT_TRACK_ID,
  mapSessionEffectsToDevices,
} from "./fx-stack.ts";

const AT: LiveTime = { time: 0.25, bpm: 120, fps: 30 };

function device(effectName: string, id: string): LiveDevice {
  const effect = createEffect(GLOBAL_EFFECT_TRACK_ID, effectName, id);
  const [found] = mapSessionEffectsToDevices([effect], undefined).filter(
    (candidate) => candidate.id === id,
  );
  assert.ok(found, `no device for ${effectName}`);
  return found;
}

describe("modulatedKnobValue", () => {
  const modulation: AudioStageModulation = {
    mode: "transient",
    motion: "Bounce",
    reactivity: 0.5,
    amplitude: 1,
    lengthFrames: 8,
    parameters: [{ key: "_Cutoff", min: 0, max: 1 }],
  };

  it("doesn't move a knob Modulation leaves out", () => {
    assert.equal(
      modulatedKnobValue("cut-1", modulation, "missing", 0.5, AT),
      undefined,
    );
  });

  it("keeps a moved knob where it is set until Transient hears a hit", () => {
    assert.equal(
      modulatedKnobValue("cut-1", modulation, "_Cutoff", 0.5, AT),
      0.5,
    );
  });
});

describe("animatedKnobValue", () => {
  const parameters = [
    { key: "_LowIntensity", value: "0.5", numericValue: 0.5 },
    { key: "_HighIntensity", value: "0.25" },
  ];

  it("keeps the knob where it is set when the mode has no settings", () => {
    const animation = createDefaultAnimation("NegativeSplit");
    assert.ok(animation);
    const live = {
      ...device("NegativeSplit", "split-1"),
      animation: { ...animation, lfo: undefined, reactive: undefined },
    };
    const lfo = { kind: "lfo" as const, keys: new Set(["_LowIntensity"]) };
    const reactive = {
      kind: "reactive" as const,
      keys: new Set(["_LowIntensity"]),
    };
    assert.equal(
      animatedKnobValue(live, lfo, parameters, "_LowIntensity", AT),
      0.5,
    );
    assert.equal(
      animatedKnobValue(live, reactive, parameters, "_HighIntensity", AT),
      0.25,
    );
  });

  it("keeps the knob where it is set without any Animation", () => {
    const live = {
      ...device("NegativeSplit", "split-2"),
      animation: undefined,
    };
    const lfo = { kind: "lfo" as const, keys: new Set(["_LowIntensity"]) };
    assert.equal(
      animatedKnobValue(live, lfo, parameters, "_LowIntensity", AT),
      0.5,
    );
    assert.ok(
      Number.isNaN(animatedKnobValue(live, lfo, parameters, "missing", AT)),
    );
  });
});
