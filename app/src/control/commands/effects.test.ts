import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../../app/constants.ts";
import { patchProjectState } from "../../app/session-project.ts";
import type { ProjectState } from "../../app/types.ts";
import { createFxClip } from "../../fx-clip.ts";
import {
  clipEffectTrackId,
  GLOBAL_EFFECT_TRACK_ID,
  type SessionEffect,
} from "../../fx-stack.ts";
import { createSyntheticClip } from "../../synthetic-clip.ts";
import { ControlFailure, type ControlHost } from "../types.ts";
import { effectCommands } from "./effects.ts";

function command(name: string) {
  const found = effectCommands.find((entry) => entry.name === name);
  assert.ok(found, `missing command ${name}`);
  return found;
}

const CLIP_OPTIONS = {
  laneId: "1",
  startQ: 0,
  durationQ: 4,
  bpm: 120,
  tint: "#000000",
  accent: "#ffffff",
};

// Two layers, a fill clip and an FX clip on layer 1.
const PROJECT = patchProjectState(INITIAL_PROJECT_STATE, {
  lanes: [
    { id: "1", name: "Layer 1", colorIndex: -1 },
    { id: "2", name: "Layer 2", colorIndex: -1 },
  ],
  clips: [
    createSyntheticClip("fill", "Fill", { ...CLIP_OPTIONS, id: "fill-1" }),
    createFxClip({ ...CLIP_OPTIONS, id: "fx-1" }),
  ] as ProjectState["clips"],
});

// Only the host methods the effect commands call; everything else throws.
function fakeHost(initial: ProjectState = PROJECT) {
  let project = initial;
  const labels: string[] = [];
  const host = {
    getProject: () => project,
    commit(label: string, updater: (current: ProjectState) => ProjectState) {
      labels.push(label);
      project = updater(project);
    },
  };
  return {
    host: new Proxy(host, {
      get(target, key) {
        if (key in target) {
          return target[key as keyof typeof target];
        }
        throw new Error(`unexpected host call: ${String(key)}`);
      },
    }) as unknown as ControlHost,
    labels,
    project: () => project,
  };
}

async function rejectsWith(run: () => unknown, code: string, message: RegExp) {
  await assert.rejects(
    async () => run(),
    (error: unknown) => {
      assert.ok(error instanceof ControlFailure);
      assert.equal(error.code, code);
      assert.match(error.message, message);
      return true;
    },
  );
}

type DescribedEffect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  index: number;
  enabled: boolean;
  parameters: Record<string, number | string>;
};

type ListedEffect = {
  effectName: string;
  domain: string;
  scopes: string[];
  parameters: Record<string, unknown>[];
};

async function add(
  fake: ReturnType<typeof fakeHost>,
  input: Record<string, unknown>,
) {
  return (await command("add_effect").run(fake.host, input)) as DescribedEffect;
}

function stackNames(project: ProjectState, trackId: string) {
  return project.effects
    .filter((effect) => effect.trackId === trackId)
    .map((effect) => effect.effectName);
}

describe("list_effects", () => {
  const listEffects = command("list_effects");

  async function list(input: Record<string, unknown> = {}) {
    return (await listEffects.run(fakeHost().host, input)) as ListedEffect[];
  }

  function parameter(listed: ListedEffect[], name: string, key: string) {
    const effect = listed.find((entry) => entry.effectName === name);
    assert.ok(effect, `missing effect ${name}`);
    const found = effect.parameters.find((entry) => entry.key === key);
    assert.ok(found, `missing parameter ${name}.${key}`);
    return found;
  }

  it("describes number, toggle, enum, flags and other parameters", async () => {
    const listed = await list();
    assert.deepEqual(parameter(listed, "Gain", "Mute"), {
      key: "Mute",
      label: "Mute",
      kind: "number",
      default: 0,
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    });
    const radius = parameter(listed, "GaussianBlur", "_Radius");
    assert.equal(radius.kind, "number");
    assert.equal("toggle" in radius, false);
    const distortion = parameter(listed, "Distortion", "_Type");
    assert.equal(distortion.kind, "enum");
    assert.ok(Array.isArray(distortion.options));
    assert.ok((distortion.options as string[]).length > 1);
    assert.deepEqual(parameter(listed, "Text", "FontStyle").options, [
      "Bold",
      "Italic",
      "Underline",
      "Strikethrough",
      "AllCaps",
    ]);
    const tint = parameter(listed, "Bloom", "_Tint");
    assert.deepEqual(Object.keys(tint).sort(), [
      "default",
      "key",
      "kind",
      "label",
    ]);
    assert.equal(tint.kind, "color");
  });

  it("leaves out hidden and display-only parameters", async () => {
    const listed = await list();
    const pixelate = listed.find((entry) => entry.effectName === "Pixelate");
    assert.deepEqual(
      pixelate?.parameters.map((entry) => entry.key),
      ["_NumPixels"],
    );
    const scopes = listed.find((entry) => entry.effectName === "Scopes");
    assert.deepEqual(scopes?.parameters, []);
  });

  it("offers Layout only on clip stacks, since every layer has one", async () => {
    const listed = await list();
    const layout = listed.find((entry) => entry.effectName === "Layout");
    assert.deepEqual(layout?.scopes, ["clip"]);
  });

  it("filters by domain", async () => {
    const audio = await list({ domain: "audio" });
    const video = await list({ domain: "video" });
    assert.ok(audio.length > 0 && video.length > 0);
    assert.ok(audio.every((entry) => entry.domain === "audio"));
    assert.ok(video.every((entry) => entry.domain === "video"));
    assert.ok(audio.some((entry) => entry.effectName === "Reverb"));
    assert.ok(!video.some((entry) => entry.effectName === "Reverb"));
    assert.ok((await list()).length >= audio.length + video.length);
  });
});

