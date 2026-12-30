import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { WebrtcProvider } from "y-webrtc";

// The module imports its siblings without an extension, as Vite allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createMediaTransport } = await import("./collaboration-media.ts");

type Handler = ((event?: unknown) => void) | null;

type FakeChannel = {
  readyState: string;
  binaryType: string;
  bufferedAmountLowThreshold: number;
  sent: string[];
  closed: boolean;
  onopen: Handler;
  onmessage: Handler;
  onclose: Handler;
  send(data: string): void;
  close(): void;
};

function fakeChannel(): FakeChannel {
  return {
    readyState: "open",
    binaryType: "blob",
    bufferedAmountLowThreshold: 0,
    sent: [],
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    send(data) {
      this.sent.push(data);
    },
    close() {
      this.closed = true;
      this.readyState = "closed";
    },
  };
}

type FakePeer = {
  connected: boolean;
  destroyed: boolean;
  _pc: { createDataChannel(): FakeChannel };
  channel: FakeChannel | null;
  listeners: Map<string, Set<() => void>>;
  on(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
};

function fakePeer(connected: boolean): FakePeer {
  const listeners = new Map<string, Set<() => void>>();
  const peer: FakePeer = {
    connected,
    destroyed: false,
    channel: null,
    _pc: {
      createDataChannel() {
        peer.channel = fakeChannel();
        return peer.channel;
      },
    },
    listeners,
    on(event, listener) {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event)?.add(listener);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };
  return peer;
}

type FakeProvider = {
  room: { webrtcConns: Map<string, { peer: FakePeer }> } | null;
  listeners: Map<string, Set<() => void>>;
  on(event: string, listener: () => void): void;
  off(event: string, listener: () => void): void;
  emit(event: string): void;
};

function fakeProvider(peers: Record<string, FakePeer> = {}): FakeProvider {
  const listeners = new Map<string, Set<() => void>>();
  return {
    room: {
      webrtcConns: new Map(
        Object.entries(peers).map(([id, peer]) => [id, { peer }]),
      ),
    },
    listeners,
    on(event, listener) {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event)?.add(listener);
    },
    off(event, listener) {
      listeners.get(event)?.delete(listener);
    },
    emit(event) {
      for (const listener of Array.from(listeners.get(event) ?? [])) {
        listener();
      }
    },
  };
}

function create(provider: FakeProvider, onChange = () => {}) {
  return createMediaTransport({
    provider: provider as unknown as WebrtcProvider,
    onChange,
  });
}

function sayHello(peer: FakePeer) {
  peer.channel?.onmessage?.({ data: JSON.stringify({ t: "hello" }) });
}

const originalWindow = globalThis.window;

beforeEach(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  mock.timers.reset();
  (globalThis as { window?: unknown }).window = originalWindow;
});

describe("createMediaTransport", () => {
  it("subscribes to provider peer and status changes", () => {
    const provider = fakeProvider();
    create(provider);

    assert.equal(provider.listeners.get("peers")?.size, 1);
    assert.equal(provider.listeners.get("status")?.size, 1);
  });

  it("counts only peers whose media channel is ready", () => {
    const ready = fakePeer(true);
    const pending = fakePeer(true);
    const disconnected = fakePeer(false);
    const provider = fakeProvider({ ready, pending, disconnected });
    const onChange = mock.fn();
    const transport = create(provider, onChange);

    assert.equal(transport.mediaPeerCount, 0);

    sayHello(ready);

    assert.equal(transport.mediaPeerCount, 1);
    assert.equal(onChange.mock.callCount(), 1);
  });

  it("attaches peers that appear on a provider peers event", () => {
    const provider = fakeProvider();
    const transport = create(provider);
    const peer = fakePeer(true);
    provider.room?.webrtcConns.set("late", { peer });

    provider.emit("peers");
    sayHello(peer);

    assert.equal(transport.mediaPeerCount, 1);
  });

  it("resolves null when no peer can provide the media", async () => {
    const transport = create(fakeProvider());

    assert.equal(await transport.requestMedia("media-1"), null);
  });

  it("requests media from a ready peer", async () => {
    const peer = fakePeer(true);
    const transport = create(fakeProvider({ peer }));
    sayHello(peer);

    const pending = transport.requestMedia("media-1");
    await Promise.resolve();
    const want = peer.channel?.sent
      .map((data) => JSON.parse(data))
      .find((message) => message.t === "want");
    assert.equal(want?.id, "media-1");

    peer.channel?.onmessage?.({
      data: JSON.stringify({ t: "miss", req: want.req }),
    });

    assert.equal(await pending, null);
  });

  it("closes every peer and unsubscribes on destroy", async () => {
    const ready = fakePeer(true);
    const waiting = fakePeer(true);
    const provider = fakeProvider({ ready, waiting });
    const onChange = mock.fn();
    const transport = create(provider, onChange);
    sayHello(ready);
    onChange.mock.resetCalls();

    const pending = transport.requestMedia("media-1");
    await Promise.resolve();
    transport.destroy();

    await assert.rejects(pending, /Collaboration has been closed\./);
    assert.equal(transport.mediaPeerCount, 0);
    assert.equal(ready.channel?.closed, true);
    assert.equal(waiting.channel?.closed, true);
    assert.equal(ready.listeners.get("close")?.size, 0);
    assert.equal(provider.listeners.get("peers")?.size, 0);
    assert.equal(provider.listeners.get("status")?.size, 0);
    assert.equal(onChange.mock.callCount(), 0);
    await assert.rejects(
      transport.requestMedia("media-2"),
      /Collaboration has been closed\./,
    );
  });

  it("ignores a second destroy", () => {
    const peer = fakePeer(true);
    const provider = fakeProvider({ peer });
    const transport = create(provider);
    transport.destroy();
    const removed = mock.method(provider, "off");

    transport.destroy();

    assert.equal(removed.mock.callCount(), 0);
  });
});
