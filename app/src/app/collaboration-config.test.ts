import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { DEFAULT_ICE_SERVERS } from "../collaboration-ice-servers.ts";
import {
  COLLAB_KEY,
  installWindow,
  inviteHref,
  JOINED_ROOM_KEY,
  loadCollaborationConfig,
  memoryStorage,
  ORIGIN,
  OVERRIDE_KEY,
  removeWindow,
  SECRET,
  throwingStorage,
} from "./collaboration-config.test-env.ts";

// A production build served from ORIGIN with a broken VITE_ICE_SERVERS.
const importErrors: unknown[] = [];
const restoreConsoleError = console.error;
console.error = (message: unknown) => {
  importErrors.push(message);
};
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: { origin: ORIGIN },
});
const config = await loadCollaborationConfig({
  DEV: false,
  VITE_ICE_SERVERS: "{nope",
});
console.error = restoreConsoleError;

const RELAY_URL = `${ORIGIN}/api/ice-servers`;
const relay = { urls: "turn:relay.example.com:3478" };

function relayResponse() {
  return Promise.resolve(
    new Response(JSON.stringify({ iceServers: [relay] }), { status: 200 }),
  );
}

function stubFetch(responses: Array<() => Promise<Response>>) {
  const urls: string[] = [];
  mock.method(globalThis, "fetch", (url: string) => {
    urls.push(url);
    const next = responses.shift();
    assert.ok(next, "unexpected fetch");
    return next();
  });
  return urls;
}

beforeEach(() => {
  mock.method(console, "info", () => {});
});

afterEach(() => {
  mock.restoreAll();
  removeWindow();
});

describe("collaboration-config import-time config", () => {
  it("falls back to the default ICE servers when VITE_ICE_SERVERS is invalid", () => {
    assert.equal(config.ICE_SERVERS, DEFAULT_ICE_SERVERS);
    assert.deepEqual(importErrors, [
      "[zvid] collaboration:ice:config:error VITE_ICE_SERVERS is not valid JSON.",
    ]);
  });
});

describe("getSessionIceServers", () => {
  it("retries the relay on the next session when it could not be reached", async () => {
    const urls = stubFetch([
      () => Promise.resolve(new Response("down", { status: 503 })),
      relayResponse,
    ]);

    const first = config.getSessionIceServers();
    assert.equal(await first, config.ICE_SERVERS);
    // Let the cache-clearing continuation run.
    await Promise.resolve();
    const second = config.getSessionIceServers();
    assert.notEqual(second, first);
    assert.deepEqual(await second, [...config.ICE_SERVERS, relay]);
    assert.deepEqual(urls, [RELAY_URL, RELAY_URL]);
  });

  it("reuses the page origin's relay servers for an hour", async () => {
    const start = Date.now();
    let now = start;
    mock.method(Date, "now", () => now);
    const urls = stubFetch([relayResponse]);

    // Cached by the previous test.
    const cached = config.getSessionIceServers();
    assert.deepEqual(await cached, [...config.ICE_SERVERS, relay]);
    assert.equal(config.getSessionIceServers(), cached);
    assert.deepEqual(urls, []);

    now = start + 60 * 60 * 1000 + 1;
    const refreshed = config.getSessionIceServers();
    assert.notEqual(refreshed, cached);
    assert.deepEqual(await refreshed, [...config.ICE_SERVERS, relay]);
    assert.equal(config.getSessionIceServers(), refreshed);
    assert.deepEqual(urls, [RELAY_URL]);
  });
});

describe("parseSignalingUrls", () => {
  it("keeps allowed signaling servers and falls back to the defaults", () => {
    assert.deepEqual(config.parseSignalingUrls("wss://signal.zvid.app"), [
      "wss://signal.zvid.app",
    ]);
    const defaults = config.parseSignalingUrls("");
    assert.ok(defaults.length > 0);
    assert.deepEqual(
      config.parseSignalingUrls("wss://evil.example.com"),
      defaults,
    );
  });
});

describe("joined room memory", () => {
  it("stores and forgets the joined room in session storage", () => {
    const sessionStorage = memoryStorage();
    installWindow(`${ORIGIN}/`, { sessionStorage });

    config.rememberJoinedRoom("room-a", SECRET);
    assert.deepEqual(
      JSON.parse(sessionStorage.values.get(JOINED_ROOM_KEY) ?? "null"),
      { room: "room-a", password: SECRET },
    );
    config.forgetJoinedRoom();
    assert.equal(sessionStorage.values.has(JOINED_ROOM_KEY), false);
  });

  it("ignores session storage that throws", () => {
    installWindow(`${ORIGIN}/`, { sessionStorage: throwingStorage() });

    assert.doesNotThrow(() => config.rememberJoinedRoom("room-a", SECRET));
    assert.doesNotThrow(() => config.forgetJoinedRoom());
  });
});

