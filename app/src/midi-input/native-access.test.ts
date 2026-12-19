import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";
import { createMidiInputHub } from "./input-hub.ts";
import type { MidiMessage } from "./messages.ts";
import {
  createNativeMidiAccess,
  type NativeMidiBridge,
  type NativeMidiEvent,
  requestDesktopAccess,
} from "./native-access.ts";

// `@tauri-apps/api/core` only works inside the desktop app's webview. This
// stand-in forwards to `globalThis.fakeTauri`, set per test; without it, it
// behaves like the web app, where `isTauri()` is false.
const FAKE_TAURI_CORE = `
export const isTauri = () => globalThis.fakeTauri?.isTauri ?? false;
export const invoke = (...args) => globalThis.fakeTauri.invoke(...args);
export class Channel {
  constructor(onmessage) {
    this.onmessage = onmessage;
  }
}
`;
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

type FakeChannel = { onmessage: (event: NativeMidiEvent) => void };
type FakeTauri = {
  isTauri: boolean;
  invoke(command: string, args: Record<string, unknown>): Promise<void>;
};

const globals = globalThis as unknown as { fakeTauri?: FakeTauri };

afterEach(() => {
  delete globals.fakeTauri;
});

function fakeBridge() {
  const calls: string[] = [];
  let emit: (event: NativeMidiEvent) => void = () => {};
  const bridge: NativeMidiBridge = {
    start: async (onEvent) => {
      emit = onEvent;
    },
    open: async (id) => {
      calls.push(`open ${id}`);
    },
    close: async (id) => {
      calls.push(`close ${id}`);
    },
  };
  return { bridge, calls, emit: (event: NativeMidiEvent) => emit(event) };
}

const KEYS = { id: "1", name: "Keys" };
const PADS = { id: "2", name: "Pads" };

function inputIds(hub: ReturnType<typeof createMidiInputHub>) {
  return hub.getState().inputs.map(({ id }) => id);
}

async function listeningHub(bridge: NativeMidiBridge) {
  const hub = createMidiInputHub({
    requestAccess: () => createNativeMidiAccess(bridge),
    loadMappings: async () => [],
    storage: {
      getItem: () => JSON.stringify({ enabled: true }),
      setItem: () => {},
    },
  });
  const messages: [string, MidiMessage][] = [];
  const disconnected: string[] = [];
  const stop = hub.listen({
    message: (input, message) => messages.push([input.id, message]),
    disconnected: (input) => disconnected.push(input.id),
  });
  await new Promise((resolve) => setTimeout(resolve));
  return { hub, messages, disconnected, stop };
}

test("native ports open for the hub and deliver its messages", async () => {
  const { bridge, calls, emit } = fakeBridge();
  const { hub, messages } = await listeningHub(bridge);

  emit({ kind: "ports", ports: [KEYS] });
  emit({ kind: "message", portId: "1", data: [0x90, 60, 100] });

  assert.deepEqual(inputIds(hub), ["1"]);
  assert.deepEqual(calls, ["open 1"]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "1");
});

test("native hot-plug adds and removes inputs without touching the rest", async () => {
  const { bridge, calls, emit } = fakeBridge();
  const { hub, disconnected } = await listeningHub(bridge);

  emit({ kind: "ports", ports: [KEYS] });
  emit({ kind: "ports", ports: [KEYS, PADS] });
  assert.deepEqual(inputIds(hub), ["1", "2"]);
  assert.deepEqual(calls, ["open 1", "open 2"]);

  emit({ kind: "ports", ports: [PADS] });
  assert.deepEqual(inputIds(hub), ["2"]);
  assert.deepEqual(disconnected, ["1"]);
});

test("a replugged native port opens again", async () => {
  const { bridge, calls, emit } = fakeBridge();
  const { messages } = await listeningHub(bridge);

  emit({ kind: "ports", ports: [KEYS] });
  emit({ kind: "ports", ports: [] });
  emit({ kind: "ports", ports: [KEYS] });
  emit({ kind: "message", portId: "1", data: [0x90, 60, 100] });

  assert.equal(calls.filter((call) => call === "open 1").length, 2);
  assert.equal(messages.length, 1);
});

test("native ports close when nothing listens and reopen when it does", async () => {
  const { bridge, calls, emit } = fakeBridge();
  const { hub, stop } = await listeningHub(bridge);
  emit({ kind: "ports", ports: [KEYS] });

  stop();
  assert.deepEqual(calls, ["open 1", "close 1"]);

  hub.listen({ message: () => {}, disconnected: () => {} });
  assert.deepEqual(calls, ["open 1", "close 1", "open 1"]);
});

test("messages from a port the app no longer knows are dropped", async () => {
  const { bridge, emit } = fakeBridge();
  const { messages } = await listeningHub(bridge);

  emit({ kind: "message", portId: "gone", data: [0x90, 60, 100] });

  assert.deepEqual(messages, []);
});

test("a port that fails to open or close doesn't reject", async () => {
  const { bridge, emit } = fakeBridge();
  bridge.open = () => Promise.reject(new Error("busy"));
  bridge.close = () => Promise.reject(new Error("busy"));
  const { hub, stop } = await listeningHub(bridge);

  emit({ kind: "ports", ports: [KEYS] });
  stop();
  await new Promise((resolve) => setTimeout(resolve));

  assert.deepEqual(inputIds(hub), ["1"]);
});

test("desktop access is unavailable outside the desktop app", async () => {
  assert.equal(await requestDesktopAccess(), undefined);

  globals.fakeTauri = {
    isTauri: false,
    invoke: () => assert.fail("must not reach the native backend"),
  };
  assert.equal(await requestDesktopAccess(), undefined);
});

test("desktop access drives the native backend's commands", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let channel: FakeChannel | undefined;
  globals.fakeTauri = {
    isTauri: true,
    invoke: async (command, args) => {
      calls.push([command, args]);
      if (command === "midi_start") {
        channel = args.events as FakeChannel;
      }
    },
  };

  const access = await requestDesktopAccess();
  assert.ok(access);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "midi_start");
  assert.ok(channel);

  let stateChanges = 0;
  access.onstatechange = () => {
    stateChanges += 1;
  };
  channel.onmessage({ kind: "ports", ports: [KEYS] });
  assert.equal(stateChanges, 1);
  const [port] = [...access.inputs.values()];
  assert.ok(port);
  assert.equal(port.id, "1");
  assert.equal(port.name, "Keys");

  const received: number[][] = [];
  port.onmidimessage = ({ data }) => received.push([...(data ?? [])]);
  channel.onmessage({ kind: "message", portId: "1", data: [0x90, 60, 100] });
  port.onmidimessage = null;

  assert.deepEqual(received, [[0x90, 60, 100]]);
  assert.deepEqual(calls.slice(1), [
    ["midi_open", { id: "1" }],
    ["midi_close", { id: "1" }],
  ]);
});

test("desktop access fails when the native backend can't start", async () => {
  globals.fakeTauri = {
    isTauri: true,
    invoke: () => Promise.reject(new Error("no MIDI backend")),
  };

  await assert.rejects(requestDesktopAccess(), /no MIDI backend/);
});
