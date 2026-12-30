import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import * as Y from "yjs";
import type {
  CollaborationConnectionState,
  ControllerContext,
} from "./collaboration-types.ts";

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

const { handleProviderSynced, observeRoot, pushState, startBootstrapTimer } =
  await import("./collaboration-sync.ts");

type Project = { name: string; fps: number };

type LogEntry = [string, unknown];

function createContext(
  options: { isHost?: boolean; bootstrapState?: Project } = {},
) {
  const doc = new Y.Doc();
  const root = doc.getMap<unknown>("project");
  const remoteStates: Project[] = [];
  const connectionStates: CollaborationConnectionState[] = [];
  const logs: LogEntry[] = [];
  const raw = {
    options: {
      initialState: { name: "Untitled", fps: 30 },
      onRemoteState: (state: Project) => {
        remoteStates.push(state);
      },
      onConnectionState: (state: CollaborationConnectionState) => {
        connectionStates.push(state);
      },
    },
    doc,
    root,
    localOrigin: Symbol("local"),
    provider: {
      connected: true,
      signalingConns: [],
      awareness: { getStates: () => new Map() },
      doc: { clientID: doc.clientID },
      room: null,
    },
    media: { mediaPeerCount: 0 },
    log: (event: string, payload?: unknown) => {
      logs.push([event, payload]);
    },
    isHost: options.isHost ?? true,
    destroyed: false,
    bootstrapped: false,
    bootstrapTimer: 0,
    latestBootstrapState: options.bootstrapState ?? {
      name: "Host project",
      fps: 24,
    },
    signalingTimedOut: false,
    hostTimedOut: false,
    hostLeft: false,
    lastError: null,
    trackedPeers: new Map(),
  };
  return {
    ctx: raw as unknown as ControllerContext<Project>,
    root,
    doc,
    remoteStates,
    connectionStates,
    logs,
  };
}

// Applies a change from another peer: an update from a second doc, so its
// transaction origin is not the controller's local origin.
function applyPeerChange(doc: Y.Doc, change: (root: Y.Map<unknown>) => void) {
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const before = Y.encodeStateVector(peer);
  change(peer.getMap<unknown>("project"));
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, before), "remote");
}

function logNames(logs: LogEntry[]) {
  return logs.map(([event]) => event);
}

