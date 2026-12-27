import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toggleLayerId } from "./composition-order.ts";
import { STEREO_EFFECT_NAME, WIDTH_KEY } from "./fx/effects/stereo/stereo.ts";
import {
  ATTACK_KEY,
  TRANSIENT_SHAPER_EFFECT_NAME,
} from "./fx/effects/transient-shaper/transient-shaper.ts";
import {
  addableEffectsFor,
  canMoveDevice,
  canSelectFxDevice,
  canStartFxChainPan,
  describeArrangedLayers,
  describeDeviceMove,
  describeMaskTarget,
  deviceLayerOptions,
  dropSlotToStackIndex,
  excludeAllLayers,
  FX_COLLAPSED_STORAGE_KEY,
  FX_EFFECT_CATEGORIES,
  getAutoScrollDelta,
  getDefaultLaneId,
  getDropSlot,
  getFxClipName,
  getFxPanelTitle,
  getParameterDisplayScale,
  getParameterFormat,
  getStackMoveIndex,
  groupAddableEffects,
  groupChainDevices,
  isNoopDropSlot,
  isPinnedDevice,
  knobColumnCount,
  readCollapsedDevices,
  resolveSelectedLaneId,
  SOURCE_CLIP_COLLAPSE_KEY,
  splitDeviceParameters,
  splitKnobRows,
  stepSelectedLaneId,
  toggleCollapsedDevice,
  writeCollapsedDevices,
} from "./fx-chain.ts";
import {
  FX_EFFECT_DEFINITIONS,
  type FxEffectDomain,
  type FxEffectScope,
} from "./fx-registry.ts";
import {
  clipEffectTrackId,
  type FxDevice,
  GLOBAL_EFFECT_TRACK_ID,
  mapSessionEffectsToDevices,
  moveEffect,
  type SessionEffect,
} from "./fx-stack.ts";

function effect(
  id: string,
  trackId: string,
  effectName: string,
): SessionEffect {
  return { id, trackId, effectName, parameters: [], enabled: true };
}

// Layer 3 of dogfood3.lvp with its own Layout, plus a Global effect.
const DOGFOOD_EFFECTS = [
  effect("fx-layout", "3", "Layout"),
  effect("fx-1", "3", "Pixelate"),
  effect("fx-2", "3", "Colorize"),
  effect("fx-global", GLOBAL_EFFECT_TRACK_ID, "Colorize"),
  effect("fx-3", "3", "NegativeSplit"),
  effect("fx-4", "3", "AnalogGlitch"),
  effect("fx-other", "1", "ZoomAndPan"),
];

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe("groupChainDevices", () => {
  it("lists the layer stack in order, then the Global stack", () => {
    const groups = groupChainDevices(
      mapSessionEffectsToDevices(DOGFOOD_EFFECTS, "3", "Layer 3"),
      "video",
    );
    assert.deepEqual(
      groups.layer.map((device) => device.name),
      ["Layout", "Pixelate", "Colorize", "Negative Split", "Analog Glitch"],
    );
    assert.deepEqual(
      groups.global.map((device) => device.name),
      ["Colorize"],
    );
  });

  it("shows nothing for a stack with no effects", () => {
    const groups = groupChainDevices(
      mapSessionEffectsToDevices([], "2", "Layer 2"),
      "video",
    );
    assert.deepEqual(groups, { global: [], layer: [], clip: [] });
  });

  it("shows only the audio devices for audio clips", () => {
    const groups = groupChainDevices(
      mapSessionEffectsToDevices(
        [
          ...DOGFOOD_EFFECTS,
          effect("fx-gain", clipEffectTrackId("clip-a"), "Gain"),
          effect("fx-pixelate", clipEffectTrackId("clip-a"), "Pixelate"),
          effect("fx-master", GLOBAL_EFFECT_TRACK_ID, "Gain"),
        ],
        "3",
        "Layer 3",
        [],
        new Set(),
        clipEffectTrackId("clip-a"),
      ),
      "audio",
    );
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(groups).map(([group, devices]) => [
          group,
          devices.map((device) => device.id),
        ]),
      ),
      { global: ["fx-master"], layer: [], clip: ["fx-gain"] },
    );
  });

  it("offers only audio effects on an audio clip", () => {
    const effects = addableEffectsFor("clip", "audio");
    assert.ok(effects.every((definition) => definition.domain === "audio"));
    assert.deepEqual(
      effects.slice(0, 2).map((definition) => definition.effectName),
      ["Gain", "EQ"],
    );
  });

  it("offers the MIDI effects only on a MIDI clip's stacks and a media-less track's", () => {
    const names = (group: FxEffectScope, kind?: string) =>
      addableEffectsFor(group, kind).map((definition) => definition.effectName);
    const midi = names("clip", "midi");
    assert.deepEqual(
      midi.filter((name) => name === "Synth" || name === "Arpeggiator"),
      ["Arpeggiator", "Synth"],
    );
    // A MIDI clip has no picture, so it offers no video effects.
    assert.ok(
      addableEffectsFor("clip", "midi").every(
        (definition) =>
          definition.domain === "audio" || definition.domain === "midi",
      ),
    );
    assert.ok(midi.includes("Gain"));
    for (const [group, kind] of [
      ["layer", "midi"],
      ["layer", "midiTrack"],
    ] as const) {
      const offered = names(group, kind);
      assert.ok(offered.includes("Synth"), `${group} ${kind}`);
      assert.ok(offered.includes("Arpeggiator"), `${group} ${kind}`);
    }
    // A media-less track may yet hold anything, so it still offers the rest.
    assert.ok(names("layer", "midiTrack").includes("Colorize"));
    for (const [group, kind] of [
      ["clip", undefined],
      ["clip", "audio"],
      ["clip", "video"],
      ["clip", "midiTrack"],
      ["layer", undefined],
      ["layer", "audio"],
      ["layer", "video"],
      ["global", "midi"],
      ["global", "midiTrack"],
      ["fxClip", undefined],
    ] as const) {
      const offered = names(group, kind);
      assert.equal(offered.includes("Synth"), false, `${group} ${kind}`);
      assert.equal(offered.includes("Arpeggiator"), false, `${group} ${kind}`);
    }
  });

  it("shows a MIDI clip's audio and MIDI devices, not video ones", () => {
    const device = (id: string, domain: FxEffectDomain) =>
      ({ id, domain, group: "clip" }) as FxDevice;
    const groups = groupChainDevices(
      [
        device("synth", "midi"),
        device("gain", "audio"),
        device("blur", "video"),
      ],
      "midi",
    );
    assert.deepEqual(
      groups.clip.map((item) => item.id),
      ["synth", "gain"],
    );
  });

  it("lists the selected clip's own stack, apart from other clips'", () => {
    const effects = [
      ...DOGFOOD_EFFECTS,
      effect("fx-clip", clipEffectTrackId("clip-a"), "Transform"),
      effect("fx-other-clip", clipEffectTrackId("clip-b"), "Pixelate"),
    ];
    const groups = groupChainDevices(
      mapSessionEffectsToDevices(
        effects,
        "3",
        "Layer 3",
        [],
        new Set(),
        clipEffectTrackId("clip-a"),
      ),
      "video",
    );
    assert.deepEqual(
      groups.clip.map((device) => [device.name, device.subtitle]),
      [["Transform", "Clip"]],
    );
    assert.equal(groups.clip[0].unsupported, undefined);
    assert.equal(groups.layer.length, 5);
    assert.equal(groups.global.length, 1);
  });

  it("lists no clip stack without a selected clip", () => {
    const effects = [
      ...DOGFOOD_EFFECTS,
      effect("fx-clip", clipEffectTrackId("clip-a"), "Transform"),
    ];
    const groups = groupChainDevices(
      mapSessionEffectsToDevices(effects, "3", "Layer 3"),
      "video",
    );
    assert.deepEqual(groups.clip, []);
  });
});

