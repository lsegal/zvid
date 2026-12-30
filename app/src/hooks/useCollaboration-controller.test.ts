// The hooks read import.meta.env, which Vite types and the test project
// does not.
/// <reference types="vite/client" />
// Drives useCollaborationController with fake collaboration and config
// modules, so each test decides when the ICE server lookup settles and what
// the controller factory does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";

const CONTROLLER_HOOK = "/src/hooks/useCollaboration-controller.ts";

// The controller factory, handed to whatever the running test installs.
const FAKE_COLLABORATION = `
export function createCollaborationController(options) {
  return globalThis.__createCollaborationController(options);
}
`;

// The config the hook reads, with the ICE server lookup left to the test.
const FAKE_CONFIG = `
export const IDLE_COLLABORATION_STATE = {
  status: "idle",
  diagnostics: { lastError: null, signaling: "idle" },
};
export const SIGNALING_ENDPOINT_POLICY = { name: "test-policy" };
export function getSessionIceServers() {
  return globalThis.__getSessionIceServers();
}
export function parseSignalingUrls(value) {
  return value.split(",").map((url) => url.trim()).filter(Boolean);
}
export function getCollaborationRole(mode) {
  return mode === "sharing" ? "host" : "guest";
}
`;

function dataUrl(source: string) {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(CONTROLLER_HOOK)) {
      if (specifier === "../collaboration") {
        return { url: dataUrl(FAKE_COLLABORATION), shortCircuit: true };
      }
      if (specifier === "../app/collaboration-config.ts") {
        return { url: dataUrl(FAKE_CONFIG), shortCircuit: true };
      }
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

const globals = globalThis as Record<string, unknown>;
globals.__viteEnv = { DEV: true };
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};
// logClient narrates every room join and refusal.
const logged: unknown[][] = [];
console.info = (...args: unknown[]) => {
  logged.push(args);
};

// Imported after the hooks and globals above are in place.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCollaborationController } = await import(
  "./useCollaboration-controller.ts"
);
const { INITIAL_PROJECT_STATE } = await import("../app/constants.ts");

type Inputs = Parameters<typeof useCollaborationController>[0];
type ProjectState = typeof INITIAL_PROJECT_STATE;

type ControllerOptions = {
  roomName: string;
  password: string;
  signalingUrls: string[];
  signalingPolicy: unknown;
  role: string;
  iceServers: unknown;
  initialState: unknown;
  bootstrapState: unknown;
  user: { name: string; color: string };
  onRemoteState: (state: ProjectState) => void;
  onConnectionState: (state: unknown) => void;
  onShareEnded: () => void;
  resolveMedia: unknown;
};

type FakeController = { destroyed: number; destroy(): void };

function fakeController(): FakeController {
  return {
    destroyed: 0,
    destroy() {
      this.destroyed += 1;
    },
  };
}

// An ICE server lookup the test settles when it chooses.
function deferredIceServers() {
  let resolve: (servers: unknown) => void = () => {};
  const promise = new Promise((done) => {
    resolve = done;
  });
  globals.__getSessionIceServers = () => promise;
  return resolve;
}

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

type Calls = {
  events: string[];
  dispatched: unknown[];
  connectionStates: unknown[];
  iceServers: unknown[];
};

function buildInputs(
  collaboration: Partial<Inputs["collaboration"]>,
  snapshot: ProjectState = INITIAL_PROJECT_STATE,
) {
  const calls: Calls = {
    events: [],
    dispatched: [],
    connectionStates: [],
    iceServers: [],
  };
  const record = (event: string) => (value: unknown) => {
    calls.events.push(`${event}:${JSON.stringify(value)}`);
  };
  const resolvePeerMedia = async () => null;
  const inputs = {
    collaboration: {
      initialCollaborationConfig: { name: "Default Name" },
      collaborationRoom: "  room-1  ",
      collaborationPassword: "  secret  ",
      collaborationSignaling: "wss://a.example, wss://b.example",
      collaborationName: "  Ada  ",
      collaborationMode: "sharing",
      collaborationColor: "#ff0000",
      collaborationControllerRef: { current: null },
      setCollaborationState: (state: unknown) => {
        calls.connectionStates.push(state);
      },
      setCollaborationIceServers: (servers: unknown) => {
        calls.iceServers.push(servers);
      },
      ...collaboration,
    },
    projectSnapshotRef: { current: snapshot },
    dispatchProjectHistory: (action: unknown) => {
      calls.dispatched.push(action);
    },
    setIsPlaying: record("setIsPlaying"),
    stopTimelineAudibleScrub: () => {
      calls.events.push("stopTimelineAudibleScrub");
    },
    setDragPreviewClips: record("setDragPreviewClips"),
    setDragState: record("setDragState"),
    setPendingSelection: record("setPendingSelection"),
    setTimelineDragState: record("setTimelineDragState"),
    resolvePeerMedia,
    abortPeerMediaTransfers: () => {
      calls.events.push("abortPeerMediaTransfers");
    },
  } as unknown as Inputs;
  return { inputs, calls };
}

