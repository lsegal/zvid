import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Z_ORDER_COMPOSITION } from "./composition-order.ts";
import {
  IDENTITY_TRANSFORM,
  type LayerTransform,
  TRANSFORM_EFFECT_NAME,
} from "./composition-transform.ts";
import {
  addEffect,
  clipEffectTrackId,
  type SessionEffect,
} from "./fx-stack.ts";
import {
  canvasToScreen,
  constrainDragDelta,
  findLayerTransform,
  getPreviewEditTrackId,
  hitTestLayers,
  isPointOnLayer,
  isPreviewEditDrawn,
  matrixRotationDeg,
  offsetTransformPosition,
  readLayerTransform,
  readLayerTransformPosition,
  resolveNudgeDelta,
  resolvePreviewEditFrame,
  resolvePreviewLayers,
  resolveSlotCorners,
  resolveVideoRect,
  screenToCanvas,
  setLayerTransformParameters,
  setLayerTransformPosition,
  toParentDelta,
} from "./preview-edit.ts";
import { sourceRenderClipId, sourceRenderLaneId } from "./render-clips.ts";

const EPSILON = 1e-9;

function assertClose(actual: number, expected: number) {
  assert.ok(
    Math.abs(actual - expected) < EPSILON,
    `expected ${actual} to be close to ${expected}`,
  );
}

function effect(
  id: string,
  trackId: string,
  effectName: string,
  parameters: SessionEffect["parameters"] = [],
  enabled = true,
): SessionEffect {
  return { id, trackId, effectName, parameters, enabled };
}

function activeLayer(
  laneId: string,
  laneRank: number,
  transform?: Partial<LayerTransform>,
) {
  return {
    clip: { id: `clip-${laneId}`, laneId, startQ: 0 },
    laneRank,
    isInBounds: true,
    visual: transform
      ? { transform: { ...IDENTITY_TRANSFORM, ...transform } }
      : {},
  };
}

describe("resolveVideoRect", () => {
  it("pillarboxes a portrait canvas in a wide monitor", () => {
    const rect = resolveVideoRect(
      { width: 800, height: 400 },
      { width: 1080, height: 1920 },
    );
    assertClose(rect.height, 400);
    assertClose(rect.width, 225);
    assertClose(rect.left, (800 - 225) / 2);
    assertClose(rect.top, 0);
  });

  it("letterboxes a landscape canvas in a tall monitor", () => {
    const rect = resolveVideoRect(
      { width: 400, height: 800 },
      { width: 1920, height: 1080 },
    );
    assertClose(rect.width, 400);
    assertClose(rect.height, 225);
    assertClose(rect.left, 0);
    assertClose(rect.top, (800 - 225) / 2);
  });

  it("magnifies about the monitor center with zoom", () => {
    const rect = resolveVideoRect(
      { width: 400, height: 400 },
      { width: 100, height: 100 },
      2,
    );
    assert.deepEqual(rect, { left: -200, top: -200, width: 800, height: 800 });
  });
});

describe("screenToCanvas", () => {
  const canvas = { width: 1080, height: 1920 };
  const video = resolveVideoRect({ width: 800, height: 400 }, canvas);

  it("maps the letterboxed video corners onto the canvas corners", () => {
    assert.deepEqual(
      screenToCanvas({ x: video.left, y: video.top }, video, canvas),
      { x: 0, y: 0 },
    );
    const bottomRight = screenToCanvas(
      { x: video.left + video.width, y: video.top + video.height },
      video,
      canvas,
    );
    assertClose(bottomRight.x, 1080);
    assertClose(bottomRight.y, 1920);
  });

  it("maps points in the letterbox bars outside the canvas", () => {
    const point = screenToCanvas({ x: 10, y: 200 }, video, canvas);
    assert.ok(point.x < 0);
  });

  it("round-trips through canvasToScreen", () => {
    const screen = { x: 412.5, y: 123.25 };
    const back = canvasToScreen(
      screenToCanvas(screen, video, canvas),
      video,
      canvas,
    );
    assertClose(back.x, screen.x);
    assertClose(back.y, screen.y);
  });

  it("places canvas points past the edge outside the video rect", () => {
    const outside = canvasToScreen({ x: 1620, y: -100 }, video, canvas);
    assert.ok(outside.x > video.left + video.width);
    assert.ok(outside.y < video.top);
  });
});

