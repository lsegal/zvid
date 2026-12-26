import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ClipClipboard } from "./app/clip-ops.ts";
import type { ArrangementClip, SourceSpan } from "./app/types.ts";
import { getSwatch } from "./app/util.ts";
import {
  GAIN_EFFECT_NAME,
  gainChainAmplitude,
} from "./fx/effects/gain/gain.ts";
import type { SessionEffect } from "./fx-stack.ts";
import {
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "./fx-stack.ts";
import { DEFAULT_SYNTH_PARAMS } from "./midi-clip.ts";
import { createSynthEffect, midiChainOf } from "./midi-effects.ts";
import {
  canPasteIntoSourceTrack,
  createMidiClip,
  createRecordedMidiClip,
  deleteSourceSpan,
  duplicateSourceSpan,
  fitMidiClipDurationQ,
  NEW_MIDI_CLIP_LABEL,
  pasteIntoSourceTrack,
  type SourceClipProject,
  snapMidiClipStartQ,
  splitSourceSpan,
} from "./source-clip-edits.ts";
import { getClipSourcePieces } from "./source-track-content.ts";

// At 120 BPM a quarter lasts half a second.
const BPM = 120;

function span(
  id: string,
  startQ: number,
  durationQ: number,
  { trackId = "t1", trimStartSeconds = 10 } = {},
): SourceSpan {
  return {
    id,
    sourceTrackId: trackId,
    label: `Span ${id}`,
    mediaPath: "m1.mp4",
    mediaId: "m1",
    startQ,
    durationSeconds: durationQ / 2,
    trimStartSeconds,
    tint: "tint",
    accent: "accent",
  };
}

// A layer clip using `source` from `startQ` for `durationQ` quarters, at the
// span's own offset.
function windowClip(
  id: string,
  source: SourceSpan,
  startQ: number,
  durationQ: number,
  overrides: Partial<ArrangementClip> = {},
): ArrangementClip {
  const sourceOffsetSeconds = source.trimStartSeconds - source.startQ / 2;
  return {
    id,
    sourceSpanId: source.id,
    sourceTrackId: source.sourceTrackId,
    laneId: "lane-1",
    label: "Clip",
    mediaPath: source.mediaPath,
    mediaId: source.mediaId,
    startQ,
    durationSeconds: durationQ / 2,
    trimStartSeconds: startQ / 2 + sourceOffsetSeconds,
    sourceOffsetSeconds,
    sourceWindowStartSeconds: source.trimStartSeconds,
    sourceWindowEndSeconds: source.trimStartSeconds + source.durationSeconds,
    tint: "tint",
    accent: "accent",
    ...overrides,
  };
}

function effect(id: string, trackId: string) {
  return {
    id,
    trackId,
    effectName: "Colorize",
    parameters: [{ name: "Hue", value: 0.5 }],
  } as unknown as SessionEffect;
}

function project(
  sourceSpans: SourceSpan[],
  overrides: Partial<SourceClipProject> = {},
): SourceClipProject {
  return {
    bpm: BPM,
    clips: [],
    effects: [],
    sourceSpans,
    sourceTracks: [
      { id: "t1", name: "Track 1", colorIndex: 0, recordingPaths: ["m1.mp4"] },
      { id: "t2", name: "Track 2", colorIndex: 1, recordingPaths: [] },
    ],
    ...overrides,
  };
}

const ids = (...values: string[]) => {
  const queue = [...values];
  return () => queue.shift() ?? "extra";
};

const timing = (spans: readonly SourceSpan[] = []) =>
  spans.map(
    (item) =>
      `${item.id}@${item.sourceTrackId}:${item.startQ}+${item.durationSeconds * 2}q from ${item.trimStartSeconds}s`,
  );

describe("splitSourceSpan", () => {
  it("splits at the playhead with the media continuing in the new piece", () => {
    const patch = splitSourceSpan(project([span("a", 4, 8)]), "a", 6, "b");
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:4+2q from 10s",
      "b@t1:6+6q from 11s",
    ]);
  });

  it("copies the clip's stack to the new piece", () => {
    const patch = splitSourceSpan(
      project([span("a", 0, 8)], {
        effects: [effect("e1", sourceClipEffectTrackId("a"))],
      }),
      "a",
      4,
      "b",
    );
    assert.deepEqual(
      patch?.effects?.map((item) => item.trackId),
      [sourceClipEffectTrackId("a"), sourceClipEffectTrackId("b")],
    );
    assert.notEqual(patch?.effects?.[1].id, "e1");
  });

  it("keeps the layer clips showing the same content from the two pieces", () => {
    const source = span("a", 0, 8);
    const patch = splitSourceSpan(
      project([source], {
        clips: [
          windowClip("left", source, 0, 2),
          windowClip("right", source, 5, 2),
        ],
      }),
      "a",
      4,
      "b",
    );
    assert.deepEqual(
      patch?.clips?.map((clip) => [
        clip.id,
        clip.sourceSpanId,
        clip.sourceWindowStartSeconds,
        clip.sourceWindowEndSeconds,
      ]),
      [
        ["left", "a", 10, 12],
        ["right", "b", 12, 14],
      ],
    );
  });

  it("does nothing unless the playhead is strictly inside", () => {
    const current = project([span("a", 4, 8)]);
    assert.equal(splitSourceSpan(current, "a", 4, "b"), undefined);
    assert.equal(splitSourceSpan(current, "a", 12, "b"), undefined);
    assert.equal(splitSourceSpan(current, "missing", 6, "b"), undefined);
  });
});