describe("getFxPanelTitle", () => {
  it("names the selected clip and its layer", () => {
    assert.equal(
      getFxPanelTitle("Layer 2", "Text"),
      "Clip Text Effects (Layer 2)",
    );
  });

  it("names the layer when no clip is selected", () => {
    assert.equal(getFxPanelTitle("Layer 2", undefined), "Layer 2 Effects");
  });

  it("names the Global stack when nothing is selected", () => {
    assert.equal(getFxPanelTitle(undefined, undefined), "Global Effects");
  });
});

describe("getFxClipName", () => {
  it("uses the clip's label", () => {
    assert.equal(getFxClipName("Intro.mp4", "Hello"), "Intro.mp4");
  });

  it("falls back to the first line of the clip's text", () => {
    assert.equal(getFxClipName("  ", " Hello "), "Hello");
  });

  it("still names a clip with neither", () => {
    assert.equal(getFxClipName(""), "Untitled");
  });
});

describe("groupAddableEffects", () => {
  it("lists a MIDI clip's MIDI effects first, under their own heading", () => {
    const groups = groupAddableEffects(addableEffectsFor("clip", "midi"));
    assert.deepEqual(
      groups.map((group) => group.label),
      ["MIDI", "Audio"],
    );
    assert.deepEqual(
      groups[0].categories.map((category) => [
        category.label,
        category.effects.map((definition) => definition.displayName),
      ]),
      [["MIDI", ["Arpeggiator", "Synth", "Granular", "Drum Rack"]]],
    );
  });

  it("lists the video effects, then the audio ones", () => {
    const groups = groupAddableEffects(addableEffectsFor("clip"));
    assert.deepEqual(
      groups.map((group) => [
        group.label,
        group.effects.map((definition) => definition.effectName),
      ]),
      [
        [
          "Video",
          addableEffectsFor("clip")
            .filter((definition) => definition.domain !== "audio")
            .map((definition) => definition.effectName),
        ],
        [
          "Audio",
          addableEffectsFor("clip")
            .filter((definition) => definition.domain === "audio")
            .map((definition) => definition.effectName),
        ],
      ],
    );
  });

  it("leaves out empty groups", () => {
    assert.deepEqual(
      groupAddableEffects(addableEffectsFor("fxClip")).map(
        (group) => group.domain,
      ),
      ["video"],
    );
  });
});

