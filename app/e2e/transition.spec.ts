import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";
import { addLayers } from "./layers.ts";

// The Transition effect in the real app (#1825): across a cut on one layer,
// stacked over the same span, with a clip inside its span, from an empty comp,
// turned off and back on, and switching Type. Sessions are built through the
// app's control surface, window.zvid, from solid fill clips that don't fade
// (images imported with import_media only reach the media library, not a
// layer), and read from the preview's pixels.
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

// A point of the picture clear of the transform handles at its center.
const CENTER: Point = [0.3, 0.3];

// Points across the picture, left to right, above the transform handles at
// its center.
const ACROSS: Point[] = [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => [x, 0.3]);
// Points down the picture, top to bottom, left of its center.
const DOWN: Point[] = [0.1, 0.3, 0.5, 0.7, 0.9].map((y) => [0.3, y]);

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 640 × 360 session at 120 BPM and 30 fps, two beats a second, with
// `layers` layers. Without `order` its global Order is removed, so clips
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
    await zvid(page, "remove_effect", { effectId: found[0].id });
  }
}

// A still of solid `color` on `layerId`: a fill clip whose Color doesn't
// fade it in and out, as its Animation does by default.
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
  await zvid(page, "select_clip", { clipId: clip.id });
  const animate = page
    .locator('.fx-chain .fx-device-panel[aria-label="Color"]')
    .locator(".fx-device-panel__animate");
  await expect(animate).toHaveAttribute("aria-pressed", "true");
  await animate.click();
  await expect(animate).toHaveAttribute("aria-pressed", "false");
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

test.describe("A Transition across a cut in a default session (#1823)", () => {
  test("blends red into green instead of dipping to black", async ({
    page,
  }) => {
    await openSession(page, 2, true);
    await addCut(page, "2");
    const { effect } = await addTransition(page, "1", { Type: "Dissolve" });

    await setPlayhead(page, 4);
    for (const point of ACROSS) {
      await expectColor(page, point, RED_GREEN);
    }

    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key: "Type",
      value: "Wipe",
    });
    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key: "Softness",
      value: 0,
    });
    // A Wipe Left at its midpoint: red on the left half, green on the right.
    await expectColor(page, [0.25, 0.3], RED);
    await expectColor(page, [0.75, 0.3], GREEN);
  });

  test("a plain cut has no black frames", async ({ page }) => {
    await openSession(page, 1, true);
    await addCut(page, "1");
    // Frames 54 to 66 at 30 fps, 15 frames a beat: beats 3.6 to 4.4.
    for (let frame = 54; frame <= 66; frame += 1) {
      await setPlayhead(page, frame / 15);
      for (const point of DOWN) {
        await expectColorWhere(page, point, isRedOrGreen, "red or green");
      }
    }
  });
});

test.describe("Two Transitions over the same span (#1824)", () => {
  for (const [type, extra] of [
    ["Wipe", { Softness: 0 }],
    ["Dissolve", {}],
  ] as const) {
    test(`two ${type} Transitions keep the picture opaque`, async ({
      page,
    }) => {
      await openSession(page, 3);
      await addCut(page, "3");
      await addTransition(page, "1", {
        Type: type,
        Direction: "Left",
        ...extra,
      });
      await addTransition(page, "2", {
        Type: type,
        Direction: "Right",
        ...extra,
      });
      for (const beat of [3, 4, 5]) {
        await setPlayhead(page, beat);
        for (const point of ACROSS) {
          await expectColorWhere(
            page,
            point,
            isOpaqueRedGreen,
            "an opaque red-green mix",
          );
        }
      }
    });
  }
});

