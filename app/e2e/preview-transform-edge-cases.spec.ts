import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoLabel } from "./edit-menu.ts";

test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  trackId?: string;
  enabled?: boolean;
  parameters: Record<string, number | string>;
};
type Session = { effects: Effect[] };
type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

const session = (page: Page) => zvid<Session>(page, "get_session");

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
  const animate = page
    .locator('.fx-chain .fx-device-panel[aria-label="Color"]')
    .locator(".fx-device-panel__animate");
  await expect(animate).toHaveAttribute("aria-pressed", "true");
  await animate.click();
  await expect(animate).toHaveAttribute("aria-pressed", "false");
  return clip.id;
}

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
      canvasWidth: element.width,
      canvasHeight: element.height,
    };
  });
}

// The bounding box of the picture's red pixels, in canvas pixels, read from
// a screenshot with the transform overlay hidden.
async function redBox(page: Page): Promise<Box> {
  const overlay = page.getByTestId("preview-transform-overlay");
  await overlay.evaluate((node) => {
    (node as HTMLElement).style.visibility = "hidden";
  });
  const canvas = page.locator(".composition-player__canvas");
  const png = await canvas.screenshot({ animations: "disabled" });
  await overlay.evaluate((node) => {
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
    const { data: rgba } = context.getImageData(0, 0, image.width, image.height);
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
    return { left, top, right, bottom, scale: image.width };
  }, png.toString("base64"));
  // Screenshot pixels to page pixels, then to canvas pixels.
  const ratio = bounds.width / box.scale;
  const toCanvas = video.canvasWidth / video.width;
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

// The corner handles' centers, in canvas pixels.
async function corners(page: Page) {
  const video = await videoRect(page);
  const toCanvas = video.canvasWidth / video.width;
  const result: Record<string, Point> = {};
  for (const name of ["nw", "ne", "se", "sw"]) {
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

async function clipTransform(page: Page, clipId: string) {
  return (await session(page)).effects.find(
    (effect) =>
      effect.effectName === "Transform" &&
      (effect as unknown as { targetId: string }).targetId === clipId,
  );
}

test("probe", async ({ page }) => {
  const clipId = await openFill(page);
  console.log(JSON.stringify(await videoRect(page)));
  console.log("plain", JSON.stringify(await redBox(page)), JSON.stringify(await corners(page)));
  await addTransform(page, "layer", "1", { Rotation: 90, ScaleX: 0.3, ScaleY: 0.3 });
  await zvid(page, "select_clip", { clipId });
  await expect.poll(async () => (await redBox(page)).right - (await redBox(page)).left).toBeLessThan(500);
  console.log("turned", JSON.stringify(await redBox(page)), JSON.stringify(await corners(page)));
  await page.getByTestId("preview-transform-overlay").focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.waitForTimeout(300);
  console.log("nudged", JSON.stringify(await redBox(page)), JSON.stringify(await corners(page)));
  console.log(JSON.stringify(await clipTransform(page, clipId)), await undoLabel(page));
  await page.getByTestId("preview-transform-overlay").focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  console.log(JSON.stringify(await clipTransform(page, clipId)), await undoLabel(page));
});
