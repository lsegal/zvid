import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type {
  IncomingTransfer,
  MediaContext,
  MediaPeer,
} from "./collaboration-media-types.ts";

// The module imports its siblings without an extension, as Vite allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { syncPeers } = await import("./collaboration-media-channel.ts");
const {
  BUFFERED_LOW_THRESHOLD,
  CHANNEL_ID,
  CHANNEL_LABEL,
  HEADER_SIZE,
} = await import("./collaboration-media-types.ts");

type Handler = ((event?: unknown) => void) | null;

type FakeChannel = {
  readyState: string;
  binaryType: string;
  bufferedAmountLowThreshold: number;
  sent: (string | ArrayBuffer)[];
  closed: boolean;
  onopen: Handler;
  onmessage: Handler;
  onclose: Handler;
  send(data: string | ArrayBuffer): void;
  close(): void;
};

function fakeChannel(readyState: string): FakeChannel {
  return {
    readyState,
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
    },
  };
}

type FakePc = {
  created: { label: string; init: RTCDataChannelInit }[];
  channel: FakeChannel | null;
  createDataChannel(label: string, init: RTCDataChannelInit): FakeChannel;
};

function fakePc(
  options: { readyState?: string; throws?: boolean } = {},
): FakePc {
  const pc: FakePc = {
    created: [],
    channel: null,
    createDataChannel(label, init) {
      if (options.throws) {
        throw new Error("InvalidStateError");
      }
      pc.created.push({ label, init });
      pc.channel = fakeChannel(options.readyState ?? "connecting");
      return pc.channel;
    },
  };
  return pc;
}

