import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MediaItem } from "../media.ts";
import {
  applySessionSettings,
  DEFAULT_SESSION_ENCODING,
} from "../session-settings.ts";
import { INITIAL_PROJECT_STATE } from "./constants.ts";
import {
  adoptedMediaFormatNotes,
  adoptPendingMediaFormat,
} from "./media-session-format.ts";
import { hydrateProjectMedia } from "./session-project.ts";
import type { ProjectState } from "./types.ts";

// An offline take as an imported Live set opens it: no size or rate yet.
const offlineTake = (id: string, name = `${id}.mp4`): MediaItem => ({
  id,
  name,
  kind: "video",
  durationSeconds: 0,
  hasAudio: false,
  hasVideo: true,
  color: "#000",
  accent: "#fff",
  previewUrl: "",
  availability: "offline",
});

// The same take once relinked and read.
const readTake = (
  id: string,
  width: number,
  height: number,
  fps: number,
): MediaItem => ({
  ...offlineTake(id),
  durationSeconds: 20,
  hasAudio: true,
  width,
  height,
  fps,
  fileSizeBytes: 1000,
  availability: "ready",
});

// An imported set that opened without reading its takes, with the 1080×1920
// 30 fps fallback and a 10 s length.
const importedSet = (mediaItems: MediaItem[]): ProjectState => ({
  ...INITIAL_PROJECT_STATE,
  mediaItems,
  canvasWidth: 1080,
  canvasHeight: 1920,
  fps: 30,
  projectDurationFrames: 300,
  mediaFormatPending: true,
});

describe("adoptPendingMediaFormat", () => {
  it("takes the canvas and frame rate of a relinked take", () => {
    const project = importedSet([offlineTake("take")]);
    const next = hydrateProjectMedia(project, [readTake("take", 160, 90, 12)]);
    assert.equal(next.canvasWidth, 160);
    assert.equal(next.canvasHeight, 90);
    assert.equal(next.fps, 12);
    // 10 s stays 10 s.
    assert.equal(next.projectDurationFrames, 120);
    assert.equal(next.mediaFormatPending, undefined);
  });

  it("leaves a project whose format is its own alone", () => {
    const project: ProjectState = {
      ...importedSet([offlineTake("take")]),
      mediaFormatPending: undefined,
    };
    const next = hydrateProjectMedia(project, [readTake("take", 160, 90, 12)]);
    assert.equal(next.canvasWidth, 1080);
    assert.equal(next.canvasHeight, 1920);
    assert.equal(next.fps, 30);
  });

  it("waits for a video to be read", () => {
    const project = importedSet([offlineTake("take")]);
    assert.equal(adoptPendingMediaFormat(project), project);
  });

  it("stays pending until every take is read, then uses the most common", () => {
    const project = importedSet([
      offlineTake("a"),
      offlineTake("b"),
      offlineTake("c"),
    ]);
    const first = hydrateProjectMedia(project, [readTake("a", 1280, 720, 25)]);
    assert.equal(first.canvasWidth, 1280);
    assert.equal(first.canvasHeight, 720);
    assert.equal(first.fps, 25);
    assert.equal(first.mediaFormatPending, true);

    const second = hydrateProjectMedia(first, [
      readTake("b", 1920, 1080, 30),
      readTake("c", 1920, 1080, 30),
    ]);
    assert.equal(second.canvasWidth, 1920);
    assert.equal(second.canvasHeight, 1080);
    assert.equal(second.fps, 30);
    assert.equal(second.mediaFormatPending, undefined);
  });

  it("ignores audio and images", () => {
    const project = importedSet([
      offlineTake("take"),
      {
        ...offlineTake("song", "song.wav"),
        kind: "audio",
        hasVideo: false,
      },
      {
        ...offlineTake("still", "still.png"),
        kind: "image",
        width: 4000,
        height: 3000,
      },
    ]);
    const next = hydrateProjectMedia(project, [readTake("take", 160, 90, 12)]);
    assert.equal(next.canvasWidth, 160);
    assert.equal(next.canvasHeight, 90);
    assert.equal(next.mediaFormatPending, undefined);
  });

  it("stops once Session Settings set the format", () => {
    const project = importedSet([offlineTake("take")]);
    const chosen = applySessionSettings(project, {
      canvasWidth: 1280,
      canvasHeight: 720,
      fps: 24,
      encoding: DEFAULT_SESSION_ENCODING,
    });
    assert.equal(chosen.mediaFormatPending, undefined);
    const next = hydrateProjectMedia(chosen, [readTake("take", 160, 90, 12)]);
    assert.equal(next.canvasWidth, 1280);
    assert.equal(next.canvasHeight, 720);
    assert.equal(next.fps, 24);
  });
});

describe("adoptedMediaFormatNotes", () => {
  it("notes mixed sizes when relinked takes set the canvas", () => {
    const project = importedSet([
      offlineTake("a"),
      offlineTake("b"),
      offlineTake("c"),
    ]);
    const next = hydrateProjectMedia(project, [
      readTake("a", 1920, 1080, 30),
      readTake("b", 1280, 720, 30),
      readTake("c", 1920, 1080, 30),
    ]);
    assert.deepEqual(adoptedMediaFormatNotes(project, next), [
      "2 recordings were 1920×1080, 1 was 1280×720; canvas set to 1920×1080.",
    ]);
  });

  it("gives no note when every relinked take has the same size", () => {
    const project = importedSet([offlineTake("a"), offlineTake("b")]);
    const next = hydrateProjectMedia(project, [
      readTake("a", 1280, 720, 25),
      readTake("b", 1280, 720, 25),
    ]);
    assert.deepEqual(adoptedMediaFormatNotes(project, next), []);
  });

  it("waits until the last take is read", () => {
    const project = importedSet([offlineTake("a"), offlineTake("b")]);
    const first = hydrateProjectMedia(project, [readTake("a", 1920, 1080, 30)]);
    assert.deepEqual(adoptedMediaFormatNotes(project, first), []);

    const second = hydrateProjectMedia(first, [readTake("b", 1280, 720, 30)]);
    assert.deepEqual(adoptedMediaFormatNotes(first, second), [
      "1 recording was 1920×1080, 1 was 1280×720; canvas set to 1920×1080.",
    ]);
  });

  it("gives no note once the format was adopted", () => {
    const project = importedSet([offlineTake("a"), offlineTake("b")]);
    const adopted = hydrateProjectMedia(project, [
      readTake("a", 1920, 1080, 30),
      readTake("b", 1280, 720, 30),
    ]);
    const again = hydrateProjectMedia(adopted, [readTake("b", 1280, 720, 30)]);
    assert.deepEqual(adoptedMediaFormatNotes(adopted, again), []);
  });
});