describe("effect categories", () => {
  it("gives every registered effect a category the add menus list", () => {
    const categories = FX_EFFECT_CATEGORIES.map((entry) => entry.category);
    for (const definition of FX_EFFECT_DEFINITIONS) {
      assert.ok(
        categories.includes(definition.category),
        `${definition.effectName} has no add-menu category`,
      );
    }
  });

  it("splits each group into its categories, in a fixed order", () => {
    const groups = groupAddableEffects(addableEffectsFor("clip", "text"));
    assert.deepEqual(
      groups.map((group) => [
        group.label,
        group.categories.map((category) => category.label),
      ]),
      [
        [
          "Video",
          [
            "Transform",
            "Color",
            "Blur",
            "Distort",
            "Glitch",
            "Stylize",
            "Text",
          ],
        ],
        [
          "Audio",
          [
            "Volume & Stereo",
            "EQ & Filter",
            "Dynamics",
            "Modulation & Delay",
            "Distortion",
            "Utility",
          ],
        ],
      ],
    );
    for (const group of groups) {
      assert.deepEqual(
        group.categories
          .flatMap((category) => category.effects)
          .map((definition) => definition.effectName)
          .toSorted(),
        group.effects.map((definition) => definition.effectName).toSorted(),
      );
    }
  });

  it("keeps menu order within a category", () => {
    const audio = groupAddableEffects(addableEffectsFor("clip")).find(
      (group) => group.domain === "audio",
    );
    assert.deepEqual(
      audio?.categories
        .find((category) => category.category === "eq")
        ?.effects.map((definition) => definition.effectName),
      ["EQ", "Low Cut", "High Cut"],
    );
  });

  it("leaves out categories with nothing addable in the scope", () => {
    assert.deepEqual(
      groupAddableEffects(addableEffectsFor("fxClip")).map((group) =>
        group.categories.map((category) => category.category),
      ),
      [["transform", "color", "blur", "distort", "glitch", "stylize"]],
    );
  });
});

describe("addableEffectsFor", () => {
  const names = (group: "layer" | "global" | "clip" | "fxClip") =>
    addableEffectsFor(group).map((definition) => definition.effectName);
  // Every audio effect is offered on every stack, after the video ones;
  // each audio effect's own tests check its place among them.
  const withAudio = (group: "layer" | "global" | "clip", video: string[]) => {
    const audio = addableEffectsFor(group)
      .filter((definition) => definition.domain === "audio")
      .map((definition) => definition.effectName);
    assert.ok(audio.includes("Gain") && audio.includes("EQ"));
    return [...video, ...audio];
  };

  it("offers only effects scoped to the Global stack in the Global menu", () => {
    assert.ok(
      addableEffectsFor("global").every((definition) =>
        definition.scopes.includes("global"),
      ),
    );
    assert.deepEqual(
      names("global"),
      withAudio("global", [
        "ZoomAndPan",
        "Colorize",
        "Exposure",
        "Contrast",
        "Levels",
        "Scopes",
        "LUT",
        "Pixelate",
        "NegativeSplit",
        "AnalogGlitch",
        "Distortion",
        "Caustics",
        "Refraction",
        "DigitalGlitch",
        "Bloom",
        "GaussianBlur",
        "MotionBlur",
        "Order",
      ]),
    );
  });

  it("offers only layer-scoped effects in the layer menu", () => {
    assert.ok(
      addableEffectsFor("layer").every((definition) =>
        definition.scopes.includes("layer"),
      ),
    );
    assert.deepEqual(
      names("layer"),
      withAudio("layer", [
        "ZoomAndPan",
        "Colorize",
        "Exposure",
        "Contrast",
        "Levels",
        "Scopes",
        "LUT",
        "Pixelate",
        "NegativeSplit",
        "AnalogGlitch",
        "Distortion",
        "Caustics",
        "Refraction",
        "DigitalGlitch",
        "Bloom",
        "GaussianBlur",
        "MotionBlur",
        "Transform",
        "Opacity",
        "Shape",
        "Move",
        "Mask",
        "Color",
      ]),
    );
  });

  it("offers Layout only on a clip, since every layer already has one", () => {
    assert.ok(!names("layer").includes("Layout"));
    assert.ok(!names("global").includes("Layout"));
    assert.ok(!names("fxClip").includes("Layout"));
    assert.ok(names("clip").includes("Layout"));
    assert.ok(
      !addableEffectsFor("clip", undefined, [{ effectName: "Layout" }]).some(
        (definition) => definition.effectName === "Layout",
      ),
      "a clip keeps one Layout",
    );
  });

  it("offers only clip-scoped effects in the clip menu", () => {
    assert.ok(
      addableEffectsFor("clip").every((definition) =>
        definition.scopes.includes("clip"),
      ),
    );
    assert.ok(names("clip").includes("Transform"));
    assert.ok(!names("clip").includes("Order"));
  });

  it("offers Color, which paints fill clips, on layers and clips", () => {
    assert.ok(names("layer").includes("Color"));
    assert.ok(names("clip").includes("Color"));
    assert.ok(!names("global").includes("Color"));
  });

  it("offers Text, which styles text clips, on a text clip without one only", () => {
    const text = (
      group: FxEffectScope,
      kind?: string,
      stack = [] as Pick<FxDevice, "effectName">[],
    ) =>
      addableEffectsFor(group, kind, stack).some(
        (definition) => definition.effectName === "Text",
      );
    assert.ok(text("clip", "text"));
    assert.ok(!text("clip", "text", [{ effectName: "Text" }]));
    for (const kind of [undefined, "video", "image", "fill"]) {
      assert.ok(!text("clip", kind), `Text offered on a ${kind} clip`);
    }
    assert.ok(!text("fxClip"));
    assert.ok(!text("layer", "text"));
    assert.ok(!text("global", "text"));
  });

  it("offers Mask on layers, clips and FX clips", () => {
    assert.ok(names("layer").includes("Mask"));
    assert.ok(names("clip").includes("Mask"));
    assert.ok(names("fxClip").includes("Mask"));
    assert.ok(!names("global").includes("Mask"));
  });

  it("offers Order on the Global stack only", () => {
    assert.ok(names("global").includes("Order"));
    assert.ok(!names("layer").includes("Order"));
  });
});

