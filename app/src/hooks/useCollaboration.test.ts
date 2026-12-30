// The hooks read import.meta.env, which Vite types and the test project
// does not.
/// <reference types="vite/client" />
// Drives useCollaboration through React with the controller and cursor
// hooks replaced by fakes, and checks the paths a live room never takes in
// the share-flow tests: storage and clipboard failures, a second click while
// a share or join is still starting, and the host ending the share.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, beforeEach, describe, it } from "node:test";

const moduleUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`;

// The controller hook hands back the ref its controller calls when the host
// ends the share; the fake keeps that ref where the tests can call it.
const FAKES: Record<string, string> = {
  "./useCollaboration-controller.ts": moduleUrl(
    "export function useCollaborationController() { return globalThis.__shareEndedRef; }",
  ),
  "./useCollaboration-cursor.ts": moduleUrl(
    "export function useCollaborationCursor() {}",
  ),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fake = FAKES[specifier];
    if (fake && context.parentURL?.endsWith("/useCollaboration.ts")) {
      return { url: fake, shortCircuit: true };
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
    const source = result.source ? String(result.source) : "";
    if (!url.includes("/src/") || !source.includes("import.meta.env")) {
      return result;
    }
    // Vite fills import.meta.env; Node leaves it undefined.
    return {
      ...result,
      source: source.replaceAll("import.meta.env", "globalThis.__viteEnv"),
    };
  },
});

const ORIGIN = "https://zvid.example.com";
const noop = () => {};
const globals = globalThis as Record<string, unknown>;
globals.__viteEnv = { DEV: true };
globals.IS_REACT_ACT_ENVIRONMENT = true;
const shareEndedRef = { current: noop };
globals.__shareEndedRef = shareEndedRef;

const logged: unknown[][] = [];
console.info = (...args: unknown[]) => {
  logged.push(args);
};

const stored = new Map<string, string>();
let failStorageWrites = false;
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem(key: string, value: string) {
    if (failStorageWrites) {
      throw new Error("Quota exceeded");
    }
    stored.set(key, String(value));
  },
  removeItem: (key: string) => stored.delete(key),
};
const sessionValues = new Map<string, string>();
const sessionStorage = {
  getItem: (key: string) => sessionValues.get(key) ?? null,
  setItem: (key: string, value: string) => sessionValues.set(key, value),
  removeItem: (key: string) => sessionValues.delete(key),
};

let writeText: (text: string) => Promise<void> = async () => {};
const location = { origin: ORIGIN, pathname: "/", href: `${ORIGIN}/` };
const fakeWindow = {
  addEventListener: noop,
  removeEventListener: noop,
  HTMLIFrameElement: class {},
  event: undefined,
  location,
  history: {
    state: null,
    replaceState(_state: unknown, _title: string, href: string) {
      location.href = new URL(href, location.href).toString();
    },
  },
  localStorage,
  sessionStorage,
  setTimeout: (callback: () => void) => {
    timers.push(callback);
    return timers.length;
  },
  clearTimeout: noop,
};
// Copied-badge resets, kept rather than run so no real timer fires.
const timers: (() => void)[] = [];

// React needs the window to render and commit, so a test that runs the hook
// without one hides it only from the effects around the hook's.
let hideWindow = false;
Object.defineProperty(globalThis, "window", {
  configurable: true,
  get: () => (hideWindow ? undefined : fakeWindow),
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { clipboard: { writeText: (text: string) => writeText(text) } },
});

// Imported after the hooks and globals above are in place.
const { act, createElement, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCollaboration, useCollaborationState } = await import(
  "./useCollaboration.ts"
);
const { COLLAB_STORAGE_KEY } = await import("../app/constants.ts");
const { shareCopyFailedStatus } = await import("../share-link.ts");

type Harness = {
  collaboration: ReturnType<typeof useCollaborationState>;
  actions: ReturnType<typeof useCollaboration>;
  statuses: string[];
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

async function renderApp(
  options: {
    withoutWindow?: boolean;
    flushWorkspaceSession?: () => Promise<void>;
    restoreOwnWorkspaceSession?: () => Promise<boolean>;
  } = {},
) {
  const harness = { statuses: [] } as unknown as Harness;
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
    flushWorkspaceSession: options.flushWorkspaceSession ?? (async () => {}),
    viewingSharedSessionRef: { current: false },
    restoreOwnWorkspaceSession:
      options.restoreOwnWorkspaceSession ?? (async () => true),
    setStatus: (status: string | ((previous: string) => string)) => {
      harness.statuses.push(typeof status === "string" ? status : "");
    },
  };
  function App() {
    useEffect(() => {
      hideWindow = Boolean(options.withoutWindow);
    }, []);
    const collaboration = useCollaborationState();
    const actions = useCollaboration({ collaboration, ...inputs });
    useEffect(() => {
      hideWindow = false;
    }, []);
    harness.collaboration = collaboration;
    harness.actions = actions;
    return null;
  }
  const root = createRoot(stubContainer());
  roots.push(root);
  await act(async () => root.render(createElement(App)));
  return harness;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const strongRoom = "a".repeat(32);
const strongSecret = "b".repeat(32);
const inviteUrl = `${ORIGIN}/?room=${strongRoom}#password=${strongSecret}`;

