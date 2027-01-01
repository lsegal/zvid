import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu, undoLabel } from "./edit-menu.ts";

// Preview Transform edge cases that preview-transform.spec.ts and
// PreviewTransformOverlay.component.test.tsx leave out (#2454): a nudge
// inside a turned parent, the origin of a turned clip in a turned,
// non-uniformly scaled layer, the resize floor, Escape during a drag, a
// bypassed Transform and a layer with its FX off (#2453), and the
// vectorscope's 75% targets. Sessions are built through the app's control
// surface, window.zvid, as a solid red fill on Layer 1 without the global
// Order. Two oracles check each move: the bounding box of the red pixels on
// the preview, read with the transform overlay hidden, and the outline's
// corner handles. Both are in session canvas pixels.
test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  targetId?: string;
  parameters: Record<string, number | string>;
};
type Session = { effects: Effect[]; undo: string | null };
type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

// A new session's canvas, which positions are measured against.
const CANVAS_WIDTH = 1920;
const CANVAS_HEIGHT = 1080;
const FULL_FRAME = {
  left: 0,
  top: 0,
  right: CANVAS_WIDTH,
  bottom: CANVAS_HEIGHT,
};

// A canvas pixel is about half a page pixel on the widened preview, so an
// edge read from a screenshot is within this many canvas pixels.
const PIXEL = 3;

const CORNERS = ["nw", "ne", "se", "sw"] as const;

const session = (page: Page) => zvid<Session>(page, "get_session");
const outline = (page: Page) => page.getByTestId("preview-transform-outline");
const overlay = (page: Page) => page.getByTestId("preview-transform-overlay");

// A new session without its global Order, holding a fill of `color` over
// beats 0 to 8 on Layer 1, held steady, with the playhead at beat 4 and the
// clip selected. The preview is widened to about 900 page pixels. Returns
// the clip's id.
async function openFill(page: Page, color = "#ff0000") {
  await page.addInitScript(() => {
    localStorage.setItem("zvid-preview-width", "900");
  });
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  const order = (await session(page)).effects.filter(
    (effect) => effect.effectName === "Order",
  );
  expect(order).toHaveLength(1);
  await zvid(page, "remove_effect", { effectId: order[0].id });
  const { clip } = await zvid<{ clip: { id: string } }>(page, "add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 0,
    durationBeats: 8,
    color,
  });
  await zvid(page, "set_playhead", { beats: 4 });
  await zvid(page, "select_clip", { clipId: clip.id });
  // The fill's Color fades it in and out by default; hold it steady.
  const animate = page
    .locator('.fx-chain .fx-device-panel[aria-label="Color"]')
    .locator(".fx-device-panel__animate");
  await expect(animate).toHaveAttribute("aria-pressed", "true");
  await animate.click();
  await expect(animate).toHaveAttribute("aria-pressed", "false");
  return clip.id;
}

// The letterboxed picture inside the monitor, in page coordinates.
async function videoRect(page: Page) {
  return page.locator(".composition-player__canvas").evaluate((canvas) => {
    const bounds = canvas.getBoundingClientRect();
    const element = canvas as HTMLCanvasElement;
    const fit = Math.min(
      bounds.width / element.width,
      bounds.height / element.height,
    );
    const width = element.width * fit;
    const height = element.height * fit;
    return {
      left: bounds.left + (bounds.width - width) / 2,
      top: bounds.top + (bounds.height - height) / 2,
      width,
      height,
    };
  });
}

// Canvas pixels to page pixels.
async function toPage(page: Page, canvasPx: number) {
  return (canvasPx * (await videoRect(page)).width) / CANVAS_WIDTH;
}

