import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../app/constants.ts";
import type { ProjectState, SourceSpan } from "../app/types.ts";
import { type SessionEffect, sourceClipEffectTrackId } from "../fx-stack.ts";
import type { MediaItem } from "../media.ts";
import {
  addRecordedMidiTakes,
  addRecordedTakes,
  recordedTakeFileName,
  remuxRecording,
  withRecordedDuration,
} from "./recorded-takes.ts";

// Remuxing loads mediabunny on demand. This stand-in records what each class
// is built with and lets each test decide how the conversion goes.
const FAKE_MEDIABUNNY_SOURCE = `
const fake = () => globalThis.fakeMediabunny;
const record = (kind, options) => {
  fake().built.push({ kind, options });
  return options;
};
export const ALL_FORMATS = ["all"];
export class BlobSource { constructor(blob) { this.blob = blob; record("BlobSource", blob); } }
export class BufferTarget { constructor() { this.buffer = null; fake().target = this; record("BufferTarget"); } }
export class Input { constructor(options) { this.options = record("Input", options); } }
export class Output { constructor(options) { this.options = record("Output", options); } }
export class Mp4OutputFormat { constructor() { this.name = "mp4"; } }
export class WebMOutputFormat { constructor() { this.name = "webm"; } }
export const Conversion = { init: (options) => fake().init(options) };
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "mediabunny") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_MEDIABUNNY_SOURCE)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

type FakeTarget = { buffer: ArrayBuffer | null };
type FakeBuilt = { kind: string; options?: unknown };
type FakeConversionOptions = {
  input: { options: { formats: unknown; source: { blob: Blob } } };
  output: { options: { format: { name: string }; target: FakeTarget } };
};
type FakeMediabunny = {
  built: FakeBuilt[];
  target?: FakeTarget;
  init: (options: FakeConversionOptions) => Promise<{
    isValid: boolean;
    execute: () => Promise<void>;
  }>;
};

const globals = globalThis as unknown as {
  fakeMediabunny?: FakeMediabunny;
};

function fakeMediabunny(init: FakeMediabunny["init"]): FakeMediabunny {
  const fake: FakeMediabunny = { built: [], init };
  globals.fakeMediabunny = fake;
  return fake;
}

afterEach(() => {
  delete globals.fakeMediabunny;
});

const take = (id: string, extra: Partial<MediaItem> = {}): MediaItem => ({
  id,
  name: `${id}.webm`,
  kind: "video",
  durationSeconds: 4,
  hasAudio: true,
  hasVideo: true,
  color: "#000",
  accent: "#fff",
  previewUrl: "",
  availability: "ready",
  ...extra,
});

const existingSpan: SourceSpan = {
  id: "span-old",
  sourceTrackId: "cam",
  label: "Old",
  mediaPath: "old.mp4",
  mediaId: "old",
  startQ: 0,
  durationSeconds: 20,
  trimStartSeconds: 0,
  tint: "#111",
  accent: "#222",
};

const project: ProjectState = {
  ...INITIAL_PROJECT_STATE,
  bpm: 120,
  sourceTracks: [
    { id: "cam", name: "Cam", colorIndex: 0, recordingPaths: [] },
    { id: "mic", name: "Mic", colorIndex: 1, recordingPaths: [] },
  ],
  sourceSpans: [existingSpan],
};

describe("addRecordedTakes", () => {
  it("adds each take to the media library and a clip at the playhead on its track", () => {
    const next = addRecordedTakes(project, [
      { trackId: "cam", item: take("take-cam"), startQ: 8 },
      {
        trackId: "mic",
        item: take("take-mic", { hasVideo: false }),
        startQ: 8,
      },
    ]);
    assert.deepEqual(
      next.mediaItems.map((item) => item.id),
      ["take-cam", "take-mic"],
    );
    const added = next.sourceSpans.filter((span) => span.mediaId !== "old");
    assert.deepEqual(
      added.map((span) => [span.sourceTrackId, span.mediaId, span.startQ]),
      [
        ["cam", "take-cam", 8],
        ["mic", "take-mic", 8],
      ],
    );
    assert.deepEqual(
      added.map((span) => [span.trimStartSeconds, span.durationSeconds]),
      [
        [0, 4],
        [0, 4],
      ],
    );
    assert.deepEqual(next.sourceTracks[0]?.recordingPaths, ["take-cam.webm"]);
  });

  it("keeps both sides of a clip the take lands inside (#2318)", () => {
    const oldGain = {
      id: "gain-old",
      trackId: sourceClipEffectTrackId("span-old"),
      effectName: "Gain",
      parameters: [{ name: "Gain", value: 0.5 }],
    } as unknown as SessionEffect;
    const next = addRecordedTakes({ ...project, effects: [oldGain] }, [
      { trackId: "cam", item: take("take-cam"), startQ: 8 },
    ]);
    const cam = next.sourceSpans
      .filter((span) => span.sourceTrackId === "cam")
      .sort((a, b) => a.startQ - b.startQ);
    assert.deepEqual(
      cam.map((span) => span.mediaId),
      ["old", "take-cam", "old"],
    );
    // The take covers quarters 8–16 (4 s at 120 BPM); the old clip keeps
    // 0–8 and plays on after it from the same point in its media.
    assert.deepEqual(
      cam.map((span) => [
        span.startQ,
        span.durationSeconds,
        span.trimStartSeconds,
      ]),
      [
        [0, 4, 0],
        [8, 4, 0],
        [16, 12, 8],
      ],
    );
    assert.equal(cam[0]?.id, "span-old");
    // The right side is a clip of its own, with a copy of the old stack.
    const right = cam[2];
    assert.ok(right && right.id !== "span-old");
    assert.deepEqual(
      next.effects
        .filter(
          (effect) => effect.trackId === sourceClipEffectTrackId(right.id),
        )
        .map((effect) => [effect.effectName, effect.parameters[0]?.value]),
      [["Gain", 0.5]],
    );
  });

  it("removes a clip the take covers", () => {
    const next = addRecordedTakes(project, [
      {
        trackId: "cam",
        item: take("take-cam", { durationSeconds: 30 }),
        startQ: 0,
      },
    ]);
    assert.deepEqual(
      next.sourceSpans.map((span) => span.mediaId),
      ["take-cam"],
    );
  });

  it("places a take where it was recorded on locked source tracks", () => {
    const next = addRecordedTakes({ ...project, sourceTracksLocked: true }, [
      { trackId: "mic", item: take("take-mic"), startQ: 6 },
    ]);
    assert.equal(
      next.sourceSpans.find((span) => span.mediaId === "take-mic")?.startQ,
      6,
    );
    assert.equal(next.sourceTracksLocked, true);
  });

  it("gives each take with sound a Gain", () => {
    const next = addRecordedTakes(project, [
      { trackId: "mic", item: take("take-mic"), startQ: 0 },
    ]);
    assert.ok(next.effects.length > project.effects.length);
  });

  it("leaves out takes whose track was deleted", () => {
    assert.equal(
      addRecordedTakes(project, [
        { trackId: "gone", item: take("take"), startQ: 0 },
      ]),
      project,
    );
  });
});

describe("recorded take files", () => {
  it("names a take after its track and when recording started", () => {
    assert.equal(
      recordedTakeFileName("Cam: A/B", new Date(2026, 9, 3, 9, 5, 7), "webm"),
      "Cam A B 2026-10-03 09.05.07.webm",
    );
    assert.equal(
      recordedTakeFileName("  ", new Date(2026, 0, 1, 0, 0, 0), "m4a"),
      "Recording 2026-01-01 00.00.00.m4a",
    );
  });

  it("uses the recorded length when the file reports none", () => {
    assert.equal(
      withRecordedDuration(take("a", { durationSeconds: Infinity }), 3.2)
        .durationSeconds,
      3.2,
    );
    assert.equal(
      withRecordedDuration(take("a", { durationSeconds: 0 }), 3.2)
        .durationSeconds,
      3.2,
    );
    assert.equal(
      withRecordedDuration(take("a", { durationSeconds: 3.1 }), 3.2)
        .durationSeconds,
      3.1,
    );
  });
});

describe("addRecordedMidiTakes", () => {
  const note = { pitch: 60, start: 0, length: 1, velocity: 100 };

  it("adds a MIDI clip of each take at its start on its track", () => {
    const next = addRecordedMidiTakes(project, [
      { trackId: "mic", id: "midi-a", startQ: 4, durationQ: 8, notes: [note] },
      {
        trackId: "cam",
        id: "midi-b",
        startQ: 2,
        durationQ: 4,
        notes: [{ ...note, pitch: 64 }],
      },
    ]);
    const a = next.sourceSpans.find((span) => span.id === "midi-a");
    const b = next.sourceSpans.find((span) => span.id === "midi-b");
    assert.deepEqual(
      [a?.sourceTrackId, a?.startQ, a?.durationSeconds, a?.notes],
      ["mic", 4, 4, [note]],
    );
    assert.deepEqual(
      [b?.sourceTrackId, b?.startQ, b?.notes?.[0]?.pitch],
      ["cam", 2, 64],
    );
    // The MIDI take lands inside the old clip, which keeps both sides.
    assert.deepEqual(
      next.sourceSpans
        .filter((span) => span.mediaId === "old")
        .map((span) => [span.startQ, span.durationSeconds]),
      [
        [0, 1],
        [6, 17],
      ],
    );
  });

  it("leaves out takes whose track was deleted", () => {
    const next = addRecordedMidiTakes(project, [
      { trackId: "gone", id: "midi-gone", startQ: 0, durationQ: 4, notes: [] },
      { trackId: "mic", id: "midi-kept", startQ: 0, durationQ: 4, notes: [] },
    ]);
    assert.deepEqual(next.sourceSpans.map((span) => span.id).sort(), [
      "midi-kept",
      "span-old",
    ]);
  });

  it("returns the project unchanged when every take's track is gone", () => {
    assert.equal(
      addRecordedMidiTakes(project, [
        { trackId: "gone", id: "midi", startQ: 0, durationQ: 4, notes: [] },
      ]),
      project,
    );
    assert.equal(addRecordedMidiTakes(project, []), project);
  });
});

describe("remuxRecording", () => {
  it("rewrites a WebM recording into a new WebM file", async () => {
    let executed = false;
    const fake = fakeMediabunny(async (options) => {
      assert.equal(options.output.options.format.name, "webm");
      assert.deepEqual(options.input.options.formats, ["all"]);
      return {
        isValid: true,
        execute: async () => {
          executed = true;
          options.output.options.target.buffer = new Uint8Array([
            1, 2, 3,
          ]).buffer;
        },
      };
    });
    const blob = new Blob(["recorded"], { type: "video/webm;codecs=vp9" });
    const remuxed = await remuxRecording(blob);
    assert.ok(executed);
    assert.notEqual(remuxed, blob);
    assert.equal(remuxed.type, "video/webm;codecs=vp9");
    assert.deepEqual(
      [...new Uint8Array(await remuxed.arrayBuffer())],
      [1, 2, 3],
    );
    assert.equal(
      fake.built.find((entry) => entry.kind === "BlobSource")?.options,
      blob,
    );
  });

  it("writes MP4 recordings as MP4", async () => {
    let format = "";
    fakeMediabunny(async (options) => {
      format = options.output.options.format.name;
      return {
        isValid: true,
        execute: async () => {
          options.output.options.target.buffer = new ArrayBuffer(2);
        },
      };
    });
    const remuxed = await remuxRecording(
      new Blob(["recorded"], { type: "audio/MP4" }),
    );
    assert.equal(format, "mp4");
    assert.equal(remuxed.size, 2);
    assert.equal(remuxed.type, "audio/mp4");
  });

  it("keeps the recording when it can't be converted", async () => {
    let executed = false;
    fakeMediabunny(async () => ({
      isValid: false,
      execute: async () => {
        executed = true;
      },
    }));
    const blob = new Blob(["recorded"], { type: "video/webm" });
    assert.equal(await remuxRecording(blob), blob);
    assert.equal(executed, false);
  });

  it("keeps the recording when the conversion writes nothing", async () => {
    fakeMediabunny(async () => ({ isValid: true, execute: async () => {} }));
    const blob = new Blob(["recorded"], { type: "video/webm" });
    assert.equal(await remuxRecording(blob), blob);
  });

  it("keeps the recording and warns when the conversion fails", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const failure = new Error("unreadable");
    fakeMediabunny(async () => ({
      isValid: true,
      execute: async () => {
        throw failure;
      },
    }));
    const blob = new Blob(["recorded"], { type: "video/webm" });
    assert.equal(await remuxRecording(blob), blob);
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(warn.mock.calls[0]?.arguments, [
      "[zvid] Keeping the recording as recorded.",
      failure,
    ]);
  });
});
