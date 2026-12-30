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

// y-webrtc's room publishes one last awareness update on its broadcast
// channel after unsubscribing, which reopens the channel. Node's
// BroadcastChannel keeps the process alive until closed, so the ones this
// file opens are unref'd. lib0 reads the global when it loads, so this runs
// before the room module is imported.
const NodeBroadcastChannel = globalThis.BroadcastChannel;
globalThis.BroadcastChannel = class extends NodeBroadcastChannel {
  constructor(name: string) {
    super(name);
    (this as unknown as { unref(): void }).unref();
  }
};

const Y = await import("yjs");
const {
  createRoomProvider,
  leaveRoom,
  startSignalingTimer,
  watchProvider,
  watchSignaling,
} = await import("./collaboration-room.ts");
const { HOST_LEFT_MS, SIGNALING_TIMEOUT_MS } = await import(
  "./collaboration-types.ts"
);
const { MISSING_SHARE_SECRET_MESSAGE } = await import("./share-invite.ts");
type BaseControllerContext =
  import("./collaboration-types.ts").BaseControllerContext;
type CollaborationControllerOptions<T extends Record<string, unknown>> =
  import("./collaboration-types.ts").CollaborationControllerOptions<T>;

type Listener = (...args: unknown[]) => void;

class Emitter {
  listeners = new Map<string, Set<Listener>>();

  on(event: string, listener: Listener) {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
  }

  removeListener(event: string, listener: Listener) {
    this.off(event, listener);
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }

  count(event: string) {
    return this.listeners.get(event)?.size ?? 0;
  }
}

class FakeSignalingConn extends Emitter {
  url: string;
  connected: boolean;

  constructor(url: string, connected = false) {
    super();
    this.url = url;
    this.connected = connected;
  }
}

class FakeAwareness extends Emitter {
  states = new Map<number, Record<string, unknown>>();
  localState: unknown = "unset";

  getStates() {
    return this.states;
  }

  setLocalState(state: unknown) {
    this.localState = state;
  }
}

class FakePeer extends Emitter {
  connected: boolean;

  constructor(connected = false) {
    super();
    this.connected = connected;
  }
}

type LogEntry = [string, Record<string, unknown> | undefined];

const SECRET = "abcdefghijklmnopqrstuvwxyz012345";

function createContext(
  options: { isHost?: boolean; signalingConns?: FakeSignalingConn[] } = {},
) {
  const doc = new Y.Doc();
  const logs: LogEntry[] = [];
  const states: { diagnostics: Record<string, unknown> }[] = [];
  const calls: string[] = [];
  const webrtcConns = new Map<string, { peer: FakePeer }>();
  const awareness = new FakeAwareness();
  const signalingConns = options.signalingConns ?? [];
  const provider = Object.assign(new Emitter(), {
    connected: true,
    signalingConns,
    signalingUrls: signalingConns.map((conn) => conn.url),
    awareness,
    doc,
    room: { webrtcConns, bcConns: new Set() },
    disconnect: () => calls.push("provider.disconnect"),
  });
  const ctx = {
    options: {
      roomName: "room-1",
      onConnectionState: (state: { diagnostics: Record<string, unknown> }) => {
        states.push(state);
      },
      onRemoteState: (state: unknown) => {
        calls.push(`remote:${JSON.stringify(state)}`);
      },
      initialState: {},
    },
    doc,
    root: doc.getMap("root"),
    localOrigin: Symbol("local"),
    provider,
    media: {
      mediaPeerCount: 0,
      destroy: () => calls.push("media.destroy"),
    },
    log: (event: string, detail?: Record<string, unknown>) => {
      logs.push([event, detail]);
    },
    isHost: options.isHost ?? false,
    destroyed: false,
    bootstrapped: false,
    bootstrapTimer: 0,
    latestBootstrapState: {},
    signalingTimedOut: false,
    hostTimedOut: false,
    hostSeen: false,
    hostLeft: false,
    hostLeftTimer: 0,
    shareEndedNotified: false,
    lastError: null as string | null,
    trackedPeers: new Map<string, TrackedPeer>(),
  };
  return {
    ctx: ctx as unknown as BaseControllerContext,
    raw: ctx,
    provider,
    awareness,
    webrtcConns,
    logs,
    states,
    calls,
  };
}

function logNames(logs: LogEntry[]) {
  return logs.map(([event]) => event);
}

