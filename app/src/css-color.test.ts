import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clamp, formatCssColor, parseCssColor } from "./css-color.ts";

describe("parseCssColor", () => {
  it("scales percentage channels to their range", () => {
    assert.deepEqual(parseCssColor("rgb(100%, 50%, 0%)"), {
      r: 255,
      g: 127.5,
      b: 0,
      a: 1,
    });
    assert.deepEqual(parseCssColor("rgba(0 0 0 / 25%)"), {
      r: 0,
      g: 0,
      b: 0,
      a: 0.25,
    });
  });

  it("rejects channels that are not numbers", () => {
    assert.equal(parseCssColor("rgb(red, 0, 0)"), undefined);
    assert.equal(parseCssColor("rgba(0, 0, 0, none)"), undefined);
  });

  it("clamps out-of-range channels", () => {
    assert.deepEqual(parseCssColor("rgba(300, -5, 120%, 2)"), {
      r: 255,
      g: 0,
      b: 255,
      a: 1,
    });
  });

  it("parses short and long hex forms", () => {
    assert.deepEqual(parseCssColor("#f008"), {
      r: 255,
      g: 0,
      b: 0,
      a: 0x88 / 255,
    });
    assert.deepEqual(parseCssColor(" #00FF00 "), { r: 0, g: 255, b: 0, a: 1 });
  });

  it("rejects empty, unknown and wrongly sized inputs", () => {
    assert.equal(parseCssColor(undefined), undefined);
    assert.equal(parseCssColor("  "), undefined);
    assert.equal(parseCssColor("hsl(0, 0%, 0%)"), undefined);
    assert.equal(parseCssColor("rgb(1, 2)"), undefined);
    assert.equal(parseCssColor("rgba(1, 2, 3, 4, 5)"), undefined);
  });
});

describe("formatCssColor", () => {
  it("round-trips through parseCssColor", () => {
    const text = formatCssColor({ r: 12.4, g: 99.6, b: 255, a: 0.12345 });
    assert.equal(text, "rgba(12,100,255,0.123)");
    assert.deepEqual(parseCssColor(text), { r: 12, g: 100, b: 255, a: 0.123 });
  });
});

describe("clamp", () => {
  it("limits a value to the range", () => {
    assert.equal(clamp(-1, 0, 1), 0);
    assert.equal(clamp(2, 0, 1), 1);
    assert.equal(clamp(0.5, 0, 1), 0.5);
  });
});
