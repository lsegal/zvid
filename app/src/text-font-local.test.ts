import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";

// The Tauri core module only works inside the desktop app's webview. This
// stand-in forwards to `globalThis.fakeTauri`, set per test; without it, it
// behaves like the web app, where `isTauri()` is false.
const FAKE_TAURI_CORE = [
  "export const isTauri = () => globalThis.fakeTauri?.isTauri ?? false;",
  "export const invoke = (...args) => globalThis.fakeTauri.invoke(...args);",
].join("\n");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@tauri-apps/api/core") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_TAURI_CORE)}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { canQueryLocalFonts, queryLocalFontFamilies } = await import(
  "./text-font-local.ts"
);

type FakeTauri = {
  isTauri: boolean;
  invoke(command: string): Promise<unknown>;
};

const globals = globalThis as unknown as {
  fakeTauri?: FakeTauri;
  window?: unknown;
};

afterEach(() => {
  delete globals.fakeTauri;
  delete globals.window;
});

describe("local font sources from the environment", () => {
  it("finds no sources outside a browser window", async () => {
    assert.equal(canQueryLocalFonts(), false);
    assert.deepEqual(await queryLocalFontFamilies(), []);
  });

  it("finds no sources in a web browser without the Local Font Access API", async () => {
    globals.window = {};
    assert.equal(canQueryLocalFonts(), false);
    assert.deepEqual(await queryLocalFontFamilies(), []);
  });

  it("queries the Local Font Access API with the window as receiver", async () => {
    const receivers: unknown[] = [];
    const window = {
      queryLocalFonts(this: unknown) {
        receivers.push(this);
        return Promise.resolve([
          { family: "Zapfino" },
          { family: "Arial" },
          { family: "Arial" },
        ]);
      },
    };
    globals.window = window;
    assert.equal(canQueryLocalFonts(), true);
    assert.deepEqual(await queryLocalFontFamilies(), ["Arial", "Zapfino"]);
    assert.deepEqual(receivers, [window]);
  });

  it("lists font families through the desktop app's native command", async () => {
    const commands: string[] = [];
    globals.window = {};
    globals.fakeTauri = {
      isTauri: true,
      invoke: async (command) => {
        commands.push(command);
        return ["Menlo", "Helvetica", "Menlo"];
      },
    };
    assert.equal(canQueryLocalFonts(), true);
    assert.deepEqual(await queryLocalFontFamilies(), ["Helvetica", "Menlo"]);
    assert.deepEqual(commands, ["list_font_families"]);
  });

  it("prefers the Local Font Access API over the native command", async () => {
    globals.window = {
      queryLocalFonts: async () => [{ family: "Georgia" }],
    };
    globals.fakeTauri = {
      isTauri: true,
      invoke: async () => assert.fail("native command should not run"),
    };
    assert.deepEqual(await queryLocalFontFamilies(), ["Georgia"]);
  });
});

describe("explicit local font sources", () => {
  it("reports whether any source is available", () => {
    assert.equal(canQueryLocalFonts({}), false);
    assert.equal(
      canQueryLocalFonts({ listNativeFontFamilies: async () => [] }),
      true,
    );
  });
});
