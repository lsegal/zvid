import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getKeyboardResizeWidth } from "./width-resize-handle.ts";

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
