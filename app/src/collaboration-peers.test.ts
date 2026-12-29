import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { TrackedPeer } from "./collaboration-types.ts";

// The collaboration modules import their siblings without an extension, as
// Vite allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { PEER_UNREACHABLE_MESSAGE } = await import(
  "./collaboration-diagnostics.ts"
);
const { syncTrackedPeers, untrackAllPeers } = await import(
  "./collaboration-peers.ts"
);
const { PEER_CONNECT_TIMEOUT_MS } = await import("./collaboration-types.ts");
type BaseControllerContext =
  import("./collaboration-types.ts").BaseControllerContext;

type Listener = (...args: unknown[]) => void;

class FakePeer {
  connected: boolean;
  listeners = new Map<string, Set<Listener>>();

  constructor(connected = false) {
    this.connected = connected;
  }

  on(event: string, listener: Listener) {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  removeListener(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }

  listenerCount() {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }
}

type LogEntry = [string, Record<string, unknown> | undefined];

function createContext(options: { room?: boolean } = {}) {
  const webrtcConns = new Map<string, { peer: FakePeer }>();
  const logs: LogEntry[] = [];
  const states: unknown[] = [];
  const ctx = {
    destroyed: false,
    lastError: undefined as string | undefined,
    trackedPeers: new Map<string, TrackedPeer>(),
    log: (event: string, detail?: Record<string, unknown>) => {
      logs.push([event, detail]);
    },
    options: {
      onConnectionState: (state: unknown) => {
        states.push(state);
      },
    },
    media: { mediaPeerCount: 0 },
    provider: {
      connected: true,
      signalingConns: [],
      awareness: { getStates: () => new Map() },
      doc: { clientID: 1 },
      room: options.room === false ? null : { webrtcConns, bcConns: new Set() },
    },
    signalingTimedOut: false,
    bootstrapped: false,
    hostTimedOut: false,
    hostLeft: false,
  };
  return {
    ctx: ctx as unknown as BaseControllerContext,
    raw: ctx,
    webrtcConns,
    logs,
    states,
  };
}

function logNames(logs: LogEntry[]) {
  return logs.map(([event]) => event);
}

function lastDiagnostics(states: unknown[]) {
  return (states.at(-1) as { diagnostics: Record<string, unknown> })
    .diagnostics;
}

describe("collaboration peers", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    (globalThis as { window?: unknown }).window = globalThis;
  });

  afterEach(() => {
    mock.timers.reset();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  it("tracks each newly discovered peer once", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });

    syncTrackedPeers(ctx);
    syncTrackedPeers(ctx);

    assert.equal(ctx.trackedPeers.size, 1);
    const tracked = ctx.trackedPeers.get("a");
    assert.equal(tracked?.peer, peer);
    assert.equal(tracked?.connected, false);
    assert.equal(tracked?.stalled, false);
    assert.equal(peer.listenerCount(), 4);
    assert.deepEqual(logs, [
      ["collaboration:peer:discovered", { peerId: "a" }],
    ]);
  });

  it("does nothing once the controller is destroyed", () => {
    const { ctx, raw, webrtcConns } = createContext();
    webrtcConns.set("a", { peer: new FakePeer() });
    raw.destroyed = true;

    syncTrackedPeers(ctx);

    assert.equal(ctx.trackedPeers.size, 0);
  });

  it("drops every tracked peer when the room is gone", () => {
    const { ctx, raw, webrtcConns } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    (raw.provider as { room: unknown }).room = null;
    syncTrackedPeers(ctx);

    assert.equal(ctx.trackedPeers.size, 0);
    assert.equal(peer.listenerCount(), 0);
  });

  it("tolerates a provider with no room yet", () => {
    const { ctx } = createContext({ room: false });
    syncTrackedPeers(ctx);
    assert.equal(ctx.trackedPeers.size, 0);
  });

  it("untracks a peer whose connection closed or was replaced", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const gone = new FakePeer();
    const first = new FakePeer();
    webrtcConns.set("gone", { peer: gone });
    webrtcConns.set("b", { peer: first });
    syncTrackedPeers(ctx);

    webrtcConns.delete("gone");
    const replacement = new FakePeer();
    webrtcConns.set("b", { peer: replacement });
    syncTrackedPeers(ctx);

    assert.deepEqual(Array.from(ctx.trackedPeers.keys()), ["b"]);
    assert.equal(ctx.trackedPeers.get("b")?.peer, replacement);
    assert.equal(gone.listenerCount(), 0);
    assert.equal(first.listenerCount(), 0);
    assert.equal(replacement.listenerCount(), 4);
    assert.equal(
      logNames(logs).filter((name) => name === "collaboration:peer:discovered")
        .length,
      3,
    );
  });

  it("marks a peer connected when its channel opens", () => {
    const { ctx, webrtcConns, logs, states } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    peer.emit("connect");

    const tracked = ctx.trackedPeers.get("a");
    assert.equal(tracked?.connected, true);
    assert.equal(tracked?.stalled, false);
    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:channel:open",
      { peerId: "a" },
    ]);
    assert.equal(lastDiagnostics(states).peersConnected, 1);

    // The stall timer was cleared, so it never reports the peer.
    mock.timers.tick(PEER_CONNECT_TIMEOUT_MS);
    assert.equal(tracked?.stalled, false);
    assert.equal(ctx.lastError, undefined);
  });

  it("reports a peer that never opens a connection as stalled", () => {
    const { ctx, webrtcConns, logs, states } = createContext();
    webrtcConns.set("a", { peer: new FakePeer() });
    syncTrackedPeers(ctx);

    mock.timers.tick(PEER_CONNECT_TIMEOUT_MS - 1);
    assert.equal(ctx.trackedPeers.get("a")?.stalled, false);
    mock.timers.tick(1);

    assert.equal(ctx.trackedPeers.get("a")?.stalled, true);
    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:stalled",
      { peerId: "a" },
    ]);
    assert.equal(
      ctx.lastError,
      `A peer was found but no WebRTC connection opened within ${PEER_CONNECT_TIMEOUT_MS / 1000}s. ${PEER_UNREACHABLE_MESSAGE}.`,
    );
    assert.equal(lastDiagnostics(states).peersStalled, 1);
  });

  it("arms no stall timer for an already connected peer", () => {
    const { ctx, webrtcConns } = createContext();
    webrtcConns.set("a", { peer: new FakePeer(true) });
    syncTrackedPeers(ctx);

    mock.timers.tick(PEER_CONNECT_TIMEOUT_MS);

    assert.equal(ctx.trackedPeers.get("a")?.connected, true);
    assert.equal(ctx.trackedPeers.get("a")?.stalled, false);
    assert.equal(ctx.lastError, undefined);
  });

  it("ignores a stall timer whose peer is no longer tracked", () => {
    const { ctx, raw, webrtcConns, logs } = createContext();
    webrtcConns.set("a", { peer: new FakePeer() });
    syncTrackedPeers(ctx);
    const tracked = ctx.trackedPeers.get("a") as TrackedPeer;

    // Replace the tracked entry without clearing the original timer, as if
    // a newer instance took over the id before the timer fired.
    raw.trackedPeers.set("a", { ...tracked, stallTimer: 0 });
    mock.timers.tick(PEER_CONNECT_TIMEOUT_MS);

    assert.equal(tracked.stalled, false);
    assert.equal(logNames(logs).includes("collaboration:peer:stalled"), false);
    assert.equal(ctx.lastError, undefined);
  });

  it("logs ICE state changes", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    peer.emit("iceStateChange", "checking", "gathering");

    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:ice",
      {
        peerId: "a",
        iceConnectionState: "checking",
        iceGatheringState: "gathering",
      },
    ]);
  });

  for (const code of ["ERR_ICE_CONNECTION_FAILURE", "ERR_CONNECTION_FAILURE"]) {
    it(`reports ${code} as an unreachable peer`, () => {
      const { ctx, webrtcConns, logs } = createContext();
      const peer = new FakePeer();
      webrtcConns.set("a", { peer });
      syncTrackedPeers(ctx);

      peer.emit("error", Object.assign(new Error("ice failed"), { code }));

      assert.equal(ctx.trackedPeers.get("a")?.stalled, true);
      assert.deepEqual(logs.at(-1), [
        "collaboration:peer:error",
        { peerId: "a", code, message: "ice failed" },
      ]);
      assert.equal(
        ctx.lastError,
        `WebRTC connection failed. ${PEER_UNREACHABLE_MESSAGE}.`,
      );
    });
  }

  it("reports other peer errors with their message", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    peer.emit("error", Object.assign(new Error("boom"), { code: "ERR_DATA" }));

    assert.equal(ctx.trackedPeers.get("a")?.stalled, false);
    assert.equal(ctx.lastError, "Peer connection error: boom");
    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:error",
      { peerId: "a", code: "ERR_DATA", message: "boom" },
    ]);
  });

  it("describes non-Error and null peer errors", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    peer.emit("error", "plain failure");
    assert.equal(ctx.lastError, "Peer connection error: plain failure");

    peer.emit("error", null);
    assert.equal(ctx.lastError, "Peer connection error: null");
    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:error",
      { peerId: "a", code: undefined, message: "null" },
    ]);
  });

  it("logs peer close", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const peer = new FakePeer();
    webrtcConns.set("a", { peer });
    syncTrackedPeers(ctx);

    peer.emit("close");

    assert.deepEqual(logs.at(-1), [
      "collaboration:peer:close",
      { peerId: "a" },
    ]);
  });

  it("untracks all peers and stops their stall timers", () => {
    const { ctx, webrtcConns, logs } = createContext();
    const a = new FakePeer();
    const b = new FakePeer();
    webrtcConns.set("a", { peer: a });
    webrtcConns.set("b", { peer: b });
    syncTrackedPeers(ctx);

    untrackAllPeers(ctx);

    assert.equal(ctx.trackedPeers.size, 0);
    assert.equal(a.listenerCount(), 0);
    assert.equal(b.listenerCount(), 0);
    mock.timers.tick(PEER_CONNECT_TIMEOUT_MS);
    assert.equal(logNames(logs).includes("collaboration:peer:stalled"), false);
    assert.equal(ctx.lastError, undefined);
  });
});
