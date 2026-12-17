import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  getKeyboardResizeWidth,
  handleWidthResizeKeyDown,
  releaseHeldPointerCapture,
} from "./width-resize-handle.ts";

const limits = { width: 300, step: 20, min: 200, max: 600 };

describe("getKeyboardResizeWidth", () => {
  it("widens with the grow arrow and narrows with the other", () => {
    const leftGrows = { ...limits, growKey: "ArrowLeft" } as const;
    assert.equal(getKeyboardResizeWidth("ArrowLeft", leftGrows), 320);
    assert.equal(getKeyboardResizeWidth("ArrowRight", leftGrows), 280);

    const rightGrows = { ...limits, growKey: "ArrowRight" } as const;
    assert.equal(getKeyboardResizeWidth("ArrowRight", rightGrows), 320);
    assert.equal(getKeyboardResizeWidth("ArrowLeft", rightGrows), 280);
  });

  it("jumps to the limits with Home and End", () => {
    const options = { ...limits, growKey: "ArrowLeft" } as const;
    assert.equal(getKeyboardResizeWidth("Home", options), 200);
    assert.equal(getKeyboardResizeWidth("End", options), 600);
  });

  it("ignores other keys", () => {
    const options = { ...limits, growKey: "ArrowLeft" } as const;
    assert.equal(getKeyboardResizeWidth("ArrowUp", options), undefined);
    assert.equal(getKeyboardResizeWidth("a", options), undefined);
  });
});

function fakeKeyEvent(key: string) {
  const calls: string[] = [];
  const event = {
    key,
    preventDefault: () => calls.push("preventDefault"),
    stopPropagation: () => calls.push("stopPropagation"),
  } as unknown as ReactKeyboardEvent<HTMLHRElement>;
  return { event, calls };
}

describe("handleWidthResizeKeyDown", () => {
  const options = { ...limits, growKey: "ArrowRight" } as const;

  it("commits the next width and consumes the event for resize keys", () => {
    for (const [key, expected] of [
      ["ArrowRight", 320],
      ["ArrowLeft", 280],
      ["Home", 200],
      ["End", 600],
    ] as const) {
      const { event, calls } = fakeKeyEvent(key);
      const committed: number[] = [];
      handleWidthResizeKeyDown(event, options, (width) =>
        committed.push(width),
      );
      assert.deepEqual(committed, [expected]);
      assert.deepEqual(calls, ["preventDefault", "stopPropagation"]);
    }
  });

  it("leaves other keys alone", () => {
    const { event, calls } = fakeKeyEvent("Enter");
    const committed: number[] = [];
    handleWidthResizeKeyDown(event, options, (width) => committed.push(width));
    assert.deepEqual(committed, []);
    assert.deepEqual(calls, []);
  });
});

function fakePointerEvent(pointerId: number, captured: Set<number>) {
  const released: number[] = [];
  const event = {
    pointerId,
    currentTarget: {
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => {
        released.push(id);
        captured.delete(id);
      },
    },
  } as unknown as ReactPointerEvent<HTMLHRElement>;
  return { event, released };
}

describe("releaseHeldPointerCapture", () => {
  it("releases a pointer the handle has captured", () => {
    const captured = new Set([7]);
    const { event, released } = fakePointerEvent(7, captured);
    releaseHeldPointerCapture(event);
    assert.deepEqual(released, [7]);
    assert.equal(captured.has(7), false);
  });

  it("does nothing when the pointer is not captured", () => {
    const captured = new Set([3]);
    const { event, released } = fakePointerEvent(7, captured);
    releaseHeldPointerCapture(event);
    assert.deepEqual(released, []);
    assert.equal(captured.has(3), true);
  });
});
