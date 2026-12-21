import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "./app/constants.ts";
import type { ProjectState, SourceSpan } from "./app/types.ts";
import type { MidiNote } from "./midi-clip.ts";
import {
  type MidiClipTimeline,
  setMidiTimelineField,
} from "./midi-clip-timeline.ts";
import {
  midiHistoryLabels,
  setSourceSpanMidiTimeline,
  setSourceSpanNotes,
} from "./midi-editing.ts";
import { midiTimelineOf } from "./midi-panel-model.ts";
import {
  createProjectHistoryState,
  projectHistoryReducer,
} from "./project-history.ts";

function span(id: string, extra: Partial<SourceSpan> = {}): SourceSpan {
  return {
    id,
    sourceTrackId: "track-1",
    label: id,
    mediaPath: "",
    startQ: 0,
    durationSeconds: 2,
    trimStartSeconds: 0,
    tint: "#000",
    accent: "#fff",
    ...extra,
  };
}

const oldNotes: MidiNote[] = [
  { pitch: 60, start: 0, length: 1, velocity: 100 },
];
const oldTimeline: MidiClipTimeline = {
  length: 4,
  start: 0,
  loopStart: 0,
  loopEnd: 4,
  loop: false,
};

function project(): ProjectState {
  return {
    ...INITIAL_PROJECT_STATE,
    sourceSpans: [
      span("midi-a", { notes: oldNotes, midiTimeline: oldTimeline }),
      span("midi-b", { notes: oldNotes, midiTimeline: oldTimeline }),
    ],
  };
}

describe("midiHistoryLabels", () => {
  it("names a loop toggle by the state it turns on or off", () => {
    assert.equal(midiHistoryLabels.loop(true), "Enable Clip Loop");
    assert.equal(midiHistoryLabels.loop(false), "Disable Clip Loop");
  });

  it("names each timeline field's edit", () => {
    assert.deepEqual(midiHistoryLabels.timeline, {
      length: "Set MIDI Clip Length",
      start: "Move Start Marker",
      loopStart: "Move Loop Start",
      loopEnd: "Move Loop End",
    });
  });
});

describe("setSourceSpanNotes", () => {
  it("replaces only the named clip's notes with a copy", () => {
    const current = project();
    const notes: MidiNote[] = [
      { pitch: 64, start: 1, length: 0.5, velocity: 90 },
      { pitch: 67, start: 2, length: 0.5, velocity: 80 },
    ];
    const next = setSourceSpanNotes(current, "midi-a", notes);

    const [a, b] = next.sourceSpans;
    assert.deepEqual(a?.notes, notes);
    assert.notEqual(a?.notes, notes);
    assert.equal(b, current.sourceSpans[1]);
    assert.deepEqual(a?.midiTimeline, oldTimeline);
    // The original project is untouched.
    assert.deepEqual(current.sourceSpans[0]?.notes, oldNotes);
  });

  it("clears a clip's notes with an empty list", () => {
    const next = setSourceSpanNotes(project(), "midi-b", []);
    assert.deepEqual(next.sourceSpans[1]?.notes, []);
    assert.deepEqual(next.sourceSpans[0]?.notes, oldNotes);
  });

  it("changes no clip when the id matches none", () => {
    const current = project();
    const next = setSourceSpanNotes(current, "missing", []);
    assert.deepEqual(next.sourceSpans, current.sourceSpans);
    next.sourceSpans.forEach((s, i) => {
      assert.equal(s, current.sourceSpans[i]);
    });
  });
});

describe("setSourceSpanMidiTimeline", () => {
  it("sets only the named clip's timeline to a copy", () => {
    const current = project();
    const timeline: MidiClipTimeline = {
      length: 8,
      start: 1,
      loopStart: 2,
      loopEnd: 6,
      loop: true,
    };
    const next = setSourceSpanMidiTimeline(current, "midi-b", timeline);

    const [a, b] = next.sourceSpans;
    assert.deepEqual(b?.midiTimeline, timeline);
    assert.notEqual(b?.midiTimeline, timeline);
    assert.deepEqual(b?.notes, oldNotes);
    assert.equal(a, current.sourceSpans[0]);
    assert.deepEqual(current.sourceSpans[1]?.midiTimeline, oldTimeline);
  });

  it("gives a clip without a timeline one", () => {
    const current = {
      ...project(),
      sourceSpans: [span("plain")],
    };
    const timeline = { ...oldTimeline, loop: true };
    const next = setSourceSpanMidiTimeline(current, "plain", timeline);
    assert.deepEqual(next.sourceSpans[0]?.midiTimeline, timeline);
  });

  it("leaves the project as it is when the timeline is unchanged (#2059)", () => {
    const current = project();
    assert.equal(
      setSourceSpanMidiTimeline(current, "midi-b", { ...oldTimeline }),
      current,
    );
  });

  it("treats a change to any one timeline field as a change", () => {
    const current = project();
    const changes: Partial<MidiClipTimeline>[] = [
      { length: oldTimeline.length + 1 },
      { start: oldTimeline.start + 1 },
      { loopStart: oldTimeline.loopStart + 1 },
      { loopEnd: oldTimeline.loopEnd + 1 },
      { loop: !oldTimeline.loop },
    ];
    for (const change of changes) {
      const timeline = { ...oldTimeline, ...change };
      const next = setSourceSpanMidiTimeline(current, "midi-b", timeline);
      assert.notEqual(next, current);
      assert.deepEqual(next.sourceSpans[1]?.midiTimeline, timeline);
    }
  });

  it("records a typed current value as no undo step (#2059)", () => {
    const history = createProjectHistoryState(project());
    for (const field of ["length", "loopStart", "loopEnd"] as const) {
      const next = projectHistoryReducer(history, {
        type: "commit",
        label: midiHistoryLabels.timeline[field],
        updater: (state) =>
          setSourceSpanMidiTimeline(
            state,
            "midi-b",
            setMidiTimelineField(oldTimeline, field, oldTimeline[field]),
          ),
      });
      assert.equal(next, history);
    }
  });

  it("still records a drag that ends where its preview left it", () => {
    const moved = { ...oldTimeline, loopStart: oldTimeline.loopStart + 1 };
    const update = (state: ProjectState) =>
      setSourceSpanMidiTimeline(state, "midi-b", moved);
    const dragged = projectHistoryReducer(
      createProjectHistoryState(project()),
      {
        type: "transient",
        updater: update,
      },
    );
    const committed = projectHistoryReducer(dragged, {
      type: "commit",
      label: midiHistoryLabels.timeline.loopStart,
      updater: update,
    });
    assert.equal(committed.past.length, 1);
    assert.equal(committed.past[0]?.label, "Move Loop Start");
    assert.deepEqual(committed.present.sourceSpans[1]?.midiTimeline, moved);
  });

  it("gives a clip without a timeline its default one as no change", () => {
    const plain = span("plain");
    const current = { ...project(), sourceSpans: [plain] };
    const shown = midiTimelineOf(plain, current.bpm);
    assert.equal(setSourceSpanMidiTimeline(current, "plain", shown), current);
  });
});
