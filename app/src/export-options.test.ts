import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createExportOptions,
  defaultExportFileName,
  defaultExportRange,
  type ExportOptions,
  estimateExportBytes,
  exportSettings,
  exportTiming,
  formatFileSize,
  formatMusicalLength,
  hasExportOptionsErrors,
  modifiedExportFields,
  moveExportMarker,
  normalizeExportFileName,
  parseTimecode,
  projectDurationAt,
  reopenExportOptions,
  resetExportSettings,
  snapExportQ,
  snapToFrame,
  stepExportBeat,
  switchExportExtension,
  validateExportOptions,
} from "./export-options.ts";
import {
  DEFAULT_SESSION_SETTINGS,
  FRAME_RATES,
  type SessionSettings,
} from "./session-settings.ts";
import { formatTimecode } from "./timeline-format.ts";

const BPM = 120;
const session: SessionSettings = {
  ...DEFAULT_SESSION_SETTINGS,
  canvasWidth: 1280,
  canvasHeight: 720,
  fps: 30,
};

function options(extra: Partial<ExportOptions> = {}): ExportOptions {
  return {
    ...createExportOptions(session, { inQ: 0, outQ: 8 }, "Song.mp4"),
    ...extra,
  };
}

describe("defaultExportRange", () => {
  it("runs from the first clip's start to the last clip's end", () => {
    // At 120 bpm a quarter note is half a second.
    const range = defaultExportRange({
      clips: [
        { startQ: 4, durationSeconds: 2 },
        { startQ: 2, durationSeconds: 1 },
      ],
      bpm: BPM,
      fps: 30,
    });
    assert.deepEqual(range, { inQ: 2, outQ: 8 });
  });

  it("ends at the session length when the session has one", () => {
    const range = defaultExportRange({
      clips: [{ startQ: 0, durationSeconds: 2 }],
      bpm: BPM,
      fps: 30,
      projectDurationFrames: 300,
    });
    assert.deepEqual(range, { inQ: 0, outQ: 20 });
  });

  it("is empty with no clips", () => {
    assert.deepEqual(defaultExportRange({ clips: [], bpm: BPM, fps: 30 }), {
      inQ: 0,
      outQ: 0,
    });
  });
});

describe("export file names", () => {
  it("names the export after the session", () => {
    assert.equal(defaultExportFileName("My Song"), "My Song.mp4");
    assert.equal(defaultExportFileName(null), "zvid-session.mp4");
  });

  it("adds .mp4 once and replaces characters files can't use", () => {
    assert.equal(normalizeExportFileName(" take: 2 "), "take- 2.mp4");
    assert.equal(normalizeExportFileName("clip.MP4"), "clip.mp4");
  });

  it("uses the WebM extension for a WebM export", () => {
    assert.equal(defaultExportFileName("My Song", "webm"), "My Song.webm");
    assert.equal(normalizeExportFileName("clip.mp4", "webm"), "clip.webm");
    assert.equal(normalizeExportFileName("clip.WEBM", "webm"), "clip.webm");
    assert.equal(normalizeExportFileName("clip.webm"), "clip.mp4");
  });

  it("switches a typed name's extension to the container's", () => {
    assert.equal(switchExportExtension("take.mp4", "webm"), "take.webm");
    assert.equal(switchExportExtension("take.webm", "mp4"), "take.mp4");
    assert.equal(switchExportExtension("take", "webm"), "take");
  });
});

