import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseLayoutAnchor } from "./layout.ts";

describe("parseLayoutAnchor", () => {
  it("reads named positions case-insensitively", () => {
    assert.equal(parseLayoutAnchor("Top"), "top");
    assert.equal(parseLayoutAnchor("  BOTTOM Left "), "bottom");
    assert.equal(parseLayoutAnchor("Top Center"), "top");
    assert.equal(parseLayoutAnchor("Center"), "center");
    assert.equal(parseLayoutAnchor("Middle"), "center");
  });

  it("prefers a recognized name over the numeric value", () => {
    assert.equal(parseLayoutAnchor("Bottom", 0), "bottom");
    assert.equal(parseLayoutAnchor("Top", 1), "top");
  });

  it("falls back to the numeric value when the name is missing or unknown", () => {
    assert.equal(parseLayoutAnchor(undefined, 0), "top");
    assert.equal(parseLayoutAnchor("", 0.333), "top");
    assert.equal(parseLayoutAnchor("   ", 0.5), "center");
    assert.equal(parseLayoutAnchor("Left", 0.334), "center");
    assert.equal(parseLayoutAnchor("Right", 0.666), "center");
    assert.equal(parseLayoutAnchor(undefined, 0.667), "bottom");
    assert.equal(parseLayoutAnchor(undefined, 1), "bottom");
  });

  it("returns undefined when neither a name nor a finite number is given", () => {
    assert.equal(parseLayoutAnchor(undefined), undefined);
    assert.equal(parseLayoutAnchor("Left"), undefined);
    assert.equal(parseLayoutAnchor(undefined, Number.NaN), undefined);
    assert.equal(
      parseLayoutAnchor("Right", Number.POSITIVE_INFINITY),
      undefined,
    );
  });
});
