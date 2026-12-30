// Drives useCollaborationCursor through React with a fake window and a
// recording collaboration controller, and checks which cursors it sends.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

type Cursor = { x: number; y: number } | null;

const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;

// A window that only keeps its listeners, so the test can fire events and
// see what is still attached. React DOM reads `event` and
// `HTMLIFrameElement` off it while rendering.
const fakeWindow = Object.assign(new EventTarget(), {
  event: undefined,
  HTMLIFrameElement: class {},
});
const listenerCounts = new Map<string, number>();
const addEventListener = fakeWindow.addEventListener.bind(fakeWindow);
const removeEventListener = fakeWindow.removeEventListener.bind(fakeWindow);
fakeWindow.addEventListener = (type, listener, options) => {
  listenerCounts.set(type, (listenerCounts.get(type) ?? 0) + 1);
  addEventListener(type, listener, options);
};
fakeWindow.removeEventListener = (type, listener, options) => {
  listenerCounts.set(type, (listenerCounts.get(type) ?? 0) - 1);
  removeEventListener(type, listener, options);
};

// React itself needs the window to render and commit, so a test that runs
// the hook without one hides it only from the effects around the hook's.
let hideWindow = false;
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.defineProperty(globalThis, "window", {
  configurable: true,
  get: () => (hideWindow ? undefined : fakeWindow),
});

const { act, createElement, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCollaborationCursor } = await import("./useCollaboration-cursor.ts");

type Mode = "idle" | "host" | "guest";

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

function bounds(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  } as DOMRect;
}

function pointerMove(clientX: number, clientY: number) {
  const event = new Event("pointermove") as Event & {
    clientX: number;
    clientY: number;
  };
  event.clientX = clientX;
  event.clientY = clientY;
  fakeWindow.dispatchEvent(event);
}

const roots: { unmount(): void }[] = [];

async function renderCursor(
  mode: Mode,
  options: {
    rect?: DOMRect;
    shell?: boolean;
    lastKey?: string;
    withoutWindow?: boolean;
  } = {},
) {
  const sent: Cursor[] = [];
  let rect = options.rect ?? bounds(100, 50, 200, 100);
  const appShellRef = {
    current:
      options.shell === false
        ? null
        : ({ getBoundingClientRect: () => rect } as unknown as HTMLDivElement),
  };
  const collaborationControllerRef = {
    current: {
      updateCursor: (cursor: Cursor) => {
        sent.push(cursor);
      },
    },
  };
  const lastCollaborationCursorRef = { current: options.lastKey ?? "" };
  let currentMode = mode;

  function Harness() {
    useEffect(() => {
      hideWindow = options.withoutWindow === true;
    });
    useCollaborationCursor({
      appShellRef,
      collaborationControllerRef,
      collaborationMode: currentMode,
      lastCollaborationCursorRef,
    } as unknown as Parameters<typeof useCollaborationCursor>[0]);
    useEffect(() => {
      hideWindow = false;
    });
    return null;
  }

  const root = createRoot(stubContainer());
  roots.push(root);
  await act(async () => root.render(createElement(Harness)));
  return {
    sent,
    lastCollaborationCursorRef,
    appShellRef,
    setRect(next: DOMRect) {
      rect = next;
    },
    async setMode(next: Mode) {
      currentMode = next;
      await act(async () => root.render(createElement(Harness)));
    },
    async unmount() {
      roots.splice(roots.indexOf(root), 1);
      await act(async () => root.unmount());
    },
  };
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
});

process.on("exit", () => {
  if (previousWindow) {
    Object.defineProperty(globalThis, "window", previousWindow);
  } else {
    delete globals.window;
  }
});

