import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { warpSourceTime } from "../clip-warp.ts";
import { gainChainAmplitude } from "../fx/effects/gain/gain.ts";
import {
  clipEffectTrackId,
  createEffect,
  GLOBAL_EFFECT_TRACK_ID,
  removeEffect,
  type SessionEffect,
  setEffectParameter,
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "../fx-stack.ts";
import type { KeyMapping } from "../key-map.ts";
import type { MediaItem } from "../media.ts";
import { DEFAULT_SYNTH_PARAMS } from "../midi-clip.ts";
import { midiChainOf } from "../midi-effects.ts";
import type { MidiMapping } from "../midi-map.ts";
import { DEFAULT_ARPEGGIATOR } from "../note-generators.ts";
import type { ProjectSession } from "../session.ts";
import { projectToSession } from "../session-save.ts";
import { retimeSourceSpan } from "../source-span-edit.ts";
import {
  getClipPieceClips,
  syncClipsToSourceSpans,
} from "../source-track-content.ts";
import {
  BPM_MAX,
  BPM_MIN,
  INITIAL_PROJECT_STATE,
  LEGACY_DEFAULT_LANES,
} from "./constants.ts";
import {
  buildStandaloneProject,
  hydrateProjectMedia,
  mergeMediaItemsById,
  patchProjectState,
  pickMediaByPath,
  sessionToProject,
} from "./session-project.ts";
import { quartersToSeconds } from "./timeline-math.ts";
import type { ProjectState, SourceSpan } from "./types.ts";

const media = (extra: Partial<MediaItem> = {}): MediaItem => ({
  id: "a",
  name: "take.mp4",
  kind: "video",
  durationSeconds: 5,
  hasAudio: true,
  hasVideo: true,
  color: "#000",
  accent: "#fff",
  previewUrl: "",
  availability: "ready",
  ...extra,
});

describe("patchProjectState", () => {
  it("returns the same state when nothing changes", () => {
    assert.equal(
      patchProjectState(INITIAL_PROJECT_STATE, { bpm: 120 }),
      INITIAL_PROJECT_STATE,
    );
  });

  it("applies changed fields", () => {
    const next = patchProjectState(INITIAL_PROJECT_STATE, { bpm: 90 });
    assert.notEqual(next, INITIAL_PROJECT_STATE);
    assert.equal(next.bpm, 90);
  });

  it("drops the stacks of source clips and tracks a patch removes", () => {
    const stack = (id: string, trackId: string) => ({
      id,
      trackId,
      effectName: "Pixelate",
      parameters: [],
      enabled: true,
    });
    const span = {
      sourceTrackId: "t1",
      label: "Cam",
      mediaPath: "cam.mov",
      startQ: 0,
      durationSeconds: 1,
      trimStartSeconds: 0,
      tint: "#000",
      accent: "#fff",
    };
    const current = {
      ...INITIAL_PROJECT_STATE,
      sourceTracks: [
        { id: "t1", name: "Cam", colorIndex: 0, recordingPaths: [] },
      ],
      sourceSpans: [
        { ...span, id: "s1" },
        { ...span, id: "s2" },
      ],
      effects: [
        stack("track", "source-track:t1"),
        stack("s1", "source-clip:s1"),
        stack("s2", "source-clip:s2"),
      ],
    };
    // An overlap that removes s2 takes its stack with it.
    const trimmed = patchProjectState(current, {
      sourceSpans: [current.sourceSpans[0]],
    });
    assert.deepEqual(
      trimmed.effects.map((effect) => effect.id),
      ["track", "s1"],
    );
    const emptied = patchProjectState(current, {
      sourceTracks: [],
      sourceSpans: [],
    });
    assert.deepEqual(emptied.effects, []);
  });

  it("drops a deleted layer from the exclusions of a pasted Order", () => {
    const laneId = INITIAL_PROJECT_STATE.lanes[0].id;
    const pasted = setEffectParameter(
      [createEffect(GLOBAL_EFFECT_TRACK_ID, "Order", "pasted")],
      "pasted",
      "ExcludedLayers",
      `${laneId},gone`,
    );
    const next = patchProjectState(INITIAL_PROJECT_STATE, { effects: pasted });
    assert.equal(
      next.effects[0].parameters.find(
        (parameter) => parameter.key === "ExcludedLayers",
      )?.value,
      laneId,
    );
  });

  it("clears a pasted Mask's Target that names a deleted layer", () => {
    const laneId = INITIAL_PROJECT_STATE.lanes[0].id;
    const pasted = [
      ...setEffectParameter(
        [createEffect(clipEffectTrackId("c1"), "Mask", "gone")],
        "gone",
        "Target",
        "missing",
      ),
      ...setEffectParameter(
        [createEffect(clipEffectTrackId("c2"), "Mask", "kept")],
        "kept",
        "Target",
        laneId,
      ),
    ];
    const next = patchProjectState(INITIAL_PROJECT_STATE, { effects: pasted });
    const target = (id: string) =>
      next.effects
        .find((effect) => effect.id === id)
        ?.parameters.find((parameter) => parameter.key === "Target")?.value;
    assert.equal(target("gone"), "");
    assert.equal(target("kept"), laneId);
  });

  it("leaves the effects alone when a layer patch prunes nothing", () => {
    const current = {
      ...INITIAL_PROJECT_STATE,
      effects: [createEffect(GLOBAL_EFFECT_TRACK_ID, "Order", "order")],
    };
    const next = patchProjectState(current, { lanes: [...current.lanes] });
    assert.equal(next.effects, current.effects);
  });
});

describe("mergeMediaItemsById", () => {
  it("replaces known items and ignores unknown ones", () => {
    const merged = mergeMediaItemsById(
      [media(), media({ id: "b" })],
      [media({ name: "new.mp4" }), media({ id: "c" })],
    );
    assert.deepEqual(
      merged.map((item) => [item.id, item.name]),
      [
        ["a", "new.mp4"],
        ["b", "take.mp4"],
      ],
    );
  });

  it("keeps the In/Out points of the items it replaces", () => {
    const [merged] = mergeMediaItemsById(
      [media({ durationSeconds: 0, rangeInSeconds: 1, rangeOutSeconds: 2 })],
      [media({ durationSeconds: 5 })],
    );
    assert.equal(merged?.durationSeconds, 5);
    assert.equal(merged?.rangeInSeconds, 1);
    assert.equal(merged?.rangeOutSeconds, 2);
  });
});

describe("hydrateProjectMedia", () => {
  it("commits what was read about the project's media", () => {
    const project = patchProjectState(INITIAL_PROJECT_STATE, {
      mediaItems: [media({ durationSeconds: 0 })],
    });
    const next = hydrateProjectMedia(project, [media({ durationSeconds: 5 })]);
    assert.notEqual(next, project);
    assert.equal(next.mediaItems[0]?.durationSeconds, 5);
  });

  // Media still being read when the session was replaced, such as by File →
  // New Session, must not add an undo step to the new session.
  it("leaves a project without that media unchanged", () => {
    const project = INITIAL_PROJECT_STATE;
    assert.equal(hydrateProjectMedia(project, [media()]), project);
  });
});

describe("a session with a main audio", () => {
  const song = media({
    id: "song",
    name: "Song.wav",
    sourcePath: "/media/Song.wav",
    kind: "audio",
    hasVideo: false,
    durationSeconds: 0,
    availability: "hydrating",
  });
  // Live set imports name their song the same way.
  const session: ProjectSession = {
    timeline: { bpm: 120, fps: 30, projectDuration: 900 },
    tracks: [],
    clips: [],
    audioFilename: "/media/Song.wav",
  };

  it("opens it as a source track with a clip of the file at 0 dB Gain", () => {
    for (const audioGainDefaulted of [undefined, true]) {
      const project = sessionToProject({ ...session, audioGainDefaulted }, [
        song,
      ]);
      assert.deepEqual(
        project.sourceTracks.map((track) => track.name),
        ["Song"],
      );
      const [span] = project.sourceSpans;
      assert.equal(project.sourceSpans.length, 1);
      assert.equal(span.mediaId, "song");
      assert.equal(span.startQ, 0);
      // Until the file is read its length is the session's.
      assert.equal(span.durationSeconds, 30);
      const stack = project.effects.filter(
        (effect) => effect.trackId === sourceClipEffectTrackId(span.id),
      );
      assert.deepEqual(
        stack.map((effect) => effect.effectName),
        ["Gain"],
      );
      assert.equal(gainChainAmplitude(stack), 1);
      assert.equal("mainAudioMediaId" in project, false);
    }
  });

  it("fits the clip to the file once it has been read", () => {
    const project = sessionToProject(session, [song]);
    const state = {
      ...INITIAL_PROJECT_STATE,
      mediaItems: [song],
      sourceTracks: project.sourceTracks,
      sourceSpans: project.sourceSpans,
    };
    const read = patchProjectState(state, {
      mediaItems: [{ ...song, durationSeconds: 42, availability: "ready" }],
    });
    const [span] = read.sourceSpans as SourceSpan[];
    assert.equal(span.durationSeconds, 42);
    assert.equal(span.fitsMedia, undefined);
  });
});

describe("a session saved without layers", () => {
  it("opens with the three layers new sessions used to start with", () => {
    const project = sessionToProject(
      { timeline: { bpm: 120, fps: 30 }, tracks: [], clips: [] },
      [],
    );
    assert.deepEqual(
      project.lanes.map((lane) => [lane.id, lane.name]),
      LEGACY_DEFAULT_LANES.map((lane) => [lane.id, lane.name]),
    );
    assert.equal(project.lanes.length, 3);
  });
});

describe("a session's tempo", () => {
  const openWithBpm = (bpm: unknown) =>
    sessionToProject(
      {
        timeline: { bpm, fps: 30 } as ProjectSession["timeline"],
        tracks: [],
        clips: [],
      },
      [],
    ).bpm;

  it("clamps an out-of-range tempo to the BPM control's range", () => {
    assert.equal(openWithBpm(0), BPM_MIN);
    assert.equal(openWithBpm(-30), BPM_MIN);
    assert.equal(openWithBpm(999), BPM_MAX);
    assert.equal(openWithBpm(Number.POSITIVE_INFINITY), 120);
  });

  it("keeps a tempo within range", () => {
    assert.equal(openWithBpm(97.5), 97.5);
  });

  it("falls back to 120 for a tempo that isn't a number", () => {
    assert.equal(openWithBpm("fast"), 120);
    assert.equal(openWithBpm(null), 120);
    assert.equal(openWithBpm(Number.NaN), 120);
  });
});

describe("a session's frame rate and canvas", () => {
  const openWith = (timeline: Record<string, unknown>) => {
    const project = sessionToProject(
      {
        timeline: { bpm: 120, ...timeline } as ProjectSession["timeline"],
        tracks: [],
        clips: [],
      },
      [],
    );
    return {
      fps: project.fps,
      width: project.canvasWidth,
      height: project.canvasHeight,
    };
  };

  it("falls back to 30 fps for a rate that isn't a number above 0", () => {
    for (const fps of [0, -30, "abc", null, Number.NaN]) {
      assert.equal(openWith({ fps }).fps, 30, String(fps));
    }
  });

  it("keeps a valid rate", () => {
    assert.equal(openWith({ fps: 30000 / 1001 }).fps, 30000 / 1001);
  });

  it("falls back to the default size for a dimension that isn't a number", () => {
    assert.deepEqual(openWith({ canvasWidth: "abc", canvasHeight: 1080 }), {
      fps: 30,
      width: 1080,
      height: 1080,
    });
    assert.equal(openWith({ canvasWidth: 640, canvasHeight: -2 }).height, 1920);
  });

  it("clamps the canvas to 16–7680 px and rounds it to even", () => {
    const sized = (canvasWidth: number, canvasHeight: number) => {
      const { width, height } = openWith({ canvasWidth, canvasHeight });
      return [width, height];
    };
    assert.deepEqual(sized(99999, 1080), [7680, 1080]);
    assert.deepEqual(sized(1001, 777), [1002, 778]);
    assert.deepEqual(sized(640.5, 360), [640, 360]);
    assert.deepEqual(sized(3, 9), [16, 16]);
  });
});

describe("pickMediaByPath", () => {
  it("matches the source path first, then the file name", () => {
    const bySource = media({ id: "src", sourcePath: "C:\\clips\\take.mp4" });
    const byName = media({ id: "name" });
    assert.equal(
      pickMediaByPath([byName, bySource], "c:/clips/take.mp4")?.id,
      "src",
    );
    assert.equal(pickMediaByPath([byName], "/elsewhere/TAKE.mp4")?.id, "name");
    assert.equal(pickMediaByPath([byName], " "), undefined);
  });
});

describe("buildStandaloneProject", () => {
  it("lays imported media out across the default layers", () => {
    const project = buildStandaloneProject([
      media({ width: 640, height: 360 }),
      media({ id: "b", name: "b.mov" }),
    ]);
    assert.equal(project.lanes, LEGACY_DEFAULT_LANES);
    assert.equal(project.canvasWidth, 640);
    assert.equal(project.canvasHeight, 360);
    assert.deepEqual(
      project.arrangementClips.map((clip) => [clip.laneId, clip.startQ]),
      [
        [LEGACY_DEFAULT_LANES[0].id, 0],
        [LEGACY_DEFAULT_LANES[1].id, 4],
      ],
    );
    assert.equal(project.sourceTracks[1].name, "b");
  });

  it("makes no clips of images, which are dropped onto source tracks instead", () => {
    const project = buildStandaloneProject([
      media({
        id: "logo",
        name: "logo.svg",
        kind: "image",
        hasAudio: false,
        hasVideo: false,
        width: 64,
        height: 64,
      }),
      media({ id: "b", name: "b.mov", width: 640, height: 360 }),
    ]);
    assert.deepEqual(
      project.sourceTracks.map((track) => track.name),
      ["b"],
    );
    assert.deepEqual(
      project.arrangementClips.map((clip) => clip.mediaId),
      ["b"],
    );
    assert.equal(project.canvasWidth, 640);
  });
});

describe("a start-trimmed warped source clip", () => {
  const bpm = 120;
  const fps = 30;
  // Plays the source at half speed for 4 beats, then at 3/4 speed.
  const session: ProjectSession = {
    mainTracks: [{ id: "main-1", name: "Layer 1" }],
    tracks: [{ id: "t1", name: "Cam" }],
    clips: [
      {
        id: "c1",
        trackId: "t1",
        frameStart: 0,
        frameCount: 240,
        clipStart: 30,
        captureOffset: 12,
        filePath: "/media/cam.mov",
        warpMarkers: [
          { id: "w0", clipId: "c1", beatTime: 0, secTime: 0 },
          { id: "w1", clipId: "c1", beatTime: 4, secTime: 1 },
          { id: "w2", clipId: "c1", beatTime: 8, secTime: 2.5 },
        ],
      },
    ],
    selections: [
      {
        id: 7,
        trackId: "t1",
        mainTrackId: "main-1",
        frameStart: 90,
        frameEnd: 150,
      },
    ],
    timeline: { bpm, fps },
  };

  // The project with its span's first 2 beats (1 s) trimmed off.
  function trimmedProject() {
    const project = sessionToProject(session, []);
    const [span] = project.sourceSpans;
    const durationQ = (span.durationSeconds * bpm) / 60;
    return {
      ...project,
      sourceSpans: [
        retimeSourceSpan(span, span.startQ + 2, durationQ - 2, bpm),
      ],
    };
  }

  function saveAndReopen(project: ReturnType<typeof trimmedProject>) {
    const saved = projectToSession(
      {
        ...project,
        timelineMode: "musical",
        snapEnabled: true,
        clips: project.arrangementClips,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    return sessionToProject(JSON.parse(JSON.stringify(saved)), []);
  }

  // Source seconds a clip plays at each song second from `fromSeconds`.
  function playedSeconds(
    clip: { warp?: Parameters<typeof warpSourceTime>[0] },
    sourceOffsetSeconds: number,
    fromSeconds: number,
  ) {
    assert.ok(clip.warp);
    const { warp } = clip;
    return [0, 0.5, 1, 1.75, 2.5, 4].map(
      (seconds) =>
        warpSourceTime(warp, fromSeconds + seconds + sourceOffsetSeconds, bpm)
          .seconds,
    );
  }

  it("plays the same media after a save and reopen", () => {
    const before = trimmedProject();
    const after = saveAndReopen(before);
    const offset = (span: (typeof before.sourceSpans)[number]) =>
      span.trimStartSeconds - quartersToSeconds(span.startQ, bpm);
    for (const [beforeSeconds, afterSeconds] of [
      [
        playedSeconds(before.sourceSpans[0], offset(before.sourceSpans[0]), 1),
        playedSeconds(after.sourceSpans[0], offset(after.sourceSpans[0]), 1),
      ],
      [
        playedSeconds(
          before.arrangementClips[0],
          before.arrangementClips[0].sourceOffsetSeconds ?? 0,
          3,
        ),
        playedSeconds(
          after.arrangementClips[0],
          after.arrangementClips[0].sourceOffsetSeconds ?? 0,
          3,
        ),
      ],
    ]) {
      afterSeconds.forEach((seconds, index) => {
        assert.ok(
          Math.abs(seconds - beforeSeconds[index]) < 1e-9,
          `${seconds} != ${beforeSeconds[index]}`,
        );
      });
    }
    assert.equal(after.sourceSpans[0].trimStartSeconds, 72 / fps);
  });

  it("anchors its warp at its source start in older sessions", () => {
    const saved = projectToSession(
      {
        ...trimmedProject(),
        timelineMode: "musical",
        snapEnabled: true,
        clips: [],
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    const [clip] = saved.clips ?? [];
    assert.equal(clip?.warpAnchorSeconds, 42 / fps);
    delete clip.warpAnchorSeconds;
    const [span] = sessionToProject(saved, []).sourceSpans;
    assert.equal(span.warp?.anchorSeconds, span.trimStartSeconds);
  });

  it("writes no warp anchor for an untrimmed span", () => {
    const project = sessionToProject(session, []);
    const saved = projectToSession(
      {
        ...project,
        timelineMode: "musical",
        snapEnabled: true,
        clips: [],
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    assert.equal(saved.clips?.[0].warpAnchorSeconds, undefined);
  });
});

describe("source track lock", () => {
  const session: ProjectSession = {
    mainTracks: [{ id: "main-1", name: "Layer 1" }],
    tracks: [{ id: "t1", name: "Cam" }],
    clips: [
      {
        id: "c1",
        trackId: "t1",
        frameStart: 0,
        frameCount: 60,
        filePath: "/media/cam.mov",
      },
    ],
    timeline: { bpm: 120, fps: 30 },
  };

  it("opens a session without the flag unlocked", () => {
    assert.equal(sessionToProject(session, []).sourceTracksLocked, false);
    assert.equal(INITIAL_PROJECT_STATE.sourceTracksLocked, false);
  });

  it("opens a locked session locked", () => {
    assert.equal(
      sessionToProject({ ...session, sourceTracksLocked: true }, [])
        .sourceTracksLocked,
      true,
    );
  });

  it("survives a save and reopen, locked or unlocked", () => {
    for (const locked of [true, false]) {
      const project = sessionToProject(
        { ...session, sourceTracksLocked: locked },
        [],
      );
      const saved = projectToSession(
        {
          ...INITIAL_PROJECT_STATE,
          ...project,
          clips: project.arrangementClips,
          timelineMode: "musical",
          snapEnabled: true,
          mediaItems: [],
        },
        { playheadQ: 0 },
      );
      // Unlocking is written too, so it isn't lost on reopen.
      assert.equal(saved.sourceTracksLocked, locked);
      const reopened = JSON.parse(JSON.stringify(saved)) as ProjectSession;
      assert.equal(sessionToProject(reopened, []).sourceTracksLocked, locked);
    }
  });
});

describe("MIDI mappings in a session", () => {
  const session: ProjectSession = {
    tracks: [{ id: "1", name: "Layer 1", colorIndex: 0 }],
    effects: [{ id: "gain", trackId: "1", effectName: "Gain", parameters: {} }],
    timeline: { bpm: 120, fps: 30 },
  };
  const mapping = {
    note: 60,
    channel: 2,
    target: { kind: "power", effectId: "gain" },
  } as const;
  const save = (midiMappings?: readonly MidiMapping[]) => {
    const project = sessionToProject({ ...session, midiMappings }, []);
    return projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        clips: project.arrangementClips,
        timelineMode: "musical",
        snapEnabled: true,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
  };

  it("survive a save and reopen", () => {
    const saved = save([mapping]);
    assert.deepEqual(saved.midiMappings, [mapping]);
    const reopened = JSON.parse(JSON.stringify(saved)) as ProjectSession;
    assert.deepEqual(sessionToProject(reopened, []).midiMappings, [mapping]);
  });

  it("are left out of a session without any, which opens without any", () => {
    assert.equal(sessionToProject(session, []).midiMappings, undefined);
    assert.equal("midiMappings" in save(), false);
  });

  it("go when their effect does, in the same change", () => {
    const project: ProjectState = {
      ...INITIAL_PROJECT_STATE,
      midiMappings: [mapping],
      effects: [
        createEffect(GLOBAL_EFFECT_TRACK_ID, "Gain", "gain"),
        createEffect(GLOBAL_EFFECT_TRACK_ID, "Gain", "other"),
      ],
    };
    const kept = patchProjectState(project, {
      effects: removeEffect(project.effects, "other"),
    });
    assert.equal(kept.midiMappings, project.midiMappings);
    const removed = patchProjectState(project, {
      effects: removeEffect(project.effects, "gain"),
    });
    assert.equal(removed.midiMappings, undefined);
  });
});

describe("key mappings in a session", () => {
  const session: ProjectSession = {
    tracks: [{ id: "1", name: "Layer 1", colorIndex: 0 }],
    effects: [{ id: "gain", trackId: "1", effectName: "Gain", parameters: {} }],
    timeline: { bpm: 120, fps: 30 },
  };
  const mapping = {
    key: "q",
    target: { kind: "power", effectId: "gain" },
  } as const;
  const save = (keyMappings?: readonly KeyMapping[]) => {
    const project = sessionToProject({ ...session, keyMappings }, []);
    return projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        clips: project.arrangementClips,
        timelineMode: "musical",
        snapEnabled: true,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
  };

  it("survive a save and reopen", () => {
    const saved = save([mapping]);
    assert.deepEqual(saved.keyMappings, [mapping]);
    const reopened = JSON.parse(JSON.stringify(saved)) as ProjectSession;
    assert.deepEqual(sessionToProject(reopened, []).keyMappings, [mapping]);
  });

  it("are left out of a session without any, which opens without any", () => {
    assert.equal(sessionToProject(session, []).keyMappings, undefined);
    assert.equal("keyMappings" in save(), false);
  });

  it("drop those of effects the session doesn't have", () => {
    const stale = { key: "w", target: { kind: "power", effectId: "gone" } };
    const opened = sessionToProject(
      { ...session, keyMappings: [mapping, stale as KeyMapping] },
      [],
    );
    assert.deepEqual(opened.keyMappings, [mapping]);
  });

  it("go when their effect does, in the same change", () => {
    const project: ProjectState = {
      ...INITIAL_PROJECT_STATE,
      keyMappings: [mapping],
      effects: [
        createEffect(GLOBAL_EFFECT_TRACK_ID, "Gain", "gain"),
        createEffect(GLOBAL_EFFECT_TRACK_ID, "Gain", "other"),
      ],
    };
    const kept = patchProjectState(project, {
      effects: removeEffect(project.effects, "other"),
    });
    assert.equal(kept.keyMappings, project.keyMappings);
    const removed = patchProjectState(project, {
      effects: removeEffect(project.effects, "gain"),
    });
    assert.equal(removed.keyMappings, undefined);
  });

  it("are replaced, not kept, by an opened session without any", () => {
    const project: ProjectState = {
      ...INITIAL_PROJECT_STATE,
      keyMappings: [mapping],
      effects: [createEffect(GLOBAL_EFFECT_TRACK_ID, "Gain", "gain")],
    };
    const opened = patchProjectState(project, {
      effects: [...project.effects],
      keyMappings: undefined,
    });
    assert.equal(opened.keyMappings, undefined);
  });
});

describe("default Gain on open", () => {
  const session: ProjectSession = {
    mainTracks: [{ id: "main-1", name: "Layer 1" }],
    tracks: [{ id: "t1", name: "Cam" }],
    clips: [
      {
        id: "c1",
        trackId: "t1",
        frameStart: 0,
        frameCount: 60,
        filePath: "/media/cam.mov",
      },
    ],
    selections: [
      {
        id: 7,
        trackId: "t1",
        mainTrackId: "main-1",
        frameStart: 0,
        frameEnd: 30,
      },
    ],
    fills: [{ id: "f1", mainTrackId: "main-1", frameStart: 30, frameEnd: 60 }],
    timeline: { bpm: 120, fps: 30 },
  };
  const gainStacks = (project: ReturnType<typeof sessionToProject>) =>
    project.effects
      .filter((effect) => effect.effectName === "Gain")
      .map((effect) => effect.trackId)
      .toSorted();

  function save(project: ReturnType<typeof sessionToProject>) {
    return JSON.parse(
      JSON.stringify(
        projectToSession(
          {
            ...project,
            timelineMode: "musical",
            snapEnabled: true,
            clips: project.arrangementClips,
            mediaItems: [],
          },
          { playheadQ: 0 },
        ),
      ),
    ) as ProjectSession;
  }

  it("gives an older session's source clips and layer clips a Gain", () => {
    const project = sessionToProject(session, []);
    const [span] = project.sourceSpans;
    const media = project.arrangementClips.find((clip) => !clip.kind);
    assert.ok(span && media);
    assert.deepEqual(gainStacks(project), [
      `clip:${media.id}`,
      `source-clip:${span.id}`,
    ]);
  });

  it("keeps a removed Gain removed once saved", () => {
    const project = sessionToProject(session, []);
    const saved = save({
      ...project,
      effects: project.effects.filter((effect) => effect.effectName !== "Gain"),
    });
    assert.equal(saved.audioGainDefaulted, true);
    assert.deepEqual(gainStacks(sessionToProject(saved, [])), []);
  });

  it("keeps the Gains of a saved session without adding more", () => {
    const project = sessionToProject(session, []);
    const reopened = sessionToProject(save(project), []);
    assert.equal(gainStacks(reopened).length, gainStacks(project).length);
  });

  it("gives none to clips of media known to have no sound", () => {
    const project = sessionToProject(session, [
      media({
        id: "cam",
        name: "cam.mov",
        sourcePath: "/media/cam.mov",
        hasAudio: false,
      }),
    ]);
    assert.deepEqual(gainStacks(project), []);
  });

  describe("once the media is read", () => {
    // A just-opened session's media, not read yet.
    const placeholder = media({
      id: "cam",
      name: "cam.mov",
      sourcePath: "/media/cam.mov",
      durationSeconds: 0,
      hasAudio: false,
      availability: "hydrating",
    });

    function open(source: ProjectSession = session) {
      const project = sessionToProject(source, [placeholder]);
      return {
        project,
        state: {
          ...INITIAL_PROJECT_STATE,
          sourceTracks: project.sourceTracks,
          sourceSpans: project.sourceSpans,
          clips: project.arrangementClips,
          effects: project.effects,
          mediaItems: [placeholder],
        },
      };
    }

    function read(state: ReturnType<typeof open>["state"], hasAudio: boolean) {
      return patchProjectState(state, {
        mediaItems: mergeMediaItemsById(state.mediaItems, [
          media({ ...placeholder, durationSeconds: 4, hasAudio }),
        ]),
      });
    }

    const stacks = (state: ReturnType<typeof open>["state"]) =>
      state.effects
        .filter((effect) => effect.effectName === "Gain")
        .map((effect) => effect.trackId)
        .toSorted();

    it("drops the Gains of video-only media", () => {
      const { project, state } = open();
      assert.equal(gainStacks(project).length, 2);
      assert.deepEqual(stacks(read(state, false)), []);
    });

    it("keeps the Gains of media with sound", () => {
      const { project, state } = open();
      assert.deepEqual(stacks(read(state, true)), gainStacks(project));
    });

    it("keeps a Gain the user edited", () => {
      const { project, state } = open();
      const [edited] = project.effects.filter(
        (effect) => effect.effectName === "Gain",
      );
      assert.ok(edited);
      const next = read(
        {
          ...state,
          effects: setEffectParameter(state.effects, edited.id, "Gain", -3),
        },
        false,
      );
      assert.deepEqual(stacks(next), [edited.trackId]);
    });

    it("keeps a Gain the user added", () => {
      const { state } = open();
      const added = state.effects.map(({ defaulted: _, ...effect }) => effect);
      assert.equal(read({ ...state, effects: added }, false).effects, added);
    });

    it("drops them after a save and reopen too", () => {
      const { project } = open();
      const reopened = open(save(project));
      assert.equal(gainStacks(reopened.project).length, 2);
      assert.deepEqual(stacks(read(reopened.state, false)), []);
    });
  });
});

describe("source track FX switch", () => {
  const session: ProjectSession = {
    mainTracks: [{ id: "main-1", name: "Layer 1" }],
    tracks: [
      { id: "t1", name: "Cam A", fxEnabled: false },
      { id: "t2", name: "Cam B" },
    ],
    timeline: { bpm: 120, fps: 30 },
  };

  it("opens a bypassed source track bypassed, and others on", () => {
    const { sourceTracks } = sessionToProject(session, []);
    assert.equal(sourceTracks[0].fxEnabled, false);
    assert.equal("fxEnabled" in sourceTracks[1], false);
  });

  it("survives a save and reopen", () => {
    const project = sessionToProject(session, []);
    const saved = projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        clips: project.arrangementClips,
        timelineMode: "musical",
        snapEnabled: true,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    const reopened = JSON.parse(JSON.stringify(saved)) as ProjectSession;
    assert.deepEqual(
      sessionToProject(reopened, []).sourceTracks.map((track) => [
        track.id,
        track.fxEnabled,
      ]),
      [
        ["t1", false],
        ["t2", undefined],
      ],
    );
  });
});

describe("Hide switches", () => {
  const session: ProjectSession = {
    mainTracks: [
      { id: "main-1", name: "Layer 1", hidden: true },
      { id: "main-2", name: "Layer 2" },
    ],
    tracks: [
      { id: "t1", name: "Cam A" },
      { id: "t2", name: "Cam B", hidden: true },
    ],
    timeline: { bpm: 120, fps: 30 },
  };

  it("survives a save and reopen", () => {
    const project = sessionToProject(session, []);
    const saved = projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        clips: project.arrangementClips,
        timelineMode: "musical",
        snapEnabled: true,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    const reopened = sessionToProject(
      JSON.parse(JSON.stringify(saved)) as ProjectSession,
      [],
    );
    assert.deepEqual(
      reopened.lanes.map((lane) => [lane.id, lane.hidden]),
      [
        ["main-1", true],
        ["main-2", undefined],
      ],
    );
    assert.deepEqual(
      reopened.sourceTracks.map((track) => [track.id, track.hidden]),
      [
        ["t1", undefined],
        ["t2", true],
      ],
    );
  });
});

describe("layer clips after their source clip changes", () => {
  const bpm = 120;
  const fps = 30;
  // One 8-quarter source clip of media from second 1, and a layer clip on
  // its quarters 2 to 6.
  const session: ProjectSession = {
    mainTracks: [{ id: "main-1", name: "Layer 1" }],
    tracks: [{ id: "t1", name: "Cam" }],
    clips: [
      {
        id: "c1",
        trackId: "t1",
        frameStart: 0,
        frameCount: 120,
        clipStart: 30,
        filePath: "/media/cam.mov",
      },
    ],
    selections: [
      {
        id: 7,
        trackId: "t1",
        mainTrackId: "main-1",
        frameStart: 30,
        frameEnd: 90,
      },
    ],
    timeline: { bpm, fps },
  };

  // The opened project with its source clip changed by `edit`, and the
  // layer clip synced to match.
  function editedProject(edit: (span: SourceSpan) => SourceSpan[]) {
    const project = sessionToProject(session, []);
    const sourceSpans = edit(project.sourceSpans[0]);
    return {
      ...project,
      sourceSpans,
      arrangementClips: syncClipsToSourceSpans(
        project.arrangementClips,
        project.sourceSpans,
        sourceSpans,
        bpm,
      ),
    };
  }

  function saveAndReopen(project: ReturnType<typeof editedProject>) {
    const saved = projectToSession(
      {
        ...project,
        timelineMode: "musical",
        snapEnabled: true,
        clips: project.arrangementClips,
        mediaItems: [],
      },
      { playheadQ: 0 },
    );
    return sessionToProject(JSON.parse(JSON.stringify(saved)), []);
  }

  const frames = (value: number) => Math.round(value * fps * 1000) / 1000;

  // Each layer clip's position and length, then what each part of it plays:
  // its position, length and media start, rounded to frames.
  const shown = (project: ReturnType<typeof editedProject>) =>
    project.arrangementClips.map((clip) => [
      clip.startQ,
      frames(clip.durationSeconds),
      getClipPieceClips(clip, project.sourceSpans, bpm).map((piece) => [
        piece.startQ,
        frames(piece.durationSeconds),
        frames(piece.trimStartSeconds),
      ]),
    ]);

  const edits: [string, (span: SourceSpan) => SourceSpan[]][] = [
    ["moved a little", (span) => [{ ...span, startQ: 1 }]],
    ["moved past the layer clip", (span) => [{ ...span, startQ: 12 }]],
    ["given a new offset", (span) => [{ ...span, trimStartSeconds: 2.5 }]],
    [
      "start-trimmed",
      (span) => [retimeSourceSpan(span, span.startQ + 3, 5, bpm)],
    ],
    ["deleted", () => []],
  ];
  for (const [name, edit] of edits) {
    it(`shows the same after a save and reopen once ${name}`, () => {
      const before = editedProject(edit);
      assert.deepEqual(shown(saveAndReopen(before)), shown(before));
    });
  }

  it("shows a source clip moved a little at the same track time", () => {
    const project = editedProject((span) => [{ ...span, startQ: 1 }]);
    // Half a second later, the source clip's media plays half a second
    // later too, and so does the layer clip's.
    assert.equal(project.arrangementClips[0].sourceOffsetSeconds, 0.5);
    assert.deepEqual(shown(project), [[2, 60, [[2, 60, 45]]]]);
  });

  it("shows nothing where a start-trimmed source clip no longer reaches", () => {
    const project = editedProject((span) => [
      retimeSourceSpan(span, span.startQ + 3, 5, bpm),
    ]);
    // Quarters 2 to 3 are empty now; 3 to 6 play as before.
    assert.deepEqual(shown(project), [[2, 60, [[3, 45, 75]]]]);
  });

  it("stays in place with its source clip deleted, showing nothing", () => {
    const project = editedProject(() => []);
    assert.deepEqual(shown(project), [[2, 60, []]]);
    assert.deepEqual(shown(saveAndReopen(project)), [[2, 60, []]]);
  });

  it("opens an older session's slipped clip showing the same media", () => {
    // Saved by an older build against source clip c1, slipped a quarter:
    // it shows the media half a second later than the clip's position.
    const slipped: ProjectSession = {
      ...session,
      selections: [
        {
          id: 7,
          trackId: "t1",
          mainTrackId: "main-1",
          frameStart: 30,
          frameEnd: 90,
          sourceClipId: "c1",
          sourceOffsetSeconds: 1.5,
        },
      ],
    };
    const project = sessionToProject(slipped, []);
    assert.deepEqual(shown(project), [[2, 60, [[2, 60, 75]]]]);
  });
});

describe("a session with a MIDI clip", () => {
  const session: ProjectSession = {
    timeline: { bpm: 120, fps: 30 },
    tracks: [
      {
        id: "keys",
        name: "Keys",
        synth: { ...DEFAULT_SYNTH_PARAMS, wave: "square", cutoff: 800 },
        noteGenerators: [{ ...DEFAULT_ARPEGGIATOR, pattern: "up-down" }],
      },
      { id: "bass", name: "Bass" },
    ],
    clips: [
      {
        id: "1",
        trackId: "keys",
        frameStart: 0,
        frameCount: 60,
        filePath: "",
        notes: [
          { pitch: 64, start: 1, length: 0.5, velocity: 90 },
          { pitch: 60, start: 0, length: 1, velocity: 100 },
        ],
      },
      // Imported from a Live set: no notes, so a placeholder.
      { id: "2", trackId: "bass", frameStart: 0, frameCount: 60, filePath: "" },
    ],
  };
  // With a MIDI clip on a Pad track that never set its synth.
  const withPad: ProjectSession = {
    ...session,
    tracks: [...(session.tracks ?? []), { id: "pad", name: "Pad" }],
    clips: [
      ...(session.clips ?? []),
      {
        id: "3",
        trackId: "pad",
        frameStart: 0,
        frameCount: 60,
        filePath: "",
        notes: [{ pitch: 67, start: 0, length: 2, velocity: 80 }],
      },
    ],
  };
  // The MIDI effects on the source track `trackId`'s stack, by name.
  const midiStack = (project: { effects: SessionEffect[] }, trackId: string) =>
    project.effects.filter(
      (effect) =>
        effect.trackId === sourceTrackEffectTrackId(trackId) &&
        effect.effectName !== "Gain",
    );

  it("opens its notes on the clip", () => {
    const project = sessionToProject(session, []);
    const [midi, placeholder] = project.sourceSpans;
    assert.deepEqual(midi.notes, [
      { pitch: 60, start: 0, length: 1, velocity: 100 },
      { pitch: 64, start: 1, length: 0.5, velocity: 90 },
    ]);
    assert.equal("notes" in placeholder, false);
  });

  it("keeps its tracks' synths and arpeggiators on their stacks", () => {
    const project = sessionToProject(withPad, []);
    for (const track of project.sourceTracks) {
      assert.equal("synth" in track, false);
      assert.equal("noteGenerators" in track, false);
    }
    const keys = midiStack(project, "keys");
    assert.deepEqual(
      keys.map((effect) => effect.effectName),
      ["Arpeggiator", "Synth"],
    );
    assert.deepEqual(midiChainOf(keys), {
      generators: [{ ...DEFAULT_ARPEGGIATOR, pattern: "up-down" }],
      instrument: {
        kind: "synth",
        params: { ...DEFAULT_SYNTH_PARAMS, wave: "square", cutoff: 800 },
      },
    });
    // A track that never set its synth played the default one.
    assert.deepEqual(midiChainOf(midiStack(project, "pad")), {
      generators: [],
      instrument: { kind: "synth", params: DEFAULT_SYNTH_PARAMS },
    });
    // A placeholder has no notes to play.
    assert.deepEqual(midiStack(project, "bass"), []);
  });

  it("keeps a note's expression through a save and reload", () => {
    const expression = {
      bend: [
        { at: 0, value: 0 },
        { at: 0.5, value: 2 },
      ],
      pressure: [{ at: 0, value: 0.5 }],
    };
    const project = sessionToProject(
      {
        ...session,
        clips: session.clips?.map((clip) =>
          clip.id === "1"
            ? {
                ...clip,
                notes: [
                  { pitch: 60, start: 0, length: 1, velocity: 100, expression },
                  { pitch: 64, start: 1, length: 1, velocity: 90 },
                ],
              }
            : clip,
        ),
      },
      [],
    );
    const saved = projectToSession(
      { ...INITIAL_PROJECT_STATE, ...project },
      { playheadQ: 0 },
    );
    const reopened = sessionToProject(JSON.parse(JSON.stringify(saved)), []);
    const [expressive, plain] = reopened.sourceSpans[0].notes ?? [];
    assert.deepEqual(expressive.expression, expression);
    assert.equal("expression" in plain, false);
  });

  it("saves them as it opened them", () => {
    const project = sessionToProject(session, []);
    const saved = projectToSession(
      { ...INITIAL_PROJECT_STATE, ...project },
      { playheadQ: 0 },
    );
    assert.deepEqual(
      saved.clips?.map((clip) => clip.notes),
      [project.sourceSpans[0].notes, undefined],
    );
    assert.equal(saved.midiClipEffects, true);
    for (const track of saved.tracks ?? []) {
      assert.equal("synth" in track, false);
      assert.equal("noteGenerators" in track, false);
    }
    const reopened = sessionToProject(saved, []);
    assert.deepEqual(
      reopened.sourceSpans[0].notes,
      project.sourceSpans[0].notes,
    );
    const names = (stack: SessionEffect[]) =>
      stack.map((effect) => [effect.id, effect.effectName]);
    assert.deepEqual(
      names(midiStack(reopened, "keys")),
      names(midiStack(project, "keys")),
    );
    assert.deepEqual(
      midiChainOf(midiStack(reopened, "keys")),
      midiChainOf(midiStack(project, "keys")),
    );
  });

  it("keeps a removed Synth removed once saved", () => {
    const project = sessionToProject(withPad, []);
    const saved = projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        effects: project.effects.filter(
          (effect) => effect.effectName !== "Synth",
        ),
      },
      { playheadQ: 0 },
    );
    const reopened = sessionToProject(saved, []);
    assert.deepEqual(
      midiStack(reopened, "keys").map((effect) => effect.effectName),
      ["Arpeggiator"],
    );
    assert.deepEqual(midiStack(reopened, "pad"), []);
  });

  it("saves and reopens a clip's Length, loop and Start marker", () => {
    const project = sessionToProject(session, []);
    const midiTimeline = {
      length: 16,
      start: 4,
      loopStart: 0.25,
      loopEnd: 12,
      loop: true,
    };
    const saved = projectToSession(
      {
        ...INITIAL_PROJECT_STATE,
        ...project,
        sourceSpans: project.sourceSpans.map((span, index) =>
          index === 0 ? { ...span, midiTimeline } : span,
        ),
      },
      { playheadQ: 0 },
    );
    assert.deepEqual(
      saved.clips?.map((clip) => clip.midiTimeline),
      [midiTimeline, undefined],
    );
    const reopened = sessionToProject(saved, []);
    assert.deepEqual(reopened.sourceSpans[0].midiTimeline, midiTimeline);
    assert.equal("midiTimeline" in reopened.sourceSpans[1], false);
    // A clip that never set one opens without one.
    assert.equal("midiTimeline" in project.sourceSpans[0], false);
  });

  it("keeps an empty MIDI clip a MIDI clip", () => {
    const project = sessionToProject(session, []);
    const empty = {
      ...INITIAL_PROJECT_STATE,
      ...project,
      sourceSpans: project.sourceSpans.map((span, index) =>
        index === 0 ? { ...span, notes: [] } : span,
      ),
    };
    const saved = projectToSession(empty, { playheadQ: 0 });
    assert.deepEqual(
      saved.clips?.map((clip) => clip.notes),
      [[], undefined],
    );
    const reopened = sessionToProject(saved, []);
    assert.deepEqual(reopened.sourceSpans[0].notes, []);
    assert.equal("notes" in reopened.sourceSpans[1], false);
  });
});