describe("add_effect", () => {
  it("adds an effect by display name, case-insensitively, at an index", async () => {
    const fake = fakeHost();
    const first = await add(fake, {
      effectName: "gaussianblur",
      target: "layer",
      targetId: "2",
    });
    const second = await add(fake, {
      effectName: "LOW CUT",
      target: "layer",
      targetId: "2",
      index: 0,
    });
    assert.equal(first.effectName, "GaussianBlur");
    assert.equal(second.effectName, "Low Cut");
    assert.equal(second.target, "layer");
    assert.equal(second.targetId, "2");
    assert.equal(second.index, 0);
    assert.deepEqual(fake.labels, ["Add Gaussian Blur", "Add Low Cut"]);
    assert.deepEqual(stackNames(fake.project(), "2"), [
      "Low Cut",
      "GaussianBlur",
    ]);
  });

  it("rejects an unknown effect name", async () => {
    const fake = fakeHost();
    await rejectsWith(
      () => add(fake, { effectName: "Warp9", target: "global" }),
      "not_found",
      /There is no "Warp9" effect/,
    );
    assert.deepEqual(fake.labels, []);
  });

  it("rejects an effect on a stack scope it doesn't support", async () => {
    const fake = fakeHost();
    await rejectsWith(
      () => add(fake, { effectName: "Retime", target: "layer", targetId: "1" }),
      "unavailable",
      /Retime can't go on a layer stack; it works on clip stacks\./,
    );
    await rejectsWith(
      () =>
        add(fake, { effectName: "Reverb", target: "clip", targetId: "fx-1" }),
      "unavailable",
      /can't go on a FX clip's stack/,
    );
    await rejectsWith(
      () => add(fake, { effectName: "Layout", target: "layer", targetId: "1" }),
      "unavailable",
      /Layout can't go on a layer stack; it works on clip stacks\./,
    );
    assert.deepEqual(fake.labels, []);
  });

  it("adds composite effects to an FX clip's own stack", async () => {
    const fake = fakeHost();
    const transition = await add(fake, {
      effectName: "Transition",
      target: "clip",
      targetId: "fx-1",
    });
    assert.equal(transition.target, "clip");
    assert.equal(transition.targetId, "fx-1");
    assert.deepEqual(stackNames(fake.project(), clipEffectTrackId("fx-1")), [
      "Transition",
    ]);
  });

  it("rejects a second Layout on a stack", async () => {
    const fake = fakeHost();
    const layout = await add(fake, {
      effectName: "Layout",
      target: "clip",
      targetId: "fill-1",
    });
    assert.equal(layout.effectName, "Layout");
    const before = fake.project();
    await rejectsWith(
      () =>
        add(fake, { effectName: "Layout", target: "clip", targetId: "fill-1" }),
      "unavailable",
      /Layout can't be added there; a stack takes one Layout/,
    );
    assert.equal(fake.project(), before);
    assert.deepEqual(fake.labels, ["Add Layout"]);
  });

  it("starts a Shape on a layer with a centered Transform", async () => {
    const fake = fakeHost();
    const shape = await add(fake, {
      effectName: "Shape",
      target: "layer",
      targetId: "2",
    });
    assert.equal(shape.effectName, "Shape");
    const names = stackNames(fake.project(), "2");
    assert.ok(names.includes("Shape"));
    assert.ok(names.includes("Transform"));
    assert.equal(fake.labels.length, 1);
  });

  it("adds a non-Shape effect without a Transform", async () => {
    const fake = fakeHost();
    await add(fake, { effectName: "Pixelate", target: "global" });
    assert.ok(
      stackNames(fake.project(), GLOBAL_EFFECT_TRACK_ID).includes("Pixelate"),
    );
    assert.ok(
      !stackNames(fake.project(), GLOBAL_EFFECT_TRACK_ID).includes("Transform"),
    );
  });
});

