import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";
import {
  checkForDesktopUpdate,
  type DesktopUpdate,
  type DesktopUpdaterDeps,
} from "./desktop-updater.ts";

// The Tauri modules only work inside the desktop app's webview. These
// stand-ins forward to `globalThis.fakeTauri`, set per test; without it they
// behave like the web app, where `isTauri()` is false.
const FAKE_TAURI_MODULES: Record<string, string> = {
  "@tauri-apps/api/core":
    "export const isTauri = () => globalThis.fakeTauri?.isTauri ?? false;",
  "@tauri-apps/plugin-updater":
    "export const check = (...args) => globalThis.fakeTauri.check(...args);",
  "@tauri-apps/plugin-dialog":
    "export const ask = (...args) => globalThis.fakeTauri.ask(...args);",
  "@tauri-apps/plugin-process":
    "export const relaunch = (...args) => globalThis.fakeTauri.relaunch(...args);",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = FAKE_TAURI_MODULES[specifier];
    if (source !== undefined) {
      return {
        url: `data:text/javascript,${encodeURIComponent(source)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

type FakeTauri = {
  isTauri: boolean;
  check(): Promise<DesktopUpdate | null>;
  ask(message: string, options: unknown): Promise<boolean>;
  relaunch(): Promise<void>;
};

const globals = globalThis as unknown as { fakeTauri?: FakeTauri };

afterEach(() => {
  delete globals.fakeTauri;
});

function fakeUpdater({
  update = null as DesktopUpdate | null,
  checkError = null as Error | null,
  accept = true,
} = {}) {
  const calls: string[] = [];
  const deps: DesktopUpdaterDeps = {
    check: async () => {
      calls.push("check");
      if (checkError) throw checkError;
      return update;
    },
    ask: async (message) => {
      calls.push(`ask: ${message}`);
      return accept;
    },
    relaunch: async () => {
      calls.push("relaunch");
    },
  };
  return { calls, deps };
}

function fakeUpdate(installError: Error | null = null) {
  const update = {
    version: "0.0.42",
    installs: 0,
    async downloadAndInstall() {
      update.installs += 1;
      if (installError) throw installError;
    },
  };
  return update;
}

describe("checkForDesktopUpdate", () => {
  it("does nothing outside the desktop app", async () => {
    assert.equal(await checkForDesktopUpdate({ interactive: true }), null);
  });

  it("installs an accepted update, then relaunches", async () => {
    const update = fakeUpdate();
    const { calls, deps } = fakeUpdater({ update });
    const statuses: string[] = [];

    const result = await checkForDesktopUpdate({
      interactive: false,
      onStatus: (message) => statuses.push(message),
      deps,
    });

    assert.equal(result, "installed");
    assert.equal(update.installs, 1);
    assert.deepEqual(calls, [
      "check",
      "ask: zvid 0.0.42 is available. Install it and relaunch zvid now?",
      "relaunch",
    ]);
    assert.deepEqual(statuses, ["Installing zvid 0.0.42…"]);
  });

  it("leaves a declined update uninstalled", async () => {
    const update = fakeUpdate();
    const { calls, deps } = fakeUpdater({ update, accept: false });

    assert.equal(
      await checkForDesktopUpdate({ interactive: true, deps }),
      "declined",
    );
    assert.equal(update.installs, 0);
    assert.ok(!calls.includes("relaunch"));
  });

  it("doesn't relaunch when installing fails, such as a bad signature", async () => {
    const update = fakeUpdate(new Error("signature verification failed"));
    const { calls, deps } = fakeUpdater({ update });
    const statuses: string[] = [];

    const result = await checkForDesktopUpdate({
      interactive: false,
      onStatus: (message) => statuses.push(message),
      deps,
    });

    assert.equal(result, "failed");
    assert.ok(!calls.includes("relaunch"));
    assert.deepEqual(statuses, [
      "Installing zvid 0.0.42…",
      "Couldn't install zvid 0.0.42.",
    ]);
  });

  it("reports no update and check failures only when asked from the menu", async () => {
    for (const [options, result, status] of [
      [{}, "up-to-date", "zvid is up to date."],
      [
        { checkError: new Error("offline") },
        "failed",
        "Couldn't check for updates. Try again later.",
      ],
    ] as const) {
      for (const interactive of [false, true]) {
        const { deps } = fakeUpdater(options);
        const statuses: string[] = [];
        assert.equal(
          await checkForDesktopUpdate({
            interactive,
            onStatus: (message) => statuses.push(message),
            deps,
          }),
          result,
        );
        assert.deepEqual(statuses, interactive ? [status] : []);
      }
    }
  });

  it("uses the Tauri updater, dialog, and relaunch inside the desktop app", async () => {
    const update = fakeUpdate();
    const calls: unknown[][] = [];
    globals.fakeTauri = {
      isTauri: true,
      check: async () => {
        calls.push(["check"]);
        return update;
      },
      ask: async (message, options) => {
        calls.push(["ask", message, options]);
        return true;
      },
      relaunch: async () => {
        calls.push(["relaunch"]);
      },
    };

    assert.equal(
      await checkForDesktopUpdate({ interactive: true }),
      "installed",
    );
    assert.equal(update.installs, 1);
    assert.deepEqual(calls, [
      ["check"],
      [
        "ask",
        "zvid 0.0.42 is available. Install it and relaunch zvid now?",
        {
          title: "Update zvid",
          kind: "info",
          okLabel: "Install and Relaunch",
          cancelLabel: "Later",
        },
      ],
      ["relaunch"],
    ]);
  });
});