describe("duplicateSourceSpan", () => {
  it("places the copy right after the clip, overwriting what is there", () => {
    const patch = duplicateSourceSpan(
      project([
        span("a", 0, 4),
        span("next", 6, 4, { trimStartSeconds: 40 }),
        span("other", 4, 4, { trackId: "t2" }),
      ]),
      "a",
      "copy",
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+4q from 10s",
      "next@t1:8+2q from 41s",
      "other@t2:4+4q from 10s",
      "copy@t1:4+4q from 10s",
    ]);
  });

  it("copies the clip's stack", () => {
    const patch = duplicateSourceSpan(
      project([span("a", 0, 4)], {
        effects: [effect("e1", sourceClipEffectTrackId("a"))],
      }),
      "a",
      "copy",
    );
    assert.deepEqual(
      patch?.effects?.map((item) => item.trackId),
      [sourceClipEffectTrackId("a"), sourceClipEffectTrackId("copy")],
    );
  });

  it("places the copy where it was dragged, overwriting what is there", () => {
    const patch = duplicateSourceSpan(
      project([span("a", 0, 4), span("other", 0, 4, { trackId: "t2" })]),
      "a",
      "copy",
      { startQ: 2, sourceTrackId: "t2" },
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+4q from 10s",
      "other@t2:0+2q from 10s",
      "copy@t2:2+4q from 10s",
    ]);
  });

  it("takes a MIDI clip's instrument along to a track with none (#1626)", () => {
    const synth = createSynthEffect(sourceTrackEffectTrackId("t1"), undefined);
    const midi = { ...span("a", 0, 4), notes: [] };
    const instrumentsOn = (effects: readonly SessionEffect[] = []) =>
      effects
        .filter((item) => item.trackId === sourceTrackEffectTrackId("t2"))
        .map((item) => item.effectName);
    const placement = { startQ: 8, sourceTrackId: "t2" };
    assert.deepEqual(
      instrumentsOn(
        duplicateSourceSpan(
          project([midi], { effects: [synth] }),
          "a",
          "copy",
          placement,
        )?.effects,
      ),
      ["Synth", GAIN_EFFECT_NAME],
    );
    // A clip without notes brings nothing.
    assert.deepEqual(
      instrumentsOn(
        duplicateSourceSpan(
          project([span("a", 0, 4)], { effects: [synth] }),
          "a",
          "copy",
          placement,
        )?.effects,
      ),
      [],
    );
    assert.deepEqual(
      instrumentsOn(
        pasteIntoSourceTrack(
          project([midi], { effects: [synth] }),
          { fragments: [], durationQ: 4, sourceSpan: midi, effects: [] },
          "t2",
          8,
          ids("pasted"),
        )?.effects,
      ),
      ["Synth", GAIN_EFFECT_NAME],
    );
  });
});