test("a clip inside the Transition's span is not shown", async ({ page }) => {
  // Comp A is held on the last frame before the FX clip and comp B on the
  // first frame after it, so a clip that starts and ends inside the span is
  // in neither: the picture blends straight from red to green.
  await openSession(page, 2);
  await addFill(page, "2", 0, 3, "#ff0000");
  await addFill(page, "2", 3, 2, "#0000ff");
  await addFill(page, "2", 5, 3, "#00ff00");
  await addTransition(page, "1", { Type: "Dissolve" });

  await setPlayhead(page, 1);
  await expectColor(page, CENTER, RED);
  for (const beat of [3.5, 4, 4.5]) {
    await setPlayhead(page, beat);
    for (const point of ACROSS) {
      await expectColorWhere(
        page,
        point,
        isOpaqueRedGreen,
        "a red-green mix with no blue",
      );
    }
  }
  await setPlayhead(page, 4);
  await expectColor(page, CENTER, RED_GREEN);
  await setPlayhead(page, 7);
  await expectColor(page, CENTER, GREEN);
});

test("a Transition from an empty comp A blends from nothing into comp B", async ({
  page,
}) => {
  await openSession(page, 2);
  await addFill(page, "2", 4, 4, "#00ff00");
  await addTransition(page, "1", { Type: "Dissolve" });

  // Green fades in over the FX clip, with nothing else drawn beneath it.
  const greens: number[] = [];
  for (const beat of [2.5, 4, 5.5]) {
    await setPlayhead(page, beat);
    const color = await expectColorWhere(
      page,
      CENTER,
      (rgb) => rgb[0] <= 32 && rgb[1] > rgb[2],
      "a shade of green",
    );
    greens.push(color[1]);
  }
  expect(greens[0]).toBeLessThan(greens[1]);
  expect(greens[1]).toBeLessThan(greens[2]);
  expect(greens[1]).toBeGreaterThan(80);
  expect(greens[1]).toBeLessThan(180);

  await setPlayhead(page, 7);
  await expectColor(page, CENTER, GREEN);
});

test("turning the Transition off shows the plain cut, and Undo brings it back", async ({
  page,
}) => {
  await openSession(page, 2);
  await addCut(page, "2");
  const { effect } = await addTransition(page, "1", { Type: "Dissolve" });

  await setPlayhead(page, 4);
  await expectColor(page, CENTER, RED_GREEN);

  await zvid(page, "update_effect", { effectId: effect.id, enabled: false });
  expect((await transition(page, effect.id)).enabled).toBe(false);
  await setPlayhead(page, 3.9);
  await expectColor(page, CENTER, RED);
  await setPlayhead(page, 4.1);
  await expectColor(page, CENTER, GREEN);

  await undoFromMenu(page);
  await expect
    .poll(async () => (await transition(page, effect.id)).enabled)
    .toBe(true);
  await setPlayhead(page, 4);
  await expectColor(page, CENTER, RED_GREEN);
});

// Hiding the FX clip's layer bypasses its effects as the layer's fx button
// off does (#2462), so the Transition holds neither comp over its span.
for (const order of [false, true]) {
  test(`hiding the Transition's layer shows the plain cut${order ? " in a default session" : ""}`, async ({
    page,
  }) => {
    await openSession(page, 2, order);
    await addCut(page, "2");
    await addTransition(page, "1", { Type: "Dissolve" });
    await setPlayhead(page, 4);
    await expectColor(page, CENTER, RED_GREEN);

    const hide = page.getByRole("button", { name: "Hide Layer 1" });
    await hide.click();
    await expect(hide).toHaveAttribute("aria-pressed", "true");
    for (const [beats, color] of [
      [2.1, RED],
      [3.9, RED],
      [4.1, GREEN],
      [5, GREEN],
    ] as const) {
      await setPlayhead(page, beats);
      await expectColor(page, CENTER, color);
    }
  });
}

