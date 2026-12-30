import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clipEffectTrackId, type SessionEffect } from "../fx-stack.ts";
import { resolveClipOverlaps } from "../range-edit.ts";
import { INITIAL_PROJECT_STATE } from "./constants.ts";
import { patchProjectState } from "./project-state-patch.ts";
import type { ArrangementClip, ProjectState } from "./types.ts";

const BPM = 120;

// A fill clip on layer 1 from `startQ` for `durationQ` quarters.
function fill(id: string, startQ: number, durationQ: number): ArrangementClip {
  return {
    id,
    kind: "fill",
    sourceSpanId: "",
    sourceTrackId: "",
    laneId: "1",
    label: "Fill",
    mediaPath: "",
    startQ,
    durationSeconds: (durationQ * 60) / BPM,
    trimStartSeconds: (startQ * 60) / BPM,
    sourceOffsetSeconds: 0,
    sourceWindowStartSeconds: 0,
    sourceWindowEndSeconds: 0,
    tint: "#000",
    accent: "#fff",
  } as ArrangementClip;
}

function color(id: string, clipId: string, value: string): SessionEffect {
  return {
    id,
    trackId: clipEffectTrackId(clipId),
    effectName: "Color",
    parameters: [{ name: "color", value }],
    enabled: true,
  } as unknown as SessionEffect;
}

function stackOf(state: ProjectState, clipId: string) {
  return state.effects
    .filter((effect) => effect.trackId === clipEffectTrackId(clipId))
    .map((effect) => [effect.effectName, effect.parameters]);
}

describe("patchProjectState split-off stacks (#2432)", () => {
  const current: ProjectState = {
    ...INITIAL_PROJECT_STATE,
    bpm: BPM,
    clips: [fill("red", 0, 16)],
    effects: [color("c1", "red", "#f00")],
  };

  it("gives the piece split off a clip a copy of its stack", () => {
    const pasted = fill("blue", 4, 2);
    const next = patchProjectState(current, {
      clips: resolveClipOverlaps([...current.clips, pasted], pasted, BPM),
    });
    assert.deepEqual(
      next.clips.map((clip) => [clip.id, clip.startQ]),
      [
        ["red", 0],
        ["red~split", 6],
        ["blue", 4],
      ],
    );
    assert.deepEqual(stackOf(next, "red~split"), stackOf(current, "red"));
    const copy = next.effects.find(
      (effect) => effect.trackId === clipEffectTrackId("red~split"),
    );
    assert.notEqual(copy?.id, "c1");
  });

  it("copies from the nearest clip the state had for pieces split twice", () => {
    const next = patchProjectState(current, {
      clips: [fill("red", 0, 2), fill("red~split~split", 10, 6)],
    });
    assert.deepEqual(
      stackOf(next, "red~split~split"),
      stackOf(current, "red"),
    );
  });

  it("keeps a stack the patch already gave the piece", () => {
    const next = patchProjectState(current, {
      clips: [fill("red", 0, 4), fill("red~split", 6, 10)],
      effects: [...current.effects, color("c2", "red~split", "#00f")],
    });
    assert.deepEqual(
      stackOf(next, "red~split"),
      [["Color", [{ name: "color", value: "#00f" }]]],
    );
  });

  it("leaves clips the state already had alone", () => {
    const state = {
      ...current,
      clips: [...current.clips, fill("red~split", 20, 2)],
    };
    const next = patchProjectState(state, {
      clips: [fill("red", 0, 4), fill("red~split", 20, 2)],
    });
    assert.deepEqual(stackOf(next, "red~split"), []);
  });
});