// The bounding box of the picture's red pixels, in canvas pixels, read from
// a screenshot with the transform overlay hidden.
async function redBox(page: Page): Promise<Box> {
  // Let the last edit reach the compositor.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await overlay(page).evaluate((node) => {
    (node as HTMLElement).style.visibility = "hidden";
  });
  const canvas = page.locator(".composition-player__canvas");
  const png = await canvas.screenshot({ animations: "disabled" });
  await overlay(page).evaluate((node) => {
    (node as HTMLElement).style.visibility = "";
  });
  const video = await videoRect(page);
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("The preview is not visible");
  const box = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const scratch = document.createElement("canvas");
    scratch.width = image.width;
    scratch.height = image.height;
    const context = scratch.getContext("2d");
    if (!context) throw new Error("No 2D context");
    context.drawImage(image, 0, 0);
    const { data: rgba } = context.getImageData(
      0,
      0,
      image.width,
      image.height,
    );
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const index = (y * image.width + x) * 4;
        if (rgba[index] > 128 && rgba[index + 1] < 64 && rgba[index + 2] < 64) {
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      }
    }
    return { left, top, right, bottom, width: image.width };
  }, png.toString("base64"));
  // Screenshot pixels to page pixels, then to canvas pixels.
  const ratio = bounds.width / box.width;
  const toCanvas = CANVAS_WIDTH / video.width;
  const x = (value: number) =>
    (bounds.x + value * ratio - video.left) * toCanvas;
  const y = (value: number) =>
    (bounds.y + value * ratio - video.top) * toCanvas;
  return {
    left: x(box.left),
    top: y(box.top),
    right: x(box.right),
    bottom: y(box.bottom),
  };
}

function expectBoxNear(actual: Box, expected: Box) {
  for (const side of ["left", "top", "right", "bottom"] as const) {
    expect(
      Math.abs(actual[side] - expected[side]),
      `${side} edge`,
    ).toBeLessThanOrEqual(PIXEL);
  }
}

function shifted(box: Box, by: Point): Box {
  return {
    left: box.left + by.x,
    top: box.top + by.y,
    right: box.right + by.x,
    bottom: box.bottom + by.y,
  };
}

// The outline's corner handles' centers, in canvas pixels.
async function corners(page: Page) {
  const video = await videoRect(page);
  const toCanvas = CANVAS_WIDTH / video.width;
  const result = {} as Record<(typeof CORNERS)[number], Point>;
  for (const name of CORNERS) {
    const box = await page
      .locator(`[data-transform-handle="${name}"]`)
      .boundingBox();
    if (!box) throw new Error(`No ${name} handle`);
    result[name] = {
      x: (box.x + box.width / 2 - video.left) * toCanvas,
      y: (box.y + box.height / 2 - video.top) * toCanvas,
    };
  }
  return result;
}

