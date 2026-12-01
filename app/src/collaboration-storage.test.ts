import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPersistedCollaborationSettings,
  readPersistedCollaborationSettings,
  readSignalingOverride,
} from "./collaboration-storage.ts";

const KEY = "zvid-collaboration";

function memoryStorage(entries: Record<string, string> = {}) {
  const items = new Map(Object.entries(entries));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

describe("persisted collaboration settings", () => {
  it("keeps the name and color but never the signaling servers", () => {
    const snapshot = buildPersistedCollaborationSettings({
      name: "Neon Fox",
      color: "#7ca1ff",
      signaling: "wss://signal.zvid.app",
    } as Parameters<typeof buildPersistedCollaborationSettings>[0]);
    assert.deepEqual(snapshot, { name: "Neon Fox", color: "#7ca1ff" });
    assert.equal("signaling" in JSON.parse(JSON.stringify(snapshot)), false);
  });

  it("removes signaling servers an older version saved, keeping name and color", () => {
    const storage = memoryStorage({
      [KEY]: JSON.stringify({
        signaling: "wss://old-default.example",
        name: "Velvet Tape",
        color: "#ff7c7c",
      }),
    });
    assert.deepEqual(readPersistedCollaborationSettings(storage, KEY), {
      name: "Velvet Tape",
      color: "#ff7c7c",
    });
    assert.deepEqual(JSON.parse(storage.items.get(KEY) ?? ""), {
      name: "Velvet Tape",
      color: "#ff7c7c",
    });
  });

  it("leaves settings without signaling servers untouched", () => {
    const raw = JSON.stringify({ name: "Echo Cut", color: "#7cff9a" });
    const storage = memoryStorage({ [KEY]: raw });
    assert.deepEqual(readPersistedCollaborationSettings(storage, KEY), {
      name: "Echo Cut",
      color: "#7cff9a",
    });
    assert.equal(storage.items.get(KEY), raw);
  });

  it("reads nothing when no settings are saved", () => {
    const storage = memoryStorage();
    assert.deepEqual(readPersistedCollaborationSettings(storage, KEY), {});
    assert.equal(storage.items.has(KEY), false);
  });
});

describe("signaling override", () => {
  it("is used only when set", () => {
    assert.equal(readSignalingOverride(memoryStorage(), "o"), undefined);
    assert.equal(
      readSignalingOverride(memoryStorage({ o: "ws://127.0.0.1:1" }), "o"),
      "ws://127.0.0.1:1",
    );
  });
});