describe("resolvePreviewLayers", () => {
  const canvas = { width: 1000, height: 1000 };

  it("gives each in-bounds layer its band, in draw order", () => {
    const layers = resolvePreviewLayers(
      [
        activeLayer("b", 1),
        activeLayer("a", 0),
        { ...activeLayer("gone", 2), isInBounds: false },
      ],
      canvas,
    );
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["a", "b"],
    );
    assert.deepEqual(layers[0].corners, [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 500 },
      { x: 0, y: 500 },
    ]);
  });

  it("gives an FX clip no band and the whole canvas as its box", () => {
    const layers = resolvePreviewLayers(
      [
        activeLayer("b", 1),
        { ...activeLayer("fx", 0), fx: true },
        activeLayer("c", 2),
      ],
      canvas,
    );
    // First, so a click only picks it where no other layer is.
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["fx", "b", "c"],
    );
    assert.deepEqual(layers[0].corners, [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ]);
    // The two other layers share the canvas as if the FX clip were not
    // there.
    assert.deepEqual(layers[1].corners, [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 500 },
      { x: 0, y: 500 },
    ]);
  });

  it("keeps a hidden layer's box over the whole canvas, beneath the rest", () => {
    const hide = <T extends ReturnType<typeof activeLayer>>(layer: T) => ({
      ...layer,
      clip: { ...layer.clip, hidden: true },
    });
    const layers = resolvePreviewLayers(
      [
        activeLayer("b", 1),
        { ...activeLayer("fx", 2), fx: true },
        hide(activeLayer("mask", 0)),
        hide({ ...activeLayer("hidden-fx", 3), fx: true }),
      ],
      canvas,
    );
    // A hidden FX clip changes nothing, so it has no box. The hidden layer
    // comes first, so a click only picks it where nothing else is.
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["mask", "fx", "b"],
    );
    const whole = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ];
    assert.deepEqual(layers[0].corners, whole);
    // It takes no band: the visible layer still has the whole canvas.
    assert.deepEqual(layers[2].corners, whole);
  });

  it("places the layers beneath an FX clip with an Order by its Order", () => {
    const fx = {
      ...activeLayer("fx", 1),
      fx: true,
      order: { arrangement: "grid" as const, gridSize: 2, spacing: 0 },
    };
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0), fx, activeLayer("c", 2), activeLayer("d", 3)],
      canvas,
    );
    // The arranged layers come before Layer 1, which is drawn over them.
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["fx", "c", "d", "a"],
    );
    // Grid cells for the two layers beneath the FX clip.
    assert.deepEqual(layers[1].corners, [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 500, y: 500 },
      { x: 0, y: 500 },
    ]);
    assert.deepEqual(layers[2].corners, [
      { x: 500, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 500 },
      { x: 500, y: 500 },
    ]);
    // Layer 1 keeps its Global band: the first of three.
    assertClose(layers[3].corners[2].y, 1000 / 3);
    assert.equal(
      hitTestLayers(layers, { x: 750, y: 400 }, canvas)?.laneId,
      "d",
    );
  });

  it("arranges inside an FX clip's Transform box", () => {
    const fx = {
      ...activeLayer("fx", 0, { scaleX: 0.5, scaleY: 0.5, positionX: 0.25 }),
      fx: true,
      order: { arrangement: "horizontal" as const, gridSize: 2, spacing: 0 },
    };
    const layers = resolvePreviewLayers(
      [fx, activeLayer("b", 1), activeLayer("c", 2)],
      canvas,
    );
    // The box is the centered half-size canvas moved a quarter right:
    // x 500..1000, y 250..750, split into two columns.
    const [b, c] = layers.slice(1);
    assert.deepEqual(
      b.corners.map((corner) => [corner.x, corner.y]),
      [
        [500, 250],
        [750, 250],
        [750, 750],
        [500, 750],
      ],
    );
    assert.deepEqual(c.corners[1], { x: 1000, y: 250 });
    assert.equal(
      hitTestLayers(layers, { x: 600, y: 500 }, canvas)?.laneId,
      "b",
    );
    // Nothing is drawn outside the box.
    assert.equal(hitTestLayers(layers, { x: 100, y: 500 }, canvas), undefined);
  });

  it("turns the layers beneath an FX clip with its turned box", () => {
    const fx = {
      ...activeLayer("fx", 0, { rotationDeg: 90 }),
      fx: true,
      order: { arrangement: "grid" as const, gridSize: 2, spacing: 0 },
    };
    const layers = resolvePreviewLayers(
      [fx, activeLayer("b", 1), activeLayer("c", 2)],
      canvas,
    );
    const [, b, c] = layers;
    // The grid's top row turns a quarter clockwise about the canvas center:
    // b's top-left cell lands top-right, c's top-right cell bottom-right.
    const turned = [
      [1000, 0],
      [1000, 500],
      [500, 500],
      [500, 0],
    ];
    b.corners.forEach((corner, index) => {
      assertClose(corner.x, turned[index][0]);
      assertClose(corner.y, turned[index][1]);
    });
    assertClose(c.corners[2].x, 500);
    assertClose(c.corners[2].y, 1000);
    assert.equal(
      hitTestLayers(layers, { x: 750, y: 250 }, canvas)?.laneId,
      "b",
    );
    assert.equal(
      hitTestLayers(layers, { x: 750, y: 750 }, canvas)?.laneId,
      "c",
    );
    // Where b would be in an upright box, only the FX clip is drawn.
    assert.equal(
      hitTestLayers(layers, { x: 250, y: 250 }, canvas)?.laneId,
      "fx",
    );
    // The handles turn with the box.
    assertClose(
      matrixRotationDeg(resolvePreviewEditFrame(b, true, canvas).parent),
      90,
    );
    assertClose(
      matrixRotationDeg(resolvePreviewEditFrame(b, false, canvas).parent),
      90,
    );
  });

  it("moves a clip in a turned FX box under the pointer", () => {
    const fx = {
      ...activeLayer("fx", 0, { rotationDeg: 90 }),
      fx: true,
      order: { arrangement: "grid" as const, gridSize: 2, spacing: 0 },
    };
    const b = activeLayer("b", 1);
    const [, before] = resolvePreviewLayers([fx, b], canvas);
    const frame = resolvePreviewEditFrame(before, true, canvas);
    const position = offsetTransformPosition(
      { x: 0, y: 0 },
      toParentDelta(frame.parent, { x: 100, y: 0 }),
      frame.canvas,
    );
    const [, after] = resolvePreviewLayers(
      [
        fx,
        {
          ...b,
          visual: {
            clipTransform: {
              ...IDENTITY_TRANSFORM,
              positionX: position.x,
              positionY: position.y,
            },
          },
        },
      ],
      canvas,
    );
    assertClose(after.corners[0].x - before.corners[0].x, 100);
    assertClose(after.corners[0].y - before.corners[0].y, 0);
  });

  it("measures a layer in a scaled FX box in the box's size", () => {
    const fx = {
      ...activeLayer("fx", 0, { scaleX: 0.5, scaleY: 0.25 }),
      fx: true,
      order: { arrangement: "horizontal" as const, gridSize: 2, spacing: 0 },
    };
    const [, before] = resolvePreviewLayers([fx, activeLayer("b", 1)], canvas);
    // The layers are arranged on a 500 x 250 surface, not squeezed into it.
    assert.deepEqual(before.arrangement?.canvas, { width: 500, height: 250 });
    assert.deepEqual(
      before.corners.map((corner) => [corner.x, corner.y]),
      [
        [250, 375],
        [750, 375],
        [750, 625],
        [250, 625],
      ],
    );

    // A drag of the layer moves it under the pointer: its position is in
    // the box's widths and heights, as the compositor draws it.
    const frame = resolvePreviewEditFrame(before, false, canvas);
    assert.deepEqual(frame.canvas, { width: 500, height: 250 });
    const position = offsetTransformPosition(
      { x: 0, y: 0 },
      toParentDelta(frame.parent, { x: 100, y: 50 }),
      frame.canvas,
    );
    assertClose(position.x, 0.2);
    assertClose(position.y, 0.2);
    const [, after] = resolvePreviewLayers(
      [
        fx,
        activeLayer("b", 1, { positionX: position.x, positionY: position.y }),
      ],
      canvas,
    );
    assertClose(after.corners[0].x - before.corners[0].x, 100);
    assertClose(after.corners[0].y - before.corners[0].y, 50);
    assert.equal(
      hitTestLayers([after], { x: 360, y: 440 }, canvas)?.laneId,
      "b",
    );
    assert.equal(hitTestLayers([after], { x: 300, y: 400 }, canvas), undefined);
  });

  it("turns an FX clip beneath an FX clip with an Order with its box", () => {
    const fx = {
      ...activeLayer("fx", 0, { rotationDeg: 90 }),
      fx: true,
      order: { arrangement: "grid" as const, gridSize: 2, spacing: 0 },
    };
    const inner = { ...activeLayer("inner", 1, { scaleX: 0.5 }), fx: true };
    const layers = resolvePreviewLayers([fx, inner], canvas);
    // FX clips still come first, in layer order.
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["fx", "inner"],
    );
    const [, nested] = layers;
    // Its box is the whole arrangement surface, halved in width by its own
    // Transform (x 250..750), then turned a quarter clockwise: y 250..750.
    assert.deepEqual(nested.arrangement?.canvas, canvas);
    const turned = [
      [1000, 250],
      [1000, 750],
      [0, 750],
      [0, 250],
    ];
    nested.corners.forEach((corner, index) => {
      assertClose(corner.x, turned[index][0]);
      assertClose(corner.y, turned[index][1]);
    });
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 500 }, canvas)?.laneId,
      "inner",
    );
    // Where its upright box would be, only the outer FX clip is.
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 100 }, canvas)?.laneId,
      "fx",
    );
    // Its handles turn with the box.
    assertClose(
      matrixRotationDeg(resolvePreviewEditFrame(nested, false, canvas).parent),
      90,
    );
  });

  it("measures FX clips in a scaled FX box in the box's size", () => {
    const fx = {
      ...activeLayer("fx", 0, { scaleX: 0.5, scaleY: 0.25 }),
      fx: true,
      order: { arrangement: "horizontal" as const, gridSize: 2, spacing: 0 },
    };
    const arranger = {
      ...activeLayer("arranger", 1),
      fx: true,
      order: { arrangement: "vertical" as const, gridSize: 2, spacing: 0 },
    };
    const plain = { ...activeLayer("plain", 2), fx: true };
    const layers = resolvePreviewLayers([fx, arranger, plain], canvas);
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["fx", "arranger", "plain"],
    );
    const [outer, nested, before] = layers;
    assert.equal(outer.arrangement, undefined);
    // Both nested FX clips fill the outer box's 500 x 250 surface, whether
    // or not they arrange the layers beneath them.
    for (const layer of [nested, before]) {
      assert.deepEqual(layer.arrangement?.canvas, { width: 500, height: 250 });
      assert.deepEqual(
        layer.corners.map((corner) => [corner.x, corner.y]),
        [
          [250, 375],
          [750, 375],
          [750, 625],
          [250, 625],
        ],
      );
    }

    // A drag moves the FX clip under the pointer: its position is in the
    // box's widths and heights, as the compositor draws it.
    const frame = resolvePreviewEditFrame(before, false, canvas);
    assert.deepEqual(frame.canvas, { width: 500, height: 250 });
    const position = offsetTransformPosition(
      { x: 0, y: 0 },
      toParentDelta(frame.parent, { x: 100, y: 50 }),
      frame.canvas,
    );
    assertClose(position.x, 0.2);
    assertClose(position.y, 0.2);
    const [, , after] = resolvePreviewLayers(
      [
        fx,
        arranger,
        {
          ...activeLayer("plain", 2, {
            positionX: position.x,
            positionY: position.y,
          }),
          fx: true,
        },
      ],
      canvas,
    );
    assertClose(after.corners[0].x - before.corners[0].x, 100);
    assertClose(after.corners[0].y - before.corners[0].y, 50);
  });

  it("follows the Order arrangement", () => {
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0), activeLayer("b", 1)],
      canvas,
      { arrangement: "horizontal", gridSize: 2, spacing: 0 },
    );
    assert.deepEqual(layers[1].corners, [
      { x: 500, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 500, y: 1000 },
    ]);
  });

  it("leaves out layers a Grid has no cell for", () => {
    const layers = resolvePreviewLayers(
      ["a", "b", "c", "d", "e"].map((id, rank) => activeLayer(id, rank)),
      canvas,
      { arrangement: "grid", gridSize: 2, spacing: 0 },
    );
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["a", "b", "c", "d"],
    );
  });

  it("gives every layer the whole canvas without an Order, Layer 1 last", () => {
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0), activeLayer("b", 1), activeLayer("c", 2)],
      canvas,
      Z_ORDER_COMPOSITION,
    );
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["c", "b", "a"],
    );
    for (const layer of layers) {
      assert.deepEqual(layer.corners, [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
        { x: 1000, y: 1000 },
        { x: 0, y: 1000 },
      ]);
    }
  });

  it("moves the corners with the Transform, past the canvas edge", () => {
    const [layer] = resolvePreviewLayers(
      [activeLayer("a", 0, { positionX: 0.5 })],
      canvas,
    );
    assertClose(layer.corners[0].x, 500);
    assertClose(layer.corners[1].x, 1500);
  });

  it("gives an excluded layer the whole canvas, on top when it is Layer 1", () => {
    const layers = resolvePreviewLayers(
      ["a", "b", "c", "d", "e"].map((id, rank) => activeLayer(id, rank)),
      canvas,
      { arrangement: "grid", gridSize: 2, spacing: 0, excludedLayers: ["a"] },
    );
    // Drawn last, so a click picks it wherever it is.
    assert.deepEqual(
      layers.map((layer) => layer.laneId),
      ["e", "d", "c", "b", "a"],
    );
    assert.deepEqual(layers[4].corners, [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ]);
    // Layer 2 takes the first cell.
    assert.deepEqual(layers[3].corners, [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 500, y: 500 },
      { x: 0, y: 500 },
    ]);
    assert.equal(
      hitTestLayers(layers, { x: 250, y: 250 }, canvas)?.laneId,
      "a",
    );
  });

  it("shows the box a Move puts the clip in at the playhead", () => {
    // The clip's Move halves its width about its left edge, inside the
    // layer's Transform, which moves it right by a quarter.
    const [layer] = resolvePreviewLayers(
      [
        {
          ...activeLayer("a", 0, { positionX: 0.25 }),
          visual: {
            transform: { ...IDENTITY_TRANSFORM, positionX: 0.25 },
            clipMotion: {
              outer: [{ ...IDENTITY_TRANSFORM, scaleX: 0.5, originX: -1 }],
              inner: [],
            },
          },
        },
      ],
      canvas,
    );
    assertClose(layer.corners[0].x, 250);
    assertClose(layer.corners[1].x, 750);
    assert.equal(isPointOnLayer({ x: 300, y: 500 }, layer, canvas), true);
    assert.equal(isPointOnLayer({ x: 800, y: 500 }, layer, canvas), false);

    // Dragging the clip's Transform works inside the layer's Transform and
    // the Move before it, so a new Transform nests inside the Move.
    const frame = resolvePreviewEditFrame(layer, true, canvas);
    assertClose(frame.parent.a, 0.5);
    assertClose(frame.parent.e, 250);
    assert.deepEqual(frame.corners, layer.corners);
  });

  it("keeps Moves inside the edited Transform in its corners, not its parent", () => {
    const [layer] = resolvePreviewLayers(
      [
        {
          ...activeLayer("a", 0),
          visual: {
            motion: {
              outer: [],
              inner: [{ ...IDENTITY_TRANSFORM, positionX: 0.1 }],
            },
          },
        },
      ],
      canvas,
    );
    const frame = resolvePreviewEditFrame(layer, false, canvas);
    assertClose(frame.parent.e, 0);
    assertClose(frame.corners[0].x, 100);
  });
});

