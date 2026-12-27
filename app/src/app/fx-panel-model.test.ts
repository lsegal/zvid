import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clipEffectTrackId,
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "../fx/stack/clip-stacks.ts";
import { createEffect } from "../fx/stack/ops.ts";
import { FX_CLIP_LABEL } from "../fx-clip.ts";
import type { MediaItem } from "../media.ts";
import {
  buildOrderLayerOptions,
  getFxClip,
  getFxClipScope,
  getFxKind,
  getInheritedSourceStacks,
  getPlayheadVisualLaneIds,
  getSelectedFxClipRank,
  getSourceFxStacks,
  isBeneathFxClipRank,
} from "./fx-panel-model.ts";
import type { ArrangementClip, Lane, SourceSpan } from "./types.ts";
import { getSwatch } from "./util.ts";

const clip: ArrangementClip = {
  id: "clip",
  sourceSpanId: "span",
  sourceTrackId: "track",
  laneId: "1",
  label: "Clip",
  mediaPath: "clip.mp4",
  mediaId: "video",
  startQ: 0,
  durationSeconds: 2,
  trimStartSeconds: 0,
  sourceOffsetSeconds: 0,
  sourceWindowStartSeconds: 0,
  sourceWindowEndSeconds: 10,
  tint: "#000",
  accent: "#fff",
};

const fxClip: ArrangementClip = {
  ...clip,
  id: "fx",
  laneId: "2",
  label: "",
  kind: "fx",
  mediaId: undefined,
};

function media(
  id: string,
  kind: MediaItem["kind"],
  availability: MediaItem["availability"] = "ready",
): MediaItem {
  return {
    id,
    name: id,
    kind,
    durationSeconds: 10,
    hasAudio: kind === "audio",
    hasVideo: kind === "video",
    color: "#000",
    accent: "#fff",
    previewUrl: "",
    availability,
  };
}

const mediaItemsById = new Map([
  ["video", media("video", "video")],
  ["audio", media("audio", "audio")],
  ["offline", media("offline", "video", "offline")],
  ["image", media("image", "image")],
]);

describe("getFxKind", () => {
  it("returns the selected clip's media kind", () => {
    assert.equal(getFxKind(clip, mediaItemsById), "video");
    assert.equal(
      getFxKind({ ...clip, mediaId: "audio" }, mediaItemsById),
      "audio",
    );
  });

  it("is text for a text clip", () => {
    assert.equal(
      getFxKind({ ...fxClip, kind: "text" }, mediaItemsById),
      "text",
    );
  });

  it("is undefined without a media clip", () => {
    assert.equal(getFxKind(undefined, mediaItemsById), undefined);
    assert.equal(getFxKind(fxClip, mediaItemsById), undefined);
  });
});

describe("getPlayheadVisualLaneIds", () => {
  it("lists layers with an online video clip at the playhead", () => {
    const clips = [
      clip,
      { ...clip, id: "audio", laneId: "2", mediaId: "audio" },
      { ...clip, id: "offline", laneId: "3", mediaId: "offline" },
      { ...clip, id: "later", laneId: "4", startQ: 100 },
    ];

    assert.deepEqual(
      [...getPlayheadVisualLaneIds(clips, mediaItemsById, 0, 120)],
      ["1"],
    );
  });

  it("counts fill, text and image layers the compositor arranges", () => {
    const clips: ArrangementClip[] = [
      { ...clip, id: "fill", laneId: "1", kind: "fill", mediaId: undefined },
      { ...clip, id: "text", laneId: "2", kind: "text", mediaId: undefined },
      { ...clip, id: "image", laneId: "3", mediaId: "image" },
      { ...clip, id: "video", laneId: "4" },
    ];

    assert.deepEqual(
      [...getPlayheadVisualLaneIds(clips, mediaItemsById, 0, 120)],
      ["1", "2", "3", "4"],
    );
  });

  it("leaves out hidden layers and FX clips, which take no Order slot", () => {
    const clips = [
      clip,
      { ...clip, id: "hidden", laneId: "3", hidden: true },
      { ...fxClip, laneId: "4" },
    ];

    assert.deepEqual(
      [...getPlayheadVisualLaneIds(clips, mediaItemsById, 0, 120)],
      ["1"],
    );
  });
});

