import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSaveHealth } from "./save-health.ts";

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
});
