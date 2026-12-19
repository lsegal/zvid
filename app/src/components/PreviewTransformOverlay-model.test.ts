import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { BoxCorners, LayerTransform } from "../composition-transform.ts";
import type { PreviewLayer } from "../preview-edit.ts";
import {
  type DragState,
  dragDelta,
  dragValues,
  editTarget,
  guidesInCanvas,
  isCanvasBox,
  isDragModifierKey,
  isFartherThan,
  isMacPlatform,
  isPastDragThreshold,
  matrixScale,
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

  it("measures a drag's travel at its start scale, inside its parent", () => {
    const scaled = { ...drag("move"), scale: { x: 2, y: 3 } };
    assert.deepEqual(dragDelta(scaled, { x: 15, y: 12 }), { x: 10, y: 6 });
    const parent = { a: 2, b: 0, c: 0, d: 4, e: 50, f: 60 };
    assert.deepEqual(dragDelta({ ...scaled, parent }, { x: 15, y: 12 }), {
      x: 5,
      y: 1.5,
    });
  });

  it("tells whether two points are more than a distance apart", () => {
    assert.equal(isFartherThan({ x: 0, y: 0 }, { x: 3, y: 4 }, 5), false);
    assert.equal(isFartherThan({ x: 0, y: 0 }, { x: 3, y: 4 }, 4.9), true);
  });

  it("recognizes the canvas's own corners to within half a pixel", () => {
    const canvas = { width: 200, height: 100 };
    const corners: BoxCorners = [
      { x: 0.5, y: -0.5 },
      { x: 199.6, y: 0 },
      { x: 200, y: 100.4 },
      { x: 0, y: 100 },
    ];
    assert.equal(isCanvasBox(corners, canvas), true);
    const off: BoxCorners = [...corners];
    off[2] = { x: 200, y: 100.6 };
    assert.equal(isCanvasBox(off, canvas), false);
    const shifted: BoxCorners = [...corners];
    shifted[1] = { x: 198, y: 0 };
    assert.equal(isCanvasBox(shifted, canvas), false);
  });

  it("edits the clip's Transform or the layer's", () => {
    const layer = { laneId: "lane", clipId: "clip" } as PreviewLayer;
    assert.deepEqual(editTarget(layer, true), {
      laneId: "lane",
      clipId: "clip",
    });
    assert.deepEqual(editTarget(layer, false), { laneId: "lane" });
  });

  it("averages a parent's scale over its axes, never reaching zero", () => {
    assert.equal(matrixScale({ ...IDENTITY, a: 2, d: 4 }), 3);
    assert.equal(matrixScale({ ...IDENTITY, a: 0, b: 3, c: 4, d: 0 }), 3.5);
    assert.equal(matrixScale({ ...IDENTITY, a: 0, d: 0 }), 1e-6);
  });

  it("maps snapped guides from the edited Transform back onto the canvas", () => {
    assert.deepEqual(
      guidesInCanvas(
        { ...IDENTITY, a: 2, d: 3, e: 10, f: 20 },
        {
          x: [0, 5],
          y: [1, -2],
        },
      ),
      { x: [10, 20], y: [23, 14] },
    );
  });

  describe("isMacPlatform", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    afterEach(() => {
      if (original) {
        Object.defineProperty(globalThis, "window", original);
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    });

    function withNavigator(navigator: object) {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: { navigator },
      });
    }

    it("prefers the user-agent data platform", () => {
      withNavigator({
        userAgentData: { platform: "macOS" },
        platform: "Win32",
      });
      assert.equal(isMacPlatform(), true);
      withNavigator({
        userAgentData: { platform: "Windows" },
        platform: "Mac",
      });
      assert.equal(isMacPlatform(), false);
    });

    it("falls back to navigator.platform", () => {
      withNavigator({ platform: "MacIntel" });
      assert.equal(isMacPlatform(), true);
      withNavigator({ userAgentData: {}, platform: "Linux x86_64" });
      assert.equal(isMacPlatform(), false);
    });

    it("is not a Mac when no platform is reported", () => {
      withNavigator({});
      assert.equal(isMacPlatform(), false);
    });
  });
});
