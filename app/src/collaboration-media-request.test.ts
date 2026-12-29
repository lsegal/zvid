import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    // The media modules import their siblings without an extension, as Vite
    // allows.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

// The peer helpers schedule their stall and open timers on `window`.
(globalThis as unknown as { window: typeof globalThis }).window = globalThis;

const { requestMedia } = await import("./collaboration-media-request.ts");
const { finishIncoming } = await import("./collaboration-media-peer.ts");

import type {
  ControlMessage,
  MediaContext,
  MediaPeer,
  MediaRequestOptions,
  SimplePeerLike,
} from "./collaboration-media-types.ts";

type FakeChannel = {
  readyState: RTCDataChannelState;
  sent: ControlMessage[];
  send(data: string): void;
  close(): void;
  onopen: unknown;
  onmessage: unknown;
  onclose: unknown;
};

function fakeChannel(readyState: RTCDataChannelState = "open"): FakeChannel {
  return {
    readyState,
    sent: [],
    send(data: string) {
      this.sent.push(JSON.parse(data) as ControlMessage);
    },
    close() {
      this.readyState = "closed";
    },
    onopen: null,
    onmessage: null,
    onclose: null,
  };
}

function fakeSimplePeer(): SimplePeerLike {
  return {
    connected: true,
    destroyed: false,
    _pc: null,
    on() {},
    removeListener() {},
  };
}

type Harness = {
  ctx: MediaContext;
  logs: { event: string; payload?: unknown }[];
  conns: Map<string, { peer: SimplePeerLike }>;
  addPeer(
    peerId: string,
    options?: { ready?: boolean; closed?: boolean; channel?: FakeChannel },
  ): { mediaPeer: MediaPeer; channel: FakeChannel };
};

function harness(): Harness {
  const logs: { event: string; payload?: unknown }[] = [];
  const conns = new Map<string, { peer: SimplePeerLike }>();
  const ctx: MediaContext = {
    options: {
      provider: { room: { webrtcConns: conns } } as never,
      onChange() {},
    },
    log(event, payload) {
      logs.push({ event, payload });
    },
    peers: new Map(),
    nextReq: 1,
    destroyed: false,
  };
  return {
    ctx,
    logs,
    conns,
    addPeer(peerId, options = {}) {
      const peer = fakeSimplePeer();
      const channel = options.channel ?? fakeChannel();
      const mediaPeer: MediaPeer = {
        peerId,
        peer,
        channel: channel as unknown as RTCDataChannel,
        ready: options.ready ?? true,
        closed: options.closed ?? false,
        readyWaiters: new Set(),
        incoming: new Map(),
        outgoing: new Map(),
        queue: [],
        activeOutgoing: 0,
        onConnect() {},
        onClose() {},
      };
      conns.set(peerId, { peer });
      ctx.peers.set(peerId, mediaPeer);
      return { mediaPeer, channel };
    },
  };
}

// Lets the request reach the point where it has sent `want` to a peer.
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

function wantOf(channel: FakeChannel) {
  const want = channel.sent.find((message) => message.t === "want");
  assert.ok(want, "expected a want message");
  return want as Extract<ControlMessage, { t: "want" }>;
}

// Completes a transfer the way the receive handlers do.
function reply(mediaPeer: MediaPeer, req: number, blob: Blob | null) {
  const transfer = finishIncoming(mediaPeer, req);
  assert.ok(transfer, `expected transfer ${req} to be pending`);
  transfer.resolve(blob);
}

