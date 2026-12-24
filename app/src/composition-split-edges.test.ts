import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ArrangementClip,
  computeActiveClips,
  type MediaItem,
  type SessionEffect,
} from "./composition-active-clips.ts";
import { indexEffects } from "./composition-effect-index.ts";
import { clipContinuityEdges } from "./composition-split-edges.ts";
import { createEffect } from "./fx/stack/ops.ts";
import { createDefaultAnimation } from "./fx-animation-defaults.ts";
import { clipEffectTrackId } from "./fx-stack.ts";

// 60 BPM, so a quarter note is a second.
const BPM = 60;
const FPS = 30;
// The session runs past the clips, so their ends aren't the session's.
const SESSION_FRAMES = 12 * FPS;

function clip(
  id: string,
  startSeconds: number,
  durationSeconds: number,
  overrides: Partial<ArrangementClip> = {},
): ArrangementClip {
  return {
    id,
    kind: "fill",
    sourceTrackId: "fill",
    laneId: "1",
    label: "Fill",
    mediaPath: "",
    startQ: startSeconds,
    durationSeconds,
    trimStartSeconds: startSeconds,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: durationSeconds,
    tint: "#000",
    accent: "#fff",
    ...overrides,
  };
}

// A clip's own stack as a new fill clip gets it: a red Color and an
// Opacity, both animating in Clip mode.
function fillStack(clipId: string, color = "#ff0000"): SessionEffect[] {
  const trackId = clipEffectTrackId(clipId);
  const paint = createEffect(trackId, "Color", `${clipId}-color`);
  const opacity = createEffect(trackId, "Opacity", `${clipId}-opacity`);
  return [
    {
      ...paint,
      parameters: paint.parameters.map((parameter) =>
        parameter.key === "Color" ? { ...parameter, value: color } : parameter,
      ),
      animation: createDefaultAnimation("Color"),
    },
    { ...opacity, animation: createDefaultAnimation("Opacity") },
  ];
}

const NO_MEDIA = new Map<string, MediaItem>();

// What the clip on the layer draws at `seconds`: its edges, opacity and
// paint.
function drawnAt(
  clips: ArrangementClip[],
  effects: SessionEffect[],
  seconds: number,
) {
  const [active] = computeActiveClips(
    clips,
    NO_MEDIA,
    seconds,
    BPM,
    new Map([["1", 0]]),
    effects,
    FPS,
    undefined,
    SESSION_FRAMES,
  );
  assert.ok(active, `a clip is active at ${seconds} s`);
  return {
    id: active.clip.id,
    edges: active.sessionEdges,
    opacity: active.visual.opacity,
    fill: active.fill,
  };
}

// The beats either side of the split the issue reads, at 60 BPM.
const AROUND_SPLIT = [3.6, 3.8, 3.93, 3.97, 4, 4.07, 4.2, 4.4];

describe("Clip-mode animation at a split", () => {
  // One red fill over 1–9 s, and the same fill split at 5 s.
  const whole = [clip("red", 1, 8)];
  const wholeEffects = fillStack("red");
  const split = [clip("red", 1, 4), clip("right", 5, 4)];
  const splitEffects = [...fillStack("red"), ...fillStack("right")];

  it("draws a split clip the same as the clip it was split from", () => {
    for (const seconds of AROUND_SPLIT.map((beat) => beat + 1)) {
      const before = drawnAt(whole, wholeEffects, seconds);
      const after = drawnAt(split, splitEffects, seconds);
      assert.equal(after.opacity, before.opacity, `opacity at ${seconds} s`);
      assert.deepEqual(after.fill, before.fill, `paint at ${seconds} s`);
    }
  });

  it("still animates the outer ends of the pieces", () => {
    assert.ok(drawnAt(split, splitEffects, 1.05).opacity < 1);
    assert.ok(drawnAt(split, splitEffects, 8.95).opacity < 1);
    assert.deepEqual(drawnAt(split, splitEffects, 4.97).edges, {
      atStart: false,
      atEnd: true,
    });
    assert.deepEqual(drawnAt(split, splitEffects, 5.03).edges, {
      atStart: true,
      atEnd: false,
    });
  });

  it("animates a cut to a clip whose own stack differs", () => {
    const effects = [...fillStack("red"), ...fillStack("right", "#00ff00")];
    assert.ok(drawnAt(split, effects, 4.97).opacity < 1);
    assert.ok(drawnAt(split, effects, 5.03).opacity < 1);
  });
});

describe("clipContinuityEdges", () => {
  const edgesOf = (clips: ArrangementClip[], effects: SessionEffect[] = []) => {
    const continuity = clipContinuityEdges(
      clips,
      indexEffects(effects),
      BPM,
      FPS,
    );
    return clips.map((entry) => continuity(entry));
  };
  const NONE = { atStart: false, atEnd: false };

  it("joins media pieces that keep playing the same source", () => {
    const media = { kind: undefined, mediaPath: "a.mp4", mediaId: "a" };
    assert.deepEqual(
      edgesOf([
        clip("left", 0, 2, { ...media, sourceOffsetSeconds: 3 }),
        clip("right", 2, 2, { ...media, sourceOffsetSeconds: 3 }),
      ]),
      [
        { atStart: false, atEnd: true },
        { atStart: true, atEnd: false },
      ],
    );
  });

  it("keeps a cut to another source time, media, layer or after a gap", () => {
    const media = { kind: undefined, mediaPath: "a.mp4", mediaId: "a" };
    const cases: ArrangementClip[][] = [
      [
        clip("left", 0, 2, { ...media, sourceOffsetSeconds: 3 }),
        clip("right", 2, 2, { ...media, sourceOffsetSeconds: 5 }),
      ],
      [
        clip("left", 0, 2, media),
        clip("right", 2, 2, { kind: undefined, mediaPath: "b.mp4" }),
      ],
      [clip("left", 0, 2), clip("right", 2, 2, { laneId: "2" })],
      [clip("left", 0, 2), clip("right", 2.5, 2)],
      [clip("left", 0, 2), clip("right", 2, 2, { kind: "text" })],
    ];
    for (const clips of cases) {
      assert.deepEqual(edgesOf(clips), [NONE, NONE]);
    }
  });

  it("treats the pieces of one layer clip as that clip", () => {
    const layer = { layerClipStartQ: 0, layerClipDurationSeconds: 4 };
    const pieces = [
      clip("left", 0, 1, { ...layer, sourceTrackId: "a" }),
      clip("left", 1, 3, { ...layer, sourceTrackId: "b" }),
      clip("right", 4, 2, { sourceTrackId: "b" }),
    ];
    assert.deepEqual(edgesOf(pieces), [
      { atStart: false, atEnd: true },
      { atStart: false, atEnd: true },
      { atStart: true, atEnd: false },
    ]);
  });
  it("finds a layer clip's first piece when its pieces come out of order", () => {
    const layer = { layerClipStartQ: 2, layerClipDurationSeconds: 3 };
    const pieces = [
      clip("left", 0, 2, { sourceTrackId: "a" }),
      clip("right", 3, 2, { ...layer, sourceTrackId: "b" }),
      clip("right", 2, 1, { ...layer, sourceTrackId: "a" }),
    ];
    assert.deepEqual(edgesOf(pieces), [
      { atStart: false, atEnd: true },
      { atStart: true, atEnd: false },
      { atStart: true, atEnd: false },
    ]);
  });

  it("never joins a clip shorter than a frame to the clip at its start", () => {
    assert.deepEqual(edgesOf([clip("blip", 2, 0.01), clip("next", 2, 2)]), [
      NONE,
      NONE,
    ]);
  });
});
