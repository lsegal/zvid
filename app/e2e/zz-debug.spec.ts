import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";
import { addLayers } from "./layers.ts";

// The Transition effect in the real app (#1825): across a cut on one layer,
// stacked over the same span, with a clip inside its span, from an empty comp,
// turned off and back on, and switching Type. Sessions are built through the
// app's control surface, window.zvid, from solid fill clips (images imported
// with import_media only reach the media library, not a layer), and read from
// the preview's pixels.
test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Clip = { id: string; layerId: string };
type Effect = {
  id: string;
  effectName: string;
  enabled: boolean;
  parameters: Record<string, number | string>;
};
type Session = {
  effects: Effect[];
  canvasWidth: number;
  canvasHeight: number;
};
type Rgb = [number, number, number];
type Point = readonly [number, number];

const RED: Rgb = [255, 0, 0];
const GREEN: Rgb = [0, 255, 0];
// An even mix of the two.
const RED_GREEN: Rgb = [128, 128, 0];

// Points across the middle of the picture, left to right.
const ACROSS: Point[] = [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => [x, 0.5]);
// Points down the middle of the picture, top to bottom.
const DOWN: Point[] = [0.1, 0.3, 0.5, 0.7, 0.9].map((y) => [0.5, y]);

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 640 × 360 session at 120 BPM and 30 fps, two beats a second, with
// `layers` layers. Without `order` its global Order is turned off, so clips
// neither squish in and out (#1823) nor get a band each.
async function openSession(page: Page, layers: number, order = false) {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    fps: 30,
    canvasWidth: 640,
    canvasHeight: 360,
  });
  if (layers > 1) {
    await addLayers(page, layers - 1);
  }
  if (!order) {
    const found = (await session(page)).effects.filter(
      (effect) => effect.effectName === "Order",
    );
    expect(found).toHaveLength(1);
    await zvid(page, "update_effect", {
      effectId: found[0].id,
      enabled: false,
    });
  }
}

async function addFill(
  page: Page,
  layerId: string,
  startBeats: number,
  durationBeats: number,
  color: string,
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fill",
    layerId,
    startBeats,
    durationBeats,
    color,
  });
  return clip;
}

// Red over beats 0 to 4 and green over 4 to 8 on `layerId`.
async function addCut(page: Page, layerId: string) {
  await addFill(page, layerId, 0, 4, "#ff0000");
  await addFill(page, layerId, 4, 4, "#00ff00");
}

// An FX clip over beats 2 to 6 on `layerId` with a Transition set to
// `parameters`.
async function addTransition(
  page: Page,
  layerId: string,
  parameters: Record<string, number | string>,
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fx",
    layerId,
    startBeats: 2,
    durationBeats: 4,
  });
  const effect = await zvid<Effect>(page, "add_effect", {
    effectName: "Transition",
    target: "clip",
    targetId: clip.id,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key,
      value,
    });
  }
  return { clip, effect };
}

async function transition(page: Page, effectId: string) {
  const found = (await session(page)).effects.find(
    (effect) => effect.id === effectId,
  );
  if (!found) throw new Error(`No effect ${effectId}`);
  return found;
}

async function setPlayhead(page: Page, beats: number) {
  await zvid(page, "set_playhead", { beats });
}

// The page position of the point (x, y) of the picture, as fractions of it,
// and the canvas it is letterboxed in.
async function picturePoint(page: Page, [x, y]: Point) {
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
async function colorAt(page: Page, point: Point): Promise<Rgb> {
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
  }, png.toString("base64")) as Promise<Rgb>;
}

const near = (color: Rgb, expected: Rgb, tolerance: number) =>
  color.every((value, index) => Math.abs(value - expected[index]) <= tolerance);

async function expectColor(
  page: Page,
  point: Point,
  expected: Rgb,
  tolerance = 12,
) {
  await expect
    .poll(
      async () => {
        const color = await colorAt(page, point);
        return near(color, expected, tolerance) ? expected : color;
      },
      { timeout: 15_000 },
    )
    .toEqual(expected);
}

// Waits for the point to show a color `accept` takes, and returns it.
async function expectColorWhere(
  page: Page,
  point: Point,
  accept: (color: Rgb) => boolean,
  what: string,
) {
  let last: Rgb = [0, 0, 0];
  await expect
    .poll(
      async () => {
        last = await colorAt(page, point);
        return accept(last) ? what : `${last.join(",")} at ${point.join(",")}`;
      },
      { timeout: 15_000 },
    )
    .toBe(what);
  return last;
}

const isRedOrGreen = (color: Rgb) =>
  near(color, RED, 16) || near(color, GREEN, 16);

// Some opaque mix of red and green: no blue, and no backdrop or black showing
// through, so its red and green add up to full.
const isOpaqueRedGreen = (color: Rgb) =>
  color[2] <= 16 && Math.abs(color[0] + color[1] - 255) <= 24;


test("fx", async ({ page }) => {
  await openSession(page, 2, true);
  await addCut(page, "2");
  await addTransition(page, "1", { Type: "Dissolve" });
  console.log(JSON.stringify((await session(page)).effects, null, 1));
});