describe("set_effect_parameter", () => {
  const setParameter = command("set_effect_parameter");

  async function set(
    fake: ReturnType<typeof fakeHost>,
    effectId: string,
    key: string,
    value: unknown,
  ) {
    return (await setParameter.run(fake.host, {
      effectId,
      key,
      value,
    })) as DescribedEffect;
  }

  async function withEffect(
    effectName: string,
    target: string,
    targetId?: string,
  ) {
    const fake = fakeHost();
    const effect = await add(fake, { effectName, target, targetId });
    return { fake, id: effect.id };
  }

  function orderId(project: ProjectState) {
    const order = project.effects.find(
      (effect) =>
        effect.trackId === GLOBAL_EFFECT_TRACK_ID &&
        effect.effectName === "Order",
    );
    assert.ok(order, "the Global stack starts with Order");
    return order.id;
  }

  it("sets a number within its range", async () => {
    const { fake, id } = await withEffect("Reverb", "layer", "1");
    const result = await set(fake, id, "Mix", 0.25);
    assert.equal(result.parameters.Mix, 0.25);
    assert.equal(fake.labels.at(-1), "Change Reverb Mix");
  });

  it("rejects numbers of the wrong type or outside the range", async () => {
    const { fake, id } = await withEffect("Gain", "layer", "1");
    await rejectsWith(
      () => set(fake, id, "Gain", "loud"),
      "invalid_input",
      /^Gain: must be a number from -68 to 10\.$/,
    );
    await rejectsWith(
      () => set(fake, id, "Gain", 11),
      "invalid_input",
      /^Gain: 11 is outside -68–10\.$/,
    );
    await rejectsWith(
      () => set(fake, id, "Gain", -69),
      "invalid_input",
      /outside/,
    );
    assert.deepEqual(fake.labels, ["Add Gain"]);
  });

  it("rejects unknown, hidden and display-only parameters", async () => {
    const pixelate = await withEffect("Pixelate", "global");
    await rejectsWith(
      () => set(pixelate.fake, pixelate.id, "_LowIntensity", 0.5),
      "not_found",
      /^Pixelate has no parameter "_LowIntensity"\. Its parameters: "_NumPixels"\.$/,
    );
    await rejectsWith(
      () => set(pixelate.fake, pixelate.id, "Nope", 1),
      "not_found",
      /has no parameter "Nope"/,
    );
    const scopes = await withEffect("Scopes", "global");
    await rejectsWith(
      () => set(scopes.fake, scopes.id, "_Waveform", "x"),
      "not_found",
      /Its parameters: \.$/,
    );
  });

  it("matches enum options case-insensitively and stores the option's case", async () => {
    const { fake, id } = await withEffect("Order", "clip", "fx-1");
    const result = await set(fake, id, "Arrangement", "GRID");
    assert.equal(result.parameters.Arrangement, "Grid");
    await rejectsWith(
      () => set(fake, id, "Arrangement", "spiral"),
      "invalid_input",
      /^Order: must be one of "Vertical", "Horizontal", "Grid"\.$/,
    );
  });

  it("takes a comma-separated list of flags", async () => {
    const { fake, id } = await withEffect("Text", "clip", "fill-1");
    const result = await set(fake, id, "FontStyle", " Bold, ,Italic ");
    assert.equal(result.parameters.FontStyle, "Bold,Italic");
    assert.equal(
      (await set(fake, id, "FontStyle", "")).parameters.FontStyle,
      "",
    );
    await rejectsWith(
      () => set(fake, id, "FontStyle", "Bold,Wavy"),
      "invalid_input",
      /^Style: takes a comma-separated list of "Bold", "Italic", "Underline", "Strikethrough", "AllCaps"\.$/,
    );
  });

  it("checks layer lists against the session's layers", async () => {
    const fake = fakeHost();
    const id = orderId(fake.project());
    const result = await set(fake, id, "ExcludedLayers", "1, 2");
    assert.equal(result.parameters.ExcludedLayers, "1,2");
    await rejectsWith(
      () => set(fake, id, "ExcludedLayers", "1,7,8"),
      "invalid_input",
      /no layer has id "7", "8"\.$/,
    );
  });

  it("takes a single layer, or none, for a layer parameter", async () => {
    const { fake, id } = await withEffect("Mask", "layer", "1");
    assert.equal((await set(fake, id, "Target", "2")).parameters.Target, "2");
    assert.equal((await set(fake, id, "Target", "")).parameters.Target, "");
    await rejectsWith(
      () => set(fake, id, "Target", "1,2"),
      "invalid_input",
      /takes a single layer id, or an empty string for none\.$/,
    );
    await rejectsWith(
      () => set(fake, id, "Target", "9"),
      "invalid_input",
      /no layer has id "9"\.$/,
    );
  });

  it("takes strings for other parameter kinds", async () => {
    const { fake, id } = await withEffect("Bloom", "global");
    const result = await set(fake, id, "_Tint", "#ff0000");
    assert.equal(result.parameters._Tint, "#ff0000");
    await rejectsWith(
      () => set(fake, id, "_Tint", 5),
      "invalid_input",
      /must be a string\.$/,
    );
  });

  it("stores any value on an effect the registry doesn't know", async () => {
    const { fake, id } = await withEffect("Reverb", "layer", "1");
    const unknown = fakeHost(
      patchProjectState(fake.project(), {
        effects: fake
          .project()
          .effects.map(
            (effect): SessionEffect =>
              effect.id === id ? { ...effect, effectName: "Warp9" } : effect,
          ),
      }),
    );
    const result = await set(unknown, id, "Anything", 12345);
    assert.equal(result.effectName, "Warp9");
    assert.equal(unknown.labels[0], "Change Warp9 Anything");
  });

  it("rejects an unknown effect id", async () => {
    await rejectsWith(
      () => set(fakeHost(), "missing", "Mix", 1),
      "not_found",
      /missing/,
    );
  });
});

