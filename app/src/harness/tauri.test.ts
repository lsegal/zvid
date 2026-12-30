import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { MediaItem } from "../media.ts";
import type { ExportRequest, Harness, SaveTarget } from "./contracts.ts";

// The Tauri modules only work inside the desktop app's webview. These
// stand-ins forward to `globalThis.fakeTauri`, set per test.
const FAKE_MODULES: Record<string, string> = {
  "@tauri-apps/api/core": `
    const fake = () => globalThis.fakeTauri;
    export const isTauri = () => fake().isTauri;
    export const invoke = (...args) => fake().invoke(...args);
    export const convertFileSrc = (path) => "asset://localhost" + path;
  `,
  "@tauri-apps/api/path": `
    export const documentDir = async () => "/Users/me/Documents";
  `,
  "@tauri-apps/plugin-dialog": "export const ask = async () => true;",
  "@tauri-apps/plugin-opener": `
    export const revealItemInDir = (...args) =>
      globalThis.fakeTauri.revealItemInDir(...args);
  `,
};

// The video exporter and the frame thumbnailer need a real browser, so
// `tauri.ts` gets stand-ins that record what it hands them. Exporting hands
// each test's save targets to the save callback the harness passes in.
const FAKE_SIBLINGS: Record<string, string> = {
  "./export": `
    export async function exportVideo(request, save) {
      const fake = globalThis.fakeTauri;
      fake.exportRequests.push(request);
      const methods = [];
      for (const target of fake.exportTargets) {
        methods.push(await save(fake.exportBlob, target));
      }
      return { methods };
    }
  `,
  "./web-media": `
    export async function generateThumbnailFromUrlAtTime(...args) {
      globalThis.fakeTauri.thumbnails.push(args);
      return "data:image/png;base64,thumb";
    }
  `,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fakeModule = FAKE_MODULES[specifier];
    const fakeSibling = context.parentURL?.endsWith("/harness/tauri.ts")
      ? FAKE_SIBLINGS[specifier]
      : undefined;
    const source = fakeModule ?? fakeSibling;
    if (source !== undefined) {
      return {
        url: `data:text/javascript,${encodeURIComponent(source)}`,
        shortCircuit: true,
      };
    }
    // The harness imports its siblings without an extension, as Vite
    // allows.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}/index.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { maybeCreateTauriHarness } = await import("./tauri.ts");

type Call = { command: string; args?: Record<string, unknown> };

type FakeTauri = {
  isTauri: boolean;
  calls: Call[];
  answers: Record<string, unknown>;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  revealed: string[];
  revealItemInDir(path: string): Promise<void>;
  exportRequests: unknown[];
  exportTargets: SaveTarget[];
  exportBlob: Blob;
  thumbnails: unknown[][];
};

const globals = globalThis as unknown as { fakeTauri?: FakeTauri };

function installFakeTauri(isTauri = true): FakeTauri {
  const fake: FakeTauri = {
    isTauri,
    calls: [],
    answers: {},
    async invoke(command, args) {
      fake.calls.push({ command, args });
      const answer = fake.answers[command];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    revealed: [],
    async revealItemInDir(path) {
      fake.revealed.push(path);
    },
    exportRequests: [],
    exportTargets: [],
    exportBlob: new Blob([new Uint8Array([7, 8, 9])]),
    thumbnails: [],
  };
  globals.fakeTauri = fake;
  return fake;
}

type BaseCall = { method: string; args: unknown[] };

// The web harness the desktop one falls back to, recording each call.
function fakeBase() {
  const calls: BaseCall[] = [];
  const record =
    (method: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return typeof result === "function" ? result(...args) : result;
    };
  const base = {
    id: "web",
    label: "Web",
    capabilities: { "browser-dialogs": true },
    pickSession: record("pickSession", null),
    pickMedia: record("pickMedia", null),
    prepareSave: record("prepareSave", null),
    openSession: record("openSession", { sessionName: "from-base" }),
    analyzeMedia: record("analyzeMedia", () => [
      { id: "a", name: "a.mp4" },
      { id: "b", name: "b.mp4" },
    ]),
    readMediaBlob: record("readMediaBlob", new Blob(["base"])),
    saveBlob: record("saveBlob", "download"),
    exportVideo: record("exportVideo", null),
  } as unknown as Harness;
  return { base, calls };
}

async function createHarness() {
  const { base, calls } = fakeBase();
  const harness = await maybeCreateTauriHarness(base);
  assert.ok(harness);
  return { harness, baseCalls: calls };
}

const nativeTarget: SaveTarget = {
  kind: "native-path",
  filename: "export.mp4",
  path: "/Users/me/Movies/export.mp4",
};
const downloadTarget: SaveTarget = { kind: "download", filename: "out.mp4" };

let fake: FakeTauri;

beforeEach(() => {
  fake = installFakeTauri();
});

afterEach(() => {
  delete globals.fakeTauri;
});

describe("maybeCreateTauriHarness", () => {
  it("returns null outside the desktop app", async () => {
    installFakeTauri(false);
    assert.equal(await maybeCreateTauriHarness(fakeBase().base), null);
  });

  it("returns null when the Tauri modules fail", async () => {
    delete globals.fakeTauri;
    assert.equal(await maybeCreateTauriHarness(fakeBase().base), null);
  });

  it("adds the desktop capabilities to the base harness", async () => {
    const { harness } = await createHarness();

    assert.equal(harness.id, "tauri");
    assert.equal(harness.label, "Tauri");
    assert.deepEqual(harness.capabilities, {
      "browser-dialogs": true,
      "native-dialogs": true,
      "session-paths": true,
      "asset-urls": true,
      "native-blob-write": true,
      "reveal-saved-file": true,
    });
    assert.equal(typeof harness.pickSession, "function");
    assert.equal(typeof harness.prepareSave, "function");
  });
});

describe("Tauri harness sessions", () => {
  it("leaves sessions picked as files to the base harness", async () => {
    const { harness, baseCalls } = await createHarness();
    const selection = {
      kind: "file",
      file: new File(["{}"], "show.zvd"),
    } as unknown as Parameters<Harness["openSession"]>[0];

    assert.deepEqual(await harness.openSession(selection), {
      sessionName: "from-base",
    });
    assert.deepEqual(baseCalls, [{ method: "openSession", args: [selection] }]);
    assert.deepEqual(fake.calls, []);
  });

  it("opens sessions at a path through the native process", async () => {
    const { harness, baseCalls } = await createHarness();
    fake.answers.read_file_prefix = new Error("permission denied");

    await assert.rejects(
      harness.openSession({
        kind: "path",
        path: "/Users/me/show.json",
        name: "show.json",
      }),
      /permission denied/,
    );
    assert.deepEqual(fake.calls, [
      {
        command: "read_file_prefix",
        args: { path: "/Users/me/show.json", length: 2 },
      },
    ]);
    assert.deepEqual(baseCalls, []);
  });
});

describe("Tauri harness media", () => {
  it("analyzes picked files with the base harness unchanged", async () => {
    const { harness, baseCalls } = await createHarness();
    const selection = {
      kind: "files",
      files: [],
    } as unknown as Parameters<Harness["analyzeMedia"]>[0];

    const items = await harness.analyzeMedia(selection, [], 3);

    assert.deepEqual(items, [
      { id: "a", name: "a.mp4" },
      { id: "b", name: "b.mp4" },
    ]);
    assert.deepEqual(baseCalls, [
      { method: "analyzeMedia", args: [selection, [], 3] },
    ]);
  });

  it("marks media on disk offline when its file is missing", async () => {
    const { harness, baseCalls } = await createHarness();
    const selection = {
      kind: "refs",
      refs: [{ exists: true }, { exists: false }],
    } as unknown as Parameters<Harness["analyzeMedia"]>[0];

    const items = await harness.analyzeMedia(selection, [], 0);

    assert.deepEqual(
      items.map((item) => [item.id, item.availability]),
      [
        ["a", "ready"],
        ["b", "offline"],
      ],
    );
    assert.deepEqual(baseCalls, [
      { method: "analyzeMedia", args: [selection, [], 0] },
    ]);
  });

  it("reads media with a path on disk through the native process", async () => {
    const { harness, baseCalls } = await createHarness();
    fake.answers.read_file_bytes = [1, 2, 3];

    const blob = await harness.readMediaBlob({
      id: "clip",
      name: "clip.mp4",
      previewUrl: "asset://localhost/Users/me/clip.mp4",
      sourcePath: "/Users/me/clip.mp4",
    });

    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3]);
    assert.deepEqual(fake.calls, [
      { command: "read_file_bytes", args: { path: "/Users/me/clip.mp4" } },
    ]);
    assert.deepEqual(baseCalls, []);
  });

  it("reads unpacked archive media and pathless media from the base harness", async () => {
    const { harness, baseCalls } = await createHarness();
    const unpacked = {
      id: "clip",
      name: "clip.mp4",
      previewUrl: "blob:zvid/clip",
      sourcePath: "/Users/me/clip.mp4",
    };
    const pathless = { id: "web", name: "web.mp4", previewUrl: "blob:x" };

    assert.equal(await (await harness.readMediaBlob(unpacked)).text(), "base");
    assert.equal(await (await harness.readMediaBlob(pathless)).text(), "base");
    assert.deepEqual(baseCalls, [
      { method: "readMediaBlob", args: [unpacked] },
      { method: "readMediaBlob", args: [pathless] },
    ]);
    assert.deepEqual(fake.calls, []);
  });

  it("makes thumbnails from the media's preview URL, only for video", async () => {
    const { harness } = await createHarness();
    assert.ok(harness.generateThumbnailAtTime);
    const video = {
      hasVideo: true,
      previewUrl: "asset://localhost/clip.mp4",
    } as MediaItem;
    const audio = { hasVideo: false, previewUrl: "asset://a.wav" } as MediaItem;
    const size = { width: 96, height: 54 };

    assert.equal(
      await harness.generateThumbnailAtTime(video, 1.5, size),
      "data:image/png;base64,thumb",
    );
    assert.equal(await harness.generateThumbnailAtTime(audio, 1.5), undefined);
    assert.deepEqual(fake.thumbnails, [
      ["asset://localhost/clip.mp4", 1.5, size],
    ]);
  });
});

