import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFillClip } from "../fill-clip.ts";
import { createFxClip } from "../fx-clip.ts";
import { midiTimelineOf } from "../midi-panel-model.ts";
import { createTextClip } from "../text-clip.ts";
import { INITIAL_PROJECT_STATE } from "./constants.ts";
import { changeProjectTempo } from "./project-tempo.ts";
import { getClipDurationQ, secondsToQuarters } from "./timeline-math.ts";
import type { ArrangementClip, ProjectState, SourceSpan } from "./types.ts";

const BPM = 120;

// The issue's layer: a fill for 4 bars, a text clip right after it, and a
// 2-bar FX clip after that, all back to back.
function backToBackProject(): ProjectState {
  const options = { laneId: "1", bpm: BPM, tint: "#000", accent: "#fff" };
  const clips: ArrangementClip[] = [
    createFillClip({ ...options, id: "fill", startQ: 0, durationQ: 16 }),
    createTextClip({ ...options, id: "text", startQ: 16, durationQ: 16 }),
    createFxClip({ ...options, id: "fx", startQ: 32, durationQ: 8 }),
  ];
  return { ...INITIAL_PROJECT_STATE, bpm: BPM, clips };
}

function beats(project: ProjectState) {
  return project.clips.map((clip) => [
    clip.startQ,
    Number(getClipDurationQ(clip, project.bpm).toFixed(9)),
  ]);
}

describe("changeProjectTempo", () => {
  for (const bpm of [125, 115, 60, 240]) {
    it(`keeps clip starts and lengths in beats at ${bpm} BPM`, () => {
      const changed = changeProjectTempo(backToBackProject(), bpm);
      assert.equal(changed.bpm, bpm);
      assert.deepEqual(beats(changed), [
        [0, 16],
        [16, 16],
        [32, 8],
      ]);
      assert.equal(changed.clips[0].durationSeconds, (16 * 60) / bpm);
    });
  }

  it("keeps clips back to back over several tempo changes", () => {
    let project = backToBackProject();
    for (const bpm of [125, 120, 115, 110, 97.5]) {
      project = changeProjectTempo(project, bpm);
    }
    const [fill, text, fx] = beats(project);
    assert.equal(fill[0] + fill[1], text[0]);
    assert.equal(text[0] + text[1], fx[0]);
    assert.equal(fx[1], 8);
  });

  it("keeps a clip's source position at its start in step with the tempo", () => {
    const project = backToBackProject();
    const clip = {
      ...project.clips[1],
      sourceOffsetSeconds: 1.5,
      trimStartSeconds: 8 + 1.5,
    };
    const changed = changeProjectTempo({ ...project, clips: [clip] }, 60);
    assert.equal(changed.clips[0].trimStartSeconds, 16 + 1.5);
    assert.equal(changed.clips[0].sourceOffsetSeconds, 1.5);
  });

  it("leaves clips alone when the tempo does not change", () => {
    const project = backToBackProject();
    const changed = changeProjectTempo(project, BPM);
    assert.equal(changed.clips, project.clips);
  });

  // The issue's Bass clip: 10 bars of notes from bar 3, a sixteenth trimmed
  // off its start, beside a media clip on another track.
  function midiProject(midiTimeline?: SourceSpan["midiTimeline"]) {
    const span = (fields: Partial<SourceSpan>): SourceSpan => ({
      id: "span",
      sourceTrackId: "track",
      label: "Clip",
      mediaPath: "",
      startQ: 8,
      durationSeconds: 20,
      trimStartSeconds: 0,
      tint: "#000",
      accent: "#fff",
      ...fields,
    });
    const sourceSpans = [
      span({
        id: "bass",
        notes: [
          { pitch: 40, start: 0, length: 1, velocity: 100 },
          { pitch: 40, start: 39.5, length: 0.5, velocity: 100 },
        ],
        durationSeconds: 19.875,
        trimStartSeconds: 0.125,
        ...(midiTimeline ? { midiTimeline } : {}),
      }),
      span({ id: "media", sourceTrackId: "media", mediaPath: "a.mp4" }),
    ];
    return { ...INITIAL_PROJECT_STATE, bpm: BPM, sourceSpans };
  }

  for (const bpm of [90, 60, 133.7]) {
    it(`keeps a MIDI clip's start, trim and length in beats at ${bpm} BPM`, () => {
      const changed = changeProjectTempo(midiProject(), bpm);
      const [bass, media] = changed.sourceSpans;
      assert.equal(bass.startQ, 8);
      assert.equal(Number(getClipDurationQ(bass, bpm).toFixed(9)), 39.75);
      assert.equal(
        Number(secondsToQuarters(bass.trimStartSeconds, bpm).toFixed(9)),
        0.25,
      );
      assert.equal(Number(midiTimelineOf(bass, bpm).length.toFixed(9)), 40);
      // A media clip keeps its media's length in seconds.
      assert.equal(media.durationSeconds, 20);
      assert.equal(media.trimStartSeconds, 0);
    });
  }

  it("keeps a looped MIDI clip playing its whole loop at a new tempo", () => {
    const timeline = {
      length: 16,
      start: 0,
      loopStart: 0,
      loopEnd: 16,
      loop: true,
    };
    const project = midiProject(timeline);
    project.sourceSpans[0] = {
      ...project.sourceSpans[0],
      durationSeconds: 8,
      trimStartSeconds: 0,
    };
    const changed = changeProjectTempo(project, 60);
    const [lead] = changed.sourceSpans;
    assert.equal(getClipDurationQ(lead, 60), 16);
    assert.deepEqual(lead.midiTimeline, timeline);
  });

  it("leaves source clips alone when none has notes", () => {
    const project = midiProject();
    const media = { ...project, sourceSpans: project.sourceSpans.slice(1) };
    const changed = changeProjectTempo(media, 60);
    assert.equal(changed.sourceSpans, media.sourceSpans);
  });
});