describe("createRoomProvider", () => {
  function options(
    overrides: Partial<CollaborationControllerOptions<Record<string, never>>>,
  ) {
    return {
      roomName: `zvid-room-test-${Math.random().toString(36).slice(2)}`,
      password: SECRET,
      role: "host",
      initialState: {},
      bootstrapState: {},
      user: { name: "Host", color: "#fff" },
      onRemoteState() {},
      onConnectionState() {},
      ...overrides,
    } as CollaborationControllerOptions<Record<string, never>>;
  }

  it("refuses to join a room without a share secret", () => {
    const doc = new Y.Doc();
    assert.throws(
      () => createRoomProvider(options({ password: "short" }), doc, () => {}),
      new RegExp(MISSING_SHARE_SECRET_MESSAGE),
    );
    doc.destroy();
  });

  it("joins with only the signaling servers the policy allows", async () => {
    const doc = new Y.Doc();
    const logs: LogEntry[] = [];
    const roomOptions = options({
      role: "guest",
      signalingUrls: ["wss://evil.example", "ws://127.0.0.1:1"],
      signalingPolicy: { protocols: ["wss:"], urls: ["wss://ok.example"] },
      iceServers: [{ urls: "turn:turn.example" }],
    });
    const provider = createRoomProvider(roomOptions, doc, (event, detail) =>
      logs.push([event, detail as Record<string, unknown>]),
    );
    try {
      assert.deepEqual(provider.signalingUrls, []);
      assert.deepEqual(provider.peerOpts, {
        config: { iceServers: [{ urls: "turn:turn.example" }] },
      });
      assert.deepEqual(logs, [
        [
          "collaboration:room:join",
          {
            room: roomOptions.roomName,
            role: "guest",
            signaling: [],
            iceServers: ["turn:turn.example"],
          },
        ],
      ]);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });

  it("falls back to the built-in signaling servers without peer options", () => {
    const doc = new Y.Doc();
    const provider = createRoomProvider(
      options({
        signalingUrls: [],
        // Allows nothing, so the built-in list is filtered without a socket.
        signalingPolicy: { protocols: ["ws:"] },
      }),
      doc,
      () => {},
    );
    try {
      assert.deepEqual(provider.signalingUrls, []);
      assert.deepEqual(provider.peerOpts, {});
    } finally {
      doc.destroy();
    }
  });
});

describe("collaboration room", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    (globalThis as { window?: unknown }).window = globalThis;
  });

  afterEach(() => {
    mock.timers.reset();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  describe("watchSignaling", () => {
    it("logs and reports each signaling connect and disconnect", () => {
      const first = new FakeSignalingConn("wss://a.example");
      const second = new FakeSignalingConn("wss://b.example");
      const { ctx, logs, states } = createContext({
        signalingConns: [first, second],
      });

      const cleanups = watchSignaling(ctx);
      assert.equal(cleanups.length, 2);

      first.connected = true;
      first.emit("connect");
      second.emit("disconnect");

      assert.deepEqual(logs, [
        ["collaboration:signaling:connect", { url: "wss://a.example" }],
        ["collaboration:signaling:close", { url: "wss://b.example" }],
      ]);
      assert.equal(states.length, 2);
      assert.deepEqual(states[1].diagnostics.signaling, [
        { url: "wss://a.example", connected: true },
        { url: "wss://b.example", connected: false },
      ]);
    });

    it("removes its listeners when cleaned up", () => {
      const conn = new FakeSignalingConn("wss://a.example");
      const { ctx, logs } = createContext({ signalingConns: [conn] });

      const [cleanup] = watchSignaling(ctx);
      assert.equal(conn.count("connect"), 1);
      assert.equal(conn.count("disconnect"), 1);
      cleanup();

      assert.equal(conn.count("connect"), 0);
      assert.equal(conn.count("disconnect"), 0);
      conn.emit("connect");
      assert.deepEqual(logs, []);
    });
  });

  describe("startSignalingTimer", () => {
    it("reports a timeout when no signaling server connected", () => {
      const { ctx, raw, logs, states } = createContext({
        signalingConns: [
          new FakeSignalingConn("wss://a.example"),
          new FakeSignalingConn("wss://b.example"),
        ],
      });

      startSignalingTimer(ctx);
      mock.timers.tick(SIGNALING_TIMEOUT_MS - 1);
      assert.equal(raw.signalingTimedOut, false);
      mock.timers.tick(1);

      assert.equal(raw.signalingTimedOut, true);
      assert.deepEqual(logs, [
        [
          "collaboration:signaling:timeout",
          { urls: ["wss://a.example", "wss://b.example"] },
        ],
      ]);
      assert.equal(
        raw.lastError,
        "No signaling server reachable (wss://a.example, wss://b.example).",
      );
      assert.equal(states.at(-1)?.diagnostics.signalingTimedOut, true);
    });

    it("stays quiet when any signaling server connected", () => {
      const { ctx, raw, logs, states } = createContext({
        signalingConns: [
          new FakeSignalingConn("wss://a.example"),
          new FakeSignalingConn("wss://b.example", true),
        ],
      });

      startSignalingTimer(ctx);
      mock.timers.tick(SIGNALING_TIMEOUT_MS);

      assert.equal(raw.signalingTimedOut, false);
      assert.equal(raw.lastError, null);
      assert.deepEqual(logs, []);
      assert.deepEqual(states, []);
    });
  });

  describe("watchProvider", () => {
    it("tracks peers and reports state on a status change", () => {
      const { ctx, provider, webrtcConns, states } = createContext();
      watchProvider(ctx);
      webrtcConns.set("peer-a", { peer: new FakePeer() });

      provider.emit("status", { connected: true });

      assert.deepEqual(Array.from(ctx.trackedPeers.keys()), ["peer-a"]);
      assert.equal(states.length, 1);
      assert.equal(states[0].diagnostics.peersFound, 1);
    });

    it("logs added and removed peers on a peers event", () => {
      const { ctx, provider, webrtcConns, logs, states } = createContext();
      watchProvider(ctx);
      webrtcConns.set("peer-a", { peer: new FakePeer(true) });
      webrtcConns.set("peer-b", { peer: new FakePeer() });

      provider.emit("peers", {
        added: ["peer-a", "peer-b"],
        removed: ["peer-c"],
        bcPeers: ["tab-1"],
      });

      assert.deepEqual(logs.at(-1), [
        "collaboration:peers",
        {
          added: ["peer-a", "peer-b"],
          removed: ["peer-c"],
          webrtcPeers: 2,
          sameBrowserPeers: 1,
        },
      ]);
      assert.equal(states.length, 1);
      assert.equal(states[0].diagnostics.peersConnected, 1);
    });

    it("checks the host's presence on an awareness change", async () => {
      const onShareEnded = mock.fn();
      const { ctx, raw, awareness, logs, states } = createContext();
      Object.assign(raw.options, { onShareEnded });
      watchProvider(ctx);

      awareness.states.set(99, { role: "host" });
      awareness.emit("change");
      assert.equal(raw.hostSeen, true);
      assert.equal(states.length, 1);

      awareness.states.delete(99);
      awareness.emit("change");
      mock.timers.tick(HOST_LEFT_MS);
      assert.equal(raw.hostLeft, true);
      assert.ok(logNames(logs).includes("collaboration:host:left"));

      awareness.states.set(99, { role: "host", shareEnded: true });
      awareness.emit("change");
      await Promise.resolve();
      assert.equal(raw.shareEndedNotified, true);
      assert.equal(onShareEnded.mock.callCount(), 1);
      assert.equal(raw.hostLeft, false);
      assert.ok(logNames(logs).includes("collaboration:host:back"));
    });

    it("adopts the room's state once the provider syncs", () => {
      const { ctx, raw, provider, logs, calls } = createContext();
      watchProvider(ctx);
      raw.root.set("title", "Shared");

      provider.emit("synced", { synced: true });

      assert.equal(raw.bootstrapped, true);
      assert.ok(logNames(logs).includes("collaboration:sync:first"));
      assert.deepEqual(calls, ['remote:{"title":"Shared"}']);
    });
  });

  describe("leaveRoom", () => {
    it("tears down peers, signaling, media, awareness and the doc", () => {
      const { ctx, raw, awareness, webrtcConns, logs, calls } = createContext();
      const peer = new FakePeer();
      webrtcConns.set("peer-a", { peer });
      watchProvider(ctx);
      raw.provider.emit("status", {});
      assert.equal(peer.count("connect"), 1);
      let destroyed = false;
      raw.doc.on("destroy", () => {
        destroyed = true;
      });
      const cleanups = [
        () => calls.push("cleanup-1"),
        () => calls.push("cleanup-2"),
      ];

      leaveRoom(ctx, cleanups);

      assert.equal(ctx.trackedPeers.size, 0);
      assert.equal(peer.count("connect"), 0);
      assert.deepEqual(calls, [
        "cleanup-1",
        "cleanup-2",
        "media.destroy",
        "provider.disconnect",
      ]);
      assert.equal(awareness.localState, null);
      assert.equal(destroyed, true);
      assert.deepEqual(logs.at(-1), [
        "collaboration:room:leave",
        { room: "room-1" },
      ]);
    });
  });
});
