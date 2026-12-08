import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moveClipGroup } from "./app/clip-group-move.ts";
import { createWindowClip } from "./app/clip-ops.ts";
import { INITIAL_PROJECT_STATE } from "./app/constants.ts";
import { patchProjectState, sessionToProject } from "./app/session-project.ts";
import { resolveClipOverlapPreview } from "./app/timeline-math.ts";
import type {
  ArrangementClip,
  ProjectState,
  SourceSpan,
  SourceTrack,
} from "./app/types.ts";
import { computeActiveClipTimings } from "./composition-clip-timing.ts";
import { indexEffects } from "./composition-effect-index.ts";
import { findClipRetimes } from "./composition-retime.ts";
import { RETIME_EFFECT_NAME } from "./fx/effects/retime/retime.ts";
import { createEffect } from "./fx/stack/ops.ts";
import {
  clipEffectTrackId,
  copyClipEffects,
  sourceClipEffectTrackId,
} from "./fx-stack.ts";
import type { MediaItem } from "./media.ts";
import {
  copyRange,
  pasteClipboard,
  removeRangeFromLane,
  withWindowTiming,
} from "./range-edit.ts";
import { resolveRenderClips } from "./render-clips.ts";
import { projectToSession } from "./session-save.ts";
import { splitSourceSpan } from "./source-clip-edits.ts";
import { retimeSourceSpan } from "./source-span-edit.ts";

const BPM = 120;
const LANE = "lane";
const VIDEO = {
  id: "video",
  name: "video.mp4",
  sourcePath: "video.mp4",
  kind: "video",
  durationSeconds: 8,
  hasAudio: false,
  hasVideo: true,
  fps: 30,
  previewUrl: "blob:video",
} as MediaItem;
const TRACK: SourceTrack = {
  id: "track",
  name: "video",
  colorIndex: 0,
  recordingPaths: ["video.mp4"],
};
const SPAN: SourceSpan = {
  id: "source-span",
  sourceTrackId: TRACK.id,
  label: "video",
  mediaPath: "video.mp4",
  mediaId: VIDEO.id,
  startQ: 0,
  durationSeconds: 8,
  trimStartSeconds: 0,
  tint: "#000",
  accent: "#fff",
};
// The whole 8 s source clip, 16 beats, on the layer from beat 0.
const CLIP: ArrangementClip = createWindowClip(
  { id: "selection", laneId: LANE, startQ: 0, durationQ: 16 },
  TRACK,
  SPAN,
  [SPAN],
  BPM,
  "selection-1",
);

function retime(trackId: string, speed: number, interpolation: string) {
  return {
    ...createEffect(trackId, RETIME_EFFECT_NAME),
    parameters: [
      { key: "Speed", value: String(speed), numericValue: speed },
      { key: "Interpolation", value: interpolation },
    ],
  };
}

function project(speed = 2, interpolation = "None"): ProjectState {
  return {
    ...INITIAL_PROJECT_STATE,
    bpm: BPM,
    fps: 30,
    lanes: [{ id: LANE, name: "Layer 1", colorIndex: 0 }],
    mediaItems: [VIDEO],
    sourceTracks: [TRACK],
    sourceSpans: [SPAN],
    clips: [CLIP],
    effects: [retime(clipEffectTrackId(CLIP.id), speed, interpolation)],
  };
}

// The same source clip and Retime with no layer clips, so the source track
// renders.
function sourceProject(speed = 2): ProjectState {
  return {
    ...project(),
    clips: [],
    effects: [retime(sourceClipEffectTrackId(SPAN.id), speed, "None")],
  };
}

// What is drawn at `beat`.
function frameAt(state: ProjectState, beat: number) {
  const { clips, lanes, effects } = resolveRenderClips(state);
  const [timing] = computeActiveClipTimings(
    clips,
    new Map([[VIDEO.id, VIDEO]]),
    beat,
    state.bpm,
    new Map(lanes.map((lane, index) => [lane.id, index])),
    [],
    findClipRetimes(clips, indexEffects(effects), state.fps),
  );
  return timing;
}

function assertSameFrames(
  actual: ProjectState,
  expected: ProjectState,
  fromBeat: number,
  toBeat: number,
  shiftBeats = 0,
) {
  for (let beat = fromBeat + 0.03; beat < toBeat; beat += 0.37) {
    const before = frameAt(expected, beat);
    const after = frameAt(actual, beat + shiftBeats);
    assert.ok(before && after, `drawn at beat ${beat}`);
    const pairs = [
      [after.mediaTime, before.mediaTime],
      [after.blend?.mediaTime ?? 0, before.blend?.mediaTime ?? 0],
      [after.blend?.weight ?? 0, before.blend?.weight ?? 0],
      [after.playbackRate, before.playbackRate],
    ];
    for (const [got, wanted] of pairs) {
      assert.ok(
        Math.abs(got - wanted) < 1e-4,
        `beat ${beat}: ${got} ≈ ${wanted}`,
      );
    }
  }
}

function split(state: ProjectState, atQ: number) {
  return patchProjectState(state, {
    clips: state.clips.flatMap((clip) => [
      withWindowTiming(clip, 0, atQ, BPM),
      withWindowTiming({ ...clip, id: "selection-2" }, atQ, 16 - atQ, BPM),
    ]),
    effects: copyClipEffects(state.effects, [[CLIP.id, "selection-2"]]),
  });
}

