import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ControlFailure, type ControlHost } from "../types.ts";
import { sessionCommands } from "./session.ts";

function command(name: string) {
  const found = sessionCommands.find((entry) => entry.name === name);
  assert.ok(found, `missing command ${name}`);
  return found;
}

type FakeOptions = {
  blocker?: string;
  undoLabel?: string;
  redoLabel?: string;
};

// Only the host methods these session commands call; everything else throws.
function fakeHost(options: FakeOptions = {}) {
  const calls: string[] = [];
  const host = {
    newSessionBlocker: () => options.blocker,
    hasUnsavedChanges: () => {
      calls.push("hasUnsavedChanges");
      return false;
    },
    newSession: () => calls.push("newSession"),
    canUndo: () => options.undoLabel,
    canRedo: () => options.redoLabel,
    undo: () => calls.push("undo"),
    redo: () => calls.push("redo"),
  };
  return { host: host as unknown as ControlHost, calls };
}

function assertUnavailable(run: () => unknown, message: string | RegExp) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ControlFailure);
    assert.equal(error.code, "unavailable");
    if (typeof message === "string") {
      assert.equal(error.message, message);
    } else {
      assert.match(error.message, message);
    }
    return true;
  });
}

describe("session commands", () => {
  it("refuses new_session while the host reports a blocker", () => {
    const { host, calls } = fakeHost({ blocker: "An export is running." });
    assertUnavailable(
      () =>
        command("new_session").run(host, { discardUnsavedChanges: true }),
      "An export is running.",
    );
    assert.deepEqual(calls, []);
  });

  it("refuses undo and redo when there is nothing to undo or redo", () => {
    const { host, calls } = fakeHost();
    assertUnavailable(
      () => command("undo").run(host, {}),
      "There is nothing to undo.",
    );
    assertUnavailable(
      () => command("redo").run(host, {}),
      "There is nothing to redo.",
    );
    assert.deepEqual(calls, []);
  });

  it("undoes and redoes the labelled edit when one is available", () => {
    const { host, calls } = fakeHost({
      undoLabel: "Move clip",
      redoLabel: "Trim clip",
    });
    assert.deepEqual(command("undo").run(host, {}), { undid: "Move clip" });
    assert.deepEqual(command("redo").run(host, {}), { redid: "Trim clip" });
    assert.deepEqual(calls, ["undo", "redo"]);
  });
});