type FakePeer = {
  connected: boolean;
  destroyed: boolean;
  _pc: RTCPeerConnection | null;
  listeners: Map<string, Set<() => void>>;
  on(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
  emit(event: string): void;
};

function fakePeer(
  options: { connected?: boolean; destroyed?: boolean; pc?: FakePc | null } = {},
): FakePeer {
  const listeners = new Map<string, Set<() => void>>();
  return {
    connected: options.connected ?? true,
    destroyed: options.destroyed ?? false,
    _pc: (options.pc === undefined
      ? fakePc()
      : options.pc) as unknown as RTCPeerConnection | null,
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
    emit(event) {
      for (const listener of Array.from(listeners.get(event) ?? [])) {
        listener();
      }
    },
  };
}

function pcOf(peer: FakePeer) {
  return peer._pc as unknown as FakePc;
}

function context(peers: Map<string, FakePeer> | null) {
  let changes = 0;
  const provider = {
    room:
      peers === null
        ? null
        : {
            get webrtcConns() {
              return new Map(
                Array.from(peers, ([id, peer]) => [id, { peer }]),
              );
            },
          },
  };
  const ctx: MediaContext = {
    options: {
      provider: provider as unknown as MediaContext["options"]["provider"],
      onChange() {
        changes += 1;
      },
    },
    log() {},
    peers: new Map(),
    nextReq: 1,
    destroyed: false,
  };
  return { ctx, changes: () => changes };
}

function controls(channel: FakeChannel) {
  return channel.sent.map((data) => JSON.parse(data as string));
}

function mediaPeerOf(ctx: MediaContext, peerId: string) {
  const mediaPeer = ctx.peers.get(peerId);
  assert.ok(mediaPeer, `expected media peer ${peerId}`);
  return mediaPeer as MediaPeer;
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

describe("syncPeers attaching peers", () => {
  it("opens the negotiated media channel on an already-connected peer", () => {
    const peer = fakePeer();
    const { ctx } = context(new Map([["a", peer]]));

    syncPeers(ctx);

    const mediaPeer = mediaPeerOf(ctx, "a");
    assert.equal(mediaPeer.peer, peer);
    assert.equal(mediaPeer.ready, false);
    assert.equal(mediaPeer.closed, false);
    assert.deepEqual(pcOf(peer).created, [
      {
        label: CHANNEL_LABEL,
        init: { negotiated: true, id: CHANNEL_ID, ordered: true },
      },
    ]);
    const channel = pcOf(peer).channel as FakeChannel;
    assert.equal(mediaPeer.channel, channel as unknown as RTCDataChannel);
    assert.equal(channel.binaryType, "arraybuffer");
    assert.equal(channel.bufferedAmountLowThreshold, BUFFERED_LOW_THRESHOLD);
    // Not open yet, so no hello until the open event fires.
    assert.deepEqual(channel.sent, []);
    assert.equal(peer.listeners.get("close")?.size, 1);
    assert.equal(peer.listeners.get("connect"), undefined);
  });

  it("says hello when the channel opens", () => {
    const peer = fakePeer();
    const { ctx } = context(new Map([["a", peer]]));
    syncPeers(ctx);
    const channel = pcOf(peer).channel as FakeChannel;

    channel.readyState = "open";
    channel.onopen?.();

    assert.deepEqual(controls(channel), [{ t: "hello" }]);
  });

  it("says hello at once when the channel is already open", () => {
    const peer = fakePeer({ pc: fakePc({ readyState: "open" }) });
    const { ctx } = context(new Map([["a", peer]]));

    syncPeers(ctx);

    assert.deepEqual(controls(pcOf(peer).channel as FakeChannel), [
      { t: "hello" },
    ]);
  });

  it("waits for connect before opening the channel", () => {
    const peer = fakePeer({ connected: false });
    const { ctx } = context(new Map([["a", peer]]));

    syncPeers(ctx);

    const mediaPeer = mediaPeerOf(ctx, "a");
    assert.equal(mediaPeer.channel, null);
    assert.deepEqual(pcOf(peer).created, []);
    assert.equal(peer.listeners.get("connect")?.size, 1);

    peer.connected = true;
    peer.emit("connect");

    assert.equal(pcOf(peer).created.length, 1);
    assert.equal(
      mediaPeer.channel,
      pcOf(peer).channel as unknown as RTCDataChannel,
    );
  });

  it("does not open a second channel on a repeated connect", () => {
    const peer = fakePeer({ connected: false });
    const { ctx } = context(new Map([["a", peer]]));
    syncPeers(ctx);

    peer.emit("connect");
    const first = mediaPeerOf(ctx, "a").channel;
    mediaPeerOf(ctx, "a").onConnect();

    assert.equal(pcOf(peer).created.length, 1);
    assert.equal(mediaPeerOf(ctx, "a").channel, first);
  });

  it("leaves the channel unset when the peer has no RTCPeerConnection", () => {
    const peer = fakePeer({ pc: null });
    const { ctx } = context(new Map([["a", peer]]));

    syncPeers(ctx);

    assert.equal(mediaPeerOf(ctx, "a").channel, null);
  });

  it("leaves the channel unset when createDataChannel throws", () => {
    const peer = fakePeer({ pc: fakePc({ throws: true }) });
    const { ctx } = context(new Map([["a", peer]]));

    assert.doesNotThrow(() => syncPeers(ctx));

    const mediaPeer = mediaPeerOf(ctx, "a");
    assert.equal(mediaPeer.channel, null);
    assert.equal(mediaPeer.closed, false);
  });

  it("does not open a channel after the peer closed before connecting", () => {
    const peer = fakePeer({ connected: false });
    const { ctx } = context(new Map([["a", peer]]));
    syncPeers(ctx);
    const mediaPeer = mediaPeerOf(ctx, "a");
    const onConnect = mediaPeer.onConnect;

    peer.emit("close");
    onConnect();

    assert.equal(mediaPeer.closed, true);
    assert.deepEqual(pcOf(peer).created, []);
  });

  it("skips destroyed peers and peers already attached", () => {
    const live = fakePeer();
    const dead = fakePeer({ destroyed: true });
    const peers = new Map([
      ["live", live],
      ["dead", dead],
    ]);
    const { ctx } = context(peers);

    syncPeers(ctx);
    const attached = mediaPeerOf(ctx, "live");
    syncPeers(ctx);

    assert.deepEqual(Array.from(ctx.peers.keys()), ["live"]);
    assert.equal(ctx.peers.get("live"), attached);
    assert.equal(pcOf(live).created.length, 1);
    assert.deepEqual(pcOf(dead).created, []);
  });

  it("does nothing once the transport is destroyed", () => {
    const peer = fakePeer();
    const { ctx } = context(new Map([["a", peer]]));
    ctx.destroyed = true;

    syncPeers(ctx);

    assert.equal(ctx.peers.size, 0);
    assert.deepEqual(pcOf(peer).created, []);
  });

  it("treats a provider without a room as having no peers", () => {
    const { ctx } = context(null);

    syncPeers(ctx);

    assert.equal(ctx.peers.size, 0);
  });
});

describe("syncPeers detaching peers", () => {
  it("closes media peers that left the room", () => {
    const peer = fakePeer({ pc: fakePc({ readyState: "open" }) });
    const peers = new Map([["a", peer]]);
    const { ctx, changes } = context(peers);
    syncPeers(ctx);
    const mediaPeer = mediaPeerOf(ctx, "a");
    const channel = pcOf(peer).channel as FakeChannel;
    mediaPeer.channel?.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify({ t: "hello" }) }),
    );
    assert.equal(mediaPeer.ready, true);
    assert.equal(changes(), 1);

    peers.delete("a");
    syncPeers(ctx);

    assert.equal(ctx.peers.size, 0);
    assert.equal(mediaPeer.closed, true);
    assert.equal(channel.closed, true);
    assert.equal(peer.listeners.get("close")?.size, 0);
    assert.equal(changes(), 2);
  });

  it("replaces a media peer whose simple-peer instance changed", () => {
    const first = fakePeer();
    const peers = new Map([["a", first]]);
    const { ctx } = context(peers);
    syncPeers(ctx);
    const old = mediaPeerOf(ctx, "a");

    const second = fakePeer();
    peers.set("a", second);
    syncPeers(ctx);

    assert.equal(old.closed, true);
    const replacement = mediaPeerOf(ctx, "a");
    assert.notEqual(replacement, old);
    assert.equal(replacement.peer, second);
    assert.equal(pcOf(second).created.length, 1);
  });

  it("closes the media peer when simple-peer closes", () => {
    const peer = fakePeer();
    const { ctx } = context(new Map([["a", peer]]));
    syncPeers(ctx);
    const mediaPeer = mediaPeerOf(ctx, "a");
    const waiter = { resolve: mock.fn(), reject: mock.fn() };
    mediaPeer.readyWaiters.add(waiter);

    peer.emit("close");

    assert.equal(mediaPeer.closed, true);
    assert.equal(ctx.peers.size, 0);
    assert.equal(waiter.reject.mock.callCount(), 1);
    assert.equal(
      (waiter.reject.mock.calls[0]?.arguments[0] as Error).message,
      "Peer disconnected.",
    );
  });

  it("closes the media peer when its channel closes", () => {
    const peer = fakePeer();
    const { ctx } = context(new Map([["a", peer]]));
    syncPeers(ctx);
    const mediaPeer = mediaPeerOf(ctx, "a");
    const channel = pcOf(peer).channel as FakeChannel;
    const waiter = { resolve: mock.fn(), reject: mock.fn() };
    mediaPeer.readyWaiters.add(waiter);

    channel.onclose?.();

    assert.equal(mediaPeer.closed, true);
    assert.equal(ctx.peers.size, 0);
    assert.equal(channel.onclose, null);
    assert.equal(
      (waiter.reject.mock.calls[0]?.arguments[0] as Error).message,
      "Media channel closed.",
    );
  });
});