describe("hitTestLayers", () => {
  const canvas = { width: 1000, height: 1000 };

  it("hits a layer only inside its transformed box", () => {
    // A lone layer fills the canvas; half size about its center is 250..750.
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0, { scaleX: 0.5, scaleY: 0.5 })],
      canvas,
    );
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 600 }, canvas)?.laneId,
      "a",
    );
    assert.equal(hitTestLayers(layers, { x: 500, y: 100 }, canvas), undefined);
  });

  it("follows rotation", () => {
    // A narrow box turned 45 degrees no longer covers the band's corner.
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0, { rotationDeg: 45, scaleX: 0.2 })],
      canvas,
    );
    assert.equal(hitTestLayers(layers, { x: 10, y: 10 }, canvas), undefined);
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 600 }, canvas)?.laneId,
      "a",
    );
  });

  it("ignores the part of a moved layer outside its slot", () => {
    // Layer b, in the bottom band, moves up a quarter: its box reaches into
    // Layer a's band, but it is cropped to its own, so only y 500..750 of
    // it shows.
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0), activeLayer("b", 1, { positionY: -0.25 })],
      canvas,
    );
    assert.deepEqual(resolveSlotCorners(layers[1], canvas), [
      { x: 0, y: 500 },
      { x: 1000, y: 500 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ]);
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 400 }, canvas)?.laneId,
      "a",
    );
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 600 }, canvas)?.laneId,
      "b",
    );
    assert.equal(hitTestLayers(layers, { x: 500, y: 900 }, canvas), undefined);
    assert.equal(
      isPointOnLayer({ x: 500, y: 400 }, layers[1], canvas),
      false,
      "outside its slot",
    );
  });

  it("ignores a moved layer in the spacing between slots", () => {
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0, { scaleX: 2 }), activeLayer("b", 1)],
      canvas,
      { arrangement: "horizontal", gridSize: 2, spacing: 50 },
    );
    assertClose(
      resolveSlotCorners(layers[0], canvas)[1].x,
      (1000 - 50000 / 1080) / 2,
    );
    assert.equal(hitTestLayers(layers, { x: 500, y: 500 }, canvas), undefined);
  });

  it("gives every layer the whole canvas as its slot without an Order", () => {
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0, { positionX: 0.5 }), activeLayer("b", 1)],
      canvas,
      Z_ORDER_COMPOSITION,
    );
    for (const layer of layers) {
      assert.deepEqual(resolveSlotCorners(layer, canvas), [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
        { x: 1000, y: 1000 },
        { x: 0, y: 1000 },
      ]);
    }
    // Layer a, moved half a canvas right, still covers Layer b there.
    assert.equal(
      hitTestLayers(layers, { x: 750, y: 500 }, canvas)?.laneId,
      "a",
    );
    assert.equal(
      hitTestLayers(layers, { x: 250, y: 500 }, canvas)?.laneId,
      "b",
    );
  });

  it("crops a moved layer to its slot in a turned FX box", () => {
    const fx = {
      ...activeLayer("fx", 0, { rotationDeg: 90 }),
      fx: true,
      order: { arrangement: "grid" as const, gridSize: 2, spacing: 0 },
    };
    // b's cell lands top-right; moved a quarter of the box along its own
    // x axis, which the turn points down the canvas, it would reach into
    // c's cell below.
    const layers = resolvePreviewLayers(
      [fx, activeLayer("b", 1, { positionX: 0.25 }), activeLayer("c", 2)],
      canvas,
    );
    const [, b] = layers;
    const slot = resolveSlotCorners(b, canvas);
    assertClose(slot[0].x, 1000);
    assertClose(slot[0].y, 0);
    assertClose(slot[2].x, 500);
    assertClose(slot[2].y, 500);
    assert.equal(isPointOnLayer({ x: 750, y: 400 }, b, canvas), true);
    assert.equal(isPointOnLayer({ x: 750, y: 600 }, b, canvas), false);
    assert.equal(
      hitTestLayers(layers, { x: 750, y: 600 }, canvas)?.laneId,
      "c",
    );
  });

  it("picks Layer 1 where overlapping layers meet without an Order", () => {
    const layers = resolvePreviewLayers(
      [activeLayer("a", 0, { scaleX: 0.5, scaleY: 0.5 }), activeLayer("b", 1)],
      canvas,
      Z_ORDER_COMPOSITION,
    );
    assert.equal(
      hitTestLayers(layers, { x: 500, y: 500 }, canvas)?.laneId,
      "a",
    );
    // Outside Layer 1's shrunk box, the layer behind it is hit.
    assert.equal(
      hitTestLayers(layers, { x: 100, y: 100 }, canvas)?.laneId,
      "b",
    );
  });
});

