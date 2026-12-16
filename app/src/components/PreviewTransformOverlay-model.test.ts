import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LayerTransform } from "../composition-transform.ts";
import {
  type DragState,
  dragValues,
  isDragModifierKey,
  isPastDragThreshold,
  readoutTransform,
  resolveResizeSnap,
} from "./PreviewTransformOverlay-model.ts";

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

const TRANSFORM = {
  positionX: 1,
  positionY: 2,
  scaleX: 3,
  scaleY: 4,
  rotationDeg: 5,
  originX: 6,
  originY: 7,
} as LayerTransform;

function drag(kind: DragState["kind"]): DragState {
  const common = {
    pointerId: 1,
    target: { laneId: "lane" },
    parent: IDENTITY,
    surface: { width: 100, height: 100 },
    startClient: { x: 10, y: 10 },
    scale: { x: 1, y: 1 },
    newEffectId: "id",
  };
  if (kind === "move") {
    return { ...common, kind, startPosition: { x: 0, y: 0 } };
  }
  return {
    ...common,
    kind: "rotate",
    startTransform: TRANSFORM,
    originClient: { x: 0, y: 0 },
    lastClient: { x: 10, y: 10 },
  };
}

describe("preview transform overlay model", () => {
  it("reruns a resize on Shift, Ctrl or Cmd and a rotation on Shift only", () => {
    const resize = { ...drag("rotate"), kind: "resize" } as DragState;
    for (const key of ["Shift", "Control", "Meta"]) {
      assert.equal(isDragModifierKey(resize, key), true);
    }
    assert.equal(isDragModifierKey(resize, "Alt"), false);
    assert.equal(isDragModifierKey(drag("rotate"), "Shift"), true);
    assert.equal(isDragModifierKey(drag("rotate"), "Control"), false);
    assert.equal(isDragModifierKey(drag("move"), "Shift"), false);
    assert.equal(isDragModifierKey(null, "Shift"), false);
  });

  it("starts changing the layer once the pointer travels 3 pixels", () => {
    assert.equal(isPastDragThreshold(drag("move"), { x: 12, y: 10 }), false);
    assert.equal(isPastDragThreshold(drag("move"), { x: 13, y: 10 }), true);
  });

  it("commits only the fields each drag sets", () => {
    assert.deepEqual(dragValues("resize", TRANSFORM), {
      scaleX: 3,
      scaleY: 4,
      positionX: 1,
      positionY: 2,
    });
    assert.deepEqual(dragValues("origin", TRANSFORM), {
      originX: 6,
      originY: 7,
      positionX: 1,
      positionY: 2,
    });
    assert.deepEqual(dragValues("rotate", TRANSFORM), { rotationDeg: 5 });
  });

  it("flips the angle readout before the pointer near the far edges", () => {
    const monitor = { width: 200, height: 100 };
    assert.equal(
      readoutTransform({ x: 10, y: 10, text: "" }, monitor),
      "translate(16px, 16px)",
    );
    assert.equal(
      readoutTransform({ x: 190, y: 90, text: "" }, monitor),
      "translate(calc(-100% - 16px), calc(-100% - 16px))",
    );
  });

  it("snaps resizes to the canvas lines only inside an unturned parent", () => {
    const canvas = { width: 200, height: 100 };
    assert.deepEqual(
      resolveResizeSnap({ ...IDENTITY, a: 2, d: 2, e: 10 }, canvas, 6),
      { xLines: [-5, 45, 95], yLines: [0, 25, 50], threshold: 3 },
    );
    assert.equal(
      resolveResizeSnap({ ...IDENTITY, b: 1 }, canvas, 6),
      undefined,
    );
  });
});
