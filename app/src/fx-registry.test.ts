import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FX_EFFECT_DEFINITIONS,
  getEffectDefinition,
  getEffectDomain,
  getFallbackParameterDefinition,
  isAudioEffectName,
  isEffectSupportedIn,
  isHiddenParameterKey,
  isMidiEffectName,
} from "./fx-registry.ts";

describe("getFallbackParameterDefinition", () => {
  it("describes a string-valued raw key as a single-option enum", () => {
    const definition = getFallbackParameterDefinition("Mode", "Screen");

    assert.deepEqual(definition, {
      kind: "enum",
      key: "Mode",
      label: "Mode",
      options: ["Screen"],
      defaultValue: "Screen",
      hidden: false,
    });
  });

  it("keeps an empty string value as an enum option", () => {
    const definition = getFallbackParameterDefinition("Name", "");

    assert.equal(definition.kind, "enum");
    assert.equal(definition.defaultValue, "");
  });

  it("hides string-valued keys with the hidden prefix", () => {
    const definition = getFallbackParameterDefinition("_LAYERS_Ids", "a,b");

    assert.equal(definition.kind, "enum");
    assert.equal(definition.hidden, true);
  });

  it("describes a key without a string value as a 0-1 number", () => {
    const definition = getFallbackParameterDefinition("Amount");

    assert.equal(definition.kind, "number");
    assert.equal(definition.key, "Amount");
    assert.equal(definition.label, "Amount");
    assert.equal(definition.hidden, false);
    if (definition.kind !== "number") return;
    assert.equal(definition.min, 0);
    assert.equal(definition.max, 1);
    assert.equal(definition.defaultValue, 0);
  });

  it("hides number keys with the hidden prefix", () => {
    assert.equal(getFallbackParameterDefinition("_LAYERS_Mix").hidden, true);
  });
});

describe("isHiddenParameterKey", () => {
  it("matches only the hidden prefix", () => {
    assert.equal(isHiddenParameterKey("_LAYERS_Ids"), true);
    assert.equal(isHiddenParameterKey("Layers"), false);
  });
});

describe("getEffectDefinition", () => {
  it("returns a known definition by name", () => {
    const known = FX_EFFECT_DEFINITIONS[0];
    assert.ok(known);
    assert.equal(getEffectDefinition(known.effectName), known);
  });

  it("falls back to an unrecognized video effect supported everywhere", () => {
    const definition = getEffectDefinition("NotARealEffect");

    assert.equal(definition.known, false);
    assert.equal(definition.displayName, "NotARealEffect");
    assert.deepEqual(definition.parameters, []);
    assert.equal(getEffectDomain(definition), "video");
    assert.equal(isAudioEffectName("NotARealEffect"), false);
    assert.equal(isMidiEffectName("NotARealEffect"), false);
    for (const scope of definition.scopes) {
      assert.equal(isEffectSupportedIn("NotARealEffect", scope), true);
    }
  });

  it("classifies registered audio and MIDI effects by domain", () => {
    const audio = FX_EFFECT_DEFINITIONS.find((d) => d.domain === "audio");
    const midi = FX_EFFECT_DEFINITIONS.find((d) => d.domain === "midi");
    assert.ok(audio);
    assert.ok(midi);
    assert.equal(isAudioEffectName(audio.effectName), true);
    assert.equal(isMidiEffectName(audio.effectName), false);
    assert.equal(isMidiEffectName(midi.effectName), true);
    assert.equal(isAudioEffectName(midi.effectName), false);
  });
});
