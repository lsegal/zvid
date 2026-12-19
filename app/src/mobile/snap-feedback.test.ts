import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createSnapFeedback } from "./snap-feedback.ts";

describe("createSnapFeedback", () => {
  it("buzzes when a touch drag reaches a new snap point", () => {
    const buzzes: number[] = [];
    const feedback = createSnapFeedback((ms) => buzzes.push(ms));
    assert.equal(feedback.update("touch", true, 4), false);
    assert.equal(feedback.update("touch", true, 4), false);
    assert.equal(feedback.update("touch", true, 4.5), true);
    assert.deepEqual(buzzes, [8]);
  });

  it("stays quiet for mice, pens and unsnapped drags", () => {
    const buzzes: number[] = [];
    const feedback = createSnapFeedback((ms) => buzzes.push(ms));
    feedback.update("mouse", true, 1);
    feedback.update("mouse", true, 2);
    feedback.update("touch", false, 3);
    feedback.update("touch", false, 3.1);
    assert.deepEqual(buzzes, []);
  });

  it("starts over after a reset", () => {
    const buzzes: number[] = [];
    const feedback = createSnapFeedback((ms) => buzzes.push(ms));
    feedback.update("touch", true, 1);
    feedback.reset();
    assert.equal(feedback.update("touch", true, 2), false);
    assert.deepEqual(buzzes, []);
  });

  describe("default device vibration", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    function setNavigator(value: unknown) {
      Object.defineProperty(globalThis, "navigator", {
        value,
        configurable: true,
        writable: true,
      });
    }

    afterEach(() => {
      if (original) {
        Object.defineProperty(globalThis, "navigator", original);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    });

    it("vibrates through navigator.vibrate on a new touch snap point", () => {
      const calls: number[] = [];
      setNavigator({
        vibrate: (ms: number) => {
          calls.push(ms);
          return true;
        },
      });
      const feedback = createSnapFeedback();
      assert.equal(feedback.update("touch", true, 1), false);
      assert.deepEqual(calls, []);
      assert.equal(feedback.update("touch", true, 2), true);
      assert.deepEqual(calls, [8]);
    });

    it("still reports the buzz when the browser has no vibrate API", () => {
      setNavigator({});
      const feedback = createSnapFeedback();
      feedback.update("touch", true, 1);
      assert.equal(feedback.update("touch", true, 2), true);
    });

    it("does nothing when there is no navigator", () => {
      setNavigator(undefined);
      assert.equal(typeof navigator, "undefined");
      const feedback = createSnapFeedback();
      feedback.update("touch", true, 1);
      assert.equal(feedback.update("touch", true, 2), true);
    });
  });
});