describe("overrides", () => {
  it("start from Session Settings with nothing modified", () => {
    const initial = options();
    assert.deepEqual(exportSettings(initial), session);
    assert.deepEqual(modifiedExportFields(initial, session), []);
  });

  it("list each setting that differs from Session Settings", () => {
    const changed = options({
      fps: 60,
      encoding: { ...session.encoding, videoCodec: "h264" },
    });
    assert.deepEqual(modifiedExportFields(changed, session), [
      "fps",
      "videoCodec",
    ]);
  });

  it("never change the Session Settings they start from", () => {
    const initial = options();
    initial.encoding.audioBitrateKbps = 320;
    assert.equal(session.encoding.audioBitrateKbps, 192);
  });

  it("reset to Session Settings, keeping the range and file name", () => {
    const changed = options({
      canvasWidth: 640,
      canvasHeight: 360,
      inQ: 2,
      outQ: 6,
      fileName: "Short.mp4",
      encoding: {
        ...session.encoding,
        quality: "custom",
        customBitrateMbps: 3,
      },
    });
    const reset = resetExportSettings(changed, session);
    assert.deepEqual(exportSettings(reset), session);
    assert.deepEqual(
      { inQ: reset.inQ, outQ: reset.outQ, fileName: reset.fileName },
      { inQ: 2, outQ: 6, fileName: "Short.mp4" },
    );
    assert.deepEqual(modifiedExportFields(reset, session), []);
  });

  it("switch the file name's extension back to the session's container on reset", () => {
    const changed = options({
      fileName: "my take.webm",
      encoding: { ...session.encoding, videoCodec: "vp9" },
    });
    const reset = resetExportSettings(changed, session);
    assert.equal(reset.encoding.videoCodec, session.encoding.videoCodec);
    assert.equal(reset.fileName, "my take.mp4");
  });

  it("stay when reopened, while untouched settings follow the session", () => {
    const remembered = options({ fps: 60, inQ: 1, outQ: 3 });
    const changedSession: SessionSettings = {
      ...session,
      canvasWidth: 1920,
      canvasHeight: 1080,
      fps: 25,
    };
    const reopened = reopenExportOptions(remembered, session, changedSession);
    assert.equal(reopened.fps, 60);
    assert.equal(reopened.canvasWidth, 1920);
    assert.equal(reopened.canvasHeight, 1080);
    assert.deepEqual([reopened.inQ, reopened.outQ], [1, 3]);
  });

  it("switch the file name's extension when the session's codec changes container", () => {
    const remembered = options({ fileName: "Take.mp4" });
    const reopened = reopenExportOptions(remembered, session, {
      ...session,
      encoding: { ...session.encoding, videoCodec: "vp9" },
    });
    assert.equal(reopened.encoding.videoCodec, "vp9");
    assert.equal(reopened.fileName, "Take.webm");
  });
});

describe("markers", () => {
  it("snap to beats, or to frames with Shift", () => {
    const snap = { beatQ: 1, fps: 30, bpm: BPM };
    assert.equal(snapExportQ(2.4, { ...snap, free: false }), 2);
    // A frame at 30 fps and 120 bpm is 1/15 of a quarter note.
    assert.ok(
      Math.abs(snapExportQ(2.4, { ...snap, free: true }) - 36 / 15) < 1e-9,
    );
    assert.equal(snapExportQ(-1, { ...snap, free: false }), 0);
  });

  it("step to the adjacent beat line, never past it", () => {
    assert.equal(stepExportBeat(1.2, -1, 1), 1);
    assert.equal(stepExportBeat(1.6, 1, 1), 2);
    assert.equal(stepExportBeat(7.4, -1, 1), 7);
    // From a beat, exactly one beat, even with float noise.
    assert.equal(stepExportBeat(2, 1, 1), 3);
    assert.equal(stepExportBeat(2, -1, 1), 1);
    assert.equal(stepExportBeat(3 - 1e-12, 1, 1), 4);
    assert.equal(stepExportBeat(1.5, 1, 0.5), 2);
    assert.equal(stepExportBeat(1.2, -1, 0.5), 1);
    // Never before the start.
    assert.equal(stepExportBeat(0, -1, 1), 0);
    assert.equal(stepExportBeat(0.4, -1, 1), 0);
  });

  it("keep at least one frame between In and Out", () => {
    const range = { inQ: 2, outQ: 4 };
    assert.deepEqual(moveExportMarker(range, "in", 5, 0.1), {
      inQ: 3.9,
      outQ: 4,
    });
    assert.deepEqual(moveExportMarker(range, "out", 1, 0.1), {
      inQ: 2,
      outQ: 2.1,
    });
    assert.deepEqual(moveExportMarker(range, "in", -3, 0.1), {
      inQ: 0,
      outQ: 4,
    });
  });
});

describe("exportTiming", () => {
  it("renders only In→Out, as long as Out − In", () => {
    // 2 → 8 quarters at 120 bpm is 1 s → 4 s.
    const timing = exportTiming(options({ inQ: 2, outQ: 8, fps: 24 }), BPM);
    assert.equal(timing.startSeconds, 1);
    assert.equal(timing.frameCount, 72);
    assert.equal(timing.durationSeconds, 3);
  });

  it("renders at least one frame", () => {
    assert.equal(exportTiming(options({ inQ: 4, outQ: 4 }), BPM).frameCount, 1);
  });
});

