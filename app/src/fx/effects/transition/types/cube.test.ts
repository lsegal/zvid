import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertColor,
  BLUE,
  colorAt,
  input,
  RED,
} from "../type-test-utils.ts";
import { type Rgba, TRANSPARENT, type Vec2 } from "../type.ts";
import { transitionType } from "./cube.ts";

const darkened = (color: Rgba, amount: number): Rgba => [
  color[0] * amount,
  color[1] * amount,
  color[2] * amount,
  color[3] * amount,
];

describe("Cube transition", () => {
  it("starts on A and ends on B", () => {
    for (const uv of [
      [0.5, 0.5],
      [0.05, 0.05],
      [0.95, 0.95],
    ] as const) {
      assertColor(colorAt(transitionType, uv, 0), RED);
      assertColor(colorAt(transitionType, uv, 1), BLUE);
    }
  });

  it("darkens A on the front face and B on the side face as they turn", () => {
    const turn = Math.PI / 4;
    assertColor(
      colorAt(transitionType, [0.2, 0.5], 0.5),
      darkened(RED, 0.6 + 0.4 * Math.cos(turn)),
    );
    assertColor(
      colorAt(transitionType, [0.8, 0.5], 0.5),
      darkened(BLUE, 0.6 + 0.4 * Math.sin(turn)),
    );
  });

  it("is transparent where neither face covers the frame mid-turn", () => {
    const sampled: Vec2[] = [];
    const record = (uv: Vec2) => {
      sampled.push(uv);
      return RED;
    };
    for (const uv of [
      [0.02, 0.02],
      [0.98, 0.98],
    ] as const) {
      const color = transitionType.render(
        input({ a: record, b: record }),
        uv,
        0.5,
      );
      assert.deepEqual(color, TRANSPARENT);
    }
    assert.deepEqual(sampled, []);
  });
});