describe("FX clip rank", () => {
  const lanePriority = new Map([
    ["1", 0],
    ["2", 1],
    ["3", 2],
  ]);

  it("ranks only a selected FX clip", () => {
    assert.equal(getSelectedFxClipRank(fxClip, lanePriority), 1);
    assert.equal(getSelectedFxClipRank(clip, lanePriority), undefined);
  });

  it("finds layers beneath the FX clip", () => {
    assert.equal(isBeneathFxClipRank(lanePriority, 1, "3"), true);
    assert.equal(isBeneathFxClipRank(lanePriority, 1, "1"), false);
    assert.equal(isBeneathFxClipRank(lanePriority, 1, "missing"), false);
    assert.equal(isBeneathFxClipRank(lanePriority, undefined, "3"), false);
  });
});

describe("buildOrderLayerOptions", () => {
  it("numbers layers in timeline order with their swatch", () => {
    const lanes: Lane[] = [
      { id: "a", name: "Layer A", colorIndex: 2 },
      { id: "b", name: "Layer B", colorIndex: -1 },
    ];

    assert.deepEqual(buildOrderLayerOptions(lanes), [
      { id: "a", number: 1, name: "Layer A", color: getSwatch(2).accent },
      { id: "b", number: 2, name: "Layer B", color: undefined },
    ]);
  });
});

describe("getFxClip", () => {
  it("names the selected clip on the FX layer", () => {
    assert.deepEqual(getFxClip(clip, "1", []), { id: "clip", name: "Clip" });
    assert.deepEqual(getFxClip(fxClip, "2", []), {
      id: "fx",
      name: FX_CLIP_LABEL,
    });
  });

  it("names an unlabeled text clip by its own Text effect's first line", () => {
    const textClip: ArrangementClip = {
      ...clip,
      id: "text",
      laneId: "3",
      label: "",
      kind: "text",
      mediaId: undefined,
    };
    const textEffect = (trackId: string, text: string) => ({
      ...createEffect(trackId, "Text", `text-${trackId}`),
      parameters: [{ key: "Text", value: text }],
    });
    const effects = [
      textEffect("3", "Layer text"),
      textEffect(clipEffectTrackId("text"), "\n  Hello  \nWorld"),
    ];

    assert.deepEqual(getFxClip(textClip, "3", effects), {
      id: "text",
      name: "Hello",
    });
    assert.deepEqual(getFxClip({ ...textClip, label: "Title" }, "3", effects), {
      id: "text",
      name: "Title",
    });
  });

  it("is undefined for a clip on another layer", () => {
    assert.equal(getFxClip(clip, "2", []), undefined);
    assert.equal(getFxClip(undefined, "1", []), undefined);
  });
});

describe("getFxClipScope", () => {
  it("scopes an FX clip's stack to composite effects", () => {
    assert.equal(getFxClipScope(fxClip), "fxClip");
    assert.equal(getFxClipScope(clip), "clip");
    assert.equal(getFxClipScope(undefined), "clip");
  });
});

