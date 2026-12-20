import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  createSaveHealth,
  type SaveFailure,
  type SaveHealth,
  saveHealth,
  useSaveFailure,
} from "./save-health.ts";

describe("createSaveHealth", () => {
  it("keeps a failure until a save from the same source succeeds", () => {
    const health = createSaveHealth();
    let notified = 0;
    health.subscribe(() => {
      notified += 1;
    });
    assert.equal(health.getFailure(), null);

    health.reportFailure(
      "autosave",
      new Error("connection is closing"),
      () => {},
    );
    assert.equal(health.getFailure()?.message, "connection is closing");
    assert.equal(health.getFailure()?.source, "autosave");

    health.reportSuccess("library");
    assert.equal(health.getFailure()?.source, "autosave");

    health.reportSuccess("autosave");
    assert.equal(health.getFailure(), null);
    assert.equal(notified, 2);
  });

  it("shows the latest failure and falls back to the other source", () => {
    const health = createSaveHealth();
    health.reportFailure("autosave", "first", () => {});
    health.reportFailure("library", new Error("second"), () => {});
    assert.equal(health.getFailure()?.source, "library");
    health.reportSuccess("library");
    assert.equal(health.getFailure()?.message, "first");
  });

  it("keeps the retry for the failed save", () => {
    const health = createSaveHealth();
    let retried = 0;
    health.reportFailure("library", "nope", () => {
      retried += 1;
    });
    health.getFailure()?.retry();
    assert.equal(retried, 1);
  });

  it("stops notifying after unsubscribe", () => {
    const health = createSaveHealth();
    let notified = 0;
    const unsubscribe = health.subscribe(() => {
      notified += 1;
    });
    unsubscribe();
    health.reportFailure("autosave", "x", () => {});
    assert.equal(notified, 0);
  });

  it("does not notify when clearing a source that is not the shown failure", () => {
    const health = createSaveHealth();
    health.reportFailure("autosave", "older", () => {});
    health.reportFailure("library", "newer", () => {});
    const shown = health.getFailure();
    let notified = 0;
    health.subscribe(() => {
      notified += 1;
    });

    health.reportSuccess("autosave");

    assert.equal(health.getFailure(), shown);
    assert.equal(health.getFailure()?.message, "newer");
    assert.equal(notified, 0);
  });
});

// React DOM renders a component that returns null without touching the DOM,
// so a stub container and the few globals its update path reads are enough
// to drive the real hook under the node test runner.
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window ??= globalThis;
globals.HTMLIFrameElement ??= class {};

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

describe("useSaveFailure", () => {
  let root: Root | undefined;
  let renders: (SaveFailure | null)[] = [];

  async function render(health?: SaveHealth) {
    renders = [];
    function Probe() {
      renders.push(health ? useSaveFailure(health) : useSaveFailure());
      return null;
    }
    root = createRoot(stubContainer());
    await act(async () => root?.render(createElement(Probe)));
  }

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    saveHealth.reportSuccess("autosave");
    saveHealth.reportSuccess("library");
  });

  it("re-renders with the current failure as saves fail and recover", async () => {
    const health = createSaveHealth();
    await render(health);
    assert.equal(renders.at(-1), null);

    await act(async () => {
      health.reportFailure("library", new Error("quota exceeded"), () => {});
    });
    assert.equal(renders.at(-1)?.source, "library");
    assert.equal(renders.at(-1)?.message, "quota exceeded");

    await act(async () => health.reportSuccess("library"));
    assert.equal(renders.at(-1), null);
  });

  it("stops listening once unmounted", async () => {
    const health = createSaveHealth();
    await render(health);
    await act(async () => root?.unmount());
    root = undefined;
    const count = renders.length;

    health.reportFailure("autosave", "late", () => {});

    assert.equal(renders.length, count);
  });

  it("reads the shared save health by default", async () => {
    await render();
    assert.equal(renders.at(-1), null);

    await act(async () => {
      saveHealth.reportFailure("autosave", "disk full", () => {});
    });
    assert.equal(renders.at(-1)?.source, "autosave");
    assert.equal(renders.at(-1)?.message, "disk full");
  });
});
