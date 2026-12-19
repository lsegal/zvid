import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGeneratedClip } from "../clip-media-state.ts";
import { resolveRenderClips } from "../render-clips.ts";
import {
  chooseSourceSpanForWindow,
  findClipAtPlayhead,
  findClosestTimelineLaneId,
  findSourceTrackIdAt,
  getClipEndQ,
  getDropStartQ,
  getPlaybackRange,
  getPlaybackStopQ,
  getSelectionEndQ,
  getSessionLengthQ,
  getSourceTrackEndQ,
  getTimelineContentEndQ,
  getTimelinePointerX,
  getVisibleTimelineRange,
  isClipAtPlayhead,
  pointerToTimelineQ,
  quartersToSeconds,
  resolveClipOverlapPreview,
  secondsToQuarters,
  snapQuarterValue,
} from "./timeline-math.ts";
import type { ArrangementClip, SourceSpan } from "./types.ts";

const clip = (extra: Partial<ArrangementClip> = {}): ArrangementClip => ({
  id: "clip",
  sourceSpanId: "span",
  sourceTrackId: "track",
  laneId: "1",
  label: "Clip",
  mediaPath: "clip.mp4",
  mediaId: "media",
  startQ: 0,
  durationSeconds: 2,
  trimStartSeconds: 0,
  sourceOffsetSeconds: 0,
  sourceWindowStartSeconds: 0,
  sourceWindowEndSeconds: 2,
  tint: "#000",
  accent: "#fff",
  ...extra,
});

const span = (extra: Partial<SourceSpan> = {}): SourceSpan => ({
  id: "span",
  sourceTrackId: "track",
  label: "Span",
  mediaPath: "span.mp4",
  startQ: 0,
  durationSeconds: 2,
  trimStartSeconds: 0,
  tint: "#000",
  accent: "#fff",
  ...extra,
});

describe("quarter and second conversion", () => {
  it("converts at the given tempo", () => {
    assert.equal(quartersToSeconds(4, 120), 2);
    assert.equal(secondsToQuarters(2, 120), 4);
  });
});

describe("snapQuarterValue", () => {
  it("rounds to the snap unit only when snapping is on", () => {
    assert.equal(snapQuarterValue(1.3, 0.5, true), 1.5);
    assert.equal(snapQuarterValue(1.3, 0.5, false), 1.3);
  });
});

// A timeline scroller at client x 50 with a 1px border.
const timelineScroll = {
  getBoundingClientRect: () => ({ left: 50 }) as DOMRect,
  clientLeft: 1,
};

describe("getTimelinePointerX", () => {
  it("measures inside the scroller's border and the content's left border", () => {
    // The scroller's border and the content's border are 2px.
    assert.equal(getTimelinePointerX(timelineScroll, 252), 200);
  });

  it("puts 0 quarters where clips start", () => {
    // Clips start 2px past the scroller's edge plus the 200px label column.
    assert.equal(
      pointerToTimelineQ(getTimelinePointerX(timelineScroll, 252), 0, 200, 40),
      0,
    );
    assert.equal(
      pointerToTimelineQ(getTimelinePointerX(timelineScroll, 262), 0, 200, 40),
      0.25,
    );
  });
});

// A 200px label column, 40px per quarter.
describe("pointerToTimelineQ", () => {
  it("measures from the timeline's start past the label column", () => {
    assert.equal(pointerToTimelineQ(200, 0, 200, 40), 0);
    assert.equal(pointerToTimelineQ(360, 0, 200, 40), 4);
  });

  it("adds the horizontal scroll", () => {
    assert.equal(pointerToTimelineQ(360, 400, 200, 40), 14);
  });

  it("scales with the zoom", () => {
    assert.equal(pointerToTimelineQ(360, 400, 200, 80), 7);
  });

  it("is negative left of the timeline's start", () => {
    assert.equal(pointerToTimelineQ(120, 0, 200, 40), -2);
  });
});