test("switching Type keeps Direction and Softness and shows only the new type's controls", async ({
  page,
}) => {
  await openSession(page, 2);
  await addCut(page, "2");
  const { clip, effect } = await addTransition(page, "1", {
    Type: "Wipe",
    Direction: "Up",
    Softness: 0.5,
  });

  await zvid(page, "select_clip", { clipId: clip.id });
  const device = page.locator(
    '.fx-chain .fx-device-panel[aria-label="Transition"]',
  );
  const direction = device.locator("fieldset").filter({ hasText: "Direction" });
  const softness = device.getByRole("slider", { name: "Softness" });
  const iris = device.locator("fieldset").filter({ hasText: "Iris" });

  async function setType(type: string) {
    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key: "Type",
      value: type,
    });
  }
  async function expectStored() {
    const { parameters } = await transition(page, effect.id);
    expect(parameters.Direction).toBe("Up");
    expect(parameters.Softness).toBeCloseTo(0.5);
  }

  // Wipe uses both.
  await expect(direction.getByRole("button", { pressed: true })).toHaveText(
    "Up",
  );
  await expect(softness).toHaveAttribute("aria-valuetext", "50%");

  // Cube uses Direction only.
  await setType("Cube");
  await expect(direction.getByRole("button", { pressed: true })).toHaveText(
    "Up",
  );
  await expect(softness).toHaveCount(0);
  await expect(iris).toHaveCount(0);
  await expectStored();

  // Clock Wipe uses Softness only.
  await setType("Clock Wipe");
  await expect(direction).toHaveCount(0);
  await expect(softness).toHaveAttribute("aria-valuetext", "50%");
  await expectStored();

  // Dissolve uses neither.
  await setType("Dissolve");
  await expect(direction).toHaveCount(0);
  await expect(softness).toHaveCount(0);
  await expectStored();

  // Back to Wipe, both as they were.
  await setType("Wipe");
  await expect(direction.getByRole("button", { pressed: true })).toHaveText(
    "Up",
  );
  await expect(softness).toHaveAttribute("aria-valuetext", "50%");
  await expectStored();
});

// Cases from exploratory testing (#2463): red over beats 0 to 4 and green
// over 4 to 8 on Layer 2, with a Dissolve FX clip over beats 2 to 6 on
// Layer 1, unless a test says otherwise.

const BLUE: Rgb = [0, 0, 255];

async function openCut(page: Page, order = false) {
  await openSession(page, 2, order);
  await addCut(page, "2");
  return addTransition(page, "1", { Type: "Dissolve" });
}

async function expectPlainCut(page: Page) {
  await setPlayhead(page, 3.9);
  await expectColor(page, CENTER, RED);
  await setPlayhead(page, 4.1);
  await expectColor(page, CENTER, GREEN);
}

for (const order of [false, true]) {
  // TODO(#2462): hiding the FX clip's layer still blends. Turn this on once
  // that is fixed.
  test.fixme(`hiding the FX clip's layer shows the plain cut ${
    order ? "with" : "without"
  } the global Order (#2462)`, async ({ page }) => {
    await openCut(page, order);
    await setPlayhead(page, 4);
    await expectColor(page, CENTER, RED_GREEN);

    const eye = page
      .locator('[data-layer-header-id="1"]')
      .locator(".track-label__hide");
    await expect(eye).toHaveAttribute("title", "Hide Layer 1");
    await eye.click();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expectPlainCut(page);
  });
}

test("turning the FX clip's layer FX off shows the plain cut", async ({
  page,
}) => {
  await openCut(page);
  await setPlayhead(page, 4);
  await expectColor(page, CENTER, RED_GREEN);

  await zvid(page, "update_layer", { layerId: "1", fxEnabled: false });
  await expectPlainCut(page);
});

for (const fps of [30, 60]) {
  test(`a Fast Animation Timing blends over 10 frames around the cut at ${fps} fps`, async ({
    page,
  }) => {
    const { clip } = await openCut(page);
    await zvid(page, "update_session", { fps });
    await zvid(page, "select_clip", { clipId: clip.id });
    const fast = page
      .locator(".fx-chain")
      .getByRole("region", { name: "Transition animation" })
      .getByRole("group", { name: "Timing" })
      .getByRole("button", { name: "Fast", exact: true });
    await fast.click();
    await expect(fast).toHaveAttribute("aria-pressed", "true");

    // 120 BPM: two beats a second.
    const frame = 2 / fps;
    await setPlayhead(page, 4 - 6 * frame);
    await expectColor(page, CENTER, RED);
    await setPlayhead(page, 4 - 5 * frame);
    await expectColor(page, CENTER, RED);
    await setPlayhead(page, 4 - 2 * frame);
    await expectColorWhere(
      page,
      CENTER,
      (color) =>
        isOpaqueRedGreen(color) &&
        color[0] < 255 - 16 &&
        color[0] > RED_GREEN[0] + 16,
      "mostly red, partly green",
    );
    await setPlayhead(page, 4);
    await expectColor(page, CENTER, RED_GREEN);
    await setPlayhead(page, 4 + 5 * frame);
    await expectColor(page, CENTER, GREEN);
    await setPlayhead(page, 4 + 6 * frame);
    await expectColor(page, CENTER, GREEN);
  });
}

