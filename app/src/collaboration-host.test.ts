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

const { checkHostPresence, checkShareEnded, startHostTimer } = await import(
  "./collaboration-host.ts"
);
const { HOST_LEFT_MS, HOST_TIMEOUT_MS } = await import(
  "./collaboration-types.ts"
);
type BaseControllerContext =
  import("./collaboration-types.ts").BaseControllerContext;

type LogEntry = [string, Record<string, unknown> | undefined];

const LOCAL_ID = 1;
const ROOM = "room-1";

function createContext(options: { isHost?: boolean } = {}) {
  const awarenessStates = new Map<number, Record<string, unknown>>();
  const logs: LogEntry[] = [];
  const states: { diagnostics: Record<string, unknown> }[] = [];
  let shareEndedCalls = 0;
  const raw = {
    destroyed: false,
    isHost: options.isHost ?? false,
    shareEndedNotified: false,
    hostSeen: false,
    hostLeft: false,
    hostLeftTimer: 0 as number,
    hostTimedOut: false,
    bootstrapped: false,
    signalingTimedOut: false,
    lastError: undefined as string | undefined,
    trackedPeers: new Map<string, TrackedPeer>(),
    log: (event: string, detail?: Record<string, unknown>) => {
      logs.push([event, detail]);
    },
    options: {
      roomName: ROOM,
      onConnectionState: (state: { diagnostics: Record<string, unknown> }) => {
        states.push(state);
      },
      onShareEnded: (() => {
        shareEndedCalls += 1;
      }) as (() => void) | undefined,
    },
    media: { mediaPeerCount: 0 },
    doc: { clientID: LOCAL_ID },
    provider: {
      connected: true,
      signalingConns: [],
      awareness: { getStates: () => awarenessStates },
      doc: { clientID: LOCAL_ID },
      room: null,
    },
  };
  return {
    ctx: raw as unknown as BaseControllerContext,
    raw,
    awarenessStates,
    logs,
    states,
    shareEndedCalls: () => shareEndedCalls,
  };
}

function logNames(logs: LogEntry[]) {
  return logs.map(([event]) => event);
}

