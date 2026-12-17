import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../../app/constants.ts";
import { patchProjectState } from "../../app/session-project.ts";
import type { ProjectState } from "../../app/types.ts";
import type { MediaItem } from "../../media.ts";
import { addMediaToSourceTrack } from "../../source-track-media.ts";
import {
  type ControlExportOutcome,
  type ControlExportRequest,
  ControlFailure,
  type ControlHost,
} from "../types.ts";
import { fileNameFromUrl, mediaCommands } from "./media.ts";

type ImportResult = Awaited<ReturnType<ControlHost["importMedia"]>>;
type ImportTarget = Parameters<ControlHost["importMedia"]>[1];

function command(name: string) {
  const found = mediaCommands.find((entry) => entry.name === name);
  assert.ok(found, `missing command ${name}`);
  return found;
}

function mediaItem(id: string, name: string): MediaItem {
  return {
    id,
    name,
    kind: "audio",
    durationSeconds: 2.12345678,
    width: 0,
    height: 0,
    hasAudio: true,
    hasVideo: false,
    color: "#336699",
    accent: "#6699cc",
    previewUrl: `blob:${id}`,
    availability: "ready",
  };
}

type FakeOptions = {
  project?: ProjectState;
  fetch?: (url: string) => Promise<Response>;
  importMedia?: (files: File[], target: ImportTarget) => Promise<ImportResult>;
  exportOutcome?: ControlExportOutcome;
  canExportToPath?: boolean;
};

// Only the host methods the media commands call; everything else throws.
function fakeHost(options: FakeOptions = {}) {
  let project = options.project ?? INITIAL_PROJECT_STATE;
  const fetched: string[] = [];
  const imports: { files: File[]; target: ImportTarget }[] = [];
  const exports: ControlExportRequest[] = [];
  const host = {
    getProject: () => project,
    async fetch(url: string) {
      fetched.push(url);
      if (options.fetch) {
        return options.fetch(url);
      }
      return new Response(new Blob(["wav"], { type: "audio/wav" }));
    },
    async importMedia(files: File[], target: ImportTarget) {
      imports.push({ files, target });
      if (options.importMedia) {
        return options.importMedia(files, target);
      }
      const items = files.map((file, index) =>
        mediaItem(`media-${index + 1}`, file.name),
      );
      project = patchProjectState(project, {
        mediaItems: [...project.mediaItems, ...items],
        ...addMediaToSourceTrack(project, items, target),
      });
      return { imported: items };
    },
    async exportVideo(request: ControlExportRequest) {
      exports.push(request);
      return (
        options.exportOutcome ?? {
          kind: "done",
          fileName: request.fileName,
          summary: "summary",
          bytes: 10,
          mimeType: "video/mp4",
        }
      );
    },
    canExportToPath: () => options.canExportToPath ?? false,
  };
  return {
    host: new Proxy(host, {
      get(target, key) {
        if (key in target) {
          return target[key as keyof typeof target];
        }
        throw new Error(`unexpected host call: ${String(key)}`);
      },
    }) as unknown as ControlHost,
    fetched,
    imports,
    exports,
  };
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: string,
  message: RegExp,
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ControlFailure);
    assert.equal(error.code, code);
    assert.match(error.message, message);
    return true;
  });
}

describe("fileNameFromUrl", () => {
  it("reads the last path segment, decoded", () => {
    assert.equal(
      fileNameFromUrl("https://example.com/a/my%20clip.mp4?x=1"),
      "my clip.mp4",
    );
  });

  it("has no name for data:, blob:, bare or invalid URLs", () => {
    assert.equal(fileNameFromUrl("data:audio/wav;base64,AAAA"), undefined);
    assert.equal(fileNameFromUrl("blob:https://example.com/id"), undefined);
    assert.equal(fileNameFromUrl("https://example.com/"), undefined);
    assert.equal(fileNameFromUrl("not a url"), undefined);
  });
});

