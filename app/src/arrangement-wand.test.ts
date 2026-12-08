import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyWandArrangement,
  createWandLanes,
  getWandEndQ,
  getWandSourceSpans,
  type WandSourceSpan,
  withoutHiddenFootage,
} from "./arrangement-wand.ts";
import type { SessionEffect } from "./fx-stack.ts";
import {
  createProjectHistoryState,
  projectHistoryReducer,
} from "./project-history.ts";
import { buildRandomArrangement } from "./random-arrangement.ts";

const BPM = 120;
const FPS = 25;
const BAR = 4;
const WAND_LAYERS = 3;

// Mulberry32, so every run of a test sees the same windows.
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

// One quarter lasts half a second at 120 BPM.
const span = (
  sourceTrackId: string,
  startQ: number,
  endQ: number,
  mediaId = `${sourceTrackId}-media`,
): WandSourceSpan & { sourceTrackId: string } => ({
  sourceTrackId,
  mediaId,
  startQ,
  durationSeconds: (endQ - startQ) / 2,
});

// A MIDI clip, which has notes and no media.
const midiSpan = (
  sourceTrackId: string,
  startQ: number,
  endQ: number,
): WandSourceSpan & { sourceTrackId: string } => ({
  sourceTrackId,
  startQ,
  durationSeconds: (endQ - startQ) / 2,
  notes: [{ pitch: 60, start: 0, length: 1, velocity: 100 }],
});

const layoutEffect = (id: string, trackId: string): SessionEffect => ({
  id,
  trackId,
  effectName: "Layout",
  parameters: [],
  enabled: true,
});

// An imported set: 9 layers named after source tracks.
const importedLanes = Array.from({ length: 9 }, (_, index) => ({
  id: `${index + 1}`,
  name: `${index * 10 + 3}-Audio`,
  colorIndex: index,
}));

describe("getWandEndQ", () => {
  const spans = [
    span("video", 0, 48),
    // A frozen audio-only track that runs to about bar 31.
    span("frozen", 0, 124, "frozen.wav"),
  ];
  const hasPicture = (candidate: WandSourceSpan) =>
    candidate.mediaId !== "frozen.wav";

  it("uses the session length when there is one", () => {
    // 13 bars = 52 quarters = 26 seconds = 650 frames at 25 fps.
    assert.equal(
      getWandEndQ({
        projectDurationFrames: 650,
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: spans,
        hasPicture,
      }),
      52,
    );
  });

  it("otherwise ends with the last video span, not audio-only ones", () => {
    assert.equal(
      getWandEndQ({
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: spans,
        hasPicture,
      }),
      48,
    );
  });

  it("falls back to every span when none has video", () => {
    assert.equal(
      getWandEndQ({
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: spans,
        hasPicture: () => false,
      }),
      124,
    );
  });
  it("ignores MIDI clips, even when no span has video", () => {
    const withMidi = [...spans, midiSpan("bass", 0, 200)];
    assert.equal(
      getWandEndQ({
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: withMidi,
        hasPicture,
      }),
      48,
    );
    assert.equal(
      getWandEndQ({
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: withMidi,
        hasPicture: () => true,
      }),
      124,
    );
    assert.equal(
      getWandEndQ({
        fps: FPS,
        bpm: BPM,
        barLength: BAR,
        sourceSpans: withMidi,
        hasPicture: () => false,
      }),
      124,
    );
  });
});

describe("getWandSourceSpans", () => {
  it("leaves out MIDI clips, empty ones included", () => {
    const video = span("video", 0, 48);
    const empty = { ...midiSpan("keys", 0, 8), notes: [] };
    assert.deepEqual(
      getWandSourceSpans([video, midiSpan("bass", 0, 16), empty]),
      [video],
    );
  });

  it("leaves nothing to arrange in a MIDI-only session", () => {
    assert.deepEqual(getWandSourceSpans([midiSpan("bass", 0, 16)]), []);
  });
});

