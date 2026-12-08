import { readFile, writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";
import { addLayers } from "./layers.ts";
import { openSession } from "./session-files.ts";

// Layer and clip edits that meet video effects (#1813), in the real app:
// splitting and trimming a retimed clip, Order's exclusions and a Mask's
// Target through layer edits, a session file's out-of-range video
// parameters, and editing text on the canvas. Sessions are built through the
// app's control surface, window.zvid, and read from the preview's pixels.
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
const YELLOW: Rgb = [255, 255, 0];
const BLACK: Rgb = [0, 0, 0];

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 640 × 360 session at 120 BPM, two beats a second.
async function openEmpty(page: Page) {
  await page.goto("/");
  await expect(lane(page, "1")).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    canvasWidth: 640,
    canvasHeight: 360,
  });
}

function lane(page: Page, id: string) {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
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
  await page
    .locator(`[data-layer-header-id="${laneId}"]`)
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Layer header actions" })
    .getByRole("menuitem", { name: new RegExp(`^${name}(\\s|$)`) })
    .click();
}

// Adds a clip over beats 0 to 8, selected.
async function addClip(
  page: Page,
  kind: "fill" | "text",
  layerId: string,
  content: { color?: string; text?: string },
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind,
    layerId,
    startBeats: 0,
    durationBeats: 8,
    ...content,
  });
  return clip;
}

async function addEffect(
  page: Page,
  effectName: string,
  clipId: string,
  parameters: Record<string, number | string>,
) {
  const { id } = await zvid<Effect>(page, "add_effect", {
    effectName,
    target: "clip",
    targetId: clipId,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", { effectId: id, key, value });
  }
}

// The effect named `effectName`, the only one there is.
async function onlyEffect(page: Page, effectName: string) {
  const found = (await session(page)).effects.filter(
    (effect) => effect.effectName === effectName,
  );
  expect(found).toHaveLength(1);
  return found[0];
}

function device(page: Page, name: string) {
  return page.locator(`.fx-chain .fx-device-panel[aria-label="${name}"]`);
}

// The page position of the point (x, y) of the picture, as fractions of it,
// and the canvas it is letterboxed in.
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

// The colors of equal bands, top to bottom, left of the transform handles.
async function expectBands(page: Page, bands: Rgb[]) {
  for (const [index, color] of bands.entries()) {
    await expectColor(page, [0.2, (index + 0.5) / bands.length], color);
  }
}

test.describe("Retime (#1815)", () => {
  // Fades from black to white over 8 s at a steady 27 luma levels a second,
  // so the gray tells the time of the frame drawn:
  //   ffmpeg -f lavfi -i "color=black:s=64x36:r=30:d=8,format=yuv420p,\
  //   geq=lum='16+T*27':cb=128:cr=128" -c:v libx264 -crf 12 -g 15 …
  const RAMP = new URL("./fixtures/gray-ramp.mp4", import.meta.url);
  const RAMP_SECONDS = 8;
  // 27 of limited range's 219 levels.
  const GRAY_PER_SECOND = (27 * 255) / 219;

  // The whole ramp on Layer 1, 16 beats, with a Retime.
  async function addRamp(page: Page, speed: number) {
    const video = (await readFile(RAMP)).toString("base64");
    const { sourceClips } = await zvid<{ sourceClips: Clip[] }>(
      page,
      "import_media",
      { url: `data:video/mp4;base64,${video}`, name: "gray-ramp.mp4" },
    );
    const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
      kind: "media",
      layerId: "1",
      sourceClipId: sourceClips[0].id,
      startBeats: 0,
      durationBeats: 16,
    });
    await addEffect(page, "Retime", clip.id, { Speed: speed });
    return clip;
  }

  // Checks the frames drawn at `beats` of a clip whose Retime still counts
  // from beat 0. Media time wraps at the video's ends.
  async function expectRetimed(page: Page, speed: number, beats: number[]) {
    for (const beat of beats) {
      await zvid(page, "set_playhead", { beats: beat });
      const seconds =
        (((beat / 2) * speed) % RAMP_SECONDS) +
        (speed < 0 && beat > 0 ? RAMP_SECONDS : 0);
      const gray = Math.round(seconds * GRAY_PER_SECOND);
      await expectColor(page, [0.3, 0.3], [gray, gray, gray], 8);
    }
  }

  for (const speed of [0.5, 2, -1, 0]) {
    test(`a split at ${speed}× leaves the picture as it was`, async ({
      page,
    }) => {
      await openEmpty(page);
      const clip = await addRamp(page, speed);
      const beats = [2, 3.5, 4.5, 6];
      await expectRetimed(page, speed, beats);

      await zvid(page, "set_playhead", { beats: 4 });
      await selectClip(page, clip.id);
      await page.keyboard.press("ControlOrMeta+e");
      await expect
        .poll(async () =>
          (await session(page)).clips
            .map((each) => [each.startBeats, each.durationBeats])
            .sort(([left], [right]) => left - right),
        )
        .toEqual([
          [0, 4],
          [4, 12],
        ]);
      await expectRetimed(page, speed, beats);
    });
  }

  test("a start trim at 2× leaves the rest as it was", async ({ page }) => {
    await openEmpty(page);
    const clip = await addRamp(page, 2);
    const beats = [4.5, 6];
    await expectRetimed(page, 2, beats);

    await selectClip(page, clip.id);
    const bounds = await clipCard(page, clip.id).boundingBox();
    const handle = await clipCard(page, clip.id)
      .locator(".clip-card__handle--start")
      .boundingBox();
    if (!bounds || !handle) {
      throw new Error("The clip is not visible");
    }
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + bounds.width / 4, y, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => (await session(page)).clips[0].startBeats)
      .toBe(4);
    await expectRetimed(page, 2, beats);
  });
});

