import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_RECORD_SOURCE_PREFS,
  RECORD_SOURCE_STORAGE_KEY,
  readRecordSourcePrefs,
  resolveRecordSource,
} from "./record-source.ts";

const stored = (value: string | null) => ({
  getItem: (key: string) => (key === RECORD_SOURCE_STORAGE_KEY ? value : null),
  setItem: () => {},
});

test("video and audio is the default", () => {
  assert.deepEqual(
    readRecordSourcePrefs(undefined),
    DEFAULT_RECORD_SOURCE_PREFS,
  );
  assert.equal(DEFAULT_RECORD_SOURCE_PREFS.source, "media");
  assert.equal(DEFAULT_RECORD_SOURCE_PREFS.quantize, "off");
});

test("reads what was saved and ignores what it doesn't know", () => {
  assert.deepEqual(
    readRecordSourcePrefs(
      stored(
        JSON.stringify({
          source: "midi",
          midiInput: "keyboard",
          quantize: "1/8T",
        }),
      ),
    ),
    { source: "midi", midiInput: "keyboard", quantize: "1/8T" },
  );
  assert.deepEqual(
    readRecordSourcePrefs(
      stored(JSON.stringify({ source: "x", midiInput: 1, quantize: "1/64" })),
    ),
    DEFAULT_RECORD_SOURCE_PREFS,
  );
  assert.deepEqual(
    readRecordSourcePrefs(stored("{")),
    DEFAULT_RECORD_SOURCE_PREFS,
  );
});

test("with MIDI off recording captures video and audio, whatever was chosen", () => {
  const prefs = { ...DEFAULT_RECORD_SOURCE_PREFS, source: "midi" as const };
  assert.equal(resolveRecordSource(prefs, true), "midi");
  assert.equal(resolveRecordSource(prefs, false), "media");
  assert.equal(resolveRecordSource(DEFAULT_RECORD_SOURCE_PREFS, true), "media");
});

// The store saves to window.localStorage, so give it a fake one, plus enough
// of a window for React DOM to render a component that returns null into a
// stub container.
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};

const saved = new Map<string, string>();
let failWrites = false;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem(key: string, value: string) {
      if (failWrites) {
        throw new Error("QuotaExceededError");
      }
      saved.set(key, value);
    },
    removeItem: (key: string) => saved.delete(key),
  },
});
// Turning MIDI on asks for access; refuse it so no platform API is touched.
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    requestMIDIAccess: () =>
      Promise.reject(
        Object.assign(new Error("no"), { name: "NotAllowedError" }),
      ),
  },
});

const store = await import("./record-source.ts");
const { midiInputHub } = await import("../midi-input/input-hub.ts");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

function stubContainer() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  return {
    ...listeners,
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    textContent: "",
    ownerDocument: { ...listeners, activeElement: null },
  } as unknown as HTMLElement;
}

type Seen = {
  prefs: ReturnType<typeof store.useRecordSourcePrefs>;
  midiEnabled: boolean;
  source: ReturnType<typeof store.useRecordSource>;
  passActive: boolean;
};

async function renderHooks() {
  const seen: Seen[] = [];
  function Probe() {
    seen.push({
      prefs: store.useRecordSourcePrefs(),
      midiEnabled: store.useMidiEnabled(),
      source: store.useRecordSource(),
      passActive: store.useMidiPassActive(),
    });
    return null;
  }
  const root = createRoot(stubContainer());
  await act(async () => root.render(createElement(Probe)));
  return {
    latest: () => seen[seen.length - 1],
    renders: () => seen.length,
    unmount: () => act(async () => root.unmount()),
  };
}

test("saves each change and tells subscribers", () => {
  store.setRecordSourcePrefs({ source: "midi", midiInput: "keyboard" });
  let calls = 0;
  const unsubscribe = store.subscribeRecordSource(() => {
    calls += 1;
  });
  store.setRecordSourcePrefs({ quantize: "off" });
  assert.equal(calls, 1);
  assert.deepEqual(store.getRecordSourcePrefs(), {
    source: "midi",
    midiInput: "keyboard",
    quantize: "off",
  });
  assert.deepEqual(
    JSON.parse(saved.get(RECORD_SOURCE_STORAGE_KEY) ?? "null"),
    store.getRecordSourcePrefs(),
  );
  unsubscribe();
  store.setRecordSourcePrefs({ midiInput: "device" });
  assert.equal(calls, 1);
});

test("a change still applies when storage refuses to save it", () => {
  const before = saved.get(RECORD_SOURCE_STORAGE_KEY);
  let calls = 0;
  const unsubscribe = store.subscribeRecordSource(() => {
    calls += 1;
  });
  failWrites = true;
  try {
    store.setRecordSourcePrefs({ source: "media" });
  } finally {
    failWrites = false;
    unsubscribe();
  }
  assert.equal(store.getRecordSourcePrefs().source, "media");
  assert.equal(calls, 1);
  assert.equal(saved.get(RECORD_SOURCE_STORAGE_KEY), before);
});

test("the hooks follow the choice, MIDI being on, and a MIDI pass", async () => {
  store.setRecordSourcePrefs({ source: "midi" });
  const hooks = await renderHooks();
  try {
    assert.equal(hooks.latest().prefs.source, "midi");
    assert.equal(hooks.latest().midiEnabled, midiInputHub.getState().enabled);
    assert.equal(hooks.latest().passActive, false);

    await act(async () => midiInputHub.setEnabled(false));
    assert.equal(hooks.latest().midiEnabled, false);
    assert.equal(hooks.latest().source, "media");

    await act(async () => midiInputHub.setEnabled(true));
    assert.equal(hooks.latest().midiEnabled, true);
    assert.equal(hooks.latest().source, "midi");

    await act(async () => store.setRecordSourcePrefs({ source: "media" }));
    assert.equal(hooks.latest().prefs.source, "media");
    assert.equal(hooks.latest().source, "media");

    await act(async () => store.setMidiPassActive(true));
    assert.equal(hooks.latest().passActive, true);

    // Setting the same state again notifies nobody.
    const renders = hooks.renders();
    await act(async () => store.setMidiPassActive(true));
    assert.equal(hooks.renders(), renders);

    await act(async () => store.setMidiPassActive(false));
    assert.equal(hooks.latest().passActive, false);
  } finally {
    await hooks.unmount();
    midiInputHub.setEnabled(false);
  }
  // Once unmounted, the pass listener is gone; a change re-renders nothing.
  store.setMidiPassActive(true);
  store.setMidiPassActive(false);
});
