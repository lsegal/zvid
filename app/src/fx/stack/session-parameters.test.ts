import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionToProject } from "../../app/session-project.ts";
import { FX_EFFECT_DEFINITIONS } from "../../fx-registry.ts";
import type { ProjectSession } from "../../session.ts";
import { FEEDBACK_MAX, TIME_DEFAULT_MS } from "../effects/delay/delay.ts";
import { GAIN_MAX_DB } from "../effects/gain/gain.ts";
import { STAGES_DEFAULT } from "../effects/phaser/phaser.ts";
import { DEFAULT_SATURATION_TYPE } from "../effects/saturation/saturation.ts";
import { GLOBAL_EFFECT_TRACK_ID } from "./clip-stacks.ts";
import { mapEffects } from "./session-mapping.ts";
import { clampSessionEffectParameters } from "./session-parameters.ts";
import type { SessionEffect } from "./types.ts";

type SessionParameters = NonNullable<
  NonNullable<ProjectSession["effects"]>[number]["parameters"]
>;

const effect = (
  effectName: string,
  parameters: SessionParameters,
): NonNullable<ProjectSession["effects"]>[number] => ({
  id: `e-${effectName}`,
  trackId: GLOBAL_EFFECT_TRACK_ID,
  effectName,
  parameters,
});

const load = (...effects: NonNullable<ProjectSession["effects"]>) =>
  clampSessionEffectParameters(mapEffects(effects));

const param = (effects: SessionEffect[], name: string, key: string) =>
  effects
    .find((item) => item.effectName === name)
    ?.parameters.find((item) => item.key === key);

describe("clampSessionEffectParameters", () => {
  it("clamps numbers to their parameter's range", () => {
    const effects = load(
      effect("Delay", { Feedback: { floatValue: 5 } }),
      effect("Gain", { Gain: { floatValue: 1000000 } }),
    );
    assert.deepEqual(param(effects, "Delay", "Feedback"), {
      key: "Feedback",
      value: FEEDBACK_MAX.toFixed(3),
      numericValue: FEEDBACK_MAX,
    });
    assert.equal(param(effects, "Gain", "Gain")?.numericValue, GAIN_MAX_DB);
    const low = load(effect("Delay", { Feedback: { floatValue: -3 } }));
    assert.equal(param(low, "Delay", "Feedback")?.numericValue, 0);
  });

  it("gives a non-finite number its default", () => {
    // JSON.parse reads 1e999 as Infinity.
    const effects = load(effect("Delay", { Time: { floatValue: Infinity } }));
    assert.equal(
      param(effects, "Delay", "Time")?.numericValue,
      TIME_DEFAULT_MS,
    );
    const text = load(effect("Delay", { Time: { stringValue: "fast" } }));
    assert.equal(param(text, "Delay", "Time")?.numericValue, TIME_DEFAULT_MS);
  });

  it("gives an enum value that isn't an option its default", () => {
    const effects = load(
      effect("Saturation", { Type: { stringValue: "Bogus" } }),
      effect("Phaser", { Stages: { stringValue: "1000" } }),
    );
    assert.equal(
      param(effects, "Saturation", "Type")?.value,
      DEFAULT_SATURATION_TYPE,
    );
    assert.equal(param(effects, "Phaser", "Stages")?.value, STAGES_DEFAULT);
  });

  it("reads a numeric option saved as a number", () => {
    const effects = load(effect("Phaser", { Stages: { floatValue: 8 } }));
    assert.deepEqual(param(effects, "Phaser", "Stages"), {
      key: "Stages",
      value: "8",
    });
  });

  it("clamps every known effect's numbers and options", () => {
    for (const definition of FX_EFFECT_DEFINITIONS) {
      for (const parameter of definition.parameters) {
        const { key } = parameter;
        const open = (value: SessionParameters[string]) =>
          param(
            load(effect(definition.effectName, { [key]: value })),
            definition.effectName,
            key,
          );
        const label = `${definition.effectName} ${key}`;
        if (parameter.kind === "number") {
          const high = open({ floatValue: parameter.max * 10 + 1 });
          assert.equal(high?.numericValue, parameter.max, label);
          const low = open({ floatValue: parameter.min - 1 });
          assert.equal(low?.numericValue, parameter.min, label);
        } else if (parameter.kind === "enum") {
          const option = open({ stringValue: "Bogus" });
          assert.equal(option?.value, parameter.defaultValue, label);
          for (const value of parameter.options) {
            assert.equal(open({ stringValue: value })?.value, value, label);
          }
        }
      }
    }
  });

  it("keeps the option another spelling stands for", () => {
    const cases: [string, string, SessionParameters[string], string][] = [
      ["Layout", "Position", { stringValue: "Top Center" }, "Top"],
      ["Layout", "Position", { stringValue: "Middle" }, "Center"],
      ["Layout", "Position", { floatValue: 1 }, "Bottom"],
      ["Move", "Motion", { stringValue: "ease-in" }, "Ease In"],
      ["Move", "Waypoints", { floatValue: 2 }, "2"],
      ["Move", "Waypoints", { stringValue: "9" }, "4"],
      ["Text", "FontWeight", { stringValue: "700" }, "Bold"],
      ["Text", "FontWeight", { floatValue: 300 }, "Light"],
    ];
    for (const [name, key, stored, value] of cases) {
      const effects = load(effect(name, { [key]: stored }));
      assert.deepEqual(param(effects, name, key), { key, value });
    }
  });

  it("keeps valid values, unknown keys and unknown effects as saved", () => {
    const mapped = mapEffects([
      effect("Delay", {
        Feedback: { floatValue: 0.5 },
        Sync: { stringValue: "off" },
        Wobble: { floatValue: 99 },
      }),
      effect("Distortion", {
        _Type: { stringValue: "twirl" },
        _Amount: { floatValue: -0.5 },
        Wobble: { stringValue: "Bogus" },
      }),
      effect("NotAnEffect", { Amount: { floatValue: 1e9 } }),
    ]);
    assert.equal(clampSessionEffectParameters(mapped), mapped);
  });

  it("reads a malformed parameter without throwing", () => {
    const effects = load(
      effect("Delay", {
        Feedback: { floatValue: "loud" as unknown as number },
      }),
    );
    assert.equal(param(effects, "Delay", "Feedback")?.numericValue, undefined);
    assert.equal(param(effects, "Delay", "Feedback")?.value, "0.000");
  });
});

describe("opening a session with out-of-range effect parameters", () => {
  it("loads them clamped, so they save clamped", () => {
    const project = sessionToProject(
      {
        timeline: { bpm: 120, fps: 30 },
        tracks: [],
        clips: [],
        effects: [
          effect("Delay", {
            Sync: { stringValue: "Off" },
            Feedback: { floatValue: 5 },
          }),
          effect("Saturation", { Type: { stringValue: "Bogus" } }),
          effect("Exposure", { _Stops: { floatValue: 41 } }),
          effect("Distortion", { _Edges: { stringValue: "Bogus" } }),
        ],
      },
      [],
    );
    assert.equal(
      param(project.effects, "Delay", "Feedback")?.numericValue,
      FEEDBACK_MAX,
    );
    assert.equal(param(project.effects, "Delay", "Sync")?.value, "Off");
    assert.equal(
      param(project.effects, "Saturation", "Type")?.value,
      DEFAULT_SATURATION_TYPE,
    );
    assert.equal(param(project.effects, "Exposure", "_Stops")?.numericValue, 4);
    assert.equal(
      param(project.effects, "Distortion", "_Edges")?.value,
      "Clamp",
    );
  });
});