describe("getParameterFormat", () => {
  it("uses the registry format for known parameters", () => {
    assert.equal(getParameterFormat("Colorize", "_HueOffset")(0.5), "+180°");
    assert.equal(getParameterFormat("Pixelate", "_NumPixels")(0.5), "50%");
    assert.equal(getParameterFormat("Transform", "PositionX")(0.25), "+25%");
    assert.equal(getParameterFormat("Transform", "ScaleY")(1.5), "150%");
    assert.equal(getParameterFormat("Transform", "Rotation")(-45), "-45°");
    assert.equal(getParameterFormat("Order", "GridSize")(3), "3×3");
    assert.equal(getParameterFormat("Order", "Spacing")(4), "4 px");
  });

  it("falls back to raw numbers for unknown parameters", () => {
    assert.equal(getParameterFormat("Mystery", "_Amount")(0.25), "0.250");
  });
});

describe("knobColumnCount", () => {
  it("keeps knobs to two rows of at least two columns", () => {
    const layouts = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((count) => {
      const columns = knobColumnCount(count);
      return [count, columns, Math.ceil(count / columns)];
    });
    assert.deepEqual(layouts, [
      [0, 1, 0],
      [1, 1, 1],
      [2, 2, 1],
      [3, 2, 2],
      [4, 2, 2],
      [5, 3, 2],
      [6, 3, 2],
      [7, 4, 2],
      [8, 4, 2],
    ]);
  });

  it("lays Transform out as X Y Width Height / Origin X Origin Y Rotation", () => {
    const [transform] = mapSessionEffectsToDevices(
      [effect("fx-transform", "3", "Transform")],
      "3",
    );
    const { controls, knobs } = splitDeviceParameters(transform.parameters);
    const columns = knobColumnCount(knobs.length);
    const rows = [];
    for (let start = 0; start < knobs.length; start += columns) {
      rows.push(knobs.slice(start, start + columns).map((knob) => knob.label));
    }

    assert.deepEqual(controls, []);
    assert.deepEqual(rows, [
      ["X", "Y", "Width", "Height"],
      ["Origin X", "Origin Y", "Rotation"],
    ]);
  });

  it("lays Move out as a Motion row, then labeled Start and End rows, with no Waypoints control", () => {
    const [move] = mapSessionEffectsToDevices(
      [effect("fx-move", "3", "Move")],
      "3",
    );
    const { controls, knobs } = splitDeviceParameters(move.parameters);
    const transformRow = [
      "X",
      "Y",
      "Width",
      "Height",
      "Origin X",
      "Origin Y",
      "Rotation",
    ];

    assert.deepEqual(
      controls.map((control) => [control.label, control.stringValue]),
      [["Motion", "Ease In Out"]],
    );
    assert.deepEqual(
      splitKnobRows(knobs, move.knobRows)?.map((row) => [
        row.label,
        row.knobs.map((knob) => knob.label),
      ]),
      [
        ["Start", transformRow],
        ["End", transformRow],
      ],
    );
    assert.equal(knobs[0].key, "StartPositionX");
    assert.equal(knobs[7].key, "EndPositionX");
  });

  it("adds a labeled row and the Path for each of a Move's waypoints", () => {
    const [move] = mapSessionEffectsToDevices(
      [
        {
          ...effect("fx-move", "3", "Move"),
          parameters: [{ key: "Waypoints", value: "2" }],
        },
      ],
      "3",
    );
    const { controls, knobs } = splitDeviceParameters(move.parameters);

    assert.deepEqual(
      controls.map((control) => control.label),
      ["Motion", "Path"],
    );
    assert.deepEqual(
      splitKnobRows(knobs, move.knobRows)?.map((row) => [
        row.label,
        row.knobs[0].key,
      ]),
      [
        ["Start", "StartPositionX"],
        ["Point 1", "Point1PositionX"],
        ["Point 2", "Point2PositionX"],
        ["End", "EndPositionX"],
      ],
    );
  });
});