const roots: { unmount(): void }[] = [];

async function render(inputs: Inputs) {
  const harness: {
    shareEndedRef?: ReturnType<typeof useCollaborationController>;
  } = {};
  function Host() {
    harness.shareEndedRef = useCollaborationController(inputs);
    return null;
  }
  const root = createRoot(stubContainer());
  roots.push(root);
  await act(async () => root.render(createElement(Host)));
  return {
    harness,
    unmount: () => act(async () => root.unmount()),
  };
}

// Lets a settled ICE server lookup run the hook's continuation.
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  globals.__createCollaborationController = undefined;
  globals.__getSessionIceServers = undefined;
  logged.length = 0;
});

describe("useCollaborationController", () => {
  it("tears down the current controller while idle", async () => {
    const existing = fakeController();
    const { inputs, calls } = buildInputs({
      collaborationMode: "idle",
      collaborationControllerRef: { current: existing as never },
    });
    globals.__getSessionIceServers = () => {
      throw new Error("an idle hook must not look up ICE servers");
    };

    await render(inputs);

    assert.equal(existing.destroyed, 1);
    assert.equal(inputs.collaboration.collaborationControllerRef.current, null);
    assert.deepEqual(calls.events, ["abortPeerMediaTransfers"]);
  });

  it("treats a blank room name as idle", async () => {
    const { inputs, calls } = buildInputs({ collaborationRoom: "   " });
    globals.__getSessionIceServers = () => {
      throw new Error("a blank room must not look up ICE servers");
    };

    await render(inputs);

    assert.deepEqual(calls.events, ["abortPeerMediaTransfers"]);
  });

  it("builds a controller for the room once ICE servers arrive", async () => {
    const resolveIce = deferredIceServers();
    const created: ControllerOptions[] = [];
    const controller = fakeController();
    globals.__createCollaborationController = (options: ControllerOptions) => {
      created.push(options);
      return controller;
    };
    const { inputs, calls } = buildInputs({});
    const { harness, unmount } = await render(inputs);

    assert.equal(created.length, 0);
    const iceServers = [{ urls: "stun:stun.example" }];
    resolveIce(iceServers);
    await flush();

    assert.deepEqual(calls.iceServers, [iceServers]);
    assert.equal(created.length, 1);
    const [options] = created;
    assert.equal(options.roomName, "room-1");
    assert.equal(options.password, "secret");
    assert.deepEqual(options.signalingUrls, [
      "wss://a.example",
      "wss://b.example",
    ]);
    assert.deepEqual(options.signalingPolicy, { name: "test-policy" });
    assert.equal(options.role, "host");
    assert.equal(options.iceServers, iceServers);
    assert.equal(options.initialState, INITIAL_PROJECT_STATE);
    assert.equal(options.bootstrapState, INITIAL_PROJECT_STATE);
    assert.deepEqual(options.user, { name: "Ada", color: "#ff0000" });
    assert.equal(options.resolveMedia, inputs.resolvePeerMedia);
    assert.equal(
      inputs.collaboration.collaborationControllerRef.current,
      controller,
    );

    // The share-ended callback runs whatever handler the caller set last.
    let ended = 0;
    assert.ok(harness.shareEndedRef);
    harness.shareEndedRef.current = () => {
      ended += 1;
    };
    options.onShareEnded();
    assert.equal(ended, 1);

    options.onConnectionState({ status: "connected" });
    assert.deepEqual(calls.connectionStates, [{ status: "connected" }]);

    await unmount();

    assert.equal(controller.destroyed, 1);
    assert.equal(inputs.collaboration.collaborationControllerRef.current, null);
    assert.deepEqual(calls.events, ["abortPeerMediaTransfers"]);
  });

  it("falls back to the default name for a blank collaborator name", async () => {
    const resolveIce = deferredIceServers();
    const created: ControllerOptions[] = [];
    globals.__createCollaborationController = (options: ControllerOptions) => {
      created.push(options);
      return fakeController();
    };
    const { inputs } = buildInputs({
      collaborationName: "   ",
      collaborationMode: "connected",
    });
    await render(inputs);

    resolveIce([]);
    await flush();

    assert.equal(created[0]?.user.name, "Default Name");
    assert.equal(created[0]?.role, "guest");
  });

  it("leaves a newer controller in the ref when an older one cleans up", async () => {
    const resolveIce = deferredIceServers();
    const controller = fakeController();
    globals.__createCollaborationController = () => controller;
    const { inputs } = buildInputs({});
    const { unmount } = await render(inputs);
    resolveIce([]);
    await flush();

    const newer = fakeController();
    inputs.collaboration.collaborationControllerRef.current = newer as never;
    await unmount();

    assert.equal(controller.destroyed, 1);
    assert.equal(newer.destroyed, 0);
    assert.equal(
      inputs.collaboration.collaborationControllerRef.current,
      newer,
    );
  });

  it("builds no controller when the room changes before ICE servers arrive", async () => {
    const resolveIce = deferredIceServers();
    let created = 0;
    globals.__createCollaborationController = () => {
      created += 1;
      return fakeController();
    };
    const { inputs, calls } = buildInputs({});
    const { unmount } = await render(inputs);

    await unmount();
    resolveIce([{ urls: "stun:late.example" }]);
    await flush();

    assert.equal(created, 0);
    assert.deepEqual(calls.iceServers, []);
    assert.equal(inputs.collaboration.collaborationControllerRef.current, null);
    assert.deepEqual(calls.events, ["abortPeerMediaTransfers"]);
  });

  for (const [label, thrown, message] of [
    [
      "an Error",
      new Error("Room needs a share secret."),
      "Room needs a share secret.",
    ],
    ["a non-Error value", "no secret", "no secret"],
  ] as const) {
    it(`reports a refused room when the factory throws ${label}`, async () => {
      const resolveIce = deferredIceServers();
      globals.__createCollaborationController = () => {
        throw thrown;
      };
      const { inputs, calls } = buildInputs({});
      await render(inputs);

      resolveIce([]);
      await flush();

      assert.equal(
        inputs.collaboration.collaborationControllerRef.current,
        null,
      );
      assert.deepEqual(calls.connectionStates, [
        {
          status: "idle",
          diagnostics: { lastError: message, signaling: "idle" },
        },
      ]);
      assert.ok(
        logged.some((args) =>
          JSON.stringify(args).includes("collaboration:room:refused"),
        ),
        "logs the refusal",
      );
    });
  }

  describe("applying a peer's project state", () => {
    async function connect(snapshot: ProjectState) {
      const resolveIce = deferredIceServers();
      const created: ControllerOptions[] = [];
      globals.__createCollaborationController = (
        options: ControllerOptions,
      ) => {
        created.push(options);
        return fakeController();
      };
      const built = buildInputs({}, snapshot);
      await render(built.inputs);
      resolveIce([]);
      await flush();
      const [options] = created;
      assert.ok(options);
      return { ...built, options };
    }

    it("ignores a state that matches this machine's", async () => {
      const { options, calls } = await connect(INITIAL_PROJECT_STATE);

      options.onRemoteState(structuredClone(INITIAL_PROJECT_STATE));

      assert.deepEqual(calls.dispatched, []);
      assert.deepEqual(calls.events, []);
    });

    it("stops playback and drags, then replaces the project", async () => {
      const { options, calls } = await connect(INITIAL_PROJECT_STATE);
      const remote = {
        ...structuredClone(INITIAL_PROJECT_STATE),
        sessionName: "Peer session",
      };

      options.onRemoteState(remote);

      assert.deepEqual(calls.events, [
        "setIsPlaying:false",
        "stopTimelineAudibleScrub",
        "setDragPreviewClips:null",
        "setDragState:null",
        "setPendingSelection:null",
        "setTimelineDragState:null",
      ]);
      assert.equal(calls.dispatched.length, 1);
      const [action] = calls.dispatched as {
        type: string;
        snapshot: ProjectState;
      }[];
      assert.equal(action.type, "replace");
      assert.equal(action.snapshot.sessionName, "Peer session");
    });
  });
});
