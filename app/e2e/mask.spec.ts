import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { previewColorAt, type Rgb } from "./preview-color.ts";

// What the Mask effect renders (#2433), read from the preview's pixels and
// from an exported frame. Each session has three layers with the Global
// Order removed: Layer 1 on top, a red fill the Mask masks; Layer 2, the
// Target, a white fill a layer Transform shrinks to the middle half of the
// frame; and Layer 3 at the bottom, a green fill. The preview is sampled at
// a point inside the Target's box, clear of the transform handle at its
// center, and at one outside it.
test.use({ viewport: { width: 1280, height: 900 } });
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
  layers: { id: string }[];
  effects: Effect[];
};
type Mode = "Additive" | "Subtractive";

const RED: Rgb = [255, 0, 0];
const GREEN: Rgb = [0, 255, 0];
const WHITE: Rgb = [255, 255, 255];

// Inside the Target's box (0.25 to 0.75 each way) and outside it, as
// fractions of the square picture.
const INSIDE = [0.4, 0.38] as const;
const OUTSIDE = [0.4, 0.1] as const;

// Past the fills' fade-in.
const SAMPLE_BEATS = 4;

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 320 × 320 session at 120 BPM without the Global Order, with
// Layers 1 to 3.
async function openEmpty(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", {
    bpm: 120,
    canvasWidth: 320,
    canvasHeight: 320,
  });
  for (const effect of (await session(page)).effects) {
    if (effect.target === "global" && effect.effectName === "Order") {
      await zvid(page, "remove_effect", { effectId: effect.id });
    }
  }
  while ((await session(page)).layers.length < 3) {
    await zvid(page, "add_layer", {});
  }
  expect((await session(page)).layers.map((layer) => layer.id)).toEqual([
    "1",
    "2",
    "3",
  ]);
}

async function addFill(
  page: Page,
  layerId: string,
  color: string,
  startBeats = 0,
  durationBeats = 16,
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fill",
    layerId,
    startBeats,
    durationBeats,
    color,
  });
  return clip.id;
}