describe("drag maths", () => {
  it("locks a Shift drag to its dominant axis", () => {
    assert.deepEqual(constrainDragDelta({ x: 5, y: -3 }, true), {
      x: 5,
      y: 0,
    });
    assert.deepEqual(constrainDragDelta({ x: 2, y: -7 }, true), {
      x: 0,
      y: -7,
    });
    assert.deepEqual(constrainDragDelta({ x: 2, y: -7 }, false), {
      x: 2,
      y: -7,
    });
  });

  it("converts canvas pixels into canvas widths and heights", () => {
    const next = offsetTransformPosition(
      { x: 0.1, y: -0.2 },
      { x: 192, y: 108 },
      { width: 1920, height: 1080 },
    );
    assertClose(next.x, 0.2);
    assertClose(next.y, -0.1);
  });

  it("clamps positions to the Transform range", () => {
    assert.deepEqual(
      offsetTransformPosition(
        { x: 1.9, y: -1.9 },
        { x: 1000, y: -1000 },
        { width: 100, height: 100 },
      ),
      { x: 2, y: -2 },
    );
  });

  it("nudges by 1px, or 10px with Shift", () => {
    assert.deepEqual(resolveNudgeDelta("ArrowLeft", false), { x: -1, y: 0 });
    assert.deepEqual(resolveNudgeDelta("ArrowDown", true), { x: 0, y: 10 });
    assert.equal(resolveNudgeDelta("Enter", false), undefined);
  });
});

