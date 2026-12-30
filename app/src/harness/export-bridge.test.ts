import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, describe, it } from "node:test";

type FakeBridge = {
  inits: number;
  init: () => Promise<void>;
  canEncodeVideo: (...args: unknown[]) => boolean;
};

const fake = globalThis as typeof globalThis & {
  fakeExportBridge: FakeBridge;
};

// The wasm bridge only exists after a wasm-pack build, so a data: URL
// stand-in hands each call to the test's fake bridge.
const FAKE_BRIDGE_SOURCE = [
  "export default async () => { globalThis.fakeExportBridge.inits += 1; await globalThis.fakeExportBridge.init(); };",
  "export const canEncodeVideo = (...args) => globalThis.fakeExportBridge.canEncodeVideo(...args);",
].join("\n");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("export-bridge/pkg/zvid_export_bridge.js")) {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_BRIDGE_SOURCE)}`,
        shortCircuit: true,
      };
    }
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

// Each test file runs in its own process, so this module's cached bridge
// starts empty here.
const { canEncodeVideo, loadExportBridge } = await import("./export-bridge.ts");

describe("loadExportBridge", () => {
  beforeEach(() => {
    fake.fakeExportBridge = {
      inits: 0,
      init: async () => {},
      canEncodeVideo: () => true,
    };
  });

  it("forgets a failed load so the next call retries, then caches success", async () => {
    fake.fakeExportBridge.init = async () => {
      throw new Error("wasm init failed");
    };
    await assert.rejects(loadExportBridge(), /wasm init failed/);
    assert.equal(fake.fakeExportBridge.inits, 1);

    fake.fakeExportBridge.init = async () => {};
    const [first, second] = await Promise.all([
      loadExportBridge(),
      loadExportBridge(),
    ]);
    assert.equal(first, second);
    assert.equal(fake.fakeExportBridge.inits, 2);

    await loadExportBridge();
    assert.equal(fake.fakeExportBridge.inits, 2);
  });
});

describe("canEncodeVideo", () => {
  it("asks the bridge with the size and a rounded bitrate", async () => {
    const calls: unknown[][] = [];
    fake.fakeExportBridge = {
      inits: 0,
      init: async () => {},
      canEncodeVideo: (...args) => {
        calls.push(args);
        return false;
      },
    };
    const supported = await canEncodeVideo("vp9", {
      width: 1280,
      height: 720,
      bitrate: 2_500_000.6,
    });
    assert.equal(supported, false);
    assert.deepEqual(calls, [["vp9", 1280, 720, 2_500_001]]);
  });
});
