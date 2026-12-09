import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ArrangementClip,
  computeActiveClips,
  findAnimatedOrder,
  type MediaItem,
  type SessionEffect,
} from "./composition-active-clips.ts";
import { type LayerDrawStep, planLayerDraws } from "./composition-layout.ts";
import { orderSlideEdges } from "./composition-order-edges.ts";
import { GLOBAL_EFFECT_TRACK_ID } from "./fx/stack/clip-stacks.ts";
import { createEffect } from "./fx/stack/ops.ts";
import { createDefaultAnimation } from "./fx-animation-defaults.ts";
import { clipEffectTrackId } from "./fx-stack.ts";

// 60 BPM, so a quarter note is a second.
const BPM = 60;
const FPS = 30;
const NO_EDGES = { atStart: false, atEnd: false };

// A new session's Global Order: Normal timing, Squish.
const globalOrder: SessionEffect = {
  ...createEffect(GLOBAL_EFFECT_TRACK_ID, "Order"),
  animation: createDefaultAnimation("Order"),
};

function media(id: string): MediaItem {
  return {
    id,
    name: `${id}.png`,
    kind: "image",
    durationSeconds: 10,
    width: 320,
    height: 180,
    hasAudio: false,
    hasVideo: true,
    previewUrl: `/${id}`,
  };
}

function clip(
  id: string,
  laneId: string,
  startSeconds: number,
  durationSeconds: number,
  kind?: ArrangementClip["kind"],
): ArrangementClip {
  return {
    id,
    ...(kind ? { kind } : {}),
    sourceTrackId: id,
    laneId,
    label: id,
    mediaPath: kind ? "" : `${id}.png`,
    ...(kind ? {} : { mediaId: id }),
    startQ: startSeconds,
    durationSeconds,
    trimStartSeconds: 0,
    sourceOffsetSeconds: -startSeconds,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: durationSeconds,
    tint: "#000",
    accent: "#fff",
  };
}

// The layer draws with a slide in the frame at `seconds`, as `clip:slide`,
// through a Transition's comps too.
function slidingAt(
  clips: ArrangementClip[],
  effects: SessionEffect[],
  seconds: number,
) {
  const mediaById = new Map(
    clips.filter((entry) => !entry.kind).map(({ id }) => [id, media(id)]),
  );
  const lanePriority = new Map(
    [...new Set(clips.map(({ laneId }) => laneId))]
      .sort()
      .map((laneId, rank) => [laneId, rank]),
  );
  const active = computeActiveClips(
    clips,
    mediaById,
    seconds,
    BPM,
    lanePriority,
    effects,
    FPS,
  );
  const order = findAnimatedOrder(effects, GLOBAL_EFFECT_TRACK_ID, FPS);
  assert.ok(order?.slide);
  const sliding: string[] = [];
  const visit = (steps: LayerDrawStep<(typeof active)[number]>[]) => {
    for (const step of steps) {
      if (step.type === "layer" && step.motion) {
        sliding.push(`${step.entry.clip.id}:${step.motion.slide.toFixed(2)}`);
      } else if (step.type === "arrange") {
        visit(step.steps);
      } else if (step.type === "transition") {
        visit(step.outgoing);
        visit(step.incoming);
      }
    }
  };
  visit(planLayerDraws(active, order));
  return sliding;
}

describe("an animated Order at a cut", () => {
  // Red then green on one layer, cut at 4 s, in an 8 s session.
  const cut = [clip("red", "2", 0, 4), clip("green", "2", 4, 4)];

  it("doesn't squish a clip out and the next one in on the same layer", () => {
    for (const seconds of [3.8, 3.9, 3.97, 4, 4.03, 4.1, 4.2]) {
      assert.deepEqual(
        slidingAt(cut, [globalOrder], seconds),
        [],
        `at ${seconds} s`,
      );
    }
  });

  it("still slides a clip out before a gap on its layer", () => {
    const gap = [clip("red", "2", 0, 4), clip("green", "2", 5, 3)];
    assert.equal(slidingAt(gap, [globalOrder], 3.9).length, 1);
    assert.equal(slidingAt(gap, [globalOrder], 5.1).length, 1);
  });

  it("doesn't squish the clips a Transition blends between", () => {
    // Red on Layer 2 cuts to green on Layer 3 at 4 s, under a Transition on
    // Layer 1 from 3 s to 5 s, so each layer's slot comes and goes.
    const clips = [
      clip("transition", "1", 3, 2, "fx"),
      clip("red", "2", 0, 4),
      clip("green", "3", 4, 4),
    ];
    const transition = {
      ...createEffect(clipEffectTrackId("transition"), "Transition"),
    };
    for (const seconds of [3.5, 3.9, 4, 4.1, 4.5]) {
      assert.deepEqual(
        slidingAt(clips, [globalOrder, transition], seconds),
        [],
        `at ${seconds} s`,
      );
    }
    // Without the Transition the cut still slides one layer out and the
    // other in.
    assert.equal(slidingAt(clips, [globalOrder], 3.9).length, 1);
    assert.equal(slidingAt(clips, [globalOrder], 4.1).length, 1);
  });
});

describe("orderSlideEdges", () => {
  const edgesOf = (
    clips: ArrangementClip[],
    transitions: ArrangementClip[] = [],
  ) => {
    const resolve = orderSlideEdges(
      clips,
      new Map(clips.map(({ id }) => [id, media(id)])),
      BPM,
      new Map([
        ["1", 0],
        ["2", 1],
        ["3", 2],
      ]),
      transitions,
      FPS,
    );
    return Object.fromEntries(
      clips.map((entry) => [entry.id, resolve(entry, NO_EDGES)]),
    );
  };

  it("joins clips that meet or overlap on a layer, counted in frames", () => {
    const edges = edgesOf([
      clip("a", "2", 0, 4),
      // A hundredth of a frame late still meets "a".
      clip("b", "2", 4 + 1 / 3000, 2),
      // Overlaps the end of "b".
      clip("c", "2", 5, 2),
      clip("other", "3", 7, 1),
    ]);
    assert.deepEqual(edges.a, { atStart: false, atEnd: true });
    assert.deepEqual(edges.b, { atStart: true, atEnd: true });
    assert.deepEqual(edges.c, { atStart: true, atEnd: false });
    assert.deepEqual(edges.other, NO_EDGES);
  });

  it("keeps the session's edges", () => {
    const resolve = orderSlideEdges([], new Map(), BPM, new Map(), [], FPS);
    assert.deepEqual(
      resolve(clip("a", "2", 0, 4), { atStart: true, atEnd: true }),
      {
        atStart: true,
        atEnd: true,
      },
    );
  });

  it("doesn't join the pieces of one layer clip", () => {
    const piece = (id: string, startSeconds: number) => ({
      ...clip(id, "2", startSeconds, 2),
      layerClipStartQ: 2,
      layerClipDurationSeconds: 4,
    });
    const edges = edgesOf([piece("first", 2), piece("second", 4)]);
    assert.deepEqual(edges.first, NO_EDGES);
    assert.deepEqual(edges.second, NO_EDGES);
  });

  it("only joins the ends a Transition runs over", () => {
    const transition = clip("transition", "1", 3, 2, "fx");
    const edges = edgesOf(
      [
        clip("red", "2", 0, 4),
        clip("green", "3", 4, 4),
        // Starts after the Transition ends.
        clip("late", "2", 6, 2),
      ],
      [transition],
    );
    assert.deepEqual(edges.red, { atStart: false, atEnd: true });
    assert.deepEqual(edges.green, { atStart: true, atEnd: false });
    assert.deepEqual(edges.late, NO_EDGES);
  });
});