describe("setLayerTransformPosition", () => {
  const base = [
    effect("layout-a", "a", "Layout"),
    effect("blur-a", "a", "Blur"),
    effect("layout-b", "b", "Layout"),
  ];

  it("adds a Transform at the end of the layer's stack and writes PositionX/Y", () => {
    const next = setLayerTransformPosition(
      base,
      "a",
      { x: 0.25, y: -0.5 },
      "transform-a",
    );
    assert.deepEqual(
      next.map((entry) => entry.id),
      ["layout-a", "blur-a", "transform-a", "layout-b"],
    );
    assert.equal(
      findLayerTransform(next, "a")?.effectName,
      TRANSFORM_EFFECT_NAME,
    );
    assert.deepEqual(readLayerTransformPosition(next, "a"), {
      x: 0.25,
      y: -0.5,
    });
    assert.deepEqual(readLayerTransformPosition(next, "b"), { x: 0, y: 0 });
  });

  it("adds the Transform with its Animation off, so the move shows", () => {
    const moved = setLayerTransformPosition(base, "a", { x: 0.2, y: 0 }, "t");
    assert.equal(findLayerTransform(moved, "a")?.animation?.enabled, false);
    const scaled = setLayerTransformParameters(
      base,
      clipEffectTrackId("c"),
      { scaleX: 2 },
      "t",
    );
    assert.equal(
      findLayerTransform(scaled, clipEffectTrackId("c"))?.animation?.enabled,
      false,
    );
  });

  it("updates an existing Transform without adding another", () => {
    const withTransform = addEffect(
      base,
      "a",
      TRANSFORM_EFFECT_NAME,
      undefined,
      "existing",
    );
    const next = setLayerTransformPosition(
      withTransform,
      "a",
      { x: -0.1, y: 0.3 },
      "unused",
    );
    assert.equal(next.length, withTransform.length);
    assert.equal(findLayerTransform(next, "a")?.id, "existing");
    assert.deepEqual(readLayerTransformPosition(next, "a"), {
      x: -0.1,
      y: 0.3,
    });
  });

  it("edits the last enabled Transform and never a bypassed one", () => {
    const both = [
      ...base,
      effect("off", "a", TRANSFORM_EFFECT_NAME, [], false),
      effect("on", "a", TRANSFORM_EFFECT_NAME, [], true),
      effect("off-2", "a", TRANSFORM_EFFECT_NAME, [], false),
    ];
    assert.equal(findLayerTransform(both, "a")?.id, "on");
    const next = setLayerTransformPosition(both, "a", { x: 0.1, y: 0 }, "t");
    assert.equal(next.length, both.length);
    assert.deepEqual(readLayerTransformPosition(next, "a"), { x: 0.1, y: 0 });
  });

  // #2453: the preview draws a layer whose only Transform is bypassed
  // untransformed, so a drag starts from identity and goes on a fresh
  // Transform; the bypassed one keeps its values and stays off.
  it("puts the move on a fresh Transform when the only one is bypassed", () => {
    const half = [
      { key: "ScaleX", value: "0.5", numericValue: 0.5 },
      { key: "ScaleY", value: "0.5", numericValue: 0.5 },
    ];
    const bypassed = [
      ...base,
      effect("off", "a", TRANSFORM_EFFECT_NAME, half, false),
    ];
    assert.equal(findLayerTransform(bypassed, "a"), undefined);
    assert.deepEqual(readLayerTransform(bypassed, "a"), IDENTITY_TRANSFORM);

    const moved = setLayerTransformPosition(
      bypassed,
      "a",
      { x: 0.1, y: 0 },
      "fresh",
    );
    const off = moved.find((entry) => entry.id === "off");
    assert.equal(off?.enabled, false);
    assert.deepEqual(off?.parameters, half);
    assert.equal(findLayerTransform(moved, "a")?.id, "fresh");
    assert.deepEqual(readLayerTransform(moved, "a"), {
      ...IDENTITY_TRANSFORM,
      positionX: 0.1,
    });

    const origin = setLayerTransformParameters(
      bypassed,
      "a",
      { originX: 0.2, positionX: 0.2 },
      "fresh",
    );
    assert.equal(origin.find((entry) => entry.id === "off")?.enabled, false);
    assert.deepEqual(readLayerTransform(origin, "a"), {
      ...IDENTITY_TRANSFORM,
      originX: 0.2,
      positionX: 0.2,
    });
  });

  it("returns the same array when the position is unchanged", () => {
    const once = setLayerTransformPosition(base, "a", { x: 0.2, y: 0 }, "t");
    assert.equal(
      setLayerTransformPosition(once, "a", { x: 0.2, y: 0 }, "t2"),
      once,
    );
  });
});