describe("getSourceFxStacks", () => {
  const tracks = [{ id: "t1", name: "Camera A" }];
  const spans = [{ id: "s1", label: "  ", mediaId: "m1", sourceTrackId: "t1" }];

  it("is undefined without a source selection", () => {
    assert.equal(getSourceFxStacks(undefined, tracks, spans), undefined);
  });

  it("shows a selected source track's own stack", () => {
    assert.deepEqual(
      getSourceFxStacks({ sourceTrackId: "t1" }, tracks, spans),
      {
        trackId: "t1",
        trackStackId: "source-track:t1",
        trackName: "Camera A",
        trackFxEnabled: true,
        clipStackId: undefined,
        clipName: undefined,
        mediaId: undefined,
        midi: false,
        midiTrack: false,
      },
    );
  });

  it("shows a selected source clip's stack after its track's", () => {
    assert.deepEqual(
      getSourceFxStacks(
        { sourceTrackId: "t1", sourceSpanId: "s1" },
        tracks,
        spans,
      ),
      {
        trackId: "t1",
        trackStackId: "source-track:t1",
        trackName: "Camera A",
        trackFxEnabled: true,
        clipStackId: "source-clip:s1",
        clipName: "Untitled",
        mediaId: "m1",
        midi: false,
        midiTrack: false,
      },
    );
  });

  it("marks a selected MIDI clip's stacks as offering MIDI effects", () => {
    const midi = [{ id: "s1", label: "", notes: [], sourceTrackId: "t1" }];
    assert.equal(
      getSourceFxStacks(
        { sourceTrackId: "t1", sourceSpanId: "s1" },
        tracks,
        midi,
      )?.midi,
      true,
    );
    assert.equal(
      getSourceFxStacks({ sourceTrackId: "t1" }, tracks, midi)?.midi,
      false,
    );
  });

  it("offers MIDI effects on a track shown on its own without media clips", () => {
    const midi = [{ id: "s1", label: "", notes: [], sourceTrackId: "t1" }];
    const midiTrack = (
      selection: {
        sourceTrackId: string;
        sourceSpanId?: string;
      },
      sourceSpans: Parameters<typeof getSourceFxStacks>[2],
    ) => getSourceFxStacks(selection, tracks, sourceSpans)?.midiTrack;
    assert.equal(midiTrack({ sourceTrackId: "t1" }, []), true);
    assert.equal(midiTrack({ sourceTrackId: "t1" }, midi), true);
    assert.equal(midiTrack({ sourceTrackId: "t1" }, spans), false);
    assert.equal(
      midiTrack({ sourceTrackId: "t1", sourceSpanId: "s1" }, midi),
      false,
    );
  });

  it("reports the source track's FX switch for its and its clips' stacks", () => {
    const off = [{ ...tracks[0], fxEnabled: false }];
    assert.equal(
      getSourceFxStacks({ sourceTrackId: "t1" }, off, spans)?.trackFxEnabled,
      false,
    );
    assert.equal(
      getSourceFxStacks({ sourceTrackId: "t1", sourceSpanId: "s1" }, off, spans)
        ?.trackFxEnabled,
      false,
    );
  });
});

describe("getInheritedSourceStacks", () => {
  const sourceSpan = (id: string, startQ: number): SourceSpan => ({
    id,
    sourceTrackId: "track",
    label: `Span ${id}`,
    mediaPath: "clip.mp4",
    mediaId: "video",
    startQ,
    durationSeconds: 1,
    trimStartSeconds: 0,
    tint: "#000",
    accent: "#fff",
  });
  // At 120 BPM the clip's 2 s window shows both spans, one second each.
  const spans = [sourceSpan("span", 0), sourceSpan("later", 2)];
  const tracks = [{ id: "track", name: "Vocals" }];
  const effects = [
    { ...createEffect(sourceClipEffectTrackId("later"), "Pixelate", "p") },
    {
      ...createEffect(sourceClipEffectTrackId("span"), "Colorize", "c"),
      enabled: false,
    },
    createEffect(sourceTrackEffectTrackId("track"), "Reverb", "r"),
    createEffect(clipEffectTrackId("clip"), "Delay", "own"),
    createEffect(sourceClipEffectTrackId("span"), "Synth", "synth"),
  ];

  it("lists the source track's stack, then each shown source clip's, in time order", () => {
    assert.deepEqual(
      getInheritedSourceStacks(clip, tracks, spans, effects, 120),
      [
        {
          stackId: sourceTrackEffectTrackId("track"),
          kind: "track",
          name: "Vocals",
          effects: [{ id: "r", name: "Reverb", enabled: true }],
        },
        {
          stackId: sourceClipEffectTrackId("span"),
          kind: "clip",
          name: "Span span",
          effects: [{ id: "c", name: "Colorize", enabled: false }],
        },
        {
          stackId: sourceClipEffectTrackId("later"),
          kind: "clip",
          name: "Span later",
          effects: [{ id: "p", name: "Pixelate", enabled: true }],
        },
      ],
    );
  });

  it("is undefined for a fill, text or FX clip, a bypassed track, or no source effects", () => {
    assert.equal(
      getInheritedSourceStacks(fxClip, tracks, spans, effects, 120),
      undefined,
    );
    assert.equal(
      getInheritedSourceStacks(
        clip,
        [{ ...tracks[0], fxEnabled: false }],
        spans,
        effects,
        120,
      ),
      undefined,
    );
    assert.equal(
      getInheritedSourceStacks(clip, tracks, spans, [], 120),
      undefined,
    );
  });
});
