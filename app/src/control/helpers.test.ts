import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../app/constants.ts";
import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import {
  clipEffectTrackId,
  GLOBAL_EFFECT_TRACK_ID,
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "../fx-stack.ts";
import { createSyntheticClip } from "../synthetic-clip.ts";
import {
  describeStack,
  findClip,
  findEffect,
  findLane,
  resolveStack,
} from "./helpers.ts";
import { ControlFailure } from "./types.ts";

// One layer with a fill clip, one source track with one source clip.
const PROJECT = patchProjectState(INITIAL_PROJECT_STATE, {
  lanes: [{ id: "1", name: "Layer 1", colorIndex: -1 }],
  clips: [
    createSyntheticClip("fill", "Fill", {
      id: "fill-1",
      laneId: "1",
      startQ: 0,
      durationQ: 4,
      bpm: 120,
      tint: "#000000",
      accent: "#ffffff",
    }),
  ] as ProjectState["clips"],
  sourceTracks: [{ id: "src-1" }] as unknown as ProjectState["sourceTracks"],
  sourceSpans: [
    { id: "span-1", sourceTrackId: "src-1" },
  ] as unknown as ProjectState["sourceSpans"],
});

function throwsFailure(run: () => unknown, code: string, message: RegExp) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ControlFailure);
    assert.equal(error.code, code);
    assert.match(error.message, message);
    return true;
  });
}

describe("control helpers: lookups", () => {
  it("finds a clip by id", () => {
    assert.equal(findClip(PROJECT, "fill-1").id, "fill-1");
  });

  it("fails with not_found for an unknown clip", () => {
    throwsFailure(
      () => findClip(PROJECT, "missing"),
      "not_found",
      /No clip has id "missing"\. Call get_session for the clips\./,
    );
  });

  it("lists the layers when a layer is missing, or says none", () => {
    throwsFailure(
      () => findLane(PROJECT, "9"),
      "not_found",
      /No layer has id "9"\. Layers: "1" \(Layer 1\)\./,
    );
    throwsFailure(
      () => findLane({ ...PROJECT, lanes: [] }, "9"),
      "not_found",
      /Layers: none\./,
    );
  });

  it("fails with not_found for an unknown effect", () => {
    throwsFailure(
      () => findEffect(PROJECT, "fx-x"),
      "not_found",
      /No effect has id "fx-x"/,
    );
  });
});

describe("control helpers: describeStack", () => {
  it("names each kind of stack", () => {
    assert.deepEqual(describeStack(GLOBAL_EFFECT_TRACK_ID), {
      target: "global",
    });
    assert.deepEqual(describeStack(clipEffectTrackId("fill-1")), {
      target: "clip",
      targetId: "fill-1",
    });
    assert.deepEqual(describeStack(sourceTrackEffectTrackId("src-1")), {
      target: "source-track",
      targetId: "src-1",
    });
    assert.deepEqual(describeStack(sourceClipEffectTrackId("span-1")), {
      target: "source-clip",
      targetId: "span-1",
    });
    assert.deepEqual(describeStack("1"), { target: "layer", targetId: "1" });
  });
});

describe("control helpers: resolveStack", () => {
  it("resolves every target to its effect track id", () => {
    assert.equal(
      resolveStack(PROJECT, "global", undefined),
      GLOBAL_EFFECT_TRACK_ID,
    );
    assert.equal(resolveStack(PROJECT, "layer", "1"), "1");
    assert.equal(
      resolveStack(PROJECT, "clip", "fill-1"),
      clipEffectTrackId("fill-1"),
    );
    assert.equal(
      resolveStack(PROJECT, "source-track", "src-1"),
      sourceTrackEffectTrackId("src-1"),
    );
    assert.equal(
      resolveStack(PROJECT, "source-clip", "span-1"),
      sourceClipEffectTrackId("span-1"),
    );
  });

  it("round-trips with describeStack", () => {
    for (const [target, targetId] of [
      ["layer", "1"],
      ["clip", "fill-1"],
      ["source-track", "src-1"],
      ["source-clip", "span-1"],
    ] as const) {
      assert.deepEqual(describeStack(resolveStack(PROJECT, target, targetId)), {
        target,
        targetId,
      });
    }
  });

  it("requires targetId for every target but global", () => {
    throwsFailure(
      () => resolveStack(PROJECT, "source-clip", undefined),
      "invalid_input",
      /"targetId" is required when "target" is "source-clip"\./,
    );
  });

  it("fails with not_found for unknown targets", () => {
    throwsFailure(
      () => resolveStack(PROJECT, "clip", "nope"),
      "not_found",
      /No clip has id "nope"/,
    );
    throwsFailure(
      () => resolveStack(PROJECT, "source-track", "nope"),
      "not_found",
      /No source track has id "nope"\./,
    );
    throwsFailure(
      () => resolveStack(PROJECT, "source-clip", "nope"),
      "not_found",
      /No source clip has id "nope"\./,
    );
  });
});