describe("isPreviewEditDrawn", () => {
  // #2453: a layer whose FX are off draws neither its own Transform nor its
  // clips', so the preview doesn't edit them.
  it("is false for a layer with its FX off and the clips on it", () => {
    const layers = [{ id: "1", fxEnabled: false }, { id: "2" }];
    assert.equal(isPreviewEditDrawn(layers, { laneId: "1" }), false);
    assert.equal(
      isPreviewEditDrawn(layers, { laneId: "1", clipId: "c" }),
      false,
    );
    assert.equal(isPreviewEditDrawn(layers, { laneId: "2" }), true);
    assert.equal(isPreviewEditDrawn(layers, { laneId: "source" }), true);
  });
});

describe("clip Transform editing", () => {
  const canvas = { width: 1000, height: 1000 };
  // A layer moved right by a quarter, holding a clip at half size.
  const [layer] = resolvePreviewLayers(
    [
      {
        clip: { id: "clip-a", laneId: "a", startQ: 0 },
        laneRank: 0,
        isInBounds: true,
        visual: {
          transform: { ...IDENTITY_TRANSFORM, positionX: 0.25 },
          clipTransform: { ...IDENTITY_TRANSFORM, scaleX: 0.5, scaleY: 0.5 },
        },
      },
    ],
    canvas,
    Z_ORDER_COMPOSITION,
  );

  it("outlines the clip where it is drawn, inside its layer", () => {
    assert.deepEqual(layer.corners, [
      { x: 500, y: 250 },
      { x: 1000, y: 250 },
      { x: 1000, y: 750 },
      { x: 500, y: 750 },
    ]);
  });

  it("hits the clip only where it is drawn", () => {
    assert.equal(isPointOnLayer({ x: 750, y: 500 }, layer, canvas), true);
    assert.equal(isPointOnLayer({ x: 400, y: 500 }, layer, canvas), false);
  });

  it("edits the clip's Transform inside the layer's, or the layer's alone", () => {
    const clipFrame = resolvePreviewEditFrame(layer, true, canvas);
    assert.equal(clipFrame.transform.scaleX, 0.5);
    assert.deepEqual(clipFrame.corners, layer.corners);
    assert.equal(clipFrame.parent.e, 250);

    const layerFrame = resolvePreviewEditFrame(layer, false, canvas);
    assert.equal(layerFrame.transform.positionX, 0.25);
    assert.deepEqual(layerFrame.corners, [
      { x: 250, y: 0 },
      { x: 1250, y: 0 },
      { x: 1250, y: 1000 },
      { x: 250, y: 1000 },
    ]);
  });

  it("measures drags inside a scaled or turned layer in the clip's own space", () => {
    const scaled = {
      a: 2,
      b: 0,
      c: 0,
      d: 0.5,
      e: 30,
      f: 40,
    };
    assert.deepEqual(toParentDelta(scaled, { x: 10, y: 10 }), { x: 5, y: 20 });

    const turned = {
      ...IDENTITY_TRANSFORM,
      rotationDeg: 90,
    };
    const turnedFrame = resolvePreviewEditFrame(
      { ...layer, transform: turned },
      true,
      canvas,
    );
    assertClose(matrixRotationDeg(turnedFrame.parent), 90);
    // Dragging down the screen moves the clip along the layer's own +x.
    const delta = toParentDelta(turnedFrame.parent, { x: 0, y: 10 });
    assertClose(delta.x, 10);
    assertClose(delta.y, 0);
  });

  it("writes a selected clip's Transform to the clip's own stack", () => {
    const base = [effect("layout-a", "a", "Layout")];
    const trackId = getPreviewEditTrackId({ laneId: "a", clipId: "clip-a" });
    assert.equal(trackId, "clip:clip-a");
    assert.equal(getPreviewEditTrackId({ laneId: "a" }), "a");

    const moved = setLayerTransformPosition(
      base,
      trackId,
      { x: 0.1, y: 0.2 },
      "clip-transform",
    );
    assert.deepEqual(
      moved.map((entry) => [entry.id, entry.trackId]),
      [
        ["layout-a", "a"],
        ["clip-transform", "clip:clip-a"],
      ],
    );
    assert.deepEqual(readLayerTransformPosition(moved, trackId), {
      x: 0.1,
      y: 0.2,
    });
    // The layer's own Transform is untouched.
    assert.equal(findLayerTransform(moved, "a"), undefined);

    const resized = setLayerTransformParameters(
      base,
      trackId,
      { scaleX: 0.5 },
      "clip-transform",
    );
    assert.equal(findLayerTransform(resized, trackId)?.id, "clip-transform");
  });

  it("writes a source track's Transform, or its clip's, to their own stacks", () => {
    const laneId = sourceRenderLaneId("track-1");
    assert.equal(getPreviewEditTrackId({ laneId }), "source-track:track-1");
    const trackId = getPreviewEditTrackId({
      laneId,
      clipId: sourceRenderClipId("span-1"),
    });
    assert.equal(trackId, "source-clip:span-1");

    const moved = setLayerTransformPosition(
      [],
      trackId,
      { x: 0, y: 0.72 },
      "span-transform",
    );
    assert.deepEqual(
      moved.map((entry) => [entry.id, entry.trackId]),
      [["span-transform", "source-clip:span-1"]],
    );
    assert.deepEqual(readLayerTransformPosition(moved, trackId), {
      x: 0,
      y: 0.72,
    });
  });
});
