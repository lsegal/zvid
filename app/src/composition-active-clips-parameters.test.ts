import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VisualState } from "./composition-active-clips.ts";
import {
  applyLayoutParameters,
  applyVisualParameters,
  clamp,
} from "./composition-active-clips-parameters.ts";

function baseState(): VisualState {
  return {
    opacity: 1,
    scale: 1,
    translateX: 0,
    translateY: 0,
    rotationDeg: 0,
    brightness: 0,
    contrast: 1,
    saturation: 1,
    layoutAnchor: "center",
  };
}

function visualWith(key: string, value: string, numericValue?: number) {
  const state = baseState();
  applyVisualParameters(state, [{ key, value, numericValue }]);
  return state;
}

describe("clamp", () => {
  it("bounds a value to the range", () => {
    assert.equal(clamp(-3, 0, 1), 0);
    assert.equal(clamp(0.4, 0, 1), 0.4);
    assert.equal(clamp(9, 0, 1), 1);
  });
});

describe("applyVisualParameters", () => {
  it("reads opacity, alpha and mix as a unit value or a percentage", () => {
    assert.equal(visualWith("Opacity", "0.25").opacity, 0.25);
    assert.equal(visualWith("layerAlpha", "50").opacity, 0.5);
    assert.equal(visualWith("mix", "", 1.2).opacity, 1);
    assert.equal(visualWith("opacity", "-0.5").opacity, 0);
    assert.equal(
      visualWith("opacity", "", Number.POSITIVE_INFINITY).opacity,
      1,
    );
    // Over 100 is not a percentage, so it clamps to fully opaque.
    assert.equal(visualWith("opacity", "250").opacity, 1);
  });

  it("reads scale and zoom, treating values over 4 as percentages", () => {
    assert.equal(visualWith("Scale", "2").scale, 2);
    assert.equal(visualWith("zoom", "150").scale, 1.5);
    assert.equal(visualWith("scale", "0").scale, 0.1);
    assert.equal(visualWith("scale", "2000").scale, 8);
  });

  it("reads x and y offsets, treating values outside -1..1 as percentages", () => {
    assert.equal(visualWith("x", "0.5").translateX, 0.5);
    assert.equal(visualWith("PositionX", "25").translateX, 0.25);
    assert.equal(visualWith("translateX", "-300").translateX, -2);
    assert.equal(visualWith("y", "-0.75").translateY, -0.75);
    assert.equal(visualWith("positionY", "-40").translateY, -0.4);
    assert.equal(visualWith("translatey", "500").translateY, 2);
  });

  it("reads rotation in degrees unchanged", () => {
    assert.equal(visualWith("Rotation", "45").rotationDeg, 45);
    assert.equal(visualWith("rotate", "", -720).rotationDeg, -720);
  });

  it("reads brightness and exposure with a zero fallback", () => {
    assert.equal(visualWith("brightness", "0.3").brightness, 0.3);
    assert.equal(visualWith("exposure", "-50").brightness, -0.5);
    assert.equal(visualWith("brightness", "", Number.NaN).brightness, 0);
    assert.equal(visualWith("brightness", "1.4").brightness, 1);
  });

  it("reads contrast and saturation, treating values over 4 as percentages", () => {
    assert.equal(visualWith("Contrast", "1.5").contrast, 1.5);
    assert.equal(visualWith("contrast", "200").contrast, 2);
    assert.equal(visualWith("contrast", "-1").contrast, 0);
    assert.equal(visualWith("saturation", "3").saturation, 3);
    assert.equal(visualWith("sat", "50").saturation, 0.5);
    assert.equal(visualWith("saturation", "1000").saturation, 4);
  });

  it("prefers numericValue over the string value", () => {
    assert.equal(visualWith("rotation", "10", 90).rotationDeg, 90);
  });

  it("skips non-numeric and unknown parameters", () => {
    const state = baseState();
    applyVisualParameters(state, [
      { key: "opacity", value: "half" },
      { key: "blendMode", value: "0.5" },
    ]);
    assert.deepEqual(state, baseState());
  });

  it("applies the first matching rule only", () => {
    // "opacityScale" names both opacity and scale; opacity wins.
    const state = visualWith("opacityScale", "0.5");
    assert.equal(state.opacity, 0.5);
    assert.equal(state.scale, 1);
  });

  it("applies every parameter in order, later ones winning", () => {
    const state = baseState();
    applyVisualParameters(state, [
      { key: "scale", value: "2" },
      { key: "x", value: "0.1" },
      { key: "scale", value: "3" },
    ]);
    assert.equal(state.scale, 3);
    assert.equal(state.translateX, 0.1);
  });
});

describe("applyLayoutParameters", () => {
  function layoutWith(
    parameters: Array<{ key: string; value: string; numericValue?: number }>,
  ) {
    const state = baseState();
    applyLayoutParameters(state, parameters);
    return state.layoutAnchor;
  }

  it("reads anchor, align and position keys by name", () => {
    assert.equal(layoutWith([{ key: "Anchor", value: " Top " }]), "top");
    assert.equal(
      layoutWith([{ key: "verticalAlign", value: "bottom" }]),
      "bottom",
    );
    assert.equal(
      layoutWith([{ key: "position", value: "", numericValue: 0.9 }]),
      "bottom",
    );
  });

  it("reads a numeric anchor from the string value", () => {
    assert.equal(layoutWith([{ key: "anchor", value: "0.1" }]), "top");
  });

  it("ignores other keys and unparseable anchors", () => {
    assert.equal(
      layoutWith([
        { key: "opacity", value: "top" },
        { key: "positionX", value: "bottom" },
      ]),
      "center",
    );
    const state = baseState();
    state.layoutAnchor = "top";
    applyLayoutParameters(state, [{ key: "anchor", value: "sideways" }]);
    assert.equal(state.layoutAnchor, "top");
  });

  it("lets a later anchor parameter win", () => {
    assert.equal(
      layoutWith([
        { key: "anchor", value: "top" },
        { key: "align", value: "bottom" },
      ]),
      "bottom",
    );
  });
});