describe("pasteIntoSourceTrack", () => {
  const sourceClipboard = (source: SourceSpan): ClipClipboard => ({
    fragments: [{ clip: windowClip(source.id, source, 0, 4), offsetQ: 0 }],
    durationQ: 4,
    sourceSpan: source,
    effects: [effect("e1", sourceClipEffectTrackId(source.id))],
  });

  it("pastes a copied source clip at the playhead with its stack", () => {
    // The copied clip was cut, so its stack is only on the clipboard.
    const patch = pasteIntoSourceTrack(
      project([span("a", 0, 4)]),
      sourceClipboard(span("cut", 0, 4, { trimStartSeconds: 20 })),
      "t1",
      2,
      ids("pasted"),
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+2q from 10s",
      "pasted@t1:2+4q from 20s",
    ]);
    assert.deepEqual(
      patch?.effects?.map((item) => item.trackId),
      [sourceClipEffectTrackId("pasted")],
    );
  });

  it("pastes into empty space at the copy's length, leaving the rest", () => {
    const patch = pasteIntoSourceTrack(
      project([span("a", 0, 4), span("b", 12, 4, { trimStartSeconds: 30 })]),
      sourceClipboard(span("copied", 0, 4, { trimStartSeconds: 20 })),
      "t1",
      6,
      ids("pasted"),
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+4q from 10s",
      "b@t1:12+4q from 30s",
      "pasted@t1:6+4q from 20s",
    ]);
  });

  it("trims the spans it partly covers, keeping their content in place", () => {
    const patch = pasteIntoSourceTrack(
      project([span("a", 0, 4), span("b", 6, 4, { trimStartSeconds: 30 })]),
      sourceClipboard(span("copied", 0, 4, { trimStartSeconds: 20 })),
      "t1",
      3,
      ids("pasted"),
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+3q from 10s",
      "b@t1:7+3q from 30.5s",
      "pasted@t1:3+4q from 20s",
    ]);
  });

  it("replaces a span it fully covers, never moving layer clips", () => {
    const covered = span("b", 2, 2, { trimStartSeconds: 30 });
    const layerClip = windowClip("clip", covered, 2, 2);
    const patch = pasteIntoSourceTrack(
      project(
        [span("a", 0, 2), covered, span("c", 4, 4, { trimStartSeconds: 40 })],
        {
          clips: [layerClip],
        },
      ),
      sourceClipboard(span("copied", 0, 4, { trimStartSeconds: 20 })),
      "t1",
      1,
      ids("pasted"),
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+1q from 10s",
      "c@t1:5+3q from 40.5s",
      "pasted@t1:1+4q from 20s",
    ]);
    // The layer clip stays where it was, now showing the pasted clip there.
    const [clip] = patch?.clips ?? [];
    assert.equal(clip.startQ, layerClip.startQ);
    assert.equal(clip.durationSeconds, layerClip.durationSeconds);
    assert.equal(clip.sourceSpanId, "pasted");
    assert.equal(clip.trimStartSeconds, 20.5);
  });

  it("pastes a split piece of a clip with only that piece's media", () => {
    const piece = span("piece", 4, 2, { trimStartSeconds: 12 });
    const patch = pasteIntoSourceTrack(
      project([]),
      sourceClipboard(piece),
      "t1",
      10,
      ids("pasted"),
    );
    assert.deepEqual(timing(patch?.sourceSpans), ["pasted@t1:10+2q from 12s"]);
  });

  it("takes the target track's color and lists its media there", () => {
    const patch = pasteIntoSourceTrack(
      project([]),
      sourceClipboard(span("a", 0, 4)),
      "t2",
      0,
      ids("pasted"),
    );
    const swatch = getSwatch(1);
    assert.equal(patch?.sourceSpans?.[0].tint, swatch.color);
    assert.equal(patch?.sourceSpans?.[0].accent, swatch.accent);
    assert.deepEqual(
      patch?.sourceTracks?.find((track) => track.id === "t2")?.recordingPaths,
      ["m1.mp4"],
    );
  });

  it("refuses layer clips, which paste only onto layers", () => {
    const source = span("a", 0, 8);
    const media = windowClip("clip", source, 0, 4);
    const fill = windowClip("fill", source, 0, 4, { kind: "fill" });
    for (const clip of [media, fill]) {
      const clipboard = { fragments: [{ clip, offsetQ: 0 }], durationQ: 4 };
      assert.equal(canPasteIntoSourceTrack(clipboard), false);
      assert.equal(
        pasteIntoSourceTrack(project([]), clipboard, "t1", 0, ids("x")),
        undefined,
      );
    }
    assert.equal(canPasteIntoSourceTrack(null), false);
    assert.equal(canPasteIntoSourceTrack(sourceClipboard(source)), true);
  });
});

