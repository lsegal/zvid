// The hooks read import.meta.env, which Vite types and the test project
// does not.
/// <reference types="vite/client" />
// Guardrail for #2361 and #2364: every way of starting a share or building
// an invite must give the room a name and a secret of at least 128 bits each,
// and the y-webrtc provider must get that secret as its password. Drives the
// real useCollaboration hooks with a fake WebrtcProvider that records the
// options it is built with.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, describe, it } from "node:test";

// The provider y-webrtc would open, replaced by one that only records how
// it was built.
const FAKE_Y_WEBRTC = `
export class WebrtcProvider {
  constructor(roomName, doc, options = {}) {
    this.roomName = roomName;
    this.doc = doc;
    this.options = options;
    this.signalingConns = [];
    this.signalingUrls = options.signaling ?? [];
    this.room = null;
    this.connected = false;
    const states = new Map();
    const clientID = doc.clientID;
    this.awareness = {
      clientID,
      on() {},
      off() {},
      getStates: () => states,
      setLocalState(state) {
        if (state === null) states.delete(clientID);
        else states.set(clientID, state);
      },
      setLocalStateField(key, value) {
        states.set(clientID, { ...(states.get(clientID) ?? {}), [key]: value });
      },
    };
    (globalThis.__fakeWebrtcProviders ??= []).push(this);
  }
  on() {}
  off() {}
  disconnect() {}
  destroy() {}
}
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "y-webrtc") {
      return {
        url: `data:text/javascript,${encodeURIComponent(FAKE_Y_WEBRTC)}`,
        shortCircuit: true,
      };
    }
    // The app's sources import sibling modules without an extension, which
    // Vite resolves and Node does not.
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        return nextResolve(specifier, context);
      } catch {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.includes("/src/") || !result.source) {
      return result;
    }
    // Vite fills import.meta.env; Node leaves it undefined.
    const source = String(result.source);
    if (!source.includes("import.meta.env")) {
      return result;
    }
    return {
      ...result,
      source: source.replaceAll("import.meta.env", "globalThis.__viteEnv"),
    };
  },
});

type FakeProvider = {
  roomName: string;
  options: { password?: unknown };
};

const ORIGIN = "https://zvid.example.com";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  };
}

const noop = () => {};
const copied: string[] = [];
const globals = globalThis as Record<string, unknown>;
globals.__viteEnv = { DEV: true };
// logClient narrates every room join and leave.
console.info = noop;
globals.__fakeWebrtcProviders = [];
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};
const location = { origin: ORIGIN, pathname: "/", href: `${ORIGIN}/` };
for (const [name, value] of Object.entries({
  addEventListener: noop,
  removeEventListener: noop,
  location,
  history: {
    state: null,
    replaceState(_state: unknown, _title: string, href: string) {
      location.href = new URL(href, location.href).toString();
    },
  },
  localStorage: memoryStorage(),
  sessionStorage: memoryStorage(),
  navigator: {
    clipboard: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  },
  fetch: async () => {
    throw new Error("No network in unit tests.");
  },
})) {
  Object.defineProperty(globalThis, name, { configurable: true, value });
}

// Imported after the hooks and globals above are in place.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCollaboration, useCollaborationState } = await import(
  "./useCollaboration.ts"
);

type Harness = {
  collaboration: ReturnType<typeof useCollaborationState>;
  actions: ReturnType<typeof useCollaboration>;
};

function stubContainer() {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  return {
    ...listeners,
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    textContent: "",
    ownerDocument: { ...listeners, activeElement: null },
  } as unknown as HTMLElement;
}

const roots: { unmount(): void }[] = [];

async function renderApp() {
  const harness = {} as Harness;
  // Stable across renders, as App's are, so the controller effect only
  // restarts when the room or mode changes.
  const inputs = {
    projectState: {} as never,
    projectSnapshotRef: { current: {} as never },
    dispatchProjectHistory: noop,
    setIsPlaying: noop,
    stopTimelineAudibleScrub: noop,
    setDragPreviewClips: noop,
    setDragState: noop,
    setPendingSelection: noop,
    setTimelineDragState: noop,
    appShellRef: { current: null },
    resolvePeerMedia: async () => null,
    abortPeerMediaTransfers: noop,
    flushWorkspaceSession: async () => {},
    viewingSharedSessionRef: { current: false },
    restoreOwnWorkspaceSession: async () => true,
    setStatus: noop,
  };
  function App() {
    const collaboration = useCollaborationState();
    const actions = useCollaboration({ collaboration, ...inputs });
    harness.collaboration = collaboration;
    harness.actions = actions;
    return null;
  }
  const root = createRoot(stubContainer());
  roots.push(root);
  await act(async () => root.render(createElement(App)));
  return harness;
}

// Lets the controller effect's ICE server lookup settle and build its
// provider.
async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function providers() {
  return globals.__fakeWebrtcProviders as FakeProvider[];
}

// Random bits in a token, from the alphabet it is written in.
function entropyBits(token: string) {
  if (/^[0-9a-f]+$/.test(token)) {
    return token.length * 4;
  }
  if (/^[A-Za-z0-9_-]+$/.test(token)) {
    return token.length * 6;
  }
  return 0;
}

type Invite = { url: string; room: string; secret: string };

function readInvite(url: string): Invite {
  const parsed = new URL(url);
  return {
    url,
    room: parsed.searchParams.get("room") ?? "",
    secret: new URLSearchParams(parsed.hash.slice(1)).get("password") ?? "",
  };
}

// Asserts the share that just started has a strong invite and opened its
// provider with the invite's secret, and returns that invite.
async function expectStrongShare(app: Harness, label: string) {
  const before = providers().length;
  await settle();
  const url = app.collaboration.shareUrl;
  assert.ok(url, `${label}: an invite URL was built`);
  assert.equal(copied.at(-1), url, `${label}: the invite was copied`);
  const invite = readInvite(url);
  assert.ok(
    entropyBits(invite.room) >= 128,
    `${label}: room "${invite.room}" has at least 128 bits`,
  );
  assert.ok(
    entropyBits(invite.secret) >= 128,
    `${label}: secret "${invite.secret}" has at least 128 bits`,
  );
  const provider = providers().at(-1);
  assert.ok(provider && providers().length > before - 1, `${label}: provider`);
  assert.equal(provider.roomName, invite.room, `${label}: provider room`);
  assert.equal(
    typeof provider.options.password === "string" &&
      provider.options.password.length > 0,
    true,
    `${label}: provider has a non-empty password`,
  );
  assert.equal(
    provider.options.password,
    invite.secret,
    `${label}: provider password is the invite secret`,
  );
  return invite;
}

// Opens the share dialog the way an entry point does and clicks Start.
async function startShare(app: Harness) {
  await act(async () => app.collaboration.setIsShareDialogOpen(true));
  await act(async () => {
    await app.actions.handleStartShare();
  });
}

async function stopShare(app: Harness) {
  await act(async () => app.actions.handleStopShare());
  await settle();
}

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

type Flow = {
  name: string;
  // Source wiring that makes this entry point reach handleStartShare.
  wiring: [file: string, pattern: RegExp][];
  run: (app: Harness) => Promise<Invite[]>;
};

const SHARE_DIALOG_WIRING: [string, RegExp] = [
  "../components/AppDialogs.tsx",
  /<ShareDialog[\s\S]*?onStart=\{handleStartShare\}/,
];

const FLOWS: Flow[] = [
  {
    name: "desktop top-bar Share",
    wiring: [
      ["../components/TopBar.tsx", /setIsShareDialogOpen\(true\)/],
      SHARE_DIALOG_WIRING,
    ],
    async run(app) {
      await startShare(app);
      return [await expectStrongShare(app, "top bar")];
    },
  },
  {
    name: "mobile share button",
    wiring: [
      [
        "../components/mobile/MobileShareButton.tsx",
        /collaboration\.setIsShareDialogOpen\(true\)/,
      ],
      SHARE_DIALOG_WIRING,
    ],
    async run(app) {
      await startShare(app);
      return [await expectStrongShare(app, "mobile")];
    },
  },
  {
    name: "re-sharing after stop",
    wiring: [SHARE_DIALOG_WIRING],
    async run(app) {
      await startShare(app);
      const first = await expectStrongShare(app, "first share");
      await stopShare(app);
      await startShare(app);
      const second = await expectStrongShare(app, "second share");
      assert.notEqual(second.room, first.room, "a fresh room");
      assert.notEqual(second.secret, first.secret, "a fresh secret");
      return [first, second];
    },
  },
  {
    name: "joining then re-sharing",
    wiring: [SHARE_DIALOG_WIRING],
    async run(app) {
      // A host's invite, built by a separate tab.
      const host = await renderApp();
      await startShare(host);
      const hostInvite = await expectStrongShare(host, "host");

      await act(async () =>
        app.collaboration.setConnectInviteValue(hostInvite.url),
      );
      await act(async () => {
        await app.actions.handleConnectToShare();
      });
      await settle();
      const joined = providers().at(-1);
      assert.equal(joined?.roomName, hostInvite.room, "joined the host room");
      assert.equal(
        joined?.options.password,
        hostInvite.secret,
        "joined with the invite secret",
      );

      await act(async () => app.actions.handleDisconnectConnection());
      await settle();
      await startShare(app);
      const reshared = await expectStrongShare(app, "re-share after join");
      assert.notEqual(reshared.room, hostInvite.room, "not the joined room");
      assert.notEqual(reshared.secret, hostInvite.secret, "not its secret");
      return [hostInvite, reshared];
    },
  },
];

after(() => {
  for (const root of roots) {
    act(() => root.unmount());
  }
});

describe("every share entry point uses a 128-bit room and secret", () => {
  for (const flow of FLOWS) {
    it(flow.name, async () => {
      for (const [file, pattern] of flow.wiring) {
        assert.match(source(file), pattern, `${flow.name} wiring in ${file}`);
      }
      const app = await renderApp();
      const invites = await flow.run(app);
      assert.ok(invites.length > 0);
    });
  }

  it("refuses to join an invite without a secret", async () => {
    const app = await renderApp();
    const before = providers().length;
    await act(async () =>
      app.collaboration.setConnectInviteValue(
        `${ORIGIN}/?room=${"a".repeat(32)}`,
      ),
    );
    await act(async () => {
      await app.actions.handleConnectToShare();
    });
    await settle();
    assert.equal(app.collaboration.collaborationMode, "idle");
    assert.equal(providers().length, before, "no provider was opened");
  });
});
