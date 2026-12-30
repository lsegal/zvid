import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { writeProjectArchive } from "../project-archive.ts";
import type { ProjectSession } from "../session.ts";
import { createToMediaRef, type TauriInvoke } from "./tauri-media-ref.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    // The opener imports its siblings without an extension, as Vite allows.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createTauriSessionOpener } = await import("./tauri-sessions.ts");

type Call = { command: string; args?: Record<string, unknown> };
type Answer = unknown | ((args: Record<string, unknown>) => unknown);

// Stands in for the asset protocol's URL for a path: a text body that no
// media probe can read, so probing fails at once and the opener must still
// open the session.
const convertFileSrc = (path: string) =>
  `data:text/plain,${encodeURIComponent(path)}`;

// An opener backed by a fake native process that answers each command from
// `answers` (a value, or a function of the command's arguments) and records
// what the webview asked for.
function openerWith(
  answers: Record<string, Answer>,
  documentDir: () => Promise<string> = async () => "/docs",
) {
  const calls: Call[] = [];
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    const answer = answers[command];
    return typeof answer === "function" ? answer(args ?? {}) : answer;
  }) as TauriInvoke;
  return {
    calls,
    open: createTauriSessionOpener({
      invoke,
      convertFileSrc,
      documentDir,
      toMediaRef: createToMediaRef(convertFileSrc),
    }),
  };
}

const FORMATTED_TIMELINE = { fps: 30, canvasWidth: 1920, canvasHeight: 1080 };

