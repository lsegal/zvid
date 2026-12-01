import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { knobEditText, parseKnobText } from "./knob-text.ts";

describe("knob type-in text", () => {
  it("opens a percent knob's editor in percent", () => {
    assert.equal(knobEditText(1, 100), "100");
    assert.equal(knobEditText(0.07, 100), "7");
    assert.equal(knobEditText(0.5), "0.5");
  });

  it("reads typed percentages back onto the 0–1 scale", () => {
    assert.equal(parseKnobText("50", 100), 0.5);
    assert.equal(parseKnobText("25%", 100), 0.25);
    assert.equal(parseKnobText(" −40 % ", 100), -0.4);
    assert.equal(parseKnobText("+10%", 100), 0.1);
  });

  it("reads other knobs in their stored units", () => {
    assert.equal(parseKnobText("1.5x"), 1.5);
    assert.equal(parseKnobText("90°"), 90);
    assert.equal(parseKnobText("abc", 100), undefined);
    assert.equal(parseKnobText("", 100), undefined);
  });
});