describe("getDropStartQ", () => {
  it("snaps the pointer position like a clip move", () => {
    assert.equal(getDropStartQ(370, 0, 200, 40, 1, true), 4);
    assert.equal(getDropStartQ(370, 0, 200, 40, 1, false), 4.25);
  });

  it("follows the scroll and zoom", () => {
    assert.equal(getDropStartQ(370, 400, 200, 80, 0.5, true), 7);
  });

  it("never starts before 0", () => {
    assert.equal(getDropStartQ(205, 0, 200, 40, 4, true), 0);
    assert.equal(getDropStartQ(195, 0, 200, 40, 4, false), 0);
  });

  it("starts at 0 over the label column, whatever the scroll", () => {
    assert.equal(getDropStartQ(120, 4000, 200, 40, 1, true), 0);
    assert.equal(getDropStartQ(0, 4000, 200, 40, 1, false), 0);
  });
});

describe("clip extents", () => {
  it("measures clip, selection and source track ends in quarters", () => {
    assert.equal(getClipEndQ(clip({ startQ: 2 }), 120), 6);
    assert.equal(
      getSelectionEndQ({ id: "s", laneId: "1", startQ: 1, durationQ: 3 }),
      4,
    );
    assert.equal(
      getSourceTrackEndQ(
        [span(), span({ id: "b", startQ: 8 }), span({ sourceTrackId: "x" })],
        "track",
        120,
      ),
      12,
    );
  });

  it("extends the timeline to the latest clip or span", () => {
    assert.equal(getTimelineContentEndQ([], [], 120, 4), 4);
    assert.equal(
      getTimelineContentEndQ([clip({ startQ: 8 })], [span()], 120, 4),
      12,
    );
    // An audio-only source clip, such as an old session's main audio, sets
    // the length too.
    assert.equal(
      getTimelineContentEndQ([], [span({ durationSeconds: 10 })], 120, 4),
      20,
    );
  });
});

describe("clips at the playhead", () => {
  it("includes the clip start and excludes its end", () => {
    assert.equal(isClipAtPlayhead(clip({ startQ: 2 }), 2, 120), true);
    assert.equal(isClipAtPlayhead(clip({ startQ: 2 }), 6, 120), false);
  });

  it("prefers the highest-priority lane, then the later start", () => {
    const low = clip({ id: "low", laneId: "1" });
    const high = clip({ id: "high", laneId: "2" });
    const later = clip({ id: "later", laneId: "2", startQ: 1 });
    const priority = new Map([
      ["1", 0],
      ["2", 1],
    ]);
    assert.equal(
      findClipAtPlayhead([low, high, later], 2, 120, priority)?.id,
      "later",
    );
    assert.equal(findClipAtPlayhead([low], 10, 120, priority), undefined);
  });
});

describe("getPlaybackStopQ", () => {
  it("stops at the end of the last playable clip after the start", () => {
    const clips = [
      clip({ startQ: 0 }),
      clip({ id: "offline", startQ: 8, mediaId: "missing" }),
    ];
    const media = [{ id: "media" }] as Parameters<typeof getPlaybackStopQ>[1];
    assert.equal(getPlaybackStopQ(clips, media, 1, 120), 4);
    assert.equal(getPlaybackStopQ(clips, media, 5, 120), 5);
  });

  it("plays MIDI clips with notes, which have no media", () => {
    const notes = [{ pitch: 60, start: 0, length: 1, velocity: 100 }];
    const sourceSpans = [
      span({ id: "midi", mediaPath: "", startQ: 4, notes }),
      span({ id: "empty", mediaPath: "", startQ: 12, notes: [] }),
    ];
    const { clips } = resolveRenderClips({
      clips: [],
      lanes: [],
      sourceTracks: [],
      sourceSpans,
      bpm: 120,
      effects: [],
    });
    assert.ok(!clips.some(isGeneratedClip));
    assert.equal(getPlaybackStopQ(clips, [], 0, 120), 0);
    assert.equal(getPlaybackStopQ(clips, [], 0, 120, sourceSpans), 8);
    assert.deepEqual(getPlaybackRange(clips, [], 10, 120, sourceSpans), {
      startQ: 0,
      stopQ: 8,
    });
  });
});