describe("splitKnobRows", () => {
  it("splits knobs evenly into the labeled rows", () => {
    assert.deepEqual(splitKnobRows([1, 2, 3, 4], ["A", "B"]), [
      { label: "A", knobs: [1, 2] },
      { label: "B", knobs: [3, 4] },
    ]);
  });

  it("leaves knobs without labels or an even split to the usual rows", () => {
    assert.equal(splitKnobRows([1, 2, 3], ["A", "B"]), undefined);
    assert.equal(splitKnobRows([1, 2], undefined), undefined);
    assert.equal(splitKnobRows([], ["A"]), undefined);
  });
});

describe("splitDeviceParameters", () => {
  it("puts enum controls before the knob grid", () => {
    const [order] = mapSessionEffectsToDevices(
      [
        {
          ...effect("fx-order", GLOBAL_EFFECT_TRACK_ID, "Order"),
          parameters: [{ key: "Arrangement", value: "Grid" }],
        },
      ],
      "3",
    );
    const { controls, knobs } = splitDeviceParameters(order.parameters);

    assert.deepEqual(
      controls.map((control) => control.key),
      ["Arrangement", "ExcludedLayers"],
    );
    assert.deepEqual(
      knobs.map((knob) => knob.key),
      ["GridSize", "Spacing", "Margin", "BorderColor"],
    );
  });

  it("keeps a color listed before the knobs with the controls", () => {
    const [color] = mapSessionEffectsToDevices(
      [effect("fx-color", "3", "Color")],
      "3",
    );
    const { controls, knobs } = splitDeviceParameters(color.parameters);

    assert.deepEqual(
      controls.map((control) => control.key),
      ["Mode", "Color"],
    );
    assert.deepEqual(
      knobs.map((knob) => knob.key),
      ["Opacity"],
    );
  });
});

describe("collapsed device storage", () => {
  it("round-trips collapsed device ids", () => {
    const storage = memoryStorage();
    writeCollapsedDevices(storage, new Set(["fx-2", "fx-1"]));
    assert.equal(
      storage.values.get(FX_COLLAPSED_STORAGE_KEY),
      '["fx-1","fx-2"]',
    );
    assert.deepEqual(Array.from(readCollapsedDevices(storage)).sort(), [
      "fx-1",
      "fx-2",
    ]);
  });

  it("ignores missing, malformed and non-string entries", () => {
    assert.equal(readCollapsedDevices(undefined).size, 0);
    assert.equal(readCollapsedDevices(memoryStorage()).size, 0);
    assert.equal(
      readCollapsedDevices(
        memoryStorage({ [FX_COLLAPSED_STORAGE_KEY]: "{not json" }),
      ).size,
      0,
    );
    assert.deepEqual(
      Array.from(
        readCollapsedDevices(
          memoryStorage({ [FX_COLLAPSED_STORAGE_KEY]: '["fx-1", 4, null]' }),
        ),
      ),
      ["fx-1"],
    );
  });

  it("survives storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    assert.equal(readCollapsedDevices(broken).size, 0);
    assert.doesNotThrow(() => writeCollapsedDevices(broken, new Set(["fx-1"])));
  });

  it("toggles one device without mutating the input", () => {
    const collapsed = new Set(["fx-1"]);
    assert.deepEqual(
      Array.from(toggleCollapsedDevice(collapsed, "fx-2")).sort(),
      ["fx-1", "fx-2"],
    );
    assert.deepEqual(Array.from(toggleCollapsedDevice(collapsed, "fx-1")), []);
    assert.deepEqual(Array.from(collapsed), ["fx-1"]);
  });

  it("stores the Clip widget's fold beside the devices'", () => {
    const storage = memoryStorage();
    const collapsed = toggleCollapsedDevice(
      new Set(["fx-1"]),
      SOURCE_CLIP_COLLAPSE_KEY,
    );
    writeCollapsedDevices(storage, collapsed);
    const restored = readCollapsedDevices(storage);
    assert.ok(restored.has(SOURCE_CLIP_COLLAPSE_KEY));
    assert.ok(restored.has("fx-1"));
    assert.equal(
      toggleCollapsedDevice(restored, SOURCE_CLIP_COLLAPSE_KEY).has(
        SOURCE_CLIP_COLLAPSE_KEY,
      ),
      false,
    );
  });
});