describe("import_media", () => {
  const importMedia = command("import_media");

  it("imports into a new track and describes the media and source clips", async () => {
    const fake = fakeHost();
    const result = (await importMedia.run(fake.host, {
      url: "https://example.com/drums.wav",
      startBeats: 4,
    })) as {
      media: { id: string; name: string; durationSeconds: number }[];
      sourceClips: unknown[];
    };
    assert.deepEqual(fake.fetched, ["https://example.com/drums.wav"]);
    assert.equal(fake.imports[0]?.files[0]?.name, "drums.wav");
    assert.equal(fake.imports[0]?.files[0]?.type, "audio/wav");
    assert.deepEqual(fake.imports[0]?.target, {
      kind: "new-track",
      startQ: 4,
    });
    assert.equal(result.media.length, 1);
    assert.equal(result.media[0]?.name, "drums.wav");
    assert.equal(result.media[0]?.durationSeconds, 2.123457);
    assert.equal(result.sourceClips.length, 1);
  });

  it("requires a name when the URL has none", async () => {
    const fake = fakeHost();
    await rejectsWith(
      importMedia.run(fake.host, { url: "data:audio/wav;base64,AAAA" }),
      "invalid_input",
      /"name" is required/,
    );
    assert.deepEqual(fake.fetched, []);
  });

  it("uses an explicit name over the URL's", async () => {
    const fake = fakeHost();
    await importMedia.run(fake.host, {
      url: "data:audio/wav;base64,AAAA",
      name: "tone.wav",
    });
    assert.equal(fake.imports[0]?.files[0]?.name, "tone.wav");
  });

  it("rejects an unknown source track", async () => {
    const fake = fakeHost();
    await rejectsWith(
      importMedia.run(fake.host, {
        url: "https://example.com/a.wav",
        sourceTrackId: "missing",
      }),
      "not_found",
      /No source track has id "missing"/,
    );
    assert.deepEqual(fake.fetched, []);
  });

  it("adds to an existing source track", async () => {
    const seeded = fakeHost();
    await importMedia.run(seeded.host, { url: "https://example.com/a.wav" });
    const project = seeded.host.getProject();
    const trackId = project.sourceTracks[0]?.id;
    assert.ok(trackId);
    const fake = fakeHost({ project });
    await importMedia.run(fake.host, {
      url: "https://example.com/b.wav",
      sourceTrackId: trackId,
    });
    assert.deepEqual(fake.imports[0]?.target, {
      kind: "track",
      trackId,
      startQ: undefined,
    });
  });

  it("reports an HTTP error status", async () => {
    const fake = fakeHost({
      fetch: async () =>
        new Response("nope", { status: 404, statusText: "Not Found" }),
    });
    await rejectsWith(
      importMedia.run(fake.host, { url: "https://example.com/a.wav" }),
      "failed",
      /^Could not fetch https:\/\/example\.com\/a\.wav: 404 Not Found$/,
    );
  });

  it("reports a status without status text", async () => {
    const fake = fakeHost({
      fetch: async () => new Response("nope", { status: 500 }),
    });
    await rejectsWith(
      importMedia.run(fake.host, { url: "https://example.com/a.wav" }),
      "failed",
      /: 500$/,
    );
  });

  it("reports a fetch that throws a non-Error", async () => {
    const fake = fakeHost({
      fetch: () => Promise.reject("offline"),
    });
    await rejectsWith(
      importMedia.run(fake.host, { url: "https://example.com/a.wav" }),
      "failed",
      /: offline$/,
    );
  });

  it("reports the importer's error when nothing was imported", async () => {
    const fake = fakeHost({
      importMedia: async () => ({ imported: [], error: "Unsupported file." }),
    });
    await rejectsWith(
      importMedia.run(fake.host, { url: "https://example.com/a.txt" }),
      "failed",
      /^Unsupported file\.$/,
    );
  });

  it("falls back to a generic error when nothing was imported", async () => {
    const fake = fakeHost({
      importMedia: async () => ({ imported: [] }),
    });
    await rejectsWith(
      importMedia.run(fake.host, { url: "https://example.com/a.txt" }),
      "failed",
      /^No media was imported\.$/,
    );
  });
});

describe("export_video", () => {
  const exportVideo = command("export_video");

  it("exports the whole arrangement to memory by default", async () => {
    const fake = fakeHost();
    const result = await exportVideo.run(fake.host, {});
    assert.equal(fake.exports.length, 1);
    const request = fake.exports[0];
    assert.equal(request?.destination, "memory");
    assert.equal(request?.path, undefined);
    assert.equal(request?.range, undefined);
    assert.match(request?.fileName ?? "", /^zvid-export\./);
    assert.deepEqual(result, {
      fileName: request?.fileName,
      summary: "summary",
      bytes: 10,
      mimeType: "video/mp4",
    });
  });

  it("names the file after the session", async () => {
    const fake = fakeHost({
      project: { ...INITIAL_PROJECT_STATE, sessionName: "My Song" },
    });
    await exportVideo.run(fake.host, { destination: "download" });
    assert.match(fake.exports[0]?.fileName ?? "", /^My Song\./);
    assert.equal(fake.exports[0]?.destination, "download");
  });

  it("refuses a path export outside the desktop app", async () => {
    const fake = fakeHost();
    await rejectsWith(
      exportVideo.run(fake.host, { destination: "path", path: "/tmp/a.mp4" }),
      "unavailable",
      /Only the desktop app/,
    );
    assert.equal(fake.exports.length, 0);
  });

  it("requires a path for a path export", async () => {
    const fake = fakeHost({ canExportToPath: true });
    await rejectsWith(
      exportVideo.run(fake.host, { destination: "path" }),
      "invalid_input",
      /"path" is required/,
    );
  });

  it("writes to a path, naming the file after it", async () => {
    const fake = fakeHost({ canExportToPath: true });
    await exportVideo.run(fake.host, {
      destination: "path",
      path: "C:\\renders\\final.mp4",
      startBeats: 0,
      endBeats: 8,
    });
    const request = fake.exports[0];
    assert.equal(request?.path, "C:\\renders\\final.mp4");
    assert.match(request?.fileName ?? "", /^final\./);
    assert.deepEqual(request?.range, { inQ: 0, outQ: 8 });
  });

  it("requires both range ends or neither", async () => {
    const fake = fakeHost();
    await rejectsWith(
      exportVideo.run(fake.host, { startBeats: 4 }),
      "invalid_input",
      /Pass both "startBeats" and "endBeats"/,
    );
    await rejectsWith(
      exportVideo.run(fake.host, { endBeats: 4 }),
      "invalid_input",
      /Pass both "startBeats" and "endBeats"/,
    );
  });

  it("requires the range to end after it starts", async () => {
    const fake = fakeHost();
    await rejectsWith(
      exportVideo.run(fake.host, { startBeats: 4, endBeats: 4 }),
      "invalid_input",
      /"endBeats" must be after "startBeats"/,
    );
  });

  it("reports a failed export", async () => {
    const fake = fakeHost({
      exportOutcome: { kind: "failed", message: "Encoder crashed." },
    });
    await rejectsWith(
      exportVideo.run(fake.host, { fileName: "x" }),
      "failed",
      /^Encoder crashed\.$/,
    );
  });

  it("reports a canceled export", async () => {
    const fake = fakeHost({ exportOutcome: { kind: "canceled" } });
    await rejectsWith(
      exportVideo.run(fake.host, { fileName: "x" }),
      "failed",
      /^The export was canceled\.$/,
    );
  });
});
