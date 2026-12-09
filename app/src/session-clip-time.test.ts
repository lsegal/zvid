import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionToProject } from "./app/session-project.ts";
import type { ProjectSession } from "./session.ts";
import { readClipTime, saveClipTime } from "./session-clip-time.ts";
import {
  projectToSession,
  readSessionFills,
  type SaveableProject,
} from "./session-save.ts";

const close = (actual: number, expected: number) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected ${actual} to be ${expected}`,
  );

// 16 back-to-back one-beat clips of `kind` on one layer, from beat 0.
function backToBack(bpm: number, fps: number, kind?: "fill"): SaveableProject {
  return {
    bpm,
    fps,
    canvasWidth: 1080,
    canvasHeight: 1920,
    zoom: 1,
    timelineMode: "musical",
    snapEnabled: true,
    lanes: [{ id: "main-1", name: "Layer 1", colorIndex: 0 }],
    sourceTracks: [
      { id: "t1", name: "Cam", colorIndex: 0, recordingPaths: ["/cam.mov"] },
    ],
    sourceSpans: [
      {
        id: "source-c1",
        sourceTrackId: "t1",
        label: "Cam",
        mediaPath: "/cam.mov",
        startQ: 0,
        durationSeconds: (16 * 60) / bpm,
        trimStartSeconds: 0,
      },
    ],
    clips: Array.from({ length: 16 }, (_, beat) => ({
      id: kind ? `fill-${beat}` : `selection-${beat}`,
      ...(kind ? { kind } : {}),
      sourceTrackId: kind ? "" : "t1",
      laneId: "main-1",
      startQ: beat,
      durationSeconds: 60 / bpm,
    })),
    effects: [],
    mediaItems: [],
    projectDurationFrames: 900,
  };
}

function assertBackToBackFrames(
  clips: ReadonlyArray<{ frameStart: number; frameEnd: number }>,
) {
  for (let index = 1; index < clips.length; index++) {
    assert.equal(clips[index].frameStart, clips[index - 1].frameEnd);
  }
}

describe("saveClipTime", () => {
  it("rounds the end, not the length, so neighbours stay adjacent", () => {
    // One beat at 128 BPM and 30 fps is 14.0625 frames.
    const ends = Array.from(
      { length: 16 },
      (_, beat) => saveClipTime(beat, 60 / 128, 128, 30).frameEnd,
    );
    assert.equal(ends[7], saveClipTime(8, 60 / 128, 128, 30).frameStart);
    assert.equal(ends[7], 113);
    assert.equal(ends[15], 225);
  });

  it("writes exact beats only for clips off the frame grid", () => {
    assert.deepEqual(saveClipTime(4, 1, 120, 30), {
      frameStart: 60,
      frameEnd: 90,
    });
    assert.deepEqual(saveClipTime(1, 60 / 128, 128, 30), {
      frameStart: 14,
      frameEnd: 28,
      startBeats: 1,
      durationBeats: 1,
    });
  });

  it("keeps clips at least one frame long", () => {
    const time = saveClipTime(0, 0.001, 120, 30);
    assert.equal(time.frameEnd - time.frameStart, 1);
  });
});

describe("readClipTime", () => {
  it("reads exact beats that match the frames", () => {
    const time = readClipTime(saveClipTime(8, 60 / 128, 128, 30), 128, 30);
    assert.equal(time.startQ, 8);
    close(time.durationSeconds, 60 / 128);
  });

  it("falls back on the frames when the beats no longer match", () => {
    const time = readClipTime(
      { frameStart: 30, frameEnd: 45, startBeats: 8, durationBeats: 1 },
      120,
      30,
    );
    close(time.startQ, 2);
    close(time.durationSeconds, 0.5);
  });

  it("ignores malformed beats", () => {
    const time = readClipTime(
      {
        frameStart: 30,
        frameEnd: 45,
        startBeats: Number.NaN,
        durationBeats: -1,
      },
      120,
      30,
    );
    close(time.startQ, 2);
  });
});

describe("saving and reopening off-grid clips", () => {
  it("keeps back-to-back fill clips adjacent and on their beats", () => {
    const session = projectToSession(backToBack(128, 30, "fill"), {
      playheadQ: 0,
    });
    assertBackToBackFrames(session.fills ?? []);
    const reopened = readSessionFills(session, 128, 30);
    reopened.forEach((clip, beat) => {
      assert.equal(clip.startQ, beat);
      close(clip.durationQ, 1);
    });
  });

  it("keeps back-to-back selections adjacent and on their beats at NTSC rates", () => {
    const session = projectToSession(backToBack(80, 30000 / 1001), {
      playheadQ: 0,
    });
    assertBackToBackFrames(session.selections ?? []);
    const reopened = sessionToProject(
      JSON.parse(JSON.stringify(session)) as ProjectSession,
      [],
    );
    assert.equal(reopened.arrangementClips.length, 16);
    reopened.arrangementClips.forEach((clip, beat) => {
      assert.equal(clip.startQ, beat);
      close(clip.durationSeconds, 60 / 80);
    });
    close(reopened.sourceSpans[0].durationSeconds, (16 * 60) / 80);
  });

  it("reopens a session without beats from its frames, adjacent", () => {
    const session = projectToSession(backToBack(128, 30, "fill"), {
      playheadQ: 0,
    });
    const framesOnly = {
      ...session,
      fills: session.fills?.map(
        ({ startBeats, durationBeats, ...clip }) => clip,
      ),
    };
    const reopened = readSessionFills(framesOnly, 128, 30);
    for (let index = 1; index < reopened.length; index++) {
      const previous = reopened[index - 1];
      close(reopened[index].startQ, previous.startQ + previous.durationQ);
    }
  });
});