describe("withoutHiddenFootage", () => {
  const isAudioOnly = (item: { mediaId?: string }) => item.mediaId === "song";

  it("leaves out every span on a hidden track", () => {
    const shown = span("orbit", 0, 48);
    assert.deepEqual(
      withoutHiddenFootage(
        [span("ribbon", 0, 48), shown, span("corridor", 8, 24)],
        new Set(["ribbon", "corridor"]),
        isAudioOnly,
      ),
      [shown],
    );
  });

  it("keeps a hidden track's audio-only spans, since Hide doesn't mute", () => {
    const music = span("music", 0, 48, "song");
    assert.deepEqual(
      withoutHiddenFootage(
        [span("ribbon", 0, 48), music],
        new Set(["ribbon", "music"]),
        isAudioOnly,
      ),
      [music],
    );
  });

  it("gives hidden tracks no windows in the arrangement", () => {
    const hidden = new Set(["ribbon", "corridor"]);
    const spans = withoutHiddenFootage(
      [span("orbit", 0, 64), span("ribbon", 0, 64), span("corridor", 0, 64)],
      hidden,
      isAudioOnly,
    );
    let seed = 7;
    const windows = buildRandomArrangement({
      laneIds: ["1", "2", "3"],
      sourceTrackIds: ["orbit", "ribbon", "corridor"],
      spans,
      spanEndQ: (item) => item.startQ + item.durationSeconds * 2,
      timelineEndQ: 64,
      stepQ: 1,
      durationSteps: [1, 2, 4, 8],
      random: () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      },
    });
    assert.ok(windows.length > 0);
    assert.deepEqual(
      windows.filter((window) => hidden.has(window.span.sourceTrackId)),
      [],
    );
    // Layer 1 still has picture all the way through.
    const base = windows.filter((window) => window.laneId === "1");
    assert.equal(
      base.reduce((total, window) => total + window.durationQ, 0),
      64,
    );
  });
});

describe("createWandLanes", () => {
  it("creates Layer 1 to Layer 3 with ids no old layer uses", () => {
    const { videoLanes, lanes } = createWandLanes(importedLanes, WAND_LAYERS);
    assert.deepEqual(
      videoLanes.map((lane) => lane.name),
      ["Layer 1", "Layer 2", "Layer 3"],
    );
    const oldIds = new Set(importedLanes.map((lane) => lane.id));
    assert.ok(lanes.every((lane) => !oldIds.has(lane.id)));
    assert.equal(new Set(lanes.map((lane) => lane.id)).size, 4);
  });

  it("adds an Audio layer last that does not count toward the max", () => {
    const { audioLane, lanes } = createWandLanes(importedLanes, WAND_LAYERS);
    assert.equal(lanes.length, WAND_LAYERS + 1);
    assert.equal(audioLane.name, "Audio");
    assert.equal(lanes.at(-1), audioLane);
  });
});