describe("drag reordering", () => {
  // Midpoints of four 100px panels starting at x = 0 with a 10px gap.
  const midpoints = [50, 160, 270, 380];

  it("finds the slot between panels under the pointer", () => {
    assert.equal(getDropSlot(midpoints, 10), 0);
    assert.equal(getDropSlot(midpoints, 100), 1);
    assert.equal(getDropSlot(midpoints, 300), 3);
    assert.equal(getDropSlot(midpoints, 900), 4);
    assert.equal(getDropSlot([], 900), 0);
  });

  it("maps slots to moveEffect indices and skips no-op drops", () => {
    // Dragging the second device (index 1).
    assert.equal(dropSlotToStackIndex(1, 0), 0);
    assert.equal(dropSlotToStackIndex(1, 3), 2);
    assert.equal(dropSlotToStackIndex(1, 4), 3);
    assert.ok(isNoopDropSlot(1, 1));
    assert.ok(isNoopDropSlot(1, 2));
    assert.ok(!isNoopDropSlot(1, 0));
    assert.ok(!isNoopDropSlot(1, 3));
  });

  it("drops Colorize before Pixelate on Layer 3", () => {
    // Colorize is at index 2; the pointer lands left of Pixelate's midpoint.
    const next = moveEffect(
      DOGFOOD_EFFECTS,
      "fx-2",
      dropSlotToStackIndex(2, getDropSlot(midpoints, 100)),
    );
    const layer = groupChainDevices(
      mapSessionEffectsToDevices(next, "3", "Layer 3"),
      "video",
    ).layer;
    assert.deepEqual(
      layer.map((device) => device.name),
      ["Layout", "Colorize", "Pixelate", "Negative Split", "Analog Glitch"],
    );
  });

  it("auto-scrolls faster the closer the pointer is to an edge", () => {
    assert.equal(getAutoScrollDelta(300, 0, 600), 0);
    assert.equal(getAutoScrollDelta(0, 0, 600), -18);
    assert.equal(getAutoScrollDelta(600, 0, 600), 18);
    const near = getAutoScrollDelta(590, 0, 600);
    const far = getAutoScrollDelta(560, 0, 600);
    assert.ok(near > far && far > 0);
    assert.equal(getAutoScrollDelta(-50, 0, 600), -18);
    assert.equal(getAutoScrollDelta(10, 0, 0), 0);
  });

  it("announces moves with the position in the stack", () => {
    const [colorize] = mapSessionEffectsToDevices(
      [DOGFOOD_EFFECTS[2]],
      "3",
      "Layer 3",
    ).filter((device) => device.name === "Colorize");
    assert.equal(
      describeDeviceMove(colorize, 0, 4),
      "Moved Colorize to position 1 of 4 in Layer 3",
    );
    const [global] = mapSessionEffectsToDevices([DOGFOOD_EFFECTS[3]], "3");
    assert.equal(
      describeDeviceMove(global, 0, 1),
      "Moved Colorize to position 1 of 1 in Global",
    );
  });
});

describe("moving devices between stacks", () => {
  const clip = clipEffectTrackId("c1");
  const groups = groupChainDevices(
    mapSessionEffectsToDevices(
      [
        ...DOGFOOD_EFFECTS,
        effect("order", GLOBAL_EFFECT_TRACK_ID, "Order"),
        effect("move", "3", "Transform"),
        effect("text", clip, "Text"),
        effect("blur", clip, "GaussianBlur"),
        effect("reverse", clip, "Reverse"),
      ],
      "3",
      "Layer 3",
      [],
      new Set(),
      clip,
    ),
    "video",
  );
  const find = (id: string) =>
    [...groups.global, ...groups.layer, ...groups.clip].find(
      (device) => device.id === id,
    ) as FxDevice;

  it("pins a clip's content device", () => {
    assert.ok(isPinnedDevice(find("text")));
    assert.ok(!isPinnedDevice(find("blur")));
    // A layer's Layout still reorders within its stack.
    assert.ok(!isPinnedDevice(find("fx-layout")));
  });

  it("reorders within a stack, but never ahead of the content device", () => {
    assert.ok(canMoveDevice(groups, find("fx-2"), "layer", 0, "clip"));
    assert.ok(canMoveDevice(groups, find("fx-layout"), "layer", 3, "clip"));
    assert.ok(!canMoveDevice(groups, find("fx-2"), "layer", 6, "clip"));
    assert.ok(canMoveDevice(groups, find("reverse"), "clip", 1, "clip"));
    assert.ok(!canMoveDevice(groups, find("reverse"), "clip", 0, "clip"));
    assert.ok(!canMoveDevice(groups, find("text"), "clip", 1, "clip"));
  });

  it("moves devices to stacks their effect is designed for", () => {
    // Colorize works everywhere.
    assert.ok(canMoveDevice(groups, find("fx-global"), "layer", 0, "clip"));
    assert.ok(canMoveDevice(groups, find("fx-global"), "clip", 3, "clip"));
    assert.ok(canMoveDevice(groups, find("fx-2"), "global", 0, "clip"));
    assert.ok(canMoveDevice(groups, find("blur"), "global", 2, "clip"));
    // Nothing goes ahead of the clip's Text, or past a stack's end.
    assert.ok(!canMoveDevice(groups, find("fx-global"), "clip", 0, "clip"));
    assert.ok(!canMoveDevice(groups, find("fx-global"), "clip", 4, "clip"));
    // Transform never goes on the Global stack; Reverse is clip-only.
    assert.ok(!canMoveDevice(groups, find("move"), "global", 0, "clip"));
    assert.ok(canMoveDevice(groups, find("move"), "clip", 1, "clip"));
    assert.ok(!canMoveDevice(groups, find("reverse"), "layer", 0, "clip"));
    assert.ok(!canMoveDevice(groups, find("reverse"), "global", 0, "clip"));
    // Order goes on an FX clip's stack only.
    assert.ok(!canMoveDevice(groups, find("order"), "clip", 1, "clip"));
    assert.ok(canMoveDevice(groups, find("order"), "clip", 1, "fxClip"));
    // Content devices stay on their stack.
    assert.ok(!canMoveDevice(groups, find("fx-layout"), "clip", 1, "clip"));
    assert.ok(!canMoveDevice(groups, find("text"), "layer", 0, "clip"));
  });

  it("sends a device to the near end of another stack", () => {
    assert.equal(getStackMoveIndex(groups, find("fx-2"), "global"), 2);
    assert.equal(getStackMoveIndex(groups, find("fx-2"), "clip"), 1);
    assert.equal(getStackMoveIndex(groups, find("fx-global"), "layer"), 0);
    assert.equal(getStackMoveIndex(groups, find("blur"), "layer"), 6);
  });

  it("announces a move to another stack by its name", () => {
    assert.equal(
      describeDeviceMove(find("fx-2"), 1, 3, "Clip"),
      "Moved Colorize to position 2 of 3 in Clip",
    );
  });
});