describe("useCollaborationCursor", () => {
  it("sends the pointer as a fraction of the app shell while collaborating", async () => {
    const view = await renderCursor("host");

    pointerMove(150, 75);
    pointerMove(300, 150);

    assert.deepEqual(view.sent, [
      { x: 0.25, y: 0.25 },
      { x: 1, y: 1 },
    ]);
    assert.equal(view.lastCollaborationCursorRef.current, "1.000:1.000");
  });

  it("includes the shell's edges and sends null just outside them", async () => {
    const view = await renderCursor("guest");

    pointerMove(100, 50);
    pointerMove(99, 75);
    pointerMove(150, 151);
    pointerMove(301, 75);
    pointerMove(150, 49);

    assert.deepEqual(view.sent, [{ x: 0, y: 0 }, null]);
    assert.equal(view.lastCollaborationCursorRef.current, "");
  });

  it("skips moves that round to the cursor it already sent", async () => {
    const view = await renderCursor("host");

    pointerMove(150, 75);
    pointerMove(150.0001, 75.0001);
    pointerMove(150, 75);

    assert.deepEqual(view.sent, [{ x: 0.25, y: 0.25 }]);
    assert.equal(view.lastCollaborationCursorRef.current, "0.250:0.250");
  });

  it("sends null when the app shell has no size", async () => {
    const view = await renderCursor("host", { lastKey: "0.500:0.500" });

    view.setRect(bounds(100, 50, 0, 100));
    pointerMove(100, 75);
    view.setRect(bounds(100, 50, 200, 0));
    pointerMove(150, 50);

    assert.deepEqual(view.sent, [null]);
    assert.equal(view.lastCollaborationCursorRef.current, "");
  });

  it("ignores moves while the app shell is not mounted", async () => {
    const view = await renderCursor("host", { shell: false });

    pointerMove(150, 75);

    assert.deepEqual(view.sent, []);
  });

  it("clears the cursor when the window loses focus", async () => {
    const view = await renderCursor("host");

    pointerMove(150, 75);
    fakeWindow.dispatchEvent(new Event("blur"));
    fakeWindow.dispatchEvent(new Event("blur"));

    assert.deepEqual(view.sent, [{ x: 0.25, y: 0.25 }, null]);
  });

  it("clears the cursor and stops listening when collaboration ends", async () => {
    const view = await renderCursor("host");
    pointerMove(150, 75);
    assert.equal(listenerCounts.get("pointermove"), 1);
    assert.equal(listenerCounts.get("blur"), 1);

    await view.setMode("idle");
    pointerMove(200, 100);

    assert.deepEqual(view.sent, [{ x: 0.25, y: 0.25 }, null]);
    assert.equal(listenerCounts.get("pointermove"), 0);
    assert.equal(listenerCounts.get("blur"), 0);
  });

  it("clears a stale cursor when it starts idle and never listens", async () => {
    const view = await renderCursor("idle", { lastKey: "0.250:0.250" });

    pointerMove(150, 75);

    assert.deepEqual(view.sent, [null]);
    assert.equal(view.lastCollaborationCursorRef.current, "");
    assert.equal(listenerCounts.get("pointermove") ?? 0, 0);
  });

  it("clears the cursor and removes its listeners on unmount", async () => {
    const view = await renderCursor("guest");
    pointerMove(150, 75);

    await view.unmount();
    pointerMove(200, 100);
    fakeWindow.dispatchEvent(new Event("blur"));

    assert.deepEqual(view.sent, [{ x: 0.25, y: 0.25 }, null]);
    assert.equal(listenerCounts.get("pointermove"), 0);
    assert.equal(listenerCounts.get("blur"), 0);
  });

  it("does nothing without a window", async () => {
    const view = await renderCursor("host", {
      lastKey: "0.250:0.250",
      withoutWindow: true,
    });
    await view.setMode("idle");
    pointerMove(150, 75);
    fakeWindow.dispatchEvent(new Event("blur"));
    await view.unmount();

    assert.deepEqual(view.sent, []);
    assert.equal(view.lastCollaborationCursorRef.current, "0.250:0.250");
    assert.equal(listenerCounts.get("pointermove") ?? 0, 0);
  });
});
