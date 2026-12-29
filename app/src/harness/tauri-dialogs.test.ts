import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ServerMediaRef } from "../session.ts";
import { MEDIA_EXTENSIONS } from "./media-extensions.ts";
import { createTauriDialogs } from "./tauri-dialogs.ts";
import type { TauriInvoke } from "./tauri-media-ref.ts";

type Call = { command: string; args?: Record<string, unknown> };

// Dialogs backed by a fake native process that answers each command from
// `answers` and records what the webview asked for.
function dialogsWith(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return answers[command];
  }) as TauriInvoke;
  const toMediaRef = (path: string): ServerMediaRef => ({
    id: path,
    path,
    name: path,
    url: `asset://${path}`,
    exists: true,
  });
  const dialog = {} as Parameters<typeof createTauriDialogs>[0]["dialog"];
  return {
    calls,
    dialogs: createTauriDialogs({ dialog, invoke, toMediaRef }),
  };
}

describe("Tauri file dialogs", () => {
  it("opens the session the native process picked and granted", async () => {
    const { calls, dialogs } = dialogsWith({
      pick_session: "/Users/me/show.zvd",
    });

    assert.deepEqual(await dialogs.pickSession(), {
      kind: "path",
      path: "/Users/me/show.zvd",
      name: "show.zvd",
    });
    assert.deepEqual(calls, [{ command: "pick_session", args: undefined }]);
  });

  it("returns null when a dialog is canceled", async () => {
    const { dialogs } = dialogsWith({});

    assert.equal(await dialogs.pickSession(), null);
    assert.equal(await dialogs.pickMedia(), null);
    assert.equal(await dialogs.pickMediaFolder?.(), null);
    assert.equal(await dialogs.prepareSave("a.mp4"), null);
  });

  it("picks one or many media files", async () => {
    const { calls, dialogs } = dialogsWith({
      pick_media: ["/a.mp4", "/b.wav"],
    });

    const picked = await dialogs.pickMedia({ multiple: false });
    assert.equal(picked?.kind, "refs");
    assert.deepEqual(
      picked?.kind === "refs" ? picked.refs.map((ref) => ref.path) : [],
      ["/a.mp4", "/b.wav"],
    );
    await dialogs.pickMedia();
    assert.deepEqual(
      calls.map(({ args }) => args),
      [{ multiple: false }, { multiple: true }],
    );
  });

  it("lists the media in the folder the native process granted", async () => {
    const { calls, dialogs } = dialogsWith({
      pick_media_folder: "/Footage",
      list_media_files: ["/Footage/a.mov"],
    });

    const picked = await dialogs.pickMediaFolder?.();
    assert.deepEqual(
      picked?.kind === "refs" ? picked.refs.map((ref) => ref.path) : [],
      ["/Footage/a.mov"],
    );
    assert.deepEqual(calls[1], {
      command: "list_media_files",
      args: { root: "/Footage", extensions: MEDIA_EXTENSIONS },
    });
  });

  it("asks the native process where to save, with the export filter", async () => {
    const { calls, dialogs } = dialogsWith({
      pick_save_path: "/Exports/a.mp4",
    });

    assert.deepEqual(
      await dialogs.prepareSave("a.mp4", {
        description: "MPEG-4 video",
        extensions: [".mp4"],
      }),
      { kind: "native-path", filename: "a.mp4", path: "/Exports/a.mp4" },
    );
    await dialogs.prepareSave("b.zvd");
    assert.deepEqual(
      calls.map(({ args }) => args),
      [
        {
          defaultName: "a.mp4",
          filter: { name: "MPEG-4 video", extensions: ["mp4"] },
        },
        { defaultName: "b.zvd", filter: null },
      ],
    );
  });
});