const trimStart = (state: ProjectState, startQ: number, clipId = CLIP.id) =>
  patchProjectState(state, {
    clips: resolveClipOverlapPreview(
      state.clips,
      clipId,
      startQ,
      16 - startQ,
      BPM,
    ),
  });

const reopen = (state: ProjectState) => {
  const session = JSON.parse(
    JSON.stringify(projectToSession(state, { playheadQ: 0 })),
  );
  const opened = sessionToProject(session, state.mediaItems);
  return {
    ...state,
    sourceSpans: opened.sourceSpans,
    clips: opened.arrangementClips,
    effects: opened.effects,
  };
};

describe("Retime anchor", () => {
  for (const interpolation of ["None", "Blend"]) {
    for (const speed of [0.5, 2, -1, 0, 5, -5]) {
      it(`keeps every frame through a split, trim and reopen at ${speed}× (${interpolation})`, () => {
        const original = project(speed, interpolation);
        const halves = split(original, 4);
        assertSameFrames(halves, original, 0, 16);
        assertSameFrames(reopen(halves), original, 0, 16);

        const trimmed = trimStart(original, 4);
        assertSameFrames(trimmed, original, 4, 16);
        assertSameFrames(reopen(trimmed), original, 4, 16);
      });
    }
  }

  it("restores the clip when its edge is dragged back", () => {
    const original = project();
    const restored = trimStart(trimStart(original, 4), 0);
    assert.deepEqual(restored.clips, original.clips);
  });

  it("keeps the frames on both sides of a deleted range", () => {
    const original = project();
    const copies: Array<[string, string]> = [];
    const clips = removeRangeFromLane(
      original.clips,
      LANE,
      4,
      8,
      BPM,
      (from) => {
        copies.push([from.id, "right"]);
        return "right";
      },
    );
    const edited = patchProjectState(original, {
      clips,
      effects: copyClipEffects(original.effects, copies),
    });
    assertSameFrames(edited, original, 0, 4);
    assertSameFrames(edited, original, 8, 16);
  });

  it("pastes a copied range with the frames it showed", () => {
    const original = project();
    const copied = copyRange(original.clips, LANE, 4, 8, BPM);
    const { clips } = pasteClipboard(
      original.clips,
      copied,
      LANE,
      20,
      BPM,
      () => "pasted",
    );
    const edited = patchProjectState(original, {
      clips,
      effects: copyClipEffects(original.effects, [[CLIP.id, "pasted"]]),
    });
    assertSameFrames(edited, original, 4, 8, 16);
  });

  it("moves with the clip", () => {
    const trimmed = trimStart(project(), 4);
    const [{ retimeAnchorOffsetSeconds }] = trimmed.clips;
    assert.equal(retimeAnchorOffsetSeconds, -2);
    const [moved] = resolveClipOverlapPreview(
      trimmed.clips,
      CLIP.id,
      6,
      12,
      BPM,
      LANE,
    );
    assert.equal(moved.startQ, 6);
    assert.equal(moved.retimeAnchorOffsetSeconds, -2);
    const [grouped] = moveClipGroup(
      trimmed.clips,
      [{ clipId: CLIP.id, sourceClipId: CLIP.id }],
      {
        deltaQ: 2,
        laneShift: 0,
        laneIds: [LANE],
        totalQuarters: 64,
        beatUnit: 1,
        bpm: BPM,
        duplicate: false,
      },
    );
    assert.equal(grouped.startQ, 6);
    assert.equal(grouped.retimeAnchorOffsetSeconds, -2);
  });

  it("is the new start for a Retime added after the trim", () => {
    const original = project(0);
    const trimmed = trimStart(patchProjectState(original, { effects: [] }), 4);
    assert.equal("retimeAnchorOffsetSeconds" in trimmed.clips[0], false);
    const frozen = patchProjectState(trimmed, { effects: original.effects });
    assert.equal(frameAt(frozen, 10).mediaTime, 2);

    // Removing the Retime forgets the anchor it had.
    const removed = patchProjectState(trimStart(original, 4), { effects: [] });
    assert.equal("retimeAnchorOffsetSeconds" in removed.clips[0], false);
  });

  it("keeps a source clip's frames through a split, trim and reopen", () => {
    for (const speed of [0.5, 2, -1, 0]) {
      const original = sourceProject(speed);
      const patch = splitSourceSpan(original, SPAN.id, 4, "source-right");
      assert.ok(patch);
      const halves = patchProjectState(original, patch);
      assertSameFrames(halves, original, 0, 16);
      assertSameFrames(reopen(halves), original, 0, 16);

      const trimmed = patchProjectState(original, {
        sourceSpans: [retimeSourceSpan(SPAN, 4, 12, BPM)],
      });
      assertSameFrames(trimmed, original, 4, 16);
    }
  });

  it("ignores a malformed anchor in a session file", () => {
    const session = projectToSession(split(project(), 4), { playheadQ: 0 });
    for (const selection of session.selections ?? []) {
      Object.assign(selection, { retimeAnchorSeconds: "2" });
    }
    const { arrangementClips } = sessionToProject(session, [VIDEO]);
    assert.ok(
      arrangementClips.every(
        (clip) => clip.retimeAnchorOffsetSeconds === undefined,
      ),
    );
  });
});
