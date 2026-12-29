import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type {
  IncomingTransfer,
  MediaContext,
  MediaPeer,
  OutgoingTransfer,
} from "./collaboration-media-types.ts";

// The module imports its sibling without an extension, as Vite allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  armStallTimer,
  cancelIncoming,
  closePeer,
  finishIncoming,
  markReady,
  send,
  sendControl,
  waitForReady,
} = await import("./collaboration-media-peer.ts");
const { CHANNEL_OPEN_TIMEOUT_MS, TRANSFER_STALL_TIMEOUT_MS } = await import(
  "./collaboration-media-types.ts"
);

type FakeChannel = {
  readyState: string;
  sent: (string | ArrayBuffer)[];
  closed: boolean;
  throwOnSend: boolean;
  onopen: unknown;
  onmessage: unknown;
  onclose: unknown;
  send(data: string | ArrayBuffer): void;
  close(): void;
};

function fakeChannel(readyState = "open"): FakeChannel {
  return {
    readyState,
    sent: [],
    closed: false,
    throwOnSend: false,
    onopen: () => {},
    onmessage: () => {},
    onclose: () => {},
    send(data) {
      if (this.throwOnSend) {
        throw new Error("send failed");
      }
      this.sent.push(data);
    },
    close() {
      this.closed = true;
    },
  };
}

function fakePeer() {
  const removed: string[] = [];
  return {
    removed,
    peer: {
      connected: true,
      destroyed: false,
      _pc: null,
      on() {},
      removeListener(event: string) {
        removed.push(event);
      },
    },
  };
}

function mediaPeer(channel: FakeChannel | null = fakeChannel()) {
  const { peer, removed } = fakePeer();
  const mp: MediaPeer = {
    peerId: "peer-a",
    peer,
    channel: channel as unknown as RTCDataChannel | null,
    ready: false,
    closed: false,
    readyWaiters: new Set(),
    incoming: new Map(),
    outgoing: new Map(),
    queue: [],
    activeOutgoing: 0,
    onConnect() {},
    onClose() {},
  };
  return { mp, removed };
}

function incoming() {
  const outcome: { resolved?: Blob | null; rejected?: unknown } = {};
  const transfer: IncomingTransfer = {
    resolve(blob) {
      outcome.resolved = blob;
    },
    reject(error) {
      outcome.rejected = error;
    },
    chunks: [],
    received: 0,
    size: 0,
    type: "",
    hasMeta: false,
    stallTimer: 0,
  };
  return { transfer, outcome };
}

function context(peers: MediaPeer[] = []) {
  let changes = 0;
  const ctx: MediaContext = {
    options: {
      provider: {} as MediaContext["options"]["provider"],
      onChange() {
        changes += 1;
      },
    },
    log() {},
    peers: new Map(peers.map((p) => [p.peerId, p])),
    nextReq: 1,
    destroyed: false,
  };
  return { ctx, changes: () => changes };
}

function sentControls(channel: FakeChannel) {
  return channel.sent.map((data) => JSON.parse(data as string));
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

describe("send", () => {
  it("sends strings and binary payloads over an open channel", () => {
    const channel = fakeChannel();
    const { mp } = mediaPeer(channel);
    const bytes = new ArrayBuffer(4);
    assert.equal(send(mp, "hi"), true);
    assert.equal(send(mp, bytes), true);
    assert.deepEqual(channel.sent, ["hi", bytes]);
  });

  it("refuses when there is no channel or it is not open", () => {
    assert.equal(send(mediaPeer(null).mp, "hi"), false);
    const connecting = fakeChannel("connecting");
    assert.equal(send(mediaPeer(connecting).mp, "hi"), false);
    assert.deepEqual(connecting.sent, []);
  });

  it("reports false when the channel throws", () => {
    const channel = fakeChannel();
    channel.throwOnSend = true;
    assert.equal(send(mediaPeer(channel).mp, "hi"), false);
  });
});

describe("sendControl", () => {
  it("serializes the control message as JSON", () => {
    const channel = fakeChannel();
    assert.equal(
      sendControl(mediaPeer(channel).mp, { t: "want", req: 3, id: "m1" }),
      true,
    );
    assert.deepEqual(sentControls(channel), [{ t: "want", req: 3, id: "m1" }]);
  });
});

describe("finishIncoming", () => {
  it("removes the transfer, clears its stall timer, and returns it", () => {
    const { mp } = mediaPeer();
    const { transfer, outcome } = incoming();
    mp.incoming.set(7, transfer);
    armStallTimer(mp, 7, transfer);
    assert.equal(finishIncoming(mp, 7), transfer);
    assert.equal(mp.incoming.has(7), false);
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS);
    assert.equal(outcome.rejected, undefined);
  });

  it("returns undefined for an unknown request", () => {
    assert.equal(finishIncoming(mediaPeer().mp, 99), undefined);
  });
});