describe("Tauri harness saving", () => {
  it("writes blobs to a native path through the native process", async () => {
    const { harness, baseCalls } = await createHarness();

    const method = await harness.saveBlob(
      new Blob([new Uint8Array([4, 5])]),
      nativeTarget,
    );

    assert.equal(method, "native-path");
    assert.deepEqual(fake.calls, [
      {
        command: "write_file_bytes",
        args: { path: "/Users/me/Movies/export.mp4", bytes: [4, 5] },
      },
    ]);
    assert.deepEqual(baseCalls, []);
  });

  it("saves to other targets with the base harness", async () => {
    const { harness, baseCalls } = await createHarness();
    const blob = new Blob(["x"]);

    assert.equal(await harness.saveBlob(blob, downloadTarget), "download");
    assert.deepEqual(baseCalls, [
      { method: "saveBlob", args: [blob, downloadTarget] },
    ]);
    assert.deepEqual(fake.calls, []);
  });

  it("reveals files saved to a native path", async () => {
    const { harness } = await createHarness();
    assert.ok(harness.revealSavedFile);

    await harness.revealSavedFile(nativeTarget);

    assert.deepEqual(fake.revealed, ["/Users/me/Movies/export.mp4"]);
  });

  it("refuses to reveal a save with no path", async () => {
    const { harness } = await createHarness();
    assert.ok(harness.revealSavedFile);

    await assert.rejects(
      harness.revealSavedFile(downloadTarget),
      /Cannot reveal out\.mp4: it has no path\./,
    );
    assert.deepEqual(fake.revealed, []);
  });

  it("exports video, writing native-path saves through the native process", async () => {
    const { harness, baseCalls } = await createHarness();
    fake.exportTargets = [nativeTarget, downloadTarget];
    const request = { filename: "export.mp4" } as unknown as ExportRequest;

    const result = (await harness.exportVideo(request)) as unknown as {
      methods: string[];
    };

    assert.deepEqual(fake.exportRequests, [request]);
    assert.deepEqual(result.methods, ["native-path", "download"]);
    assert.deepEqual(fake.calls, [
      {
        command: "write_file_bytes",
        args: { path: "/Users/me/Movies/export.mp4", bytes: [7, 8, 9] },
      },
    ]);
    assert.deepEqual(baseCalls, [
      { method: "saveBlob", args: [fake.exportBlob, downloadTarget] },
    ]);
  });
});