describe("requestMedia", () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  it("refuses to request once the transport is destroyed", async () => {
    const { ctx, addPeer } = harness();
    const { channel } = addPeer("a");
    ctx.destroyed = true;
    await assert.rejects(requestMedia(ctx, "m1", {}), {
      message: "Collaboration has been closed.",
    });
    assert.deepEqual(channel.sent, []);
  });

  it("rejects with the signal's reason when already aborted", async () => {
    const { ctx, addPeer } = harness();
    const { channel } = addPeer("a");
    const controller = new AbortController();
    const reason = new Error("user canceled");
    controller.abort(reason);
    await assert.rejects(
      requestMedia(ctx, "m1", { signal: controller.signal }),
      (error) => error === reason,
    );
    assert.deepEqual(channel.sent, []);
  });

  it("resolves null when there are no peers", async () => {
    const { ctx, logs } = harness();
    assert.equal(await requestMedia(ctx, "m1", {}), null);
    assert.deepEqual(logs, []);
  });

  it("asks a ready peer for the media and returns its blob", async () => {
    const { ctx, logs, addPeer } = harness();
    const { mediaPeer, channel } = addPeer("a");
    const onProgress = () => {};
    const pending = requestMedia(ctx, "m1", { onProgress });
    await settle();
    const want = wantOf(channel);
    assert.deepEqual(want, { t: "want", req: 1, id: "m1" });
    assert.equal(mediaPeer.incoming.get(1)?.onProgress, onProgress);
    const blob = new Blob(["abc"]);
    reply(mediaPeer, want.req, blob);
    assert.equal(await pending, blob);
    assert.deepEqual(logs, [
      {
        event: "collaboration:media:request:start",
        payload: { peerId: "a", mediaId: "m1" },
      },
      {
        event: "collaboration:media:request:end",
        payload: { peerId: "a", mediaId: "m1", size: 3 },
      },
    ]);
    assert.equal(ctx.nextReq, 2);
  });

  it("prefers a peer whose channel is already open", async () => {
    const { ctx, addPeer } = harness();
    const slow = addPeer("slow", { ready: false });
    const fast = addPeer("fast");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    assert.deepEqual(slow.channel.sent, []);
    const blob = new Blob(["x"]);
    reply(fast.mediaPeer, wantOf(fast.channel).req, blob);
    assert.equal(await pending, blob);
    assert.equal(slow.mediaPeer.readyWaiters.size, 0);
  });

  it("tries the next peer when one misses, and logs a null size", async () => {
    const { ctx, logs, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    reply(a.mediaPeer, wantOf(a.channel).req, null);
    await settle();
    const blob = new Blob(["yz"]);
    const wantB = wantOf(b.channel);
    assert.equal(wantB.req, 2);
    reply(b.mediaPeer, wantB.req, blob);
    assert.equal(await pending, blob);
    assert.deepEqual(
      logs
        .filter(({ event }) => event === "collaboration:media:request:end")
        .map(({ payload }) => payload),
      [
        { peerId: "a", mediaId: "m1", size: null },
        { peerId: "b", mediaId: "m1", size: 2 },
      ],
    );
  });

  it("resolves null once every peer has missed", async () => {
    const { ctx, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    reply(a.mediaPeer, wantOf(a.channel).req, null);
    await settle();
    reply(b.mediaPeer, wantOf(b.channel).req, null);
    assert.equal(await pending, null);
    assert.equal(a.channel.sent.length, 1);
    assert.equal(b.channel.sent.length, 1);
  });

  it("moves on when a ready peer's channel cannot send", async () => {
    const { ctx, addPeer } = harness();
    const broken = addPeer("broken", { channel: fakeChannel("closing") });
    const good = addPeer("good");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    assert.equal(broken.mediaPeer.incoming.size, 0);
    const blob = new Blob(["ok"]);
    reply(good.mediaPeer, wantOf(good.channel).req, blob);
    assert.equal(await pending, blob);
  });

  it("skips a peer that closed before its channel opened", async () => {
    const { ctx, addPeer } = harness();
    addPeer("gone", { ready: false, closed: true });
    assert.equal(await requestMedia(ctx, "m1", {}), null);
  });

  it("waits for a peer's channel to open before asking", async () => {
    const { ctx, addPeer } = harness();
    const { mediaPeer, channel } = addPeer("a", { ready: false });
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    assert.deepEqual(channel.sent, []);
    assert.equal(mediaPeer.readyWaiters.size, 1);
    mediaPeer.ready = true;
    for (const waiter of mediaPeer.readyWaiters) {
      waiter.resolve();
    }
    await settle();
    const blob = new Blob(["late"]);
    reply(mediaPeer, wantOf(channel).req, blob);
    assert.equal(await pending, blob);
  });

  it("gives up on a peer whose channel never opens", async () => {
    const { ctx, addPeer } = harness();
    const { channel } = addPeer("a", { ready: false });
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    mock.timers.tick(5000);
    assert.equal(await pending, null);
    assert.deepEqual(channel.sent, []);
  });

  it("cancels a stalled transfer and tries the next peer", async () => {
    const { ctx, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    const wantA = wantOf(a.channel);
    mock.timers.tick(15000);
    assert.deepEqual(a.channel.sent.at(-1), { t: "cancel", req: wantA.req });
    assert.equal(a.mediaPeer.incoming.size, 0);
    await settle();
    const blob = new Blob(["b"]);
    reply(b.mediaPeer, wantOf(b.channel).req, blob);
    assert.equal(await pending, blob);
  });

  it("cancels the transfer and rejects when aborted mid-transfer", async () => {
    const { ctx, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    const controller = new AbortController();
    const pending = requestMedia(ctx, "m1", { signal: controller.signal });
    await settle();
    const want = wantOf(a.channel);
    const reason = new Error("stop");
    controller.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
    assert.deepEqual(a.channel.sent.at(-1), { t: "cancel", req: want.req });
    assert.equal(a.mediaPeer.incoming.size, 0);
    assert.deepEqual(b.channel.sent, []);
  });

  it("uses an AbortError when the signal aborts without a reason", async () => {
    const { ctx, addPeer } = harness();
    addPeer("a");
    const signal = {
      aborted: false,
      reason: undefined,
      listeners: new Set<() => void>(),
      addEventListener(_type: string, listener: () => void) {
        this.listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        this.listeners.delete(listener);
      },
    };
    const pending = requestMedia(ctx, "m1", {
      signal: signal as unknown as AbortSignal,
    });
    await settle();
    signal.aborted = true;
    for (const listener of Array.from(signal.listeners)) {
      listener();
    }
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(signal.listeners.size, 0);
  });

  it("rejects when aborted while waiting for a channel to open", async () => {
    const { ctx, addPeer } = harness();
    const { mediaPeer } = addPeer("a", { ready: false });
    const controller = new AbortController();
    const pending = requestMedia(ctx, "m1", { signal: controller.signal });
    await settle();
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(mediaPeer.readyWaiters.size, 0);
  });

  it("stops listening for abort once the transfer finishes", async () => {
    const { ctx, addPeer } = harness();
    const { mediaPeer, channel } = addPeer("a");
    const controller = new AbortController();
    const pending = requestMedia(ctx, "m1", { signal: controller.signal });
    await settle();
    reply(mediaPeer, wantOf(channel).req, new Blob(["done"]));
    await pending;
    controller.abort();
    assert.deepEqual(
      channel.sent.map((message) => message.t),
      ["want"],
    );
  });

  it("rethrows a peer error when the transport is destroyed meanwhile", async () => {
    const { ctx, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    const transfer = finishIncoming(a.mediaPeer, wantOf(a.channel).req);
    const error = new Error("Collaboration has been closed.");
    ctx.destroyed = true;
    transfer?.reject(error);
    await assert.rejects(pending, (thrown) => thrown === error);
    assert.deepEqual(b.channel.sent, []);
  });

  it("drops peers the provider no longer lists before choosing", async () => {
    const { ctx, conns, addPeer } = harness();
    const stale = addPeer("stale");
    const live = addPeer("live", { ready: false });
    conns.delete("stale");
    const pending = requestMedia(ctx, "m1", {});
    await settle();
    assert.equal(ctx.peers.has("stale"), false);
    assert.equal(stale.mediaPeer.closed, true);
    assert.deepEqual(stale.channel.sent, []);
    assert.equal(live.mediaPeer.readyWaiters.size, 1);
    mock.timers.tick(5000);
    assert.equal(await pending, null);
  });

  it("wraps the request id after the largest 32-bit value", async () => {
    const { ctx, addPeer } = harness();
    const a = addPeer("a");
    const b = addPeer("b");
    ctx.nextReq = 0xffffffff;
    const options: MediaRequestOptions = {};
    const pending = requestMedia(ctx, "m1", options);
    await settle();
    const wantA = wantOf(a.channel);
    assert.equal(wantA.req, 0xffffffff);
    assert.equal(ctx.nextReq, 1);
    reply(a.mediaPeer, wantA.req, null);
    await settle();
    const wantB = wantOf(b.channel);
    assert.equal(wantB.req, 1);
    reply(b.mediaPeer, wantB.req, new Blob(["w"]));
    await pending;
    assert.equal(ctx.nextReq, 2);
  });
});
