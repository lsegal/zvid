import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  browserStorage,
  MIDI_INPUT_STORAGE_KEY,
  type PrefsStorage,
  readMidiInputPreferences,
  writeMidiInputPreferences,
} from "./preferences.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage: PrefsStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
  return { storage, items };
}

const OFF = { enabled: false, device: null };

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

test("reading without storage, or with nothing saved, gives MIDI off for every device", () => {
  assert.deepEqual(readMidiInputPreferences(undefined), OFF);
  assert.deepEqual(readMidiInputPreferences(memoryStorage().storage), OFF);
});

test("a saved preference round-trips through storage", () => {
  const { storage, items } = memoryStorage();
  const preferences = { enabled: true, device: { id: "port-1", name: "Keys" } };
  writeMidiInputPreferences(storage, preferences);
  assert.equal(items.get(MIDI_INPUT_STORAGE_KEY), JSON.stringify(preferences));
  assert.deepEqual(readMidiInputPreferences(storage), preferences);
});

test("reading ignores a malformed device and a non-boolean enabled flag", () => {
  const { storage } = memoryStorage({
    [MIDI_INPUT_STORAGE_KEY]: JSON.stringify({
      enabled: "yes",
      device: { id: 3, name: "Keys" },
    }),
  });
  assert.deepEqual(readMidiInputPreferences(storage), OFF);
});

test("reading drops extra device fields", () => {
  const { storage } = memoryStorage({
    [MIDI_INPUT_STORAGE_KEY]: JSON.stringify({
      enabled: true,
      device: { id: "a", name: "Pads", extra: 1 },
    }),
  });
  assert.deepEqual(readMidiInputPreferences(storage), {
    enabled: true,
    device: { id: "a", name: "Pads" },
  });
});

test("reading unparsable JSON falls back to MIDI off", () => {
  const { storage } = memoryStorage({ [MIDI_INPUT_STORAGE_KEY]: "{not json" });
  assert.deepEqual(readMidiInputPreferences(storage), OFF);
});

test("reading falls back to MIDI off when storage throws", () => {
  const storage: PrefsStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {},
  };
  assert.deepEqual(readMidiInputPreferences(storage), OFF);
});

test("writing without storage is a no-op", () => {
  assert.doesNotThrow(() => writeMidiInputPreferences(undefined, OFF));
});

test("writing swallows a storage error such as a full quota", () => {
  let attempts = 0;
  const storage: PrefsStorage = {
    getItem: () => null,
    setItem: () => {
      attempts++;
      throw new Error("QuotaExceededError");
    },
  };
  assert.doesNotThrow(() =>
    writeMidiInputPreferences(storage, { enabled: true, device: null }),
  );
  assert.equal(attempts, 1);
});

test("browserStorage is undefined outside a browser", () => {
  Reflect.deleteProperty(globalThis, "window");
  assert.equal(browserStorage(), undefined);
});

test("browserStorage returns the window's localStorage", () => {
  const { storage } = memoryStorage();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
  assert.equal(browserStorage(), storage);
});

test("browserStorage is undefined when localStorage access throws", () => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      get localStorage() {
        throw new Error("SecurityError");
      },
    },
  });
  assert.equal(browserStorage(), undefined);
});