describe("getPlaybackRange", () => {
  const clips = [
    clip({ startQ: 0 }),
    clip({ id: "offline", startQ: 8, mediaId: "missing" }),
  ];
  const media = [{ id: "media" }] as Parameters<typeof getPlaybackRange>[1];

  it("plays from the playhead mid-timeline", () => {
    assert.deepEqual(getPlaybackRange(clips, media, 1, 120), {
      startQ: 1,
      stopQ: 4,
    });
  });

  it("restarts from the start at or past the end", () => {
    const fromStart = { startQ: 0, stopQ: 4 };
    assert.deepEqual(getPlaybackRange(clips, media, 4, 120), fromStart);
    assert.deepEqual(getPlaybackRange(clips, media, 10, 120), fromStart);
  });

  it("has no range when nothing is playable", () => {
    assert.equal(getPlaybackRange(clips, [], 0, 120), undefined);
    assert.equal(getPlaybackRange(clips, [], 4, 120), undefined);
  });
});

describe("chooseSourceSpanForWindow", () => {
  it("picks the span the window starts in, else the most overlapping", () => {
    const first = span({ id: "first", startQ: 0 });
    const second = span({ id: "second", startQ: 8 });
    assert.equal(
      chooseSourceSpanForWindow([first, second], "track", 9, 1, 120)?.id,
      "second",
    );
    assert.equal(
      chooseSourceSpanForWindow([first, second], "track", 5, 4, 120)?.id,
      "second",
    );
    assert.equal(
      chooseSourceSpanForWindow([first], "other", 0, 1, 120),
      undefined,
    );
  });
});

describe("findSourceTrackIdAt", () => {
  // Two rows with a 2px gap between them.
  const rows = [
    { id: "a", top: 100, bottom: 140 },
    { id: "b", top: 142, bottom: 182 },
  ];

  it("picks the row under the pointer", () => {
    assert.equal(findSourceTrackIdAt(rows, 120, "a"), "a");
    assert.equal(findSourceTrackIdAt(rows, 160, "a"), "b");
  });

  it("picks the closest row between rows", () => {
    assert.equal(findSourceTrackIdAt(rows, 141.5, "a"), "b");
    assert.equal(findSourceTrackIdAt(rows, 140.5, "b"), "a");
  });

  it("keeps the fallback outside the rows", () => {
    assert.equal(findSourceTrackIdAt(rows, 50, "b"), "b");
    assert.equal(findSourceTrackIdAt(rows, 300, "a"), "a");
    assert.equal(findSourceTrackIdAt([], 120, "a"), "a");
  });
});

describe("getVisibleTimelineRange", () => {
  it("starts at the scroll, past the labels", () => {
    assert.deepEqual(
      getVisibleTimelineRange({
        scrollLeft: 300,
        clientWidth: 1000,
        labelWidth: 200,
      }),
      { startPx: 300, widthPx: 800, endPx: 1100 },
    );
  });

  it("is empty when the labels fill the view", () => {
    assert.equal(
      getVisibleTimelineRange({
        scrollLeft: 0,
        clientWidth: 150,
        labelWidth: 200,
      }).widthPx,
      0,
    );
  });
});

describe("resolveClipOverlapPreview", () => {
  it("leaves the clips unchanged when the dragged clip is missing", () => {
    const clips = [clip({ id: "a" }), clip({ id: "b", startQ: 8 })];
    assert.equal(resolveClipOverlapPreview(clips, "missing", 4, 4, 120), clips);
  });

  // At 120 bpm a quarter is half a second. `b` covers quarters 6–14.
  const overlapping = [
    clip({ id: "a", sourceWindowEndSeconds: 8 }),
    clip({ id: "b", startQ: 6, durationSeconds: 4, sourceWindowEndSeconds: 4 }),
  ];
  const timing = (clips: ArrangementClip[]) =>
    clips.map(({ id, laneId, startQ, durationSeconds }) => ({
      id,
      laneId,
      startQ,
      durationSeconds,
    }));

  it("trims the dragged clip on its layer and the clips it covers", () => {
    assert.deepEqual(
      timing(resolveClipOverlapPreview(overlapping, "a", 0, 8, 120)),
      [
        { id: "a", laneId: "1", startQ: 0, durationSeconds: 4 },
        { id: "b", laneId: "1", startQ: 8, durationSeconds: 3 },
      ],
    );
  });

  it("moves the dragged clip, trimming what it covers on the target layer", () => {
    assert.deepEqual(
      timing(resolveClipOverlapPreview(overlapping, "a", 4, 0, 120, "1")),
      [
        { id: "a", laneId: "1", startQ: 4, durationSeconds: 2 },
        { id: "b", laneId: "1", startQ: 8, durationSeconds: 3 },
      ],
    );
    assert.deepEqual(
      timing(resolveClipOverlapPreview(overlapping, "a", 4, 0, 120, "2")),
      [
        { id: "a", laneId: "2", startQ: 4, durationSeconds: 2 },
        { id: "b", laneId: "1", startQ: 6, durationSeconds: 4 },
      ],
    );
  });
});

