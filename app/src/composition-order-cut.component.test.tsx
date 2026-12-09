import { describe, test } from "vitest";
import {
  expectColors,
  GREEN,
  RED,
  renderScene,
  type Samples,
  sampleColors,
  sceneClip,
  solidColor,
} from "./component-test/fx-clip.tsx";
import { GLOBAL_EFFECT_TRACK_ID } from "./fx/stack/clip-stacks.ts";
import { createEffect } from "./fx/stack/ops.ts";
import { createDefaultAnimation } from "./fx-animation-defaults.ts";
import type { SessionEffect } from "./fx-stack";
import "./composition-transition.ts";

// A new session's Global Order animates its clips in and out (Normal,
// Squish). Its layers' slots stay put at a cut on a layer and across a
// Transition, so neither dips to black. The compositor the preview and the
// export share is driven in real WebGL and sampled.

const globalOrder: SessionEffect = {
  ...createEffect(GLOBAL_EFFECT_TRACK_ID, "Order", "global-order"),
  animation: createDefaultAnimation("Order"),
};

const ACROSS: Samples = [
  [0.1, 0.5],
  [0.4, 0.5],
  [0.6, 0.5],
  [0.9, 0.5],
];
const COLUMN: Samples = [
  [0.5, 0.1],
  [0.5, 0.3],
  [0.5, 0.5],
  [0.5, 0.7],
  [0.5, 0.9],
];

// Red on `redLayer` over 0-2 s, then green on `greenLayer` over 2-4 s, with
// `effects` added, rendered at `playheadSeconds` on 120×120.
async function renderCut(
  redLayer: string,
  greenLayer: string,
  playheadSeconds: number,
  samples: Samples,
  extraClips: ReturnType<typeof sceneClip>[] = [],
  effects: SessionEffect[] = [],
) {
  const frame = await renderScene(
    3,
    [
      ...extraClips,
      sceneClip("red", "fill", redLayer, 0, 2),
      sceneClip("green", "fill", greenLayer, 2, 4),
    ],
    [
      globalOrder,
      solidColor("color-red", "clip:red", "#ff0000"),
      solidColor("color-green", "clip:green", "#00ff00"),
      ...effects,
    ],
    playheadSeconds,
    120,
  );
  return sampleColors(frame, samples);
}

describe("the default Global Order at a cut", { timeout: 60_000 }, () => {
  test("cuts straight from one clip to the next on a layer", async () => {
    // A frame either side of the cut at 2 s (30 fps).
    for (const [seconds, color] of [
      [1.9, RED],
      [1.97, RED],
      [2.03, GREEN],
      [2.1, GREEN],
    ] as const) {
      expectColors(
        await renderCut("2", "2", seconds, COLUMN),
        COLUMN.map(() => color),
      );
    }
  });

  test("wipes from one clip to the next under a Transition", async () => {
    // A Wipe Left with no softness over 1-3 s on Layer 1: halfway, red on
    // the left and green on the right.
    const transition: SessionEffect = {
      ...createEffect("clip:transition", "Transition", "transition"),
    };
    transition.parameters = transition.parameters.map((parameter) =>
      parameter.key === "Type"
        ? { ...parameter, value: "Wipe" }
        : parameter.key === "Softness"
          ? { ...parameter, value: "0", numericValue: 0 }
          : parameter,
    );
    const fx = [sceneClip("transition", "fx", "1", 1, 3)];
    for (const [redLayer, greenLayer] of [
      ["2", "2"],
      ["2", "3"],
    ]) {
      expectColors(
        await renderCut(redLayer, greenLayer, 2, ACROSS, fx, [transition]),
        [RED, RED, GREEN, GREEN],
      );
    }
  });
});