describe("cancelIncoming", () => {
  it("drops the transfer, tells the sender to cancel, and rejects", () => {
    const channel = fakeChannel();
    const { mp } = mediaPeer(channel);
    const { transfer, outcome } = incoming();
    mp.incoming.set(2, transfer);
    const reason = new Error("aborted");
    cancelIncoming(mp, 2, transfer, reason);
    assert.equal(mp.incoming.has(2), false);
    assert.deepEqual(sentControls(channel), [{ t: "cancel", req: 2 }]);
    assert.equal(outcome.rejected, reason);
  });
});

describe("armStallTimer", () => {
  it("cancels and rejects a transfer that stalls", () => {
    const channel = fakeChannel();
    const { mp } = mediaPeer(channel);
    const { transfer, outcome } = incoming();
    mp.incoming.set(4, transfer);
    armStallTimer(mp, 4, transfer);
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS - 1);
    assert.equal(outcome.rejected, undefined);
    mock.timers.tick(1);
    assert.equal(mp.incoming.has(4), false);
    assert.deepEqual(sentControls(channel), [{ t: "cancel", req: 4 }]);
    assert.match(String(outcome.rejected), /stalled/);
  });

  it("restarts the countdown when re-armed", () => {
    const { mp } = mediaPeer();
    const { transfer, outcome } = incoming();
    mp.incoming.set(4, transfer);
    armStallTimer(mp, 4, transfer);
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS - 1);
    armStallTimer(mp, 4, transfer);
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS - 1);
    assert.equal(outcome.rejected, undefined);
    mock.timers.tick(1);
    assert.match(String(outcome.rejected), /stalled/);
  });

  it("does nothing if the transfer already finished", () => {
    const channel = fakeChannel();
    const { mp } = mediaPeer(channel);
    const { transfer, outcome } = incoming();
    armStallTimer(mp, 4, transfer);
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS);
    assert.equal(outcome.rejected, undefined);
    assert.deepEqual(channel.sent, []);
  });
});

