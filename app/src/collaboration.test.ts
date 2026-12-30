import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

type Call = [string, ...unknown[]];

const calls: Call[] = [];
const awarenessFields: [string, unknown][] = [];
(globalThis as { __collaborationTest?: unknown }).__collaborationTest = {
  calls,
  provider: {
    awareness: {
      setLocalStateField(field: string, value: unknown) {
        awarenessFields.push([field, value]);
      },
    },
  },
};

// The controller wires together its sibling modules, which open WebRTC rooms
// and timers. Each is replaced with a fake that records its calls, so this
// file tests only the wiring and lifecycle in collaboration.ts.
const fakeSource = (body: string) =>
  `data:text/javascript,${encodeURIComponent(
    `const t = globalThis.__collaborationTest;\n${body}`,
  )}`;

const FAKES: Record<string, string> = {
  "./collaboration-connection": fakeSource(
    `export function emitConnectionState(ctx) { t.calls.push(["emitConnectionState"]); }`,
  ),
  "./collaboration-host": fakeSource(
    `export function startHostTimer(ctx) { t.calls.push(["startHostTimer"]); return 3; }`,
  ),
  "./collaboration-media": fakeSource(
    `export function createMediaTransport(options) {
      t.calls.push(["createMediaTransport"]);
      t.mediaOptions = options;
      return {
        requestMedia(mediaId, requestOptions) {
          t.calls.push(["requestMedia", mediaId, requestOptions]);
          return t.mediaResult;
        },
      };
    }`,
  ),
  "./collaboration-room": fakeSource(
    `export function createRoomProvider(options, doc, log) {
      t.calls.push(["createRoomProvider", options.roomName]);
      return t.provider;
    }
    export function leaveRoom(ctx, cleanups) { t.calls.push(["leaveRoom", cleanups]); }
    export function startSignalingTimer(ctx) { t.calls.push(["startSignalingTimer"]); return 2; }
    export function watchProvider(ctx) { t.calls.push(["watchProvider"]); t.ctx = ctx; }
    export function watchSignaling(ctx) { t.calls.push(["watchSignaling"]); return ["cleanup"]; }`,
  ),
  "./collaboration-sync": fakeSource(
    `export function observeRoot(ctx) { t.calls.push(["observeRoot"]); }
    export function pushState(ctx, state) { t.calls.push(["pushState", state]); }
    export function startBootstrapTimer(ctx) { t.calls.push(["startBootstrapTimer"]); return 1; }`,
  ),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/src/collaboration.ts")) {
      const fake = FAKES[specifier];
      if (fake) {
        return { url: fake, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createCollaborationController } = await import("./collaboration.ts");
const { SHARE_END_FLUSH_MS } = await import("./collaboration-types.ts");
type Options =
  import("./collaboration-types.ts").CollaborationControllerOptions<
    Record<string, unknown>
  >;

const testState = (globalThis as { __collaborationTest?: unknown })
  .__collaborationTest as {
  ctx: { destroyed: boolean; isHost: boolean };
  mediaResult: Promise<Blob | null>;
  mediaOptions: { onChange(): void; log: unknown };
};

function createController(overrides: Partial<Options> = {}) {
  const logs: [string, unknown][] = [];
  const controller = createCollaborationController({
    roomName: "room-1",
    password: "secret",
    role: "guest",
    initialState: {},
    bootstrapState: { project: 1 },
    user: { name: "Guest", color: "#fff" },
    onRemoteState() {},
    onConnectionState() {},
    log: (event, detail) => logs.push([event, detail]),
    ...overrides,
  } as Options);
  return { controller, logs };
}

function callNames() {
  return calls.map(([name]) => name);
}

describe("createCollaborationController", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    calls.length = 0;
    awarenessFields.length = 0;
    mock.timers.enable({ apis: ["setTimeout"] });
    (globalThis as { window?: unknown }).window = globalThis;
  });

  afterEach(() => {
    mock.timers.reset();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  it("joins the room and publishes the local user and role", () => {
    createController({ role: "host" });

    assert.deepEqual(callNames(), [
      "createRoomProvider",
      "createMediaTransport",
      "startBootstrapTimer",
      "observeRoot",
      "watchSignaling",
      "startSignalingTimer",
      "startHostTimer",
      "watchProvider",
      "emitConnectionState",
    ]);
    assert.deepEqual(awarenessFields, [
      ["user", { name: "Guest", color: "#fff" }],
      ["role", "host"],
    ]);
    assert.equal(testState.ctx.isHost, true);

    calls.length = 0;
    testState.mediaOptions.onChange();
    assert.deepEqual(callNames(), ["emitConnectionState"]);
  });

  it("logs nothing by default", () => {
    createCollaborationController({
      roomName: "room-1",
      password: "secret",
      role: "guest",
      initialState: {},
      bootstrapState: {},
      user: { name: "Guest", color: "#fff" },
      onRemoteState() {},
      onConnectionState() {},
    } as Options);
    assert.equal(testState.ctx.isHost, false);
    assert.doesNotThrow(() => (testState.mediaOptions.log as () => void)());
  });

  it("forwards state pushes and media requests", () => {
    const { controller } = createController();
    calls.length = 0;

    const result = Promise.resolve(null);
    testState.mediaResult = result;
    const requestOptions = { signal: new AbortController().signal };

    controller.pushState({ project: 2 });
    assert.equal(controller.requestMedia("m1", requestOptions), result);

    assert.deepEqual(calls, [
      ["pushState", { project: 2 }],
      ["requestMedia", "m1", requestOptions],
    ]);
  });

  it("updates the user and cursor while connected", () => {
    const { controller } = createController();
    calls.length = 0;
    awarenessFields.length = 0;

    const user = { name: "Renamed", color: "#000" };
    controller.updateUser(user);
    controller.updateCursor({ x: 1, y: 2 });

    assert.deepEqual(awarenessFields, [
      ["user", user],
      ["cursor", { x: 1, y: 2 }],
    ]);
    assert.deepEqual(callNames(), ["emitConnectionState"]);
  });

  it("ends the share after flushing the share-ended flag", () => {
    const { controller, logs } = createController();
    calls.length = 0;
    awarenessFields.length = 0;

    controller.endShare();

    assert.equal(testState.ctx.destroyed, true);
    assert.deepEqual(awarenessFields, [["shareEnded", true]]);
    assert.deepEqual(logs.at(-1), [
      "collaboration:share:end",
      { room: "room-1" },
    ]);
    assert.deepEqual(calls, []);

    mock.timers.tick(SHARE_END_FLUSH_MS - 1);
    assert.deepEqual(calls, []);
    mock.timers.tick(1);
    assert.deepEqual(calls, [["leaveRoom", ["cleanup"]]]);
  });

  it("ignores updates and lifecycle calls once ended", () => {
    const { controller, logs } = createController();
    controller.endShare();
    mock.timers.tick(SHARE_END_FLUSH_MS);
    calls.length = 0;
    awarenessFields.length = 0;
    const logCount = logs.length;

    controller.updateUser({ name: "Late", color: "#000" });
    controller.updateCursor(null);
    controller.endShare();
    controller.destroy();
    mock.timers.tick(SHARE_END_FLUSH_MS);

    assert.deepEqual(awarenessFields, []);
    assert.deepEqual(calls, []);
    assert.equal(logs.length, logCount);
  });

  it("leaves the room at once when destroyed, only once", () => {
    const { controller } = createController();
    calls.length = 0;

    controller.destroy();
    assert.equal(testState.ctx.destroyed, true);
    assert.deepEqual(calls, [["leaveRoom", ["cleanup"]]]);

    controller.destroy();
    controller.endShare();
    mock.timers.tick(SHARE_END_FLUSH_MS);
    assert.deepEqual(calls, [["leaveRoom", ["cleanup"]]]);
  });
});