// The color at a point of each frame of the exported file, as fractions of
// the picture, decoded by a video element.
function exportedColors(
  page: Page,
  url: string,
  fps: number,
  frames: number[],
  [x, y]: Point,
) {
  return page.evaluate(
    async ({ blobUrl, rate, indexes, at }) => {
      const video = document.createElement("video");
      video.muted = true;
      video.src = blobUrl;
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () => reject(new Error("The export does not play."));
      });
      const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context is unavailable.");
      const colors: [number, number, number][] = [];
      for (const index of indexes) {
        const seeked = new Promise((resolve) => {
          video.onseeked = resolve;
        });
        // The middle of the frame, clear of rounding at its edges.
        video.currentTime = (index + 0.5) / rate;
        await seeked;
        context.drawImage(video, 0, 0);
        const [r, g, b] = context.getImageData(
          Math.round(at[0] * canvas.width),
          Math.round(at[1] * canvas.height),
          1,
          1,
        ).data;
        colors.push([r, g, b]);
      }
      return colors;
    },
    { blobUrl: url, rate: fps, indexes: frames, at: [x, y] },
  );
}

test("the exported frames match the preview across the Transition", async ({
  page,
}) => {
  await openCut(page);
  // Frames 30 to 90 at 30 fps are beats 2 to 6.
  const frames = [30, 45, 60, 75, 90];
  const expected: Rgb[] = [
    [254, 0, 0],
    [214, 40, 0],
    [128, 128, 0],
    [39, 215, 0],
    [0, 255, 0],
  ];
  for (const [index, frame] of frames.entries()) {
    await setPlayhead(page, frame / 15);
    await expectColor(page, CENTER, expected[index], 8);
  }

  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    startBeats: 0,
    endBeats: 8,
  });
  const colors = await exportedColors(page, url, 30, frames, CENTER);
  for (const [index, color] of colors.entries()) {
    expect(
      near(color, expected[index], 12),
      `frame ${frames[index]} is ${color.join(",")}, not ${expected[index].join(",")}`,
    ).toBe(true);
  }
});

test("other effects on the FX clip apply to the blend", async ({ page }) => {
  const { clip } = await openCut(page);
  const exposure = await zvid<Effect>(page, "add_effect", {
    effectName: "Exposure",
    target: "clip",
    targetId: clip.id,
  });
  await zvid(page, "set_effect_parameter", {
    effectId: exposure.id,
    key: "_Stops",
    value: -1,
  });

  await setPlayhead(page, 4);
  await expectColor(page, CENTER, [92, 92, 0]);
  // Outside the FX clip the picture is as it was.
  await setPlayhead(page, 1);
  await expectColor(page, CENTER, RED);
  await setPlayhead(page, 7);
  await expectColor(page, CENTER, GREEN);
});

test("a layer above the FX clip's layer isn't blended", async ({ page }) => {
  await openSession(page, 3);
  await addFill(page, "1", 3, 2, "#0000ff");
  await addCut(page, "3");
  await addTransition(page, "2", { Type: "Dissolve" });

  for (const beat of [3, 4]) {
    await setPlayhead(page, beat);
    await expectColor(page, CENTER, BLUE);
  }
  // The blend still shows once the blue fill ends.
  await setPlayhead(page, 5.5);
  await expectColorWhere(
    page,
    CENTER,
    (color) => isOpaqueRedGreen(color) && color[1] > color[0],
    "a mostly green red-green mix",
  );
});
