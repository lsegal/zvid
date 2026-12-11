import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";

// An Order on an FX clip (#1855), in the real app: the beats it arranges,
// the layers its Layers menu offers, exclusions through layer deletes and
// Undo, hidden and FX-off layers, layer moves, FX clips back to back, and
// the grid's hidden-layer warning. Sessions are built through window.zvid,
// with the Global Order removed so its slides don't confound the picture,
// and read from the preview's pixels.
test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Clip = {
  id: string;
  layerId: string;
  startBeats: number;
  durationBeats: number;
};
type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  parameters: Record<string, number | string>;
};
type Session = {
  clips: Clip[];
  effects: Effect[];
  canvasWidth: number;
  canvasHeight: number;
};
type Rgb = [number, number, number];

const RED: Rgb = [255, 0, 0];
const GREEN: Rgb = [0, 255, 0];
const BLUE: Rgb = [0, 0, 255];
const FILLS = ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff"];

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 320 × 320 session at 120 BPM without its Global Order, and
// `layers` layers in all, Layer 1 ("1") to Layer `layers`.
async function openEmpty(page: Page, layers: number) {
  await page.goto("/");
  await expect(lane(page, "1")).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    canvasWidth: 320,
    canvasHeight: 320,
  });
  await zvid(page, "remove_effect", { effectId: "order-global" });
  for (let index = 2; index <= layers; index += 1) {
    await zvid(page, "add_layer", {});
  }
  await expect(page.locator("[data-layer-header-id]")).toHaveCount(layers);
}

function lane(page: Page, id: string) {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
}

function header(page: Page, id: string) {
  return page.locator(`[data-layer-header-id="${id}"]`);
}

function clipCard(page: Page, clipId: string) {
  return page.locator(`.clip-card[data-clip-id="${clipId}"]`);
}

// Clicking a selected clip deselects it, so only an unselected one is
// clicked.
async function selectClip(page: Page, clipId: string) {
  const card = clipCard(page, clipId);
  await expect(card).toBeVisible();
  if (!/clip-card--selected/.test((await card.getAttribute("class")) ?? "")) {
    await card.locator(".clip-card__body").click();
  }
  await expect(card).toHaveClass(/clip-card--selected/);
}

// Chooses an action from a layer header's menu.
async function layerAction(page: Page, laneId: string, name: string) {
  await header(page, laneId).click({ button: "right" });
  await page
    .getByRole("menu", { name: "Layer header actions" })
    .getByRole("menuitem", { name: new RegExp(`^${name}(\\s|$)`) })
    .click();
}

// Red, green, blue and so on over beats 0 to 8 on the layers `from` on.
async function addFills(page: Page, from: number, count: number) {
  for (let index = 0; index < count; index += 1) {
    await zvid(page, "add_clip", {
      kind: "fill",
      layerId: String(from + index),
      startBeats: 0,
      durationBeats: 8,
      color: FILLS[index],
    });
  }
}

// An FX clip on `layerId` with an Order set to `parameters`.
async function addOrderClip(
  page: Page,
  layerId: string,
  startBeats: number,
  durationBeats: number,
  parameters: Record<string, number | string> = { Arrangement: "Horizontal" },
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fx",
    layerId,
    startBeats,
    durationBeats,
  });
  const order = await zvid<Effect>(page, "add_effect", {
    effectName: "Order",
    target: "clip",
    targetId: clip.id,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", {
      effectId: order.id,
      key,
      value,
    });
  }
  return { clip, order };
}

// Layers 2 to 4 red, green and blue, and an FX clip on Layer 1 over beats 2
// to 6 arranging them in columns.
async function addColumns(page: Page) {
  await openEmpty(page, 4);
  await addFills(page, 2, 3);
  const added = await addOrderClip(page, "1", 2, 4);
  await zvid(page, "set_playhead", { beats: 4 });
  await expectColumns(page, [RED, GREEN, BLUE]);
  return added;
}

async function orderParameter(page: Page, effectId: string, key: string) {
  const order = (await session(page)).effects.find(
    (effect) => effect.id === effectId,
  );
  return order?.parameters[key];
}

function device(page: Page, name: string) {
  return page.locator(`.fx-chain .fx-device-panel[aria-label="${name}"]`);
}

function layersButton(page: Page) {
  return device(page, "Order").locator(".fx-layers__trigger");
}

