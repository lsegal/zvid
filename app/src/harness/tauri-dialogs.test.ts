import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it, mock } from "node:test";
import type { ServerMediaRef } from "../session.ts";
import { MEDIA_EXTENSIONS } from "./media-extensions.ts";
import { createTauriDialogs } from "./tauri-dialogs.ts";
import type { TauriInvoke } from "./tauri-media-ref.ts";

// `@tauri-apps/api/window` only works inside the desktop app's webview. This
// stand-in forwards to `globalThis.fakeTauriWindow`, set per test.
const FAKE_WINDOW_MODULE =
  "export const getCurrentWindow = () => globalThis.fakeTauriWindow.getCurrentWindow();";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@tauri-apps/api/window") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_WINDOW_MODULE)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

type CloseRequestedEvent = { preventDefault(): void };
type CloseHandler = (event: CloseRequestedEvent) => Promise<void>;
type FakeTauriWindow = { getCurrentWindow(): unknown };

const globals = globalThis as unknown as { fakeTauriWindow?: FakeTauriWindow };

afterEach(() => {
  delete globals.fakeTauriWindow;
  mock.restoreAll();
});

function guardClose(
  dialogs: ReturnType<typeof createTauriDialogs>,
  message: string,
) {
  assert.ok(dialogs.guardWindowClose);
  return dialogs.guardWindowClose(message);
}

// Lets the dynamic import and the listener registration settle.
async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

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

describe("Tauri window-close guard", () => {
  // A desktop window whose close-request listener the test can fire, and a
  // native confirm dialog that answers `accept`.
  function guardedWindow({ accept = false } = {}) {
    const asked: { message: string; options: unknown }[] = [];
    const stopped: string[] = [];
    let handler: CloseHandler | undefined;
    globals.fakeTauriWindow = {
      getCurrentWindow: () => ({
        onCloseRequested: async (listener: CloseHandler) => {
          handler = listener;
          return () => stopped.push("unlisten");
        },
      }),
    };
    const dialog = {
      ask: async (message: string, options: unknown) => {
        asked.push({ message, options });
        return accept;
      },
    } as unknown as Parameters<typeof createTauriDialogs>[0]["dialog"];
    const dialogs = createTauriDialogs({
      dialog,
      invoke: (async () => null) as TauriInvoke,
      toMediaRef: () => {
        throw new Error("unused");
      },
    });
    return {
      asked,
      stopped,
      dialogs,
      async requestClose() {
        assert.ok(handler, "close listener registered");
        let prevented = false;
        await handler({
          preventDefault: () => {
            prevented = true;
          },
        });
        return prevented;
      },
    };
  }

  it("keeps the window open when the user declines to close", async () => {
    const desktop = guardedWindow({ accept: false });
    const dispose = guardClose(desktop.dialogs, "Export running");
    await settle();

    assert.equal(await desktop.requestClose(), true);
    assert.deepEqual(desktop.asked, [
      {
        message: "Export running",
        options: { title: "Export in progress", kind: "warning" },
      },
    ]);
    dispose();
    assert.deepEqual(desktop.stopped, ["unlisten"]);
  });

  it("lets the window close when the user confirms", async () => {
    const desktop = guardedWindow({ accept: true });
    const dispose = guardClose(desktop.dialogs, "Export running");
    await settle();

    assert.equal(await desktop.requestClose(), false);
    dispose();
  });

  it("stops listening when disposed before the listener is registered", async () => {
    const desktop = guardedWindow();
    const dispose = guardClose(desktop.dialogs, "Export running");
    dispose();
    assert.deepEqual(desktop.stopped, []);
    await settle();

    assert.deepEqual(desktop.stopped, ["unlisten"]);
  });

  it("warns when the close guard cannot be installed", async () => {
    const failure = new Error("no window");
    globals.fakeTauriWindow = {
      getCurrentWindow: () => {
        throw failure;
      },
    };
    const warn = mock.method(console, "warn", () => {});
    const { dialogs } = dialogsWith({});
    const dispose = guardClose(dialogs, "Export running");
    await settle();

    assert.deepEqual(warn.mock.calls[0]?.arguments, [
      "Cannot guard closing the window.",
      failure,
    ]);
    dispose();
  });
});