describe("closePeer", () => {
  it("tears down the peer and rejects everything pending", async () => {
    const channel = fakeChannel();
    const { mp, removed } = mediaPeer(channel);
    const { ctx, changes } = context([mp]);
    const waiting = waitForReady(mp);
    // Ready peers notify on close; the waiter above was queued before that.
    mp.ready = true;
    const { transfer, outcome } = incoming();
    mp.incoming.set(1, transfer);
    const out: OutgoingTransfer = { req: 5, id: "m", canceled: false };
    mp.outgoing.set(5, out);
    mp.queue.push({ req: 6, id: "n", canceled: false });
    const reason = new Error("gone");

    closePeer(ctx, mp, reason);

    await assert.rejects(waiting, reason);
    assert.equal(mp.closed, true);
    assert.equal(mp.ready, false);
    assert.deepEqual(removed, ["connect", "close"]);
    assert.equal(channel.closed, true);
    assert.equal(channel.onopen, null);
    assert.equal(channel.onmessage, null);
    assert.equal(channel.onclose, null);
    assert.equal(mp.readyWaiters.size, 0);
    assert.equal(outcome.rejected, reason);
    assert.equal(mp.incoming.size, 0);
    assert.equal(out.canceled, true);
    assert.equal(mp.outgoing.size, 0);
    assert.equal(mp.queue.length, 0);
    assert.equal(ctx.peers.has("peer-a"), false);
    assert.equal(changes(), 1);
  });

  it("is a no-op once closed", () => {
    const { mp, removed } = mediaPeer();
    const { ctx, changes } = context([mp]);
    mp.ready = true;
    closePeer(ctx, mp, new Error("a"));
    closePeer(ctx, mp, new Error("b"));
    assert.equal(removed.length, 2);
    assert.equal(changes(), 1);
  });

  it("skips onChange for a peer that never became ready", () => {
    const { mp } = mediaPeer(null);
    const { ctx, changes } = context([mp]);
    closePeer(ctx, mp, new Error("x"));
    assert.equal(changes(), 0);
    assert.equal(ctx.peers.size, 0);
  });

  it("skips onChange once the transport is destroyed", () => {
    const { mp } = mediaPeer();
    const { ctx, changes } = context([mp]);
    mp.ready = true;
    ctx.destroyed = true;
    closePeer(ctx, mp, new Error("x"));
    assert.equal(changes(), 0);
  });

  it("keeps a newer peer registered under the same id", () => {
    const { mp } = mediaPeer();
    const { mp: replacement } = mediaPeer();
    const { ctx } = context([replacement]);
    closePeer(ctx, mp, new Error("x"));
    assert.equal(ctx.peers.get("peer-a"), replacement);
  });
});

describe("markReady", () => {
  it("resolves waiters and notifies once", async () => {
    const { mp } = mediaPeer();
    const { ctx, changes } = context([mp]);
    const waiting = waitForReady(mp);
    markReady(ctx, mp);
    await waiting;
    assert.equal(mp.ready, true);
    assert.equal(mp.readyWaiters.size, 0);
    markReady(ctx, mp);
    assert.equal(changes(), 1);
  });
});

describe("waitForReady", () => {
  it("resolves immediately for a ready peer", async () => {
    const { mp } = mediaPeer();
    mp.ready = true;
    await waitForReady(mp);
    assert.equal(mp.readyWaiters.size, 0);
  });

  it("rejects immediately for a closed peer", async () => {
    const { mp } = mediaPeer();
    mp.closed = true;
    await assert.rejects(waitForReady(mp), /Peer disconnected/);
  });

  it("times out when the channel never opens", async () => {
    const { mp } = mediaPeer();
    const waiting = waitForReady(mp);
    mock.timers.tick(CHANNEL_OPEN_TIMEOUT_MS);
    await assert.rejects(waiting, /did not open in time/);
    assert.equal(mp.readyWaiters.size, 0);
  });

  it("rejects with the abort reason and stops listening", async () => {
    const { mp } = mediaPeer();
    const controller = new AbortController();
    const waiting = waitForReady(mp, controller.signal);
    const reason = new Error("stop");
    controller.abort(reason);
    await assert.rejects(waiting, reason);
    assert.equal(mp.readyWaiters.size, 0);
    // The timeout was cleared, so ticking past it changes nothing.
    mock.timers.tick(CHANNEL_OPEN_TIMEOUT_MS);
  });

  it("clears its timer once ready", async () => {
    const { mp } = mediaPeer();
    const { ctx } = context([mp]);
    const controller = new AbortController();
    const waiting = waitForReady(mp, controller.signal);
    markReady(ctx, mp);
    await waiting;
    mock.timers.tick(CHANNEL_OPEN_TIMEOUT_MS);
    controller.abort();
    assert.equal(mp.readyWaiters.size, 0);
  });
});