describe("deleteSourceSpan", () => {
  it("keeps a layer clip in place, showing what is left in its window", () => {
    const removed = span("a", 0, 4);
    const kept = span("b", 4, 4, { trimStartSeconds: 30 });
    const clip = windowClip("clip", removed, 2, 4);
    const patch = deleteSourceSpan(
      project([removed, kept], { clips: [clip] }),
      "a",
    );
    assert.deepEqual(timing(patch?.sourceSpans), ["b@t1:4+4q from 30s"]);
    const [after] = patch?.clips ?? [];
    assert.deepEqual(
      [after.id, after.startQ, after.durationSeconds],
      ["clip", 2, 2],
    );
    assert.deepEqual(
      getClipSourcePieces(after, patch?.sourceSpans ?? [], BPM).map((piece) => [
        piece.span.id,
        piece.startQ,
        piece.endQ,
      ]),
      [["b", 4, 6]],
    );
  });

  it("keeps the layer clips left with no source clip, showing nothing", () => {
    const removed = span("a", 0, 4);
    const kept = span("b", 4, 4, { trimStartSeconds: 30 });
    const patch = deleteSourceSpan(
      project([removed, kept], {
        clips: [
          windowClip("empty", removed, 0, 2),
          windowClip("stays", kept, 4, 2),
        ],
      }),
      "a",
    );
    assert.deepEqual(
      patch?.clips?.map((clip) => [
        clip.id,
        clip.startQ,
        getClipSourcePieces(clip, patch?.sourceSpans ?? [], BPM).length,
      ]),
      [
        ["empty", 0, 0],
        ["stays", 4, 1],
      ],
    );
  });

  it("does nothing for a missing clip", () => {
    assert.equal(deleteSourceSpan(project([]), "a"), undefined);
  });
});