describe("createTauriSessionOpener", () => {
  it("opens a bare session through open_session with asset URLs for found media", async () => {
    const session = {
      timeline: FORMATTED_TIMELINE,
      clips: [{ id: "a", filePath: "/media/take.mp4" }],
    } as unknown as ProjectSession;
    const { calls, open } = openerWith({
      read_file_prefix: [0x7b, 0x22],
      open_session: {
        sessionName: "show.lvp",
        sessionPath: "/shows/show.lvp",
        session,
        mediaRefs: [
          { id: "1", path: "/media/take.mp4", name: "take.mp4", exists: true },
          { id: "2", path: "/media/gone.mp4", name: "gone.mp4", exists: false },
        ],
      },
    });

    const opened = await open("/shows/show.lvp");

    assert.deepEqual(calls, [
      {
        command: "read_file_prefix",
        args: { path: "/shows/show.lvp", length: 2 },
      },
      { command: "open_session", args: { sessionPath: "/shows/show.lvp" } },
    ]);
    assert.equal(opened.sessionName, "show.lvp");
    assert.equal(opened.sessionPath, "/shows/show.lvp");
    // A session with its own format is returned as saved.
    assert.equal(opened.session, session);
    assert.deepEqual(
      opened.mediaRefs.map((ref) => [ref.path, ref.url, ref.exists]),
      [
        ["/media/take.mp4", convertFileSrc("/media/take.mp4"), true],
        ["/media/gone.mp4", "", false],
      ],
    );
  });

  it("still opens a bare session lacking a format when its media cannot be probed", async () => {
    const { open } = openerWith({
      read_file_prefix: [0x7b, 0x22],
      open_session: {
        sessionName: "old.lvp",
        session: { timeline: { fps: 24 }, clips: [] },
        mediaRefs: [
          { id: "1", path: "/media/take.mp4", name: "take.mp4", exists: true },
        ],
      },
    });

    const opened = await open("/shows/old.lvp");

    // The saved rate stays and nothing invents a canvas size.
    assert.deepEqual(opened.session.timeline, { fps: 24 });
    assert.equal(opened.mediaRefs[0]?.exists, true);
  });

  it("opens a project archive and looks up media it does not bundle on disk", async () => {
    const project = {
      timeline: FORMATTED_TIMELINE,
      clips: [
        { id: "a", filePath: "media/take.mp4" },
        { id: "b", filePath: "/elsewhere/found.mov" },
        { id: "c", filePath: "/elsewhere/lost.mov" },
      ],
    } as unknown as ProjectSession;
    const blob = await writeProjectArchive({
      project,
      media: [{ path: "media/take.mp4", blob: new Blob(["take"]) }],
    });
    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
    const { calls, open } = openerWith({
      read_file_bytes: bytes,
      resolve_session_media: ({ paths }: Record<string, unknown>) =>
        (paths as string[]).map((path) => path === "/elsewhere/found.mov"),
    });

    const opened = await open("/shows/Set.zvd");

    // An archive is read whole, never sniffed as a Live set.
    assert.deepEqual(
      calls.map((call) => call.command),
      ["read_file_bytes", "resolve_session_media"],
    );
    assert.deepEqual(calls[1]?.args, {
      sessionPath: "/shows/Set.zvd",
      paths: ["/elsewhere/found.mov", "/elsewhere/lost.mov"],
    });
    assert.equal(opened.sessionName, "Set.zvd");
    assert.equal(opened.sessionPath, "/shows/Set.zvd");
    assert.deepEqual(opened.session, project);
    const byPath = new Map(opened.mediaRefs.map((ref) => [ref.path, ref]));
    assert.equal(byPath.get("media/take.mp4")?.exists, true);
    assert.match(byPath.get("media/take.mp4")?.url ?? "", /^blob:/);
    assert.deepEqual(byPath.get("/elsewhere/found.mov"), {
      ...createToMediaRef(convertFileSrc)("/elsewhere/found.mov"),
    });
    assert.equal(byPath.get("/elsewhere/lost.mov")?.exists, false);
  });

  it("does not ask the native process about media when an archive bundles all of it", async () => {
    const project = {
      timeline: FORMATTED_TIMELINE,
      clips: [{ id: "a", filePath: "media/take.mp4" }],
    } as unknown as ProjectSession;
    const blob = await writeProjectArchive({
      project,
      media: [{ path: "media/take.mp4", blob: new Blob(["take"]) }],
    });
    const { calls, open } = openerWith({
      read_file_bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
    });

    const opened = await open("/shows/Bundled.ZVD");

    assert.deepEqual(
      calls.map((call) => call.command),
      ["read_file_bytes"],
    );
    assert.deepEqual(
      opened.mediaRefs.map((ref) => [ref.path, ref.exists]),
      [["media/take.mp4", true]],
    );
  });

  describe("Live sets", () => {
    const alsBytes = Array.from(
      readFileSync(
        new URL("../../test/fixtures/als/dogfood3.als", import.meta.url),
      ),
    );
    const alsPath = "/sets/dogfood3 Project/dogfood3.als";
    const audioPath = "/sets/dogfood3 Project/dogfood3.wav";
    const missing = "video-12-13-23-20-19-23-2.mp4";

    // A native process for dogfood3.als whose recordings, but one, sit in
    // the project's sibling Recorded folder.
    function alsAnswers(hasMixdown: boolean) {
      return {
        read_file_prefix: alsBytes.slice(0, 2),
        read_file_bytes: alsBytes,
        resolve_session_media: ({ paths }: Record<string, unknown>) =>
          (paths as string[]).map((path) =>
            path === audioPath
              ? hasMixdown
              : path.startsWith("/sets/Recorded/video-") &&
                !path.endsWith(missing),
          ),
      };
    }

    it("imports the set with its mixdown and locates its recordings", async () => {
      const { calls, open } = openerWith(alsAnswers(true));

      const opened = await open(alsPath);

      assert.deepEqual(
        calls.map((call) => call.command),
        [
          "read_file_prefix",
          "read_file_bytes",
          "resolve_session_media",
          "resolve_session_media",
        ],
      );
      assert.deepEqual(calls[2]?.args, {
        sessionPath: alsPath,
        paths: [audioPath],
      });
      // Every candidate is checked in one batch, including Documents.
      const candidates = calls[3]?.args?.paths as string[];
      assert.ok(candidates.some((path) => path.startsWith("/sets/Recorded/")));
      assert.ok(
        candidates.some((path) => path.startsWith("/docs/Layers/Recorded/")),
      );

      assert.equal(opened.sessionName, "dogfood3.als");
      // Saves go to the sibling project, never back to the set.
      assert.equal(opened.sessionPath, "/sets/dogfood3 Project/dogfood3.zvd");
      assert.equal(opened.session.audioFilename, audioPath);
      assert.deepEqual(
        opened.session.clips?.map((clip) => clip.filePath),
        [
          "/sets/Recorded/video-12-13-23-21-6-51-0.mp4",
          "/sets/Recorded/video-12-13-23-20-15-14-1.mp4",
          missing,
        ],
      );
      const byPath = new Map(opened.mediaRefs.map((ref) => [ref.path, ref]));
      assert.deepEqual(
        byPath.get(audioPath),
        createToMediaRef(convertFileSrc)(audioPath),
      );
      assert.deepEqual(
        byPath.get("/sets/Recorded/video-12-13-23-21-6-51-0.mp4"),
        createToMediaRef(convertFileSrc)(
          "/sets/Recorded/video-12-13-23-21-6-51-0.mp4",
        ),
      );
      assert.deepEqual(byPath.get(missing), {
        ...createToMediaRef(convertFileSrc)(missing),
        url: "",
        exists: false,
      });
      assert.equal(opened.alsImport?.tracks, 3);
      assert.deepEqual(opened.alsImport?.missingMedia, [missing]);
    });

    it("opens without main audio when there is no mixdown or Documents folder", async () => {
      const { calls, open } = openerWith(alsAnswers(false), () =>
        Promise.reject(new Error("no Documents")),
      );

      const opened = await open(alsPath);

      assert.equal(opened.session.audioFilename, undefined);
      assert.equal(
        opened.mediaRefs.some((ref) => ref.path === audioPath),
        false,
      );
      const candidates = calls[3]?.args?.paths as string[];
      assert.equal(
        candidates.some((path) => path.includes("/Layers/Recorded/")),
        false,
      );
      assert.deepEqual(opened.alsImport?.missingMedia, [missing]);
    });
  });
});