// The page position of the point (x, y) of the picture, as fractions of it.
async function picturePoint(page: Page, [x, y]: readonly [number, number]) {
  const { canvasWidth, canvasHeight } = await session(page);
  const bounds = await page
    .locator(".composition-player__canvas")
    .boundingBox();
  if (!bounds) {
    throw new Error("The preview is not visible");
  }
  const scale = Math.min(
    bounds.width / canvasWidth,
    bounds.height / canvasHeight,
  );
  return {
    x: bounds.x + bounds.width / 2 + (x - 0.5) * canvasWidth * scale,
    y: bounds.y + bounds.height / 2 + (y - 0.5) * canvasHeight * scale,
  };
}

// The preview's color at a point of the picture. Read from a screenshot so
// the WebGL canvas needn't keep its drawing buffer.
async function colorAt(page: Page, point: readonly [number, number]) {
  const { x, y } = await picturePoint(page, point);
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 2, height: 2 },
    animations: "disabled",
  });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D context");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, png.toString("base64"));
}

async function expectColor(
  page: Page,
  point: readonly [number, number],
  expected: Rgb,
  tolerance = 8,
) {
  await expect
    .poll(
      async () => {
        const color = await colorAt(page, point);
        const off = color.some(
          (value, index) => Math.abs(value - expected[index]) > tolerance,
        );
        return off ? color : expected;
      },
      { timeout: 15_000 },
    )
    .toEqual(expected);
}

// The colors of equal columns, left to right, above the transform handles.
async function expectColumns(page: Page, columns: Rgb[]) {
  for (const [index, color] of columns.entries()) {
    await expectColor(page, [(index + 0.5) / columns.length, 0.3], color);
  }
}

// Layers 2 and 4 in two columns with Layer 3 excluded. Excluded layers
// stack by z-order, so Layer 3's full-frame green is drawn over Layer 4's
// column and under Layer 2's.
async function expectExcludedGreen(page: Page) {
  await expectColumns(page, [RED, GREEN]);
  await expectColor(page, [0.45, 0.3], RED);
}

// Red across the picture: Layer 2 drawn full-frame over the rest.
async function expectAllRed(page: Page) {
  await expectColumns(page, [RED, RED, RED, RED]);
}