describe("validateExportOptions", () => {
  it("accepts the defaults", () => {
    assert.equal(
      hasExportOptionsErrors(validateExportOptions(options(), BPM)),
      false,
    );
  });

  it("rejects an empty range, a blank file name and bad settings", () => {
    const errors = validateExportOptions(
      options({ inQ: 4, outQ: 4, fileName: " ", canvasWidth: 641 }),
      BPM,
      { hevc: false },
    );
    assert.ok(errors.range);
    assert.ok(errors.fileName);
    assert.ok(errors.canvasWidth);
    assert.equal(hasExportOptionsErrors(errors), true);
  });

  it("rejects a codec the device can't encode", () => {
    const errors = validateExportOptions(
      options({ encoding: { ...session.encoding, videoCodec: "av1" } }),
      BPM,
      { av1: false },
    );
    assert.ok(errors.codec);
  });
});

describe("estimates and formatting", () => {
  it("estimates size from the video and audio bitrates", () => {
    const custom = options({
      encoding: {
        ...session.encoding,
        quality: "custom",
        customBitrateMbps: 8,
      },
    });
    // (8 Mbps + 192 kbps) × 10 s / 8.
    assert.equal(estimateExportBytes(custom, 10, true), 10_240_000);
    assert.equal(estimateExportBytes(custom, 10, false), 10_000_000);
    assert.equal(formatFileSize(10_240_000), "10.2 MB");
    assert.equal(formatFileSize(1_500), "2 KB");
  });

  it("parses typed timecodes and seconds", () => {
    assert.equal(parseTimecode("00:02:15", 30), 2.5);
    assert.equal(parseTimecode("1:00:00:00", 30), 3600);
    assert.equal(parseTimecode("3.25", 30), 3.25);
    assert.equal(parseTimecode("00:02:45", 30), undefined);
    assert.equal(parseTimecode("abc", 30), undefined);
  });

  it("formats lengths as bars.beats.sixteenths from zero", () => {
    const fourFour = { numerator: 4, denominator: 4 };
    assert.equal(formatMusicalLength(9.5, fourFour), "2.1.2");
    assert.equal(formatMusicalLength(0, fourFour), "0.0.0");
  });

  it("shows frame-aligned times as their own frame (#1969)", () => {
    const at24 = snapToFrame((98 / 24) * (BPM / 60), 24, BPM);
    assert.equal(formatTimecode(at24 * (60 / BPM), 24), "00:04:02");
    const at30 = parseTimecode("00:04:02", 30) ?? Number.NaN;
    assert.equal(formatTimecode(at30, 30), "00:04:02");
  });

  it("lands typed NTSC timecodes on the frame that shows them (#1969)", () => {
    // Frame 510 at 29.97 fps is 17.017 s, shown as 00:17:00.
    const fps = 30000 / 1001;
    assert.equal(formatTimecode(510 / fps, fps), "00:17:00");
    const seconds = parseTimecode("00:17:00", fps) ?? Number.NaN;
    assert.equal(Math.round(seconds * fps), 510);
  });

  it("round-trips every frame through format and parse at every rate", () => {
    for (const { label, value: fps } of FRAME_RATES) {
      for (const bpm of [97, 120, 140.5]) {
        for (let frame = 0; frame < 2000; frame += 1) {
          const q = snapToFrame(
            ((frame / fps) * bpm) / 60 + 1e-4 / fps,
            fps,
            bpm,
          );
          const shown = formatTimecode((q * 60) / bpm, fps);
          const parsed = parseTimecode(shown, fps) ?? Number.NaN;
          const typedQ = snapToFrame((parsed * bpm) / 60, fps, bpm);
          const where = `${label} fps, ${bpm} bpm, frame ${frame} (${shown})`;
          assert.equal(Math.round((q * 60 * fps) / bpm), frame, where);
          assert.equal(formatTimecode((typedQ * 60) / bpm, fps), shown, where);
          assert.ok(Math.abs(typedQ - q) < 1e-9, where);
        }
      }
    }
  });

  it("snaps positions to whole frames", () => {
    assert.ok(Math.abs(snapToFrame(0.52, 30, BPM) - 8 / 15) < 1e-9);
  });
});

describe("projectDurationAt", () => {
  it("counts the session's length at the export's frame rate", () => {
    assert.equal(projectDurationAt(300, 30, 60), 600);
    assert.equal(projectDurationAt(300, 30, 30), 300);
    assert.equal(projectDurationAt(300, 30, 24), 240);
  });

  it("has no length when the session has none", () => {
    assert.equal(projectDurationAt(undefined, 30, 60), undefined);
  });
});