describe("resolveSelectedLaneId", () => {
  const lanes = [{ id: "1" }, { id: "2" }, { id: "3" }];
  const effects = [
    effect("layout-1", "1", "Layout"),
    effect("fx-1", "3", "Pixelate"),
  ];

  it("follows the selected clip's layer", () => {
    assert.equal(
      resolveSelectedLaneId(lanes, effects, "3", { id: "c", laneId: "1" }),
      "1",
    );
  });

  it("keeps the selected layer when no clip is selected", () => {
    assert.equal(resolveSelectedLaneId(lanes, effects, "2", undefined), "2");
  });

  it("falls back to the default when the selected layer was removed", () => {
    assert.equal(resolveSelectedLaneId(lanes, effects, "9", undefined), "3");
    assert.equal(
      resolveSelectedLaneId(lanes, effects, undefined, {
        id: "c",
        laneId: "9",
      }),
      "3",
    );
  });

  it("returns undefined when there are no layers", () => {
    assert.equal(resolveSelectedLaneId([], effects, "1", undefined), undefined);
  });
});

describe("stepSelectedLaneId", () => {
  const lanes = [{ id: "1" }, { id: "2" }, { id: "3" }];

  it("moves to the neighboring layer", () => {
    assert.equal(stepSelectedLaneId(lanes, "2", -1), "1");
    assert.equal(stepSelectedLaneId(lanes, "2", 1), "3");
  });

  it("stops at the first and last layer", () => {
    assert.equal(stepSelectedLaneId(lanes, "1", -1), "1");
    assert.equal(stepSelectedLaneId(lanes, "3", 1), "3");
  });

  it("starts from an end when no layer is selected", () => {
    assert.equal(stepSelectedLaneId(lanes, undefined, 1), "1");
    assert.equal(stepSelectedLaneId(lanes, "9", -1), "3");
  });

  it("returns undefined when there are no layers", () => {
    assert.equal(stepSelectedLaneId([], "1", 1), undefined);
  });
});

describe("getDefaultLaneId", () => {
  it("prefers the first layer with effects besides its Layout", () => {
    assert.equal(
      getDefaultLaneId(
        [{ id: "1" }, { id: "2" }, { id: "3" }],
        [
          effect("layout-1", "1", "Layout"),
          effect("fx-global", GLOBAL_EFFECT_TRACK_ID, "Colorize"),
          effect("layout-2", "2", "Layout"),
          effect("fx-2", "2", "Colorize"),
        ],
      ),
      "2",
    );
  });

  it("falls back to the first layer", () => {
    assert.equal(getDefaultLaneId([{ id: "1" }, { id: "2" }], []), "1");
  });
});

describe("canSelectFxDevice", () => {
  // A stand-in target inside the element the selector's `part` matches.
  function target(part: string | undefined) {
    return {
      closest: (selector: string) =>
        part !== undefined && selector.split(", ").includes(part),
    } as unknown as EventTarget;
  }

  it("selects from a device's header, body and name", () => {
    assert.equal(canSelectFxDevice(target(undefined)), true);
    assert.equal(canSelectFxDevice(target(".fx-device-panel__title")), true);
  });

  it("leaves its controls to their own behavior", () => {
    for (const part of [
      "button:not([data-fx-focus])",
      "input",
      "textarea",
      "[role='slider']",
      "[role='option']",
      ".fx-curve__plot",
    ]) {
      assert.equal(canSelectFxDevice(target(part)), false, part);
    }
  });
});