describe("getInitialCollaborationConfig", () => {
  it("returns generated defaults outside a browser", () => {
    removeWindow();

    const initial = config.getInitialCollaborationConfig();
    assert.equal(initial.room, "");
    assert.equal(initial.password, "");
    assert.equal(initial.autoConnect, false);
    assert.equal(initial.signaling, config.parseSignalingUrls("").join(", "));
    assert.match(initial.name, /^\S+ \S+$/);
    assert.match(initial.color, /^#[0-9a-f]{6}$/i);
  });

  it("uses saved settings, the tab's signaling override, and the page invite", () => {
    const sessionStorage = memoryStorage({
      [OVERRIDE_KEY]: "wss://signal.zvid.app",
    });
    const replacedHrefs = installWindow(inviteHref("room-a", SECRET), {
      localStorage: memoryStorage({
        [COLLAB_KEY]: JSON.stringify({ name: "Ada", color: "#123456" }),
      }),
      sessionStorage,
    });

    assert.deepEqual(config.getInitialCollaborationConfig(), {
      room: "room-a",
      password: SECRET,
      signaling: "wss://signal.zvid.app",
      name: "Ada",
      color: "#123456",
      autoConnect: true,
    });
    // The password is remembered for a refresh and scrubbed from the URL.
    assert.deepEqual(
      JSON.parse(sessionStorage.values.get(JOINED_ROOM_KEY) ?? "null"),
      { room: "room-a", password: SECRET },
    );
    assert.equal(replacedHrefs.length, 1);
    assert.ok(!replacedHrefs[0]?.includes(SECRET));
    assert.ok(replacedHrefs[0]?.includes("room=room-a"));
  });

  it("keeps the page invite cached after the URL was cleaned", () => {
    const replacedHrefs = installWindow(inviteHref("room-b"));

    assert.deepEqual(config.readPageInvite(), {
      room: "room-a",
      password: SECRET,
    });
    assert.deepEqual(replacedHrefs, []);
  });

  it("falls back to the defaults when browser storage throws", () => {
    const logged: unknown[][] = [];
    mock.method(console, "info", (...args: unknown[]) => {
      logged.push(args);
    });
    installWindow(`${ORIGIN}/`, {
      // Browsers can throw a DOMException; anything else is stringified.
      localStorage: throwingStorage("storage denied"),
      sessionStorage: throwingStorage(),
    });

    const initial = config.getInitialCollaborationConfig();
    assert.equal(initial.signaling, config.parseSignalingUrls("").join(", "));
    assert.match(initial.name, /^\S+ \S+$/);
    assert.deepEqual(logged, [
      [
        "[zvid] collaboration:storage:read:error",
        { message: "storage denied" },
      ],
    ]);
  });
});

describe("parseCollaborationInvite", () => {
  it("requires a share URL with a room and a share secret", () => {
    assert.throws(() => config.parseCollaborationInvite("   "), {
      message: "Paste the share URL first.",
    });
    assert.throws(
      () => config.parseCollaborationInvite(`${ORIGIN}/#password=${SECRET}`),
      { message: "That invite is missing a room name." },
    );
    assert.deepEqual(
      config.parseCollaborationInvite(` ${inviteHref("room-a", SECRET)} `),
      { room: "room-a", password: SECRET },
    );
  });
});

describe("buildCollaborationViewModel", () => {
  it("summarizes pending, idle, and stopped states without diagnostics", () => {
    const build = (starting: boolean, connecting: boolean, stopped?: boolean) =>
      config.buildCollaborationViewModel(
        "idle",
        config.IDLE_COLLABORATION_STATE,
        starting,
        connecting,
        "",
        "",
        [],
        stopped,
      );

    const sharing = build(true, false);
    assert.equal(sharing.stateLabel, "Starting share...");
    assert.equal(sharing.stateTone, "pending");
    assert.match(sharing.pendingShareRoom, /^[0-9a-f]+$/);
    assert.deepEqual(sharing.diagnosticsRows, []);
    assert.deepEqual(sharing.remoteCursors, []);

    const connecting = build(false, true);
    assert.equal(connecting.stateLabel, "Connecting...");
    assert.equal(connecting.stateTone, "pending");

    assert.equal(build(false, false).stateLabel, "Not connected");
    const stopped = build(false, false, true);
    assert.equal(stopped.stateLabel, "Host stopped sharing");
    assert.equal(stopped.stateTone, "idle");
  });

  it("lists remote collaborators and their cursors while sharing", () => {
    const state = {
      ...config.IDLE_COLLABORATION_STATE,
      connected: true,
      peerCount: 2,
      collaborators: [
        { clientId: 1, name: "Me", color: "#111111", isLocal: true },
        {
          clientId: 2,
          name: "Ada",
          color: "#222222",
          cursor: { x: 10, y: 20 },
          isLocal: false,
        },
        { clientId: 3, name: "Bo", color: "#333333", isLocal: false },
      ],
    };

    const view = config.buildCollaborationViewModel(
      "sharing",
      state,
      false,
      false,
      "room-a",
      "wss://signal.zvid.app",
      config.ICE_SERVERS,
    );

    assert.equal(view.pendingShareRoom, "room-a");
    assert.equal(view.signalingLabel, "wss://signal.zvid.app");
    assert.equal(view.remoteCollaboratorNames, "Ada, Bo");
    assert.deepEqual(view.remoteCursors, [
      { clientId: 2, name: "Ada", color: "#222222", x: 10, y: 20 },
    ]);
    assert.ok(view.diagnosticsRows.length > 0);
    assert.equal(config.getCollaborationRole("sharing"), "host");
    assert.equal(config.getCollaborationRole("connected"), "guest");
  });
});