describe("media channel messages", () => {
  function openPeer() {
    const peer = fakePeer({ pc: fakePc({ readyState: "open" }) });
    const { ctx, changes } = context(new Map([["a", peer]]));
    syncPeers(ctx);
    const channel = pcOf(peer).channel as FakeChannel;
    channel.sent.length = 0;
    return { ctx, changes, mediaPeer: mediaPeerOf(ctx, "a"), channel };
  }

  function deliver(channel: FakeChannel, data: unknown) {
    channel.onmessage?.(new MessageEvent("message", { data }));
  }

  it("acknowledges a hello and marks the peer ready", () => {
    const { mediaPeer, channel, changes } = openPeer();

    deliver(channel, JSON.stringify({ t: "hello" }));

    assert.deepEqual(controls(channel), [{ t: "hello", ack: true }]);
    assert.equal(mediaPeer.ready, true);
    assert.equal(changes(), 1);
  });

  it("ignores text that is not a control message", () => {
    const { mediaPeer, channel, changes } = openPeer();

    deliver(channel, "not json");
    deliver(channel, JSON.stringify({ nope: true }));

    assert.deepEqual(channel.sent, []);
    assert.equal(mediaPeer.ready, false);
    assert.equal(changes(), 0);
  });

  it("routes binary chunks to the matching incoming transfer", () => {
    const { mediaPeer, channel } = openPeer();
    const progress: [number, number][] = [];
    const transfer: IncomingTransfer = {
      resolve() {},
      reject() {},
      onProgress(received, total) {
        progress.push([received, total]);
      },
      chunks: [],
      received: 0,
      size: 3,
      type: "video/webm",
      hasMeta: true,
      stallTimer: 0,
    };
    mediaPeer.incoming.set(7, transfer);
    const frame = new ArrayBuffer(HEADER_SIZE + 3);
    new DataView(frame).setUint32(0, 7);
    new Uint8Array(frame).set([1, 2, 3], HEADER_SIZE);

    deliver(channel, frame);

    assert.equal(transfer.received, 3);
    assert.deepEqual(
      transfer.chunks.map((chunk) => Array.from(new Uint8Array(chunk))),
      [[1, 2, 3]],
    );
    assert.deepEqual(progress, [[3, 3]]);
  });

  it("ignores payloads that are neither text nor ArrayBuffer", () => {
    const { mediaPeer, channel } = openPeer();
    const transfer: IncomingTransfer = {
      resolve() {},
      reject() {},
      chunks: [],
      received: 0,
      size: 3,
      type: "",
      hasMeta: true,
      stallTimer: 0,
    };
    mediaPeer.incoming.set(0, transfer);

    deliver(channel, new Uint8Array([0, 0, 0, 0, 1]));

    assert.equal(transfer.received, 0);
    assert.deepEqual(channel.sent, []);
  });
});