describe("findClosestTimelineLaneId", () => {
  // A scroller holding lane rows, each `[laneId, top, bottom]`; an
  // undefined id is a row without a lane id.
  const scroller = (rows: [string | undefined, number, number][]) =>
    ({
      querySelectorAll: (selector: string) => {
        assert.equal(selector, "[data-timeline-lane-id]");
        return rows.map(([laneId, top, bottom]) => ({
          dataset: laneId === undefined ? {} : { timelineLaneId: laneId },
          getBoundingClientRect: () => ({ top, bottom }),
        }));
      },
    }) as unknown as HTMLElement;

  const lanes = scroller([
    ["1", 0, 40],
    ["2", 50, 90],
    ["3", 100, 140],
  ]);

  it("keeps the fallback when there are no lanes", () => {
    assert.equal(findClosestTimelineLaneId(scroller([]), 20, "fb"), "fb");
  });

  it("picks the lane under the pointer, edges included", () => {
    assert.equal(findClosestTimelineLaneId(lanes, 20, "fb"), "1");
    assert.equal(findClosestTimelineLaneId(lanes, 50, "fb"), "2");
    assert.equal(findClosestTimelineLaneId(lanes, 140, "fb"), "3");
  });

  it("picks the lane with the closest center between or outside lanes", () => {
    assert.equal(findClosestTimelineLaneId(lanes, 46, "fb"), "2");
    assert.equal(findClosestTimelineLaneId(lanes, 44, "fb"), "1");
    assert.equal(findClosestTimelineLaneId(lanes, -100, "fb"), "1");
    assert.equal(findClosestTimelineLaneId(lanes, 500, "fb"), "3");
  });

  it("prefers the earlier lane when two centers are equally close", () => {
    assert.equal(findClosestTimelineLaneId(lanes, 45, "fb"), "1");
  });

  it("skips rows without a lane id", () => {
    const withBlank = scroller([
      [undefined, 0, 40],
      ["", 0, 40],
      ["2", 50, 90],
    ]);
    assert.equal(findClosestTimelineLaneId(withBlank, 20, "fb"), "2");
    assert.equal(findClosestTimelineLaneId(withBlank, 70, "fb"), "2");
  });

  it("keeps the fallback when no row has a lane id", () => {
    assert.equal(
      findClosestTimelineLaneId(scroller([[undefined, 0, 40]]), 20, "fb"),
      "fb",
    );
  });
});

describe("session length", () => {
  it("converts a set length in frames to quarters", () => {
    // 60 frames at 30 fps is 2 seconds: 4 quarters at 120 bpm.
    assert.equal(getSessionLengthQ(60, 30, 120), 4);
  });

  it("has no set length without frames or a frame rate", () => {
    assert.equal(getSessionLengthQ(undefined, 30, 120), undefined);
    assert.equal(getSessionLengthQ(0, 30, 120), undefined);
    assert.equal(getSessionLengthQ(-10, 30, 120), undefined);
    assert.equal(getSessionLengthQ(60, 0, 120), undefined);
  });

  it("ends the timeline at a set length, ignoring the content", () => {
    const clips = [clip({ startQ: 0, durationSeconds: 20 })];
    assert.equal(getTimelineContentEndQ(clips, [], 120, 4, 12), 12);
    assert.equal(getTimelineContentEndQ([], [], 120, 4, 12), 12);
  });
});