beforeEach(() => {
  stored.clear();
  sessionValues.clear();
  logged.length = 0;
  failStorageWrites = false;
  hideWindow = false;
  writeText = async () => {};
  shareEndedRef.current = noop;
  location.href = `${ORIGIN}/`;
});

after(() => {
  for (const root of roots) {
    act(() => root.unmount());
  }
});

describe("useCollaboration", () => {
  it("saves this tab's name and color", async () => {
    const app = await renderApp();
    const saved = JSON.parse(stored.get(COLLAB_STORAGE_KEY) ?? "null");
    assert.equal(saved?.name, app.collaboration.collaborationName);
    assert.equal(saved?.color, app.collaboration.collaborationColor);
  });

  it("skips saving the settings without a window", async () => {
    await renderApp({ withoutWindow: true });
    assert.equal(stored.has(COLLAB_STORAGE_KEY), false);
  });

  it("logs a settings write that storage refuses", async () => {
    failStorageWrites = true;
    await renderApp();
    assert.equal(stored.has(COLLAB_STORAGE_KEY), false);
    assert.deepEqual(
      logged.find(([event]) =>
        String(event).includes("collaboration:storage:write:error"),
      ),
      [
        "[zvid] collaboration:storage:write:error",
        { message: "Quota exceeded" },
      ],
    );
  });

  it("keeps the share live and says so when the invite can't be copied", async () => {
    writeText = async () => {
      throw new Error("Clipboard blocked");
    };
    const app = await renderApp();
    await act(async () => app.collaboration.setIsShareDialogOpen(true));
    await act(async () => {
      await app.actions.handleStartShare();
    });
    assert.equal(app.collaboration.collaborationMode, "sharing");
    assert.ok(app.collaboration.shareUrl, "the invite URL is kept");
    assert.equal(app.collaboration.hasCopiedShareInvite, false);
    assert.equal(app.collaboration.isShareDialogOpen, false);
    assert.equal(app.collaboration.isStartingShare, false);
    assert.deepEqual(app.statuses, [
      shareCopyFailedStatus(new Error("Clipboard blocked")),
    ]);
  });

  it("ignores Start while a share is still starting", async () => {
    const copy = deferred<void>();
    const copied: string[] = [];
    writeText = (text) => {
      copied.push(text);
      return copy.promise;
    };
    const app = await renderApp();
    let first: Promise<void> | undefined;
    await act(async () => {
      first = app.actions.handleStartShare();
    });
    assert.equal(app.collaboration.isStartingShare, true);
    const room = app.collaboration.collaborationRoom;

    await act(async () => {
      await app.actions.handleStartShare();
    });
    assert.equal(copied.length, 1, "the second click copied nothing");
    assert.equal(app.collaboration.collaborationRoom, room);

    await act(async () => {
      copy.resolve();
      await first;
    });
    assert.equal(app.collaboration.isStartingShare, false);
    assert.equal(app.collaboration.hasCopiedShareInvite, true);
    assert.equal(app.statuses.length, 1);
  });

  it("goes back to this tab's own session when the host stops sharing", async () => {
    const app = await renderApp({
      restoreOwnWorkspaceSession: async () => false,
    });
    await act(async () => app.collaboration.setConnectInviteValue(inviteUrl));
    await act(async () => {
      await app.actions.handleConnectToShare();
    });
    assert.equal(app.collaboration.collaborationMode, "connected");
    assert.equal(app.collaboration.collaborationRoom, strongRoom);

    await act(async () => {
      shareEndedRef.current();
    });
    assert.equal(app.collaboration.collaborationMode, "idle");
    assert.equal(app.collaboration.collaborationRoom, "");
    assert.equal(app.collaboration.collaborationPassword, "");
    assert.equal(
      app.collaboration.collaborationView.stateLabel,
      "Host stopped sharing",
    );
    assert.equal(location.href.includes(strongRoom), false);
    assert.equal(
      app.statuses.at(-1),
      "The host stopped sharing. Started a new session of your own.",
    );
  });

  it("ignores Connect while a join is still starting", async () => {
    const flush = deferred<void>();
    let flushes = 0;
    const app = await renderApp({
      flushWorkspaceSession: () => {
        flushes += 1;
        return flush.promise;
      },
    });
    await act(async () => app.collaboration.setConnectInviteValue(inviteUrl));
    let first: Promise<void> | undefined;
    await act(async () => {
      first = app.actions.handleConnectToShare();
    });
    assert.equal(app.collaboration.isStartingConnect, true);

    await act(async () => {
      await app.actions.handleConnectToShare();
    });
    assert.equal(flushes, 1, "the second click saved nothing");
    assert.equal(app.collaboration.collaborationMode, "idle");

    await act(async () => {
      flush.resolve();
      await first;
    });
    assert.equal(app.collaboration.isStartingConnect, false);
    assert.equal(app.collaboration.collaborationMode, "connected");
  });
});