describe("collaboration sync", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    (globalThis as { window?: unknown }).window = globalThis;
  });

  afterEach(() => {
    mock.timers.reset();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  describe("startBootstrapTimer", () => {
    it("does not schedule a bootstrap for a guest", () => {
      const { ctx, root, remoteStates, connectionStates } = createContext({
        isHost: false,
      });

      assert.equal(startBootstrapTimer(ctx), 0);
      mock.timers.tick(5000);

      assert.equal(ctx.bootstrapped, false);
      assert.equal(root.size, 0);
      assert.equal(remoteStates.length, 0);
      assert.equal(connectionStates.length, 0);
    });

    it("seeds an empty room with the host's state after 1.2 s", () => {
      const { ctx, root, remoteStates, connectionStates, logs } =
        createContext();
      ctx.bootstrapTimer = startBootstrapTimer(ctx);
      assert.notEqual(ctx.bootstrapTimer, 0);

      mock.timers.tick(1199);
      assert.equal(ctx.bootstrapped, false);
      assert.equal(root.size, 0);

      mock.timers.tick(1);
      assert.equal(ctx.bootstrapped, true);
      assert.deepEqual(root.toJSON(), { name: "Host project", fps: 24 });
      assert.deepEqual(logs, [
        ["collaboration:sync:first", { source: "host", keys: 0 }],
      ]);
      assert.equal(remoteStates.length, 0);
      assert.equal(connectionStates.length, 1);
      assert.equal(connectionStates[0].diagnostics.synced, true);
    });

    it("seeds the latest pushed state, not the one at start", () => {
      const { ctx, root } = createContext();
      ctx.bootstrapTimer = startBootstrapTimer(ctx);

      pushState(ctx, { name: "Edited before sync", fps: 60 });
      assert.equal(root.size, 0);

      mock.timers.tick(1200);
      assert.deepEqual(root.toJSON(), { name: "Edited before sync", fps: 60 });
    });

    it("adopts an existing room instead of overwriting it", () => {
      const { ctx, root, doc, remoteStates, connectionStates, logs } =
        createContext();
      doc.transact(() => {
        root.set("name", "Shared project");
      }, "remote");
      ctx.bootstrapTimer = startBootstrapTimer(ctx);

      mock.timers.tick(1200);

      assert.equal(ctx.bootstrapped, true);
      assert.deepEqual(root.toJSON(), { name: "Shared project" });
      assert.deepEqual(remoteStates, [{ name: "Shared project", fps: 30 }]);
      assert.deepEqual(logs, [
        ["collaboration:sync:first", { source: "room", keys: 1 }],
      ]);
      assert.equal(connectionStates.length, 1);
    });

    it("does nothing once already bootstrapped", () => {
      const { ctx, root, connectionStates } = createContext();
      ctx.bootstrapTimer = startBootstrapTimer(ctx);
      ctx.bootstrapped = true;

      mock.timers.tick(1200);

      assert.equal(root.size, 0);
      assert.equal(connectionStates.length, 0);
    });

    it("does nothing once destroyed", () => {
      const { ctx, root, connectionStates } = createContext();
      ctx.bootstrapTimer = startBootstrapTimer(ctx);
      ctx.destroyed = true;

      mock.timers.tick(1200);

      assert.equal(ctx.bootstrapped, false);
      assert.equal(root.size, 0);
      assert.equal(connectionStates.length, 0);
    });
  });

  describe("observeRoot", () => {
    it("adopts a peer's change and cancels the host bootstrap", () => {
      const { ctx, root, doc, remoteStates, connectionStates, logs } =
        createContext();
      ctx.bootstrapTimer = startBootstrapTimer(ctx);
      observeRoot(ctx);

      applyPeerChange(doc, (peerRoot) => peerRoot.set("name", "From peer"));

      assert.equal(ctx.bootstrapped, true);
      assert.deepEqual(remoteStates, [{ name: "From peer", fps: 30 }]);
      assert.deepEqual(logs, [
        ["collaboration:sync:first", { source: "peer", keys: 1 }],
      ]);
      assert.equal(connectionStates.length, 1);

      mock.timers.tick(1200);
      assert.deepEqual(root.toJSON(), { name: "From peer" });
      assert.equal(connectionStates.length, 1);
    });

    it("logs the first sync once but reports every later change", () => {
      const { ctx, doc, remoteStates, connectionStates, logs } =
        createContext();
      observeRoot(ctx);

      applyPeerChange(doc, (peerRoot) => peerRoot.set("name", "One"));
      applyPeerChange(doc, (peerRoot) => peerRoot.set("fps", 50));

      assert.deepEqual(remoteStates, [
        { name: "One", fps: 30 },
        { name: "One", fps: 50 },
      ]);
      assert.deepEqual(logNames(logs), ["collaboration:sync:first"]);
      assert.equal(connectionStates.length, 2);
    });

    it("ignores the controller's own writes", () => {
      const { ctx, root, remoteStates, connectionStates } = createContext();
      ctx.bootstrapped = true;
      observeRoot(ctx);

      pushState(ctx, { name: "Local edit", fps: 25 });

      assert.deepEqual(root.toJSON(), { name: "Local edit", fps: 25 });
      assert.equal(remoteStates.length, 0);
      assert.equal(connectionStates.length, 0);
    });

    it("ignores changes after it is destroyed", () => {
      const { ctx, doc, remoteStates, connectionStates } = createContext();
      observeRoot(ctx);
      ctx.destroyed = true;

      applyPeerChange(doc, (peerRoot) => peerRoot.set("name", "Late"));

      assert.equal(ctx.bootstrapped, false);
      assert.equal(remoteStates.length, 0);
      assert.equal(connectionStates.length, 0);
    });
  });

  describe("handleProviderSynced", () => {
    it("adopts a non-empty room on first sync", () => {
      const { ctx, root, doc, remoteStates, connectionStates, logs } =
        createContext({ isHost: false });
      doc.transact(() => {
        root.set("fps", 12);
      }, "remote");

      handleProviderSynced(ctx);

      assert.equal(ctx.bootstrapped, true);
      assert.deepEqual(remoteStates, [{ name: "Untitled", fps: 12 }]);
      assert.deepEqual(logs, [
        ["collaboration:sync:first", { source: "room", keys: 1 }],
      ]);
      assert.equal(connectionStates.length, 1);
    });

    it("only reports the connection while the room is still empty", () => {
      const { ctx, remoteStates, connectionStates, logs } = createContext({
        isHost: false,
      });

      handleProviderSynced(ctx);

      assert.equal(ctx.bootstrapped, false);
      assert.equal(remoteStates.length, 0);
      assert.equal(logs.length, 0);
      assert.equal(connectionStates.length, 1);
      assert.equal(connectionStates[0].diagnostics.synced, false);
    });

    it("does not re-adopt the room once bootstrapped", () => {
      const { ctx, root, doc, remoteStates, connectionStates, logs } =
        createContext();
      doc.transact(() => {
        root.set("name", "Shared");
      }, "remote");
      ctx.bootstrapped = true;

      handleProviderSynced(ctx);

      assert.equal(remoteStates.length, 0);
      assert.equal(logs.length, 0);
      assert.equal(connectionStates.length, 1);
    });

    it("emits nothing after it is destroyed", () => {
      const { ctx, root, doc, remoteStates, connectionStates } = createContext({
        isHost: false,
      });
      doc.transact(() => {
        root.set("name", "Shared");
      }, "remote");
      ctx.destroyed = true;

      handleProviderSynced(ctx);

      assert.equal(remoteStates.length, 0);
      assert.equal(connectionStates.length, 0);
    });
  });

  describe("pushState", () => {
    it("only records the state before the first sync", () => {
      const { ctx, root } = createContext();
      const state = { name: "Pending", fps: 48 };

      pushState(ctx, state);

      assert.equal(ctx.latestBootstrapState, state);
      assert.equal(root.size, 0);
    });

    it("writes the state into the room once synced", () => {
      const { ctx, root } = createContext();
      ctx.bootstrapped = true;
      root.set("stale", true);

      pushState(ctx, { name: "Live", fps: 30 });

      assert.deepEqual(root.toJSON(), { name: "Live", fps: 30 });
    });

    it("records but does not write the state once destroyed", () => {
      const { ctx, root } = createContext();
      ctx.bootstrapped = true;
      ctx.destroyed = true;
      const state = { name: "After destroy", fps: 30 };

      pushState(ctx, state);

      assert.equal(ctx.latestBootstrapState, state);
      assert.equal(root.size, 0);
    });
  });
});