describe("update_effect", () => {
  const updateEffect = command("update_effect");

  it("bypasses an effect and moves it within its stack", async () => {
    const fake = fakeHost();
    await add(fake, { effectName: "Reverb", target: "layer", targetId: "2" });
    const blur = await add(fake, {
      effectName: "GaussianBlur",
      target: "layer",
      targetId: "2",
    });
    assert.notEqual(blur.index, 0);
    const result = (await updateEffect.run(fake.host, {
      effectId: blur.id,
      enabled: false,
      index: 0,
    })) as DescribedEffect;
    assert.equal(result.enabled, false);
    assert.equal(result.index, 0);
    assert.equal(fake.labels.at(-1), "Change GaussianBlur");
    assert.equal(stackNames(fake.project(), "2")[0], "GaussianBlur");
  });

  it("leaves the effect as it is when neither field is given", async () => {
    const fake = fakeHost();
    const blur = await add(fake, {
      effectName: "GaussianBlur",
      target: "layer",
      targetId: "2",
    });
    const before = fake.project().effects;
    const result = (await updateEffect.run(fake.host, {
      effectId: blur.id,
    })) as DescribedEffect;
    assert.deepEqual(result, blur);
    assert.equal(fake.project().effects, before);
  });
});

describe("remove_effect", () => {
  const removeEffect = command("remove_effect");

  it("removes an effect from its stack", async () => {
    const fake = fakeHost();
    const blur = await add(fake, {
      effectName: "GaussianBlur",
      target: "layer",
      targetId: "2",
    });
    assert.deepEqual(await removeEffect.run(fake.host, { effectId: blur.id }), {
      removed: blur.id,
    });
    assert.equal(fake.labels.at(-1), "Remove GaussianBlur");
    assert.ok(!fake.project().effects.some((effect) => effect.id === blur.id));
  });

  it("refuses to remove a layer's own Layout", async () => {
    const fake = fakeHost();
    const layout = fake
      .project()
      .effects.find(
        (effect) => effect.trackId === "1" && effect.effectName === "Layout",
      );
    assert.ok(layout, "layer 1 starts with a Layout");
    await rejectsWith(
      () => removeEffect.run(fake.host, { effectId: layout.id }),
      "unavailable",
      /^A layer's Layout effect can't be removed\.$/,
    );
    assert.deepEqual(fake.labels, []);
    assert.ok(fake.project().effects.includes(layout));
  });
});