describe("canStartFxChainPan", () => {
  // A stand-in target inside the listed elements, innermost first.
  function target(...classes: string[]) {
    return {
      closest: (selector: string) =>
        classes.some((name) =>
          selector.split(", ").some((part) => part === name),
        ),
    } as unknown as EventTarget;
  }

  it("pans from the background with the primary button", () => {
    assert.equal(canStartFxChainPan({ button: 0, target: target() }), true);
    assert.equal(
      canStartFxChainPan({ button: 0, target: target(".fx-chain__divider") }),
      true,
    );
  });

  it("leaves devices, add slots and buttons to their own behavior", () => {
    for (const name of [
      ".fx-device-panel",
      ".fx-chain__add",
      ".fx-chain__layer-off",
      "button",
    ]) {
      assert.equal(
        canStartFxChainPan({ button: 0, target: target(name) }),
        false,
        name,
      );
    }
  });

  it("pans with the middle button anywhere, including over devices", () => {
    assert.equal(
      canStartFxChainPan({ button: 1, target: target(".fx-device-panel") }),
      true,
    );
  });

  it("ignores the secondary button so context menus still open", () => {
    assert.equal(canStartFxChainPan({ button: 2, target: target() }), false);
  });
});

describe("Mask Target menu", () => {
  const layers = [1, 2, 3].map((number) => ({
    id: `${number}`,
    number,
    name: `Layer ${number}`,
  }));
  const fxClipLayers = layers.slice(2);
  const ids = (options: readonly { id: string }[]) =>
    options.map((option) => option.id);

  it("labels the button with the Target layer's name", () => {
    assert.equal(describeMaskTarget("2", layers), "Target: Layer 2");
    assert.equal(describeMaskTarget("", layers), "Target: None");
    // A deleted layer, or one the menu doesn't offer, is no Target.
    assert.equal(describeMaskTarget("9", layers), "Target: None");
  });

  it("offers every layer but the selected one on a layer or a layer clip", () => {
    assert.deepEqual(
      ids(deviceLayerOptions("layer", "clip", layers, fxClipLayers, "2")),
      ["1", "3"],
    );
    assert.deepEqual(
      ids(deviceLayerOptions("clip", "clip", layers, fxClipLayers, "1")),
      ["2", "3"],
    );
  });

  it("keeps the Order menus' layers on the Global stack and FX clips", () => {
    assert.deepEqual(
      ids(deviceLayerOptions("global", "clip", layers, fxClipLayers, "2")),
      ["1", "2", "3"],
    );
    assert.deepEqual(
      ids(deviceLayerOptions("clip", "fxClip", layers, fxClipLayers, "1")),
      ["3"],
    );
  });
});

describe("Order Layers menu", () => {
  const layers = [1, 2, 3, 4, 5].map((number) => ({
    id: `${number}`,
    number,
    name: `Layer ${number}`,
  }));

  it("labels the button with how many layers the Order arranges", () => {
    assert.equal(describeArrangedLayers("", layers), "Layers: All");
    assert.equal(describeArrangedLayers("1,5", layers), "Layers: 3 of 5");
    assert.equal(
      describeArrangedLayers(excludeAllLayers(layers), layers),
      "Layers: None",
    );
  });

  it("updates the label as layers are toggled", () => {
    let value = "";
    value = toggleLayerId(value, "2");
    assert.equal(describeArrangedLayers(value, layers), "Layers: 4 of 5");
    value = toggleLayerId(value, "4");
    assert.equal(describeArrangedLayers(value, layers), "Layers: 3 of 5");
    value = toggleLayerId(value, "2");
    assert.equal(describeArrangedLayers(value, layers), "Layers: 4 of 5");
  });

  it("keeps exclusions by id when layers are renamed or reordered", () => {
    const renamed = [...layers]
      .reverse()
      .map((layer) => ({ ...layer, name: `${layer.name} (renamed)` }));
    assert.equal(describeArrangedLayers("3", renamed), "Layers: 4 of 5");
  });

  it("counts a new layer as arranged and ignores removed ones", () => {
    const added = [...layers, { id: "6", number: 6, name: "Layer 6" }];
    assert.equal(describeArrangedLayers("1", added), "Layers: 5 of 6");
    assert.equal(describeArrangedLayers("1,9", layers.slice(1)), "Layers: All");
  });
});

describe("getParameterDisplayScale", () => {
  it("types percent knobs in percent and others in their stored units", () => {
    assert.equal(getParameterDisplayScale("Pixelate", "_NumPixels"), 100);
    assert.equal(
      getParameterDisplayScale(TRANSIENT_SHAPER_EFFECT_NAME, ATTACK_KEY),
      100,
    );
    assert.equal(getParameterDisplayScale("Colorize", "_HueOffset"), 1);
    assert.equal(getParameterDisplayScale(STEREO_EFFECT_NAME, WIDTH_KEY), 1);
  });
});