function flushMicrotasks() {
  return new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe("collaboration host", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    (globalThis as { window?: unknown }).window = globalThis;
  });

  afterEach(() => {
    mock.timers.reset();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  describe("checkShareEnded", () => {
    it("notifies a guest once after the host ends the share", async () => {
      const { ctx, raw, awarenessStates, logs, shareEndedCalls } =
        createContext();
      awarenessStates.set(2, { role: "host", shareEnded: true });

      checkShareEnded(ctx);
      assert.equal(raw.shareEndedNotified, true);
      assert.deepEqual(logs, [["collaboration:share:ended", { room: ROOM }]]);
      // The callback is deferred out of the awareness event.
      assert.equal(shareEndedCalls(), 0);
      await flushMicrotasks();
      assert.equal(shareEndedCalls(), 1);

      checkShareEnded(ctx);
      await flushMicrotasks();
      assert.equal(shareEndedCalls(), 1);
      assert.equal(logs.length, 1);
    });

    it("ignores the local client's own share-ended state", async () => {
      const { ctx, raw, awarenessStates, logs, shareEndedCalls } =
        createContext();
      awarenessStates.set(LOCAL_ID, { shareEnded: true });
      awarenessStates.set(2, { shareEnded: false });

      checkShareEnded(ctx);
      await flushMicrotasks();

      assert.equal(raw.shareEndedNotified, false);
      assert.equal(shareEndedCalls(), 0);
      assert.deepEqual(logs, []);
    });

    it("does nothing for the host or a destroyed controller", async () => {
      const host = createContext({ isHost: true });
      host.awarenessStates.set(2, { shareEnded: true });
      checkShareEnded(host.ctx);

      const destroyed = createContext();
      destroyed.raw.destroyed = true;
      destroyed.awarenessStates.set(2, { shareEnded: true });
      checkShareEnded(destroyed.ctx);
      await flushMicrotasks();

      for (const { raw, logs, shareEndedCalls } of [host, destroyed]) {
        assert.equal(raw.shareEndedNotified, false);
        assert.equal(shareEndedCalls(), 0);
        assert.deepEqual(logs, []);
      }
    });

    it("tolerates a missing share-ended callback", async () => {
      const { ctx, raw, awarenessStates, logs } = createContext();
      raw.options.onShareEnded = undefined;
      awarenessStates.set(2, { shareEnded: true });

      checkShareEnded(ctx);
      await flushMicrotasks();

      assert.equal(raw.shareEndedNotified, true);
      assert.deepEqual(logNames(logs), ["collaboration:share:ended"]);
    });
  });

  describe("checkHostPresence", () => {
    it("reports the host left after the grace period and back on return", () => {
      const { ctx, raw, awarenessStates, logs, states } = createContext();
      awarenessStates.set(2, { role: "host" });

      checkHostPresence(ctx);
      assert.equal(raw.hostSeen, true);
      assert.equal(raw.hostLeftTimer, 0);
      assert.deepEqual(logs, []);

      awarenessStates.delete(2);
      checkHostPresence(ctx);
      const timer = raw.hostLeftTimer;
      assert.ok(timer);
      // A second check while the timer runs does not restart it.
      checkHostPresence(ctx);
      assert.equal(raw.hostLeftTimer, timer);

      mock.timers.tick(HOST_LEFT_MS - 1);
      assert.equal(raw.hostLeft, false);
      mock.timers.tick(1);
      assert.equal(raw.hostLeft, true);
      assert.equal(raw.hostLeftTimer, 0);
      assert.deepEqual(logs, [["collaboration:host:left", { room: ROOM }]]);
      assert.equal(states.length, 1);
      assert.equal(states[0].diagnostics.hostLeft, true);

      // Already reported gone: no new timer.
      checkHostPresence(ctx);
      assert.equal(raw.hostLeftTimer, 0);

      awarenessStates.set(3, { role: "host" });
      checkHostPresence(ctx);
      assert.equal(raw.hostLeft, false);
      assert.deepEqual(logNames(logs), [
        "collaboration:host:left",
        "collaboration:host:back",
      ]);
      assert.deepEqual(logs[1][1], { room: ROOM });
    });

    it("cancels a pending host-left timer when the host reappears", () => {
      const { ctx, raw, awarenessStates, logs, states } = createContext();
      awarenessStates.set(2, { role: "host" });
      checkHostPresence(ctx);
      awarenessStates.delete(2);
      checkHostPresence(ctx);
      assert.ok(raw.hostLeftTimer);

      awarenessStates.set(2, { role: "host" });
      checkHostPresence(ctx);
      assert.equal(raw.hostLeftTimer, 0);

      mock.timers.tick(HOST_LEFT_MS);
      assert.equal(raw.hostLeft, false);
      assert.deepEqual(logs, []);
      assert.equal(states.length, 0);
    });

    it("never starts a timer for a host it has not seen", () => {
      const { ctx, raw, awarenessStates, logs } = createContext();
      awarenessStates.set(2, { role: "guest" });
      // The local client's role does not count as a remote host.
      awarenessStates.set(LOCAL_ID, { role: "host" });

      checkHostPresence(ctx);
      mock.timers.tick(HOST_LEFT_MS);

      assert.equal(raw.hostSeen, false);
      assert.equal(raw.hostLeftTimer, 0);
      assert.equal(raw.hostLeft, false);
      assert.deepEqual(logs, []);
    });

    it("does nothing for the host or a destroyed controller", () => {
      const host = createContext({ isHost: true });
      host.awarenessStates.set(2, { role: "host" });
      checkHostPresence(host.ctx);

      const destroyed = createContext();
      destroyed.raw.destroyed = true;
      destroyed.awarenessStates.set(2, { role: "host" });
      checkHostPresence(destroyed.ctx);

      for (const { raw } of [host, destroyed]) {
        assert.equal(raw.hostSeen, false);
      }
    });
  });

  describe("startHostTimer", () => {
    it("returns no timer for the host", () => {
      const { ctx, raw, logs } = createContext({ isHost: true });

      assert.equal(startHostTimer(ctx), 0);
      mock.timers.tick(HOST_TIMEOUT_MS);

      assert.equal(raw.hostTimedOut, false);
      assert.deepEqual(logs, []);
    });

    it("reports a timeout when a guest finds no host in time", () => {
      const { ctx, raw, logs, states } = createContext();

      const timer = startHostTimer(ctx);
      assert.ok(timer);
      mock.timers.tick(HOST_TIMEOUT_MS - 1);
      assert.equal(raw.hostTimedOut, false);
      mock.timers.tick(1);

      assert.equal(raw.hostTimedOut, true);
      assert.deepEqual(logs, [["collaboration:host:timeout", { room: ROOM }]]);
      assert.equal(states.length, 1);
      assert.equal(states[0].diagnostics.hostTimedOut, true);
    });

    it("stays quiet once synced or when a peer was found", () => {
      const synced = createContext();
      startHostTimer(synced.ctx);
      synced.raw.bootstrapped = true;

      const withPeer = createContext();
      startHostTimer(withPeer.ctx);
      withPeer.raw.trackedPeers.set("a", {} as TrackedPeer);

      mock.timers.tick(HOST_TIMEOUT_MS);

      for (const { raw, logs, states } of [synced, withPeer]) {
        assert.equal(raw.hostTimedOut, false);
        assert.deepEqual(logs, []);
        assert.equal(states.length, 0);
      }
    });

    it("can be cancelled with the returned id", () => {
      const { ctx, raw } = createContext();

      window.clearTimeout(startHostTimer(ctx));
      mock.timers.tick(HOST_TIMEOUT_MS);

      assert.equal(raw.hostTimedOut, false);
    });
  });
});