describe("createMidiClip", () => {
  it("places an empty MIDI clip in the track's colors", () => {
    const patch = createMidiClip(project([]), "t2", 4, 16, "midi");
    const swatch = getSwatch(1);
    assert.deepEqual(patch?.sourceSpans, [
      {
        id: "midi",
        sourceTrackId: "t2",
        label: NEW_MIDI_CLIP_LABEL,
        mediaPath: "",
        startQ: 4,
        durationSeconds: 8,
        trimStartSeconds: 0,
        notes: [],
        // Its Length is the clip's, looping all of it.
        midiTimeline: {
          length: 16,
          start: 0,
          loopStart: 0,
          loopEnd: 16,
          loop: true,
        },
        tint: swatch.color,
        accent: swatch.accent,
      },
    ]);
  });

  it("gives its track a Synth and itself a 0 dB Gain, keeping other stacks", () => {
    const other = effect("fx", sourceClipEffectTrackId("a"));
    const patch = createMidiClip(
      project([], { effects: [other] }),
      "t2",
      4,
      16,
      "midi",
    );
    const stackOf = (stackId: string) =>
      patch?.effects?.filter((effect) => effect.trackId === stackId) ?? [];
    // It sounds through a default Synth on its track, with no Arpeggiator.
    assert.deepEqual(midiChainOf(stackOf(sourceTrackEffectTrackId("t2"))), {
      generators: [],
      instrument: { kind: "synth", params: DEFAULT_SYNTH_PARAMS },
    });
    const own = stackOf(sourceClipEffectTrackId("midi"));
    assert.deepEqual(
      own.map((effect) => effect.effectName),
      [GAIN_EFFECT_NAME],
    );
    assert.equal(gainChainAmplitude(own), 1);
    assert.equal(patch?.effects?.[0], other);
  });

  it("keeps the instrument its track already has", () => {
    const granular = effect("granular", sourceTrackEffectTrackId("t2"));
    granular.effectName = "Granular";
    const patch = createMidiClip(
      project([], { effects: [granular] }),
      "t2",
      4,
      16,
      "midi",
    );
    assert.deepEqual(
      patch?.effects
        ?.filter((effect) => effect.trackId === sourceTrackEffectTrackId("t2"))
        .map((effect) => effect.id),
      ["granular"],
    );
  });

  it("ends where the next clip in its own track begins", () => {
    const patch = createMidiClip(
      project([span("a", 6, 8), span("b", 3, 8, { trackId: "t2" })]),
      "t1",
      2,
      4,
      "midi",
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:6+8q from 10s",
      "b@t2:3+8q from 10s",
      "midi@t1:2+4q from 0s",
    ]);
    assert.deepEqual(
      timing(
        createMidiClip(project([span("a", 4, 8)]), "t1", 2, 4, "midi")
          ?.sourceSpans,
      ),
      ["a@t1:4+8q from 10s", "midi@t1:2+2q from 0s"],
    );
  });

  it("does nothing inside a clip or at its start", () => {
    const current = project([span("a", 2, 4)]);
    assert.equal(createMidiClip(current, "t1", 2, 4, "midi"), undefined);
    assert.equal(createMidiClip(current, "t1", 5, 4, "midi"), undefined);
    // Right where it ends is free.
    assert.deepEqual(
      timing(createMidiClip(current, "t1", 6, 4, "midi")?.sourceSpans),
      ["a@t1:2+4q from 10s", "midi@t1:6+4q from 0s"],
    );
  });

  it("does nothing for a missing track", () => {
    assert.equal(createMidiClip(project([]), "nope", 0, 4, "midi"), undefined);
  });
});