test.describe("Order on an FX clip", () => {
  test("arranges the layers beneath only within the clip", async ({ page }) => {
    await addColumns(page);
    await zvid(page, "set_playhead", { beats: 1 });
    await expectAllRed(page);
    await zvid(page, "set_playhead", { beats: 4 });
    await expectColumns(page, [RED, GREEN, BLUE]);
    await zvid(page, "set_playhead", { beats: 6 });
    await expectAllRed(page);
  });

  test("the Layers menu lists only the layers beneath the clip", async ({
    page,
  }) => {
    await openEmpty(page, 4);
    await addFills(page, 3, 2);
    const { clip } = await addOrderClip(page, "2", 2, 4);
    await zvid(page, "set_playhead", { beats: 4 });
    await selectClip(page, clip.id);
    await expect(layersButton(page)).toHaveText("Layers: All");
    await layersButton(page).click();
    const items = page.getByRole("menuitemcheckbox");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("Layer 3");
    await expect(items.nth(1)).toContainText("Layer 4");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("an excluded layer leaves the columns, and Include all restores it", async ({
    page,
  }) => {
    const { clip, order } = await addColumns(page);
    await selectClip(page, clip.id);
    await layersButton(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Layer 3" }).click();
    await expect
      .poll(() => orderParameter(page, order.id, "ExcludedLayers"))
      .toBe("3");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(layersButton(page)).toHaveText("Layers: 2 of 3");
    await expectExcludedGreen(page);

    await layersButton(page).click();
    await page.getByRole("menuitem", { name: "Include all" }).click();
    await expect
      .poll(() => orderParameter(page, order.id, "ExcludedLayers"))
      .toBe("");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(layersButton(page)).toHaveText("Layers: All");
    await expectColumns(page, [RED, GREEN, BLUE]);
  });

  test("deleting an excluded layer drops its exclusion, undoably", async ({
    page,
  }) => {
    const { order } = await addColumns(page);
    await zvid(page, "set_effect_parameter", {
      effectId: order.id,
      key: "ExcludedLayers",
      value: "3",
    });
    await expectExcludedGreen(page);

    await layerAction(page, "3", "Delete");
    await expect(lane(page, "3")).toHaveCount(0);
    await expect
      .poll(() => orderParameter(page, order.id, "ExcludedLayers"))
      .toBe("");
    await expectColumns(page, [RED, BLUE]);

    await undoFromMenu(page);
    await expect(lane(page, "3").locator(".clip-card")).toHaveCount(1);
    await expect
      .poll(() => orderParameter(page, order.id, "ExcludedLayers"))
      .toBe("3");
    await expectExcludedGreen(page);
  });

  test("hidden layers take no column, and hiding the clip's layer turns it off", async ({
    page,
  }) => {
    await addColumns(page);
    await header(page, "3").locator(".track-label__hide").click();
    // Two columns meeting in the middle, without a gap where Layer 3 was.
    await expectColumns(page, [RED, BLUE]);
    await expectColor(page, [0.45, 0.3], RED);
    await expectColor(page, [0.55, 0.3], BLUE);

    await header(page, "3").locator(".track-label__hide").click();
    await expectColumns(page, [RED, GREEN, BLUE]);
    await header(page, "1").locator(".track-label__hide").click();
    await expectAllRed(page);
    await header(page, "1").locator(".track-label__hide").click();
    await expectColumns(page, [RED, GREEN, BLUE]);
  });

  test("turning the clip's layer FX off bypasses its Order", async ({
    page,
  }) => {
    await addColumns(page);
    const fx = header(page, "1").locator(".track-label__fx");
    await fx.click();
    await expectAllRed(page);
    await fx.click();
    await expectColumns(page, [RED, GREEN, BLUE]);
  });

  test("moving the clip's layer below the others leaves them unarranged", async ({
    page,
  }) => {
    await addColumns(page);
    await zvid(page, "update_layer", { layerId: "1", index: 3 });
    await expectAllRed(page);
    await zvid(page, "update_layer", { layerId: "1", index: 1 });
    await expectAllRed(page);
    await zvid(page, "update_layer", { layerId: "1", index: 0 });
    await expectColumns(page, [RED, GREEN, BLUE]);
  });

  test.describe("back to back", () => {
    const SEAM = [3.8, 3.9, 4, 4.1, 4.2];

    async function expectSteadyColumns(page: Page) {
      for (const beats of SEAM) {
        await zvid(page, "set_playhead", { beats });
        await expectColumns(page, [RED, GREEN, BLUE]);
      }
    }

    test("two FX clips with the same Order keep the columns at the seam", async ({
      page,
    }) => {
      await openEmpty(page, 4);
      await addFills(page, 2, 3);
      await addOrderClip(page, "1", 2, 2);
      await addOrderClip(page, "1", 4, 2);
      await expectSteadyColumns(page);
    });

    test("a split FX clip keeps the columns at the split", async ({ page }) => {
      const { clip } = await addColumns(page);
      await selectClip(page, clip.id);
      await page.keyboard.press("ControlOrMeta+e");
      await expect
        .poll(async () =>
          (await session(page)).clips
            .filter((each) => each.layerId === "1")
            .map((each) => [each.startBeats, each.durationBeats])
            .sort(([left], [right]) => left - right),
        )
        .toEqual([
          [2, 2],
          [4, 2],
        ]);
      await expectSteadyColumns(page);
    });
  });
});

// Fails until #1854 is fixed: the warning counts only layers playing video,
// so a Grid that drops a fill layer shows none.
test.describe
  .fixme("Order grid warning (#1854)", () => {
    const WARNING = "1 layer hidden by grid";

    function warning(page: Page) {
      return device(page, "Order").locator(".fx-device-panel__warning");
    }

    test("on the Global Order", async ({ page }) => {
      await page.goto("/");
      await expect(lane(page, "1")).toBeVisible();
      await zvid(page, "update_session", {
        bpm: 120,
        canvasWidth: 320,
        canvasHeight: 320,
      });
      for (let index = 2; index <= 5; index += 1) {
        await zvid(page, "add_layer", {});
      }
      await addFills(page, 1, 5);
      for (const [key, value] of Object.entries({
        Arrangement: "Grid",
        GridSize: 2,
      })) {
        await zvid(page, "set_effect_parameter", {
          effectId: "order-global",
          key,
          value,
        });
      }
      await zvid(page, "set_playhead", { beats: 4 });
      const { clips } = await session(page);
      await selectClip(page, clips[0].id);
      await expect(warning(page)).toHaveText(WARNING);

      await header(page, "5").locator(".track-label__hide").click();
      await expect(warning(page)).toHaveCount(0);
    });

    test("on an FX clip's Order", async ({ page }) => {
      await openEmpty(page, 6);
      await addFills(page, 2, 5);
      const { clip } = await addOrderClip(page, "1", 2, 4, {
        Arrangement: "Grid",
        GridSize: 2,
      });
      await zvid(page, "set_playhead", { beats: 4 });
      await selectClip(page, clip.id);
      await expect(warning(page)).toHaveText(WARNING);

      await header(page, "6").locator(".track-label__hide").click();
      await expect(warning(page)).toHaveCount(0);
    });
  });