describe("the wand on an imported set", () => {
  // The video runs to bar 12; a frozen audio-only track runs to about bar
  // 31. The session is 13 bars long.
  const sourceSpans = [
    span("video-a", 0, 48),
    span("video-b", 8, 48),
    span("frozen", 0, 124, "frozen.wav"),
  ];
  const endQ = getWandEndQ({
    projectDurationFrames: 650,
    fps: FPS,
    bpm: BPM,
    barLength: BAR,
    sourceSpans,
    hasPicture: (candidate) => candidate.mediaId !== "frozen.wav",
  });
  const wandLanes = createWandLanes(importedLanes, WAND_LAYERS);
  const arrange = (seed: number) =>
    buildRandomArrangement({
      laneIds: wandLanes.videoLanes.map((lane) => lane.id),
      audioLaneId: wandLanes.audioLane.id,
      isAudioOnly: (candidate) => candidate.mediaId === "frozen.wav",
      sourceTrackIds: ["video-a", "video-b", "frozen"],
      spans: sourceSpans,
      spanEndQ: (candidate) => candidate.startQ + candidate.durationSeconds * 2,
      timelineEndQ: endQ,
      stepQ: BAR / 4,
      durationSteps: [1, 2, 3, 4, 5, 6, 7, 8],
      random: seededRandom(seed),
    });

  it("never places a window past the session end", () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const windows = arrange(seed);
      assert.ok(windows.length > 0);
      for (const window of windows) {
        assert.ok(
          window.startQ + window.durationQ <= 52 + 1e-9,
          `seed ${seed} ends at ${window.startQ + window.durationQ}`,
        );
      }
    }
  });

  it("only uses Layer 1 to Layer 3 for video", () => {
    const laneIds = new Set(wandLanes.videoLanes.map((lane) => lane.id));
    for (let seed = 1; seed <= 20; seed += 1) {
      for (const window of arrange(seed)) {
        if (window.span.sourceTrackId !== "frozen") {
          assert.ok(laneIds.has(window.laneId));
        }
      }
    }
  });

  it("never places a window on a MIDI clip", () => {
    const withMidi = [...sourceSpans, midiSpan("bass", 0, 48)];
    for (let seed = 1; seed <= 20; seed += 1) {
      const windows = buildRandomArrangement({
        laneIds: wandLanes.videoLanes.map((lane) => lane.id),
        audioLaneId: wandLanes.audioLane.id,
        isAudioOnly: (candidate) => candidate.mediaId === "frozen.wav",
        sourceTrackIds: ["video-a", "video-b", "frozen", "bass"],
        spans: getWandSourceSpans(withMidi),
        spanEndQ: (candidate) =>
          candidate.startQ + candidate.durationSeconds * 2,
        timelineEndQ: endQ,
        stepQ: BAR / 4,
        durationSteps: [1, 2, 3, 4, 5, 6, 7, 8],
        random: seededRandom(seed),
      });
      assert.ok(windows.length > 0);
      assert.ok(windows.every((window) => !window.span.notes));
    }
  });

  it("puts the frozen audio on the Audio layer as one uncut clip", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const audio = arrange(seed).filter(
        (window) => window.laneId === wandLanes.audioLane.id,
      );
      assert.equal(audio.length, 1);
      assert.equal(audio[0].span.sourceTrackId, "frozen");
      assert.equal(audio[0].startQ, 0);
      assert.equal(audio[0].durationQ, 52);
    }
  });
});

describe("applyWandArrangement", () => {
  const initial = {
    lanes: importedLanes,
    clips: [{ id: "old-clip", laneId: "1" }],
    effects: [
      layoutEffect("layout-1", "1"),
      layoutEffect("layout-9", "9"),
      layoutEffect("global", "__group_main"),
    ],
  };

  it("replaces the old layers, and undo restores them", () => {
    const wandLanes = createWandLanes(initial.lanes, WAND_LAYERS).lanes;
    const wandClips = [{ id: "wand-clip", laneId: wandLanes[0].id }];
    const committed = projectHistoryReducer(
      createProjectHistoryState(initial),
      {
        type: "commit",
        label: "Randomize arrangement",
        updater: (current) =>
          applyWandArrangement(current, wandLanes, wandClips),
      },
    );

    assert.deepEqual(
      committed.present.lanes.map((lane) => lane.name),
      ["Layer 1", "Layer 2", "Layer 3", "Audio"],
    );
    assert.ok(
      committed.present.lanes.every((lane) => !lane.name.endsWith("-Audio")),
    );
    assert.deepEqual(committed.present.clips, wandClips);
    const oldIds = new Set(initial.lanes.map((lane) => lane.id));
    assert.ok(
      committed.present.effects.every((effect) => !oldIds.has(effect.trackId)),
    );
    for (const lane of wandLanes) {
      assert.ok(
        committed.present.effects.some(
          (effect) =>
            effect.trackId === lane.id && effect.effectName === "Layout",
        ),
      );
    }

    const undone = projectHistoryReducer(committed, { type: "undo" });
    assert.equal(undone.present, initial);
  });

  it("drops the old layers from Order exclusions", () => {
    const order: SessionEffect = {
      ...layoutEffect("order", "__group_main"),
      effectName: "Order",
      parameters: [{ key: "ExcludedLayers", value: "1,9" }],
    };
    const next = applyWandArrangement(
      { ...initial, effects: [...initial.effects, order] },
      createWandLanes(initial.lanes, WAND_LAYERS).lanes,
      [],
    );
    assert.deepEqual(
      next.effects.find((effect) => effect.id === "order")?.parameters,
      [{ key: "ExcludedLayers", value: "" }],
    );
  });
});