// The center of what `selector` matches, in page coordinates.
async function centerOf(page: Page, selector: string): Promise<Point> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not visible`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Drags from `from` to `to` in steps.
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {
    steps: 4,
  });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

// A point on the full-frame fill well away from the origin marker in the
// middle, which a press there would grab instead.
async function grabPoint(page: Page) {
  const video = await videoRect(page);
  return { x: video.left + video.width / 2, y: video.top + video.height / 4 };
}

// Adds a Transform to a clip's or layer's stack, set to `parameters`, and
// returns its id.
async function addTransform(
  page: Page,
  target: "clip" | "layer",
  targetId: string,
  parameters: Record<string, number>,
) {
  const effect = await zvid<Effect>(page, "add_effect", {
    effectName: "Transform",
    target,
    targetId,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key,
      value,
    });
  }
  return effect.id;
}

// The Transforms in the stack of `targetId`, a clip or a layer.
async function transforms(page: Page, targetId: string) {
  return (await session(page)).effects.filter(
    (effect) =>
      effect.effectName === "Transform" && effect.targetId === targetId,
  );
}

// The parameters of the only Transform in the stack of `targetId`.
async function transformOf(page: Page, targetId: string) {
  const found = await transforms(page, targetId);
  expect(found).toHaveLength(1);
  return found[0].parameters as Record<string, number>;
}

test("arrow keys nudge in canvas pixels, inside a turned parent too", async ({
  page,
}) => {
  const clipId = await openFill(page);

  // Plain arrows move one canvas pixel a press.
  await overlay(page).focus();
  for (let press = 0; press < 5; press++) {
    await page.keyboard.press("ArrowRight");
  }
  await expect
    .poll(async () => (await transformOf(page, clipId)).PositionX)
    .toBeCloseTo(5 / CANVAS_WIDTH, 6);
  expect((await transformOf(page, clipId)).PositionY).toBeCloseTo(0, 6);
  expect(await undoLabel(page)).toBe("Undo Move Fill");
  for (let press = 0; press < 5; press++) {
    await undoFromMenu(page);
  }
  await expect.poll(() => transforms(page, clipId)).toHaveLength(0);

  // Inside a layer turned 90° and scaled to 30%, Shift+ArrowRight still
  // moves the picture 10 canvas pixels right a press. The move is mapped
  // into the turned, shrunken layer, so the clip's own Transform moves up
  // by 10 / 0.3 of the layer's pixels.
  await addTransform(page, "layer", "1", {
    Rotation: 90,
    ScaleX: 0.3,
    ScaleY: 0.3,
  });
  await zvid(page, "select_clip", { clipId });
  await expect
    .poll(async () => {
      const box = await redBox(page);
      return box.right - box.left;
    })
    .toBeLessThan(CANVAS_HEIGHT * 0.3 + PIXEL);
  const picture = await redBox(page);
  const handles = await corners(page);
  // The outline turns with the picture: its top-left corner is at the
  // picture's top right.
  expect(Math.abs(handles.nw.x - picture.right)).toBeLessThanOrEqual(PIXEL);
  expect(Math.abs(handles.nw.y - picture.top)).toBeLessThanOrEqual(PIXEL);

  await overlay(page).focus();
  for (let press = 0; press < 3; press++) {
    await page.keyboard.press("Shift+ArrowRight");
  }
  await expect
    .poll(async () => (await transformOf(page, clipId)).PositionY)
    .toBeCloseTo(-30 / 0.3 / CANVAS_HEIGHT, 6);
  expect((await transformOf(page, clipId)).PositionX).toBeCloseTo(0, 6);
  expectBoxNear(await redBox(page), shifted(picture, { x: 30, y: 0 }));
  const moved = await corners(page);
  for (const name of CORNERS) {
    expect(
      Math.abs(moved[name].x - handles[name].x - 30),
      name,
    ).toBeLessThanOrEqual(PIXEL);
    expect(Math.abs(moved[name].y - handles[name].y), name).toBeLessThanOrEqual(
      PIXEL,
    );
  }

  // Every press is its own undo step.
  await undoFromMenu(page);
  await expect
    .poll(async () => (await transformOf(page, clipId)).PositionY)
    .toBeCloseTo(-20 / 0.3 / CANVAS_HEIGHT, 6);
});

test("moving the origin of a turned clip in a turned, stretched layer leaves the picture in place", async ({
  page,
}) => {
  const clipId = await openFill(page);
  await addTransform(page, "layer", "1", {
    Rotation: 30,
    ScaleX: 0.6,
    ScaleY: 0.35,
  });
  await addTransform(page, "clip", clipId, {
    Rotation: 25,
    ScaleX: 0.7,
    ScaleY: 0.5,
  });
  await zvid(page, "select_clip", { clipId });
  await expect
    .poll(async () => (await redBox(page)).left)
    .toBeGreaterThan(CANVAS_WIDTH * 0.2);
  const picture = await redBox(page);

  const marker = '[data-testid="preview-transform-origin"]';
  const origin = await centerOf(page, marker);
  const to = { x: origin.x + 60, y: origin.y + 30 };
  await drag(page, origin, to);
  await expect
    .poll(async () => Math.abs((await transformOf(page, clipId)).OriginX))
    .toBeGreaterThan(0.05);
  const moved = await transformOf(page, clipId);
  expect(Math.abs(moved.OriginY)).toBeGreaterThan(0.05);
  // Position makes up for the new pivot, so the picture stays put.
  expect(Math.abs(moved.PositionY)).toBeGreaterThan(0.05);
  expect(moved.Rotation).toBe(25);
  expectBoxNear(await redBox(page), picture);
  const dropped = await centerOf(page, marker);
  expect(Math.hypot(dropped.x - to.x, dropped.y - to.y)).toBeLessThanOrEqual(2);
  expect(await undoLabel(page)).toBe("Undo Move origin");

  // Double-clicking the marker puts it back in the middle, and the picture
  // still stays put.
  await page.mouse.dblclick(dropped.x, dropped.y);
  await expect
    .poll(async () => (await transformOf(page, clipId)).OriginX)
    .toBeCloseTo(0, 6);
  const reset = await transformOf(page, clipId);
  expect(reset.OriginY).toBeCloseTo(0, 6);
  expect(reset.PositionX).toBeCloseTo(0, 6);
  expect(reset.PositionY).toBeCloseTo(0, 6);
  expectBoxNear(await redBox(page), picture);
  expect(await undoLabel(page)).toBe("Undo Move origin");

  // Each is its own step: one undo brings the moved origin back.
  await undoFromMenu(page);
  await expect
    .poll(async () => (await transformOf(page, clipId)).OriginX)
    .toBeCloseTo(moved.OriginX, 6);
  expectBoxNear(await redBox(page), picture);
});

test("a resize stops at 5% without flipping, as one undo step", async ({
  page,
}) => {
  const clipId = await openFill(page);
  const video = await videoRect(page);
  expectBoxNear(await redBox(page), FULL_FRAME);
  // The fill covers the frame, so the handles sit on the monitor's edge;
  // grab them a little inside.
  const east = await centerOf(page, '[data-transform-handle="e"]');
  const west = await centerOf(page, '[data-transform-handle="w"]');
  const grab = { x: east.x - 3, y: east.y };
  // The narrowest it gets: 5% of the frame, still against the left edge.
  const floor = { ...FULL_FRAME, right: CANVAS_WIDTH * 0.05 };

  // Far past the left edge.
  await drag(page, grab, { x: video.left - 300, y: grab.y });
  await expect
    .poll(async () => (await transformOf(page, clipId)).ScaleX)
    .toBeCloseTo(0.05, 6);
  expect((await transformOf(page, clipId)).ScaleY).toBe(1);
  expectBoxNear(await redBox(page), floor);
  expect(await undoLabel(page)).toBe("Undo Resize Fill");
  // One step, adding the Transform included.
  await undoFromMenu(page);
  await expect.poll(() => transforms(page, clipId)).toHaveLength(0);
  expectBoxNear(await redBox(page), FULL_FRAME);

  // Exactly onto the left edge.
  await drag(page, grab, { x: west.x - 3, y: west.y });
  await expect
    .poll(async () => (await transformOf(page, clipId)).ScaleX)
    .toBeCloseTo(0.05, 6);
  expectBoxNear(await redBox(page), floor);
  expect(await undoLabel(page)).toBe("Undo Resize Fill");

  // The narrow fill can still be selected by clicking it.
  await overlay(page).focus();
  await page.keyboard.press("Escape");
  await expect(outline(page)).toHaveCount(0);
  const strip = await toPage(page, CANVAS_WIDTH * 0.05);
  await page.mouse.click(video.left + strip / 2, video.top + video.height / 4);
  await expect(outline(page)).toHaveCount(1);
  // Its outline is the strip.
  const handles = await corners(page);
  for (const name of ["nw", "sw"] as const) {
    expect(Math.abs(handles[name].x - floor.left)).toBeLessThanOrEqual(PIXEL);
  }
  for (const name of ["ne", "se"] as const) {
    expect(Math.abs(handles[name].x - floor.right)).toBeLessThanOrEqual(PIXEL);
  }
});

// Escape during a drag deselects but doesn't cancel the drag: the pointer
// keeps moving the clip until it's released, and the whole move is one
// undo step. The video guide describes it this way (#2455).
test("Escape during a drag deselects and keeps the move as one step", async ({
  page,
}) => {
  const clipId = await openFill(page);
  const video = await videoRect(page);
  const grab = await grabPoint(page);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 100, grab.y, { steps: 5 });
  await page.keyboard.press("Escape");
  await expect(outline(page)).toHaveCount(0);
  await expect
    .poll(async () => (await transformOf(page, clipId)).PositionX)
    .toBeGreaterThan(0);

  await page.mouse.move(grab.x + 250, grab.y + 50, { steps: 5 });
  await page.mouse.up();
  await expect(outline(page)).toHaveCount(0);
  const toCanvas = CANVAS_WIDTH / video.width;
  const by = { x: 250 * toCanvas, y: 50 * toCanvas };
  await expect
    .poll(async () => (await transformOf(page, clipId)).PositionX)
    .toBeCloseTo(by.x / CANVAS_WIDTH, 3);
  expect((await transformOf(page, clipId)).PositionY).toBeCloseTo(
    by.y / CANVAS_HEIGHT,
    3,
  );
  // The picture's left and top edges moved with it; the rest is past the
  // frame.
  const moved = await redBox(page);
  expect(Math.abs(moved.left - by.x)).toBeLessThanOrEqual(PIXEL);
  expect(Math.abs(moved.top - by.y)).toBeLessThanOrEqual(PIXEL);

  expect(await undoLabel(page)).toBe("Undo Move Fill");
  await undoFromMenu(page);
  await expect.poll(() => transforms(page, clipId)).toHaveLength(0);
  expectBoxNear(await redBox(page), FULL_FRAME);
});

// #2453: the drag turns the bypassed Transform back on with its old
// values, so the fill shrinks to half size.
test.fixme("a drag on a clip whose only Transform is bypassed moves it at full size", async ({
  page,
}) => {
  const clipId = await openFill(page);
  const half = await addTransform(page, "clip", clipId, {
    ScaleX: 0.5,
    ScaleY: 0.5,
  });
  await zvid(page, "update_effect", { effectId: half, enabled: false });
  await zvid(page, "select_clip", { clipId });
  expectBoxNear(await redBox(page), FULL_FRAME);
  const grab = await grabPoint(page);
  await drag(page, grab, { x: grab.x + (await toPage(page, 100)), y: grab.y });
  const moved = await redBox(page);
  expect(Math.abs(moved.left - 100)).toBeLessThanOrEqual(PIXEL);
  expect(Math.abs(moved.top)).toBeLessThanOrEqual(PIXEL);
  expect(Math.abs(moved.bottom - CANVAS_HEIGHT)).toBeLessThanOrEqual(PIXEL);
});

// #2453's note: with the layer's FX off, a drag of the layer alone writes a
// Transform the preview doesn't draw. However #2453 settles it, a drag that
// adds an undo step has to move the picture, and one that doesn't leaves it.
test.fixme("a layer drag with the layer's FX off moves the picture or changes nothing", async ({
  page,
}) => {
  await openFill(page);
  await zvid(page, "update_layer", { layerId: "1", fxEnabled: false });
  await page
    .locator(".track-label--lane")
    .filter({ hasText: "Layer 1" })
    .locator(".track-label__index")
    .click();
  await expect(outline(page)).toHaveCount(1);
  const before = (await session(page)).undo;
  const grab = await grabPoint(page);
  await drag(page, grab, { x: grab.x + (await toPage(page, 100)), y: grab.y });
  const moved = await redBox(page);
  if ((await session(page)).undo === before) {
    expectBoxNear(moved, FULL_FRAME);
  } else {
    expect(Math.abs(moved.left - 100)).toBeLessThanOrEqual(PIXEL);
  }
});

const scopesPane = (page: Page) =>
  page.getByRole("region", { name: "Scopes", exact: true });

// Where the vectorscope's trace is lit, as chroma from -0.5 to 0.5 (Cb
// across, Cr up), and half a target box's width in the same units.
async function vectorscopeTrace(page: Page) {
  return scopesPane(page)
    .locator(".scopes-pane__canvas")
    .evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No 2D context");
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      // The trace is a light green; the graticule and labels a dim yellow.
      let lit = 0;
      let sumX = 0;
      let sumY = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 1] > 200 && data[index + 2] > 150) {
          const pixel = index / 4;
          lit++;
          sumX += pixel % canvas.width;
          sumY += Math.floor(pixel / canvas.width);
        }
      }
      // As scope-draw.ts lays it out: a centered square plot inset 8 CSS
      // pixels, with target boxes 1/28 of it across and at least 6.
      const scale = canvas.width / canvas.clientWidth;
      const side = Math.min(canvas.clientWidth, canvas.clientHeight) - 16;
      return {
        lit,
        cb: ((sumX / lit + 0.5) / scale - canvas.clientWidth / 2) / side,
        cr: (canvas.clientHeight / 2 - (sumY / lit + 0.5) / scale) / side,
        halfBox: Math.max(6, side / 28) / 2 / side,
      };
    });
}

// scope-pixels.ts's chromaOf: BT.709 Cb and Cr of 0..1 channels.
function chroma(red: number, green: number, blue: number) {
  const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return { cb: (blue - luma) / 1.8556, cr: (red - luma) / 1.5748 };
}

test("75% primaries and secondaries land in the vectorscope's target boxes", async ({
  page,
}) => {
  await openFill(page, "#bf0000");
  const color = (await session(page)).effects.find(
    (effect) => effect.effectName === "Color",
  );
  await page
    .locator(".preview-panel__header")
    .getByRole("button", { name: "Scopes", exact: true })
    .click();
  await scopesPane(page)
    .getByRole("button", { name: "Vectorscope", exact: true })
    .click();
  await expect(
    scopesPane(page).locator(".scopes-pane__canvas"),
  ).toHaveAttribute("aria-label", "Vectorscope");

  const angles: Record<string, number> = {};
  for (const [label, hex, rgb] of [
    ["R", "#bf0000", [0.75, 0, 0]],
    ["G", "#00bf00", [0, 0.75, 0]],
    ["B", "#0000bf", [0, 0, 0.75]],
    ["Yl", "#bfbf00", [0.75, 0.75, 0]],
    ["Cy", "#00bfbf", [0, 0.75, 0.75]],
    ["Mg", "#bf00bf", [0.75, 0, 0.75]],
  ] as const) {
    await zvid(page, "set_effect_parameter", {
      effectId: color?.id,
      key: "Color",
      value: hex,
    });
    const target = chroma(rgb[0], rgb[1], rgb[2]);
    await expect
      .poll(
        async () => {
          const trace = await vectorscopeTrace(page);
          return (
            trace.lit > 0 &&
            Math.abs(trace.cb - target.cb) <= trace.halfBox &&
            Math.abs(trace.cr - target.cr) <= trace.halfBox
          );
        },
        { message: `the ${label} trace is in its box` },
      )
      .toBe(true);
    const trace = await vectorscopeTrace(page);
    angles[label] = (Math.atan2(trace.cr, trace.cb) * 180) / Math.PI;
  }

  // The skin-tone line, at 123°, runs between red and yellow.
  expect(angles.R).toBeLessThan(123);
  expect(angles.Yl).toBeGreaterThan(123);
});