async function addEffect(
  page: Page,
  effectName: string,
  target: "layer" | "clip",
  targetId: string,
  parameters: Record<string, number | string> = {},
) {
  const { id } = await zvid<Effect>(page, "add_effect", {
    effectName,
    target,
    targetId,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", { effectId: id, key, value });
  }
  return id;
}

async function effectParameter(page: Page, effectId: string, key: string) {
  const effect = (await session(page)).effects.find(
    (candidate) => candidate.id === effectId,
  );
  return effect?.parameters[key];
}

type MaskScene = {
  redClip: string;
  whiteClip: string;
  greenClip: string;
  mask: string;
  transform: string;
};

// The three layers, Layer 1's Mask targeting Layer 2 in `mode`, and the
// playhead at SAMPLE_BEATS. `whiteBeats` places the Target's clip.
async function openMaskScene(
  page: Page,
  mode: Mode = "Additive",
  whiteBeats: [number, number] = [0, 16],
): Promise<MaskScene> {
  await openEmpty(page);
  const redClip = await addFill(page, "1", "#ff0000");
  const whiteClip = await addFill(page, "2", "#ffffff", ...whiteBeats);
  const greenClip = await addFill(page, "3", "#00ff00");
  const transform = await addEffect(page, "Transform", "layer", "2", {
    ScaleX: 0.5,
    ScaleY: 0.5,
  });
  const mask = await addEffect(page, "Mask", "layer", "1", {
    Target: "2",
    Mode: mode,
  });
  await zvid(page, "set_playhead", { beats: SAMPLE_BEATS });
  return { redClip, whiteClip, greenClip, mask, transform };
}

// The preview's color at `x`, `y` (0..1 across the picture, which is
// letterboxed inside the preview's canvas).
async function pictureColorAt(page: Page, x: number, y: number) {
  const bounds = await page
    .locator(".composition-player__canvas")
    .boundingBox();
  if (!bounds) throw new Error("The preview is not visible");
  const side = Math.min(bounds.width, bounds.height);
  return previewColorAt(
    page,
    (bounds.width - side) / 2 / bounds.width + (x * side) / bounds.width,
    (bounds.height - side) / 2 / bounds.height + (y * side) / bounds.height,
  );
}

function near(actual: Rgb, expected: Rgb, tolerance: number) {
  return actual.every(
    (channel, index) => Math.abs(channel - expected[index]) <= tolerance,
  );
}

// Polls until the preview shows `inside` inside the Target's box and
// `outside` outside it.
async function expectPreview(
  page: Page,
  inside: Rgb,
  outside: Rgb,
  tolerance = 12,
) {
  let seen: Rgb[] = [];
  await expect
    .poll(
      async () => {
        seen = [
          await pictureColorAt(page, ...INSIDE),
          await pictureColorAt(page, ...OUTSIDE),
        ];
        return near(seen[0], inside, tolerance) &&
          near(seen[1], outside, tolerance)
          ? "ok"
          : `inside ${seen[0]}, outside ${seen[1]}`;
      },
      {
        message: `inside ${inside}, outside ${outside}`,
        timeout: 10_000,
      },
    )
    .toBe("ok");
}

test.describe("Mask", () => {
  test("Additive shows the layer only where the Target draws, Subtractive cuts it out", async ({
    page,
  }) => {
    const { mask } = await openMaskScene(page);
    await expectPreview(page, RED, GREEN);
    await zvid(page, "set_effect_parameter", {
      effectId: mask,
      key: "Mode",
      value: "Subtractive",
    });
    await expectPreview(page, WHITE, RED);
  });

  test("a bypassed Mask and a masked layer with its FX off draw it whole", async ({
    page,
  }) => {
    const { mask } = await openMaskScene(page);
    await expectPreview(page, RED, GREEN);

    await zvid(page, "update_effect", { effectId: mask, enabled: false });
    await expectPreview(page, RED, RED);
    await zvid(page, "update_effect", { effectId: mask, enabled: true });
    await expectPreview(page, RED, GREEN);

    await zvid(page, "update_layer", { layerId: "1", fxEnabled: false });
    await expectPreview(page, RED, RED);
  });

  test("a hidden Target still masks but doesn't draw", async ({ page }) => {
    const { mask } = await openMaskScene(page);
    await zvid(page, "update_layer", { layerId: "2", hidden: true });
    await expectPreview(page, RED, GREEN);
    await zvid(page, "set_effect_parameter", {
      effectId: mask,
      key: "Mode",
      value: "Subtractive",
    });
    // Green, not white, inside: the hidden Target draws nowhere.
    await expectPreview(page, GREEN, RED);
  });

  test("a Target with its FX off masks with its untransformed picture", async ({
    page,
  }) => {
    await openMaskScene(page);
    await zvid(page, "update_layer", { layerId: "2", fxEnabled: false });
    // The white fill covers the frame, so the red one does too.
    await expectPreview(page, RED, RED);
  });

  test("a Target without a clip at the playhead hides an Additive layer and leaves a Subtractive one", async ({
    page,
  }) => {
    const { mask } = await openMaskScene(page, "Additive", [12, 4]);
    await expectPreview(page, GREEN, GREEN);
    await zvid(page, "set_effect_parameter", {
      effectId: mask,
      key: "Mode",
      value: "Subtractive",
    });
    await expectPreview(page, RED, RED);
  });

  test("a Target above the masked layer draws over it", async ({ page }) => {
    await openMaskScene(page);
    await zvid(page, "update_layer", { layerId: "2", index: 0 });
    await expectPreview(page, WHITE, GREEN);
  });

  test("a Target at half opacity masks half", async ({ page }) => {
    await openMaskScene(page);
    await addEffect(page, "Opacity", "layer", "2", { Opacity: 0.5 });
    // White at half over green, then red at half over that.
    await expectPreview(page, [191, 127, 64], GREEN);
  });

  test("Layers that mask each other draw without hanging", async ({
    page,
  }) => {
    await openMaskScene(page);
    await addEffect(page, "Mask", "layer", "2", { Target: "1" });
    // Layer 1's mask on Layer 2 closes the cycle, so Layer 2 draws as it
    // would unmasked, its white box, and Layer 1 is masked by that.
    await expectPreview(page, RED, GREEN);
    await zvid(page, "set_playhead", { beats: 6 });
    await expectPreview(page, RED, GREEN);
  });

  test("a clip's Mask overrides its layer's", async ({ page }) => {
    const { redClip } = await openMaskScene(page);
    await expectPreview(page, RED, GREEN);
    await addEffect(page, "Mask", "clip", redClip, {
      Target: "2",
      Mode: "Subtractive",
    });
    await expectPreview(page, WHITE, RED);
  });

  test("deleting the Target resets it to None, and Undo brings it back", async ({
    page,
  }) => {
    const { mask } = await openMaskScene(page);
    await expectPreview(page, RED, GREEN);

    await zvid(page, "delete_layer", { layerId: "2" });
    await expect.poll(() => effectParameter(page, mask, "Target")).toBe("");
    await expectPreview(page, RED, RED);

    await zvid(page, "undo");
    await expect.poll(() => effectParameter(page, mask, "Target")).toBe("2");
    await expectPreview(page, RED, GREEN);
  });

  test("an export masks as the preview does", async ({ page }) => {
    await openMaskScene(page, "Subtractive");
    await zvid(page, "update_layer", { layerId: "2", hidden: true });
    await expectPreview(page, GREEN, RED);

    const { url } = await zvid<{ url: string }>(page, "export_video", {
      destination: "memory",
      startBeats: 0,
      endBeats: 8,
    });
    const [inside, outside] = await page.evaluate(
      async ({ blobUrl, seconds, points }) => {
        const video = document.createElement("video");
        video.muted = true;
        video.src = blobUrl;
        await new Promise((resolve, reject) => {
          video.onloadeddata = resolve;
          video.onerror = () => reject(new Error("The export does not play."));
        });
        const seeked = new Promise((resolve) => {
          video.onseeked = resolve;
        });
        video.currentTime = seconds;
        await seeked;
        const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas 2D context is unavailable.");
        context.drawImage(video, 0, 0);
        return points.map(([x, y]) => {
          const [r, g, b] = context.getImageData(
            Math.floor(canvas.width * x),
            Math.floor(canvas.height * y),
            1,
            1,
          ).data;
          return [r, g, b];
        });
      },
      // Beat 4 at 120 BPM.
      { blobUrl: url, seconds: 2, points: [INSIDE, OUTSIDE] },
    );
    // Lossy compression moves the colors a little.
    expect(near(inside as Rgb, GREEN, 40), `inside ${inside}`).toBe(true);
    expect(near(outside as Rgb, RED, 40), `outside ${outside}`).toBe(true);
  });
});

test.describe("Mask regressions", () => {
  // #2431: a pasted clip keeps a Mask Target naming a deleted layer, and
  // masking against a layer that isn't there hides it.
  test("a pasted clip whose Mask Target was deleted draws", async ({
    page,
  }) => {
    test.fail(true, "#2431: paste keeps the deleted layer as the Target");
    await openEmpty(page);
    const redClip = await addFill(page, "1", "#ff0000", 0, 4);
    await addFill(page, "2", "#ffffff");
    await addFill(page, "3", "#00ff00");
    await addEffect(page, "Mask", "clip", redClip, { Target: "2" });

    await zvid(page, "select_clip", { clipId: redClip });
    await page.keyboard.press("Control+c");
    await zvid(page, "delete_layer", { layerId: "2" });
    await zvid(page, "select_clip", { clipId: redClip });
    await zvid(page, "set_playhead", { beats: 8 });
    await page.keyboard.press("Control+v");
    await expect
      .poll(async () => (await session(page)).clips.length)
      .toBe(3);

    const pasted = (await session(page)).clips.find(
      (clip) => clip.layerId === "1" && clip.startBeats === 8,
    );
    expect(pasted).toBeDefined();
    const pastedMask = (await session(page)).effects.find(
      (effect) =>
        effect.effectName === "Mask" && effect.targetId === pasted?.id,
    );
    expect(pastedMask?.parameters.Target).toBe("");
    await zvid(page, "set_playhead", { beats: 10 });
    await expectPreview(page, RED, RED);
  });

  // #2432: pasting inside a longer clip drops the longer clip's earlier
  // part instead of splitting it around the pasted one.
  test("pasting inside a longer clip keeps both of its sides", async ({
    page,
  }) => {
    test.fail(true, "#2432: the longer clip's earlier part is deleted");
    await openEmpty(page);
    const redClip = await addFill(page, "1", "#ff0000");
    const shortClip = await addFill(page, "2", "#ffffff", 0, 2);

    await zvid(page, "select_clip", { clipId: shortClip });
    await page.keyboard.press("Control+c");
    await zvid(page, "select_clip", { clipId: redClip });
    await zvid(page, "set_playhead", { beats: 4 });
    await page.keyboard.press("Control+v");
    await expect
      .poll(async () =>
        (await session(page)).clips
          .filter((clip) => clip.layerId === "1")
          .map((clip) => [clip.startBeats, clip.durationBeats])
          .sort((a, b) => a[0] - b[0]),
      )
      .toEqual([
        [0, 4],
        [4, 2],
        [6, 10],
      ]);
  });
});
