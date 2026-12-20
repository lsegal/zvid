import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCssGradient } from "./css-gradient.ts";

function angleOf(value: string) {
  const gradient = parseCssGradient(value);
  if (gradient?.kind !== "linear") {
    assert.fail(`expected a linear gradient from ${value}`);
  }
  return gradient.angleDeg;
}

describe("parseCssGradient angles", () => {
  it("converts turn angles to degrees", () => {
    assert.equal(angleOf("linear-gradient(0.25turn, #f00, #00f)"), 90);
    assert.equal(angleOf("linear-gradient(-0.5turn, #f00, #00f)"), 180);
  });

  it("converts radian angles to degrees", () => {
    assert.ok(
      Math.abs(angleOf(`linear-gradient(${Math.PI}rad, #f00, #00f)`) - 180) <
        1e-9,
    );
    assert.ok(
      Math.abs(angleOf(`linear-gradient(${Math.PI / 2}rad, #f00, #00f)`) - 90) <
        1e-9,
    );
  });

  it("keeps unitless and degree angles as degrees", () => {
    assert.equal(angleOf("linear-gradient(45deg, #f00, #00f)"), 45);
    assert.equal(angleOf("linear-gradient(-90, #f00, #00f)"), 270);
  });

  it("rejects an angle whose number does not parse", () => {
    // `.` and `.deg` match the angle pattern but are not numbers, so they
    // are read as a color stop instead, which fails the whole gradient.
    assert.equal(parseCssGradient("linear-gradient(., #f00, #00f)"), undefined);
    assert.equal(
      parseCssGradient("linear-gradient(.deg, #f00, #00f)"),
      undefined,
    );
  });
});