test.describe("Order exclusions (#1816)", () => {
  // Three filled layers, the last left out of the Global Order.
  async function excludeLastLayer(page: Page) {
    await openEmpty(page);
    await addLayers(page, 2);
    await addClip(page, "fill", "1", { color: "#ff0000" });
    await addClip(page, "fill", "2", { color: "#00ff00" });
    await addClip(page, "fill", "3", { color: "#0000ff" });
    await zvid(page, "set_playhead", { beats: 4 });
    await expectBands(page, [RED, GREEN, BLUE]);

    await layersButton(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Layer 3" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectExcluded(page, "3", "Layers: 2 of 3");
    await expectBands(page, [RED, GREEN]);
  }

  function layersButton(page: Page) {
    return device(page, "Order").locator(".fx-layers__trigger");
  }

  async function expectExcluded(page: Page, ids: string, label: string) {
    await expect(layersButton(page)).toHaveText(label);
    const order = await onlyEffect(page, "Order");
    expect(order.parameters.ExcludedLayers).toBe(ids);
  }

  test("a new layer doesn't inherit a deleted layer's exclusion", async ({
    page,
  }) => {
    await excludeLastLayer(page);

    await layerAction(page, "3", "Delete");
    await expect(lane(page, "3")).toHaveCount(0);
    await expectExcluded(page, "", "Layers: All");
    await undoFromMenu(page);
    await expect(lane(page, "3")).toHaveCount(1);
    await expectExcluded(page, "3", "Layers: 2 of 3");

    await layerAction(page, "3", "Delete");
    await expect(lane(page, "3")).toHaveCount(0);
    await layerAction(page, "2", "Insert layer below");
    // The new layer takes the deleted one's id.
    await expect(lane(page, "3")).toHaveCount(1);
    await addClip(page, "fill", "3", { color: "#ffff00" });
    await expectExcluded(page, "", "Layers: All");
    await expectBands(page, [RED, GREEN, YELLOW]);
  });

  test("a copy of an excluded layer is excluded too", async ({ page }) => {
    await excludeLastLayer(page);

    await layerAction(page, "3", "Duplicate");
    await expect(lane(page, "4")).toHaveCount(1);
    await expectExcluded(page, "3,4", "Layers: 2 of 4");
    await expectBands(page, [RED, GREEN]);

    await undoFromMenu(page);
    await expect(lane(page, "4")).toHaveCount(0);
    await expectExcluded(page, "3", "Layers: 2 of 3");
    await expectBands(page, [RED, GREEN]);
  });
});

test("a session's out-of-range video parameters open clamped (#1817)", async ({
  page,
}, testInfo) => {
  const path = testInfo.outputPath("Clamp.lvp");
  const effect = (
    effectName: string,
    parameters: Record<
      string,
      { floatValue: number } | { stringValue: string }
    >,
  ) => ({ id: effectName, trackId: "1", effectName, parameters });
  await writeFile(
    path,
    JSON.stringify({
      timeline: { bpm: 120, fps: 30, canvasWidth: 640, canvasHeight: 360 },
      mainTracks: [{ id: "1", name: "Layer 1" }],
      tracks: [],
      clips: [],
      selections: [],
      fills: [{ id: "f1", mainTrackId: "1", frameStart: 0, frameEnd: 120 }],
      effects: [
        effect("Distortion", {
          _Type: { stringValue: "Bogus" },
          _Edges: { stringValue: "Bogus" },
          _Amount: { floatValue: 11 },
        }),
        effect("Exposure", { _Stops: { floatValue: 41 } }),
        effect("Opacity", { Opacity: { floatValue: -3 } }),
      ],
    }),
  );
  await openSession(page, path);
  await page.locator('[data-layer-header-id="1"]').click();

  const distortion = device(page, "Distortion");
  await expect(
    distortion.getByRole("slider", { name: "Amount" }),
  ).toHaveAttribute("aria-valuetext", "+100%");
  const edges = distortion.locator("fieldset").filter({ hasText: "Edges" });
  await expect(edges.getByRole("button", { pressed: true })).toHaveText(
    "Clamp",
  );
  await expect(distortion.getByText("Bogus")).toHaveCount(0);
  await expect(
    device(page, "Exposure").getByRole("slider", { name: "Exposure" }),
  ).toHaveAttribute("aria-valuetext", "+4.0 EV");
  await expect(
    device(page, "Opacity").getByRole("slider", { name: "Opacity" }),
  ).toHaveAttribute("aria-valuetext", "0%");
});

test.describe("Mask and layer edits", () => {
  const CENTER = [0.4, 0.4] as const;
  const CORNER = [0.1, 0.1] as const;

  // A red fill on Layer 1, shown only where Layer 2's half-size blue fill
  // beneath it draws, over a black fill on Layer 3.
  async function addMaskedFill(page: Page) {
    await openEmpty(page);
    await addLayers(page, 2);
    // Stacks the layers instead of giving each its own band.
    const order = await onlyEffect(page, "Order");
    await zvid(page, "update_effect", { effectId: order.id, enabled: false });
    await addClip(page, "fill", "3", { color: "#000000" });
    const target = await addClip(page, "fill", "2", { color: "#0000ff" });
    await addEffect(page, "Transform", target.id, { ScaleX: 0.5, ScaleY: 0.5 });
    const masked = await addClip(page, "fill", "1", { color: "#ff0000" });
    await addEffect(page, "Mask", masked.id, { Target: "2" });
    await zvid(page, "set_playhead", { beats: 4 });
    await expectMasked(page, masked.id);
    return masked;
  }

  async function expectTarget(page: Page, clipId: string, label: string) {
    await selectClip(page, clipId);
    await expect(
      device(page, "Mask").getByRole("button", { name: "Target" }),
    ).toHaveText(label);
  }

  async function expectMasked(page: Page, clipId: string) {
    await expectTarget(page, clipId, "Target: Layer 2");
    await expectColor(page, CENTER, RED);
    await expectColor(page, CORNER, BLACK);
  }

  async function expectUnmasked(page: Page, clipId: string) {
    await expectTarget(page, clipId, "Target: None");
    await expectColor(page, CENTER, RED);
    await expectColor(page, CORNER, RED);
  }

  test("deleting the Target layer shows the clip in full, undoably", async ({
    page,
  }) => {
    const masked = await addMaskedFill(page);
    await layerAction(page, "2", "Delete");
    await expect(lane(page, "2")).toHaveCount(0);
    await expectUnmasked(page, masked.id);

    await undoFromMenu(page);
    await expect(lane(page, "2").locator(".clip-card")).toHaveCount(1);
    await expectMasked(page, masked.id);
  });

  test("a clip moved onto its own Target layer is unmasked", async ({
    page,
  }) => {
    const masked = await addMaskedFill(page);
    const from = await clipCard(page, masked.id).boundingBox();
    const to = await lane(page, "2").boundingBox();
    if (!from || !to) {
      throw new Error("The layers are not visible");
    }
    const x = from.x + from.width / 2;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(
      lane(page, "2").locator(`[data-clip-id="${masked.id}"]`),
    ).toHaveCount(1);
    await expectUnmasked(page, masked.id);
  });
});

test.describe("editing text on the canvas", () => {
  function editor(page: Page) {
    return page.getByTestId("preview-text-editor");
  }

  // Double-clicks the text in the middle of the picture.
  async function editText(page: Page) {
    const { x, y } = await picturePoint(page, [0.5, 0.5]);
    await page.mouse.dblclick(x, y);
    const input = editor(page).getByRole("textbox");
    await expect(input).toBeFocused();
    return input;
  }

  async function addText(page: Page) {
    const clip = await addClip(page, "text", "1", { text: "Title" });
    await zvid(page, "set_playhead", { beats: 4 });
    await selectClip(page, clip.id);
    return clip;
  }

  async function text(page: Page) {
    return (await onlyEffect(page, "Text")).parameters.Text;
  }

  test("an emptied text clip stays and can be edited again", async ({
    page,
  }) => {
    await openEmpty(page);
    const clip = await addText(page);
    await editText(page);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    expect(await text(page)).toBe("");
    await expect(clipCard(page, clip.id)).toHaveCount(1);

    const input = await editText(page);
    await expect(input).toHaveValue("");
    await page.keyboard.type("Again");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    expect(await text(page)).toBe("Again");
  });

  test("emoji, right-to-left text and markup are kept literally", async ({
    page,
  }) => {
    const literal = "👩‍🚀🎬 שלום مرحبا <b>bold</b> &amp;";
    await openEmpty(page);
    await addText(page);
    await editText(page);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(literal);
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    expect(await text(page)).toBe(literal);
    await expect(
      device(page, "Text").getByRole("textbox", { name: "Text" }),
    ).toHaveValue(literal);
    await expect(await editText(page)).toHaveValue(literal);
  });

  test("deleting the layer mid-edit closes the editor, undoably", async ({
    page,
  }) => {
    await openEmpty(page);
    await addLayers(page, 1);
    const clip = await addText(page);
    const order = await onlyEffect(page, "Order");
    await zvid(page, "update_effect", { effectId: order.id, enabled: false });
    await editText(page);
    // Deleted as an agent or a collaborator would: opening the layer's menu
    // would end the edit first.
    await zvid(page, "delete_layer", { layerId: "1" });
    await expect(editor(page)).toHaveCount(0);
    await expect(clipCard(page, clip.id)).toHaveCount(0);

    await undoFromMenu(page);
    await expect(
      lane(page, "1").locator(`[data-clip-id="${clip.id}"]`),
    ).toHaveCount(1);
    expect(await text(page)).toBe("Title");
    await expect(editor(page)).toHaveCount(0);
  });
});