describe("createRecordedMidiClip", () => {
  const c4 = { pitch: 60, start: 0.62, length: 0.5, velocity: 100 };
  const g4 = { pitch: 67, start: 0.1, length: 0.5, velocity: 100 };
  // A MIDI clip from 0 to 8 holding a C4, with its own stack.
  const { mediaId: _media, ...earlierTiming } = span("earlier", 0, 8, {
    trimStartSeconds: 0,
  });
  const earlier: SourceSpan = { ...earlierTiming, mediaPath: "", notes: [c4] };
  const earlierStack = effect("fx", sourceClipEffectTrackId("earlier"));

  it("keeps both sides of a clip it is recorded inside (#2318)", () => {
    const patch = createRecordedMidiClip(
      project([earlier], { effects: [earlierStack] }),
      "t1",
      2,
      2,
      [g4],
      "take",
    );
    const spans = patch?.sourceSpans ?? [];
    const rightId = spans[1]?.id ?? "";
    assert.ok(!["earlier", "take"].includes(rightId));
    assert.deepEqual(timing(spans), [
      "earlier@t1:0+2q from 0s",
      `${rightId}@t1:4+4q from 2s`,
      "take@t1:2+2q from 0s",
    ]);
    // The left side keeps its C4 where it was; the take has its own notes.
    assert.deepEqual(spans[0]?.notes, [c4]);
    assert.deepEqual(spans[2]?.notes, [g4]);
    // The right side sounds through a copy of the clip's stack.
    assert.deepEqual(
      patch?.effects
        ?.filter((item) => item.trackId === sourceClipEffectTrackId(rightId))
        .map((item) => item.effectName),
      ["Colorize"],
    );
    assert.equal(patch?.effects?.[0], earlierStack);
  });

  it("trims a clip over one edge and removes one it covers", () => {
    const patch = createRecordedMidiClip(
      project([span("a", 0, 4), span("b", 6, 1)]),
      "t1",
      2,
      6,
      [],
      "take",
    );
    assert.deepEqual(timing(patch?.sourceSpans), [
      "a@t1:0+2q from 10s",
      "take@t1:2+6q from 0s",
    ]);
  });

  it("does nothing for a missing track", () => {
    assert.equal(
      createRecordedMidiClip(project([]), "nope", 0, 4, [], "take"),
      undefined,
    );
  });
});

describe("fitMidiClipDurationQ", () => {
  it("fits up to the most, before the next clip in the track", () => {
    const current = project([
      span("a", 0, 2),
      span("b", 5, 2),
      span("c", 3, 2, { trackId: "t2" }),
    ]);
    assert.equal(fitMidiClipDurationQ(current, "t1", 2, 4), 3);
    assert.equal(fitMidiClipDurationQ(current, "t1", 8, 4), 4);
    assert.equal(fitMidiClipDurationQ(current, "t1", 1, 4), 0);
    assert.equal(fitMidiClipDurationQ(current, "t2", 0, 4), 3);
  });
});

describe("snapMidiClipStartQ", () => {
  // A clip ending off the grid at 3.6 and one starting on it at 4.5, with
  // a half-beat grid.
  const current = project([
    span("a", 0, 3.6),
    span("b", 4.5, 4),
    span("c", 3, 4, { trackId: "t2" }),
  ]);
  const snap = (pointerQ: number, enabled = true, trackId = "t1") =>
    snapMidiClipStartQ(current, trackId, pointerQ, 0.5, enabled);

  it("snaps to the nearest grid line when it lies in the gap", () => {
    assert.equal(snap(3.9), 4);
    assert.equal(snap(9.2), 9);
  });

  it("keeps the start out of the previous clip's end", () => {
    assert.equal(snap(3.65), 3.6);
    assert.ok(fitMidiClipDurationQ(current, "t1", snap(3.65), 4) > 0);
  });

  it("keeps the start before the next clip's start", () => {
    assert.equal(snap(4.35), 4);
    assert.ok(fitMidiClipDurationQ(current, "t1", snap(4.35), 4) > 0);
  });

  it("takes the previous clip's end when the gap holds no grid line", () => {
    const narrow = project([span("a", 0, 3.6), span("b", 3.9, 2)]);
    assert.equal(snapMidiClipStartQ(narrow, "t1", 3.8, 0.5, true), 3.6);
  });

  it("leaves a pointer inside a clip to be refused", () => {
    assert.equal(snap(2.2), 2);
    assert.equal(fitMidiClipDurationQ(current, "t1", snap(2.2), 4), 0);
  });

  it("ignores other tracks and passes through without snap", () => {
    assert.equal(snap(3.65, true, "t2"), 3.5);
    assert.equal(snap(3.65, false), 3.65);
    assert.equal(snap(-1, false), 0);
  });
});
