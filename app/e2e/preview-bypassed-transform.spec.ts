import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { previewColorAt, type Rgb } from "./preview-color.ts";

// Preview drags on a clip whose only Transform is bypassed (#2453). The
// preview draws the clip untransformed, so a drag starts from there: it
// goes on a fresh Transform and leaves the bypassed one off with its
// values, rather than turning it back on so the clip jumps to its scale.
// preview-edit.test.ts covers the same rule for every drag kind.

test.use({ viewport: { width: 1280, height: 900 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  enabled: boolean;
  parameters: Record<string, number | string>;
};
type Session = { effects: Effect[] };

const RED: Rgb = [255, 0, 0];
// The empty preview's dark background.
const DARK: Rgb = [0, 0, 0];

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new square session without the Global Order, holding a red fill on
// Layer 1 over beats 0–8 whose own Transform is at half size and bypassed.
// The playhead is at beat 4 and the fill is selected.
async function openBypassedFill(page: Page) {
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
  const { clip } = await zvid<{ clip: { id: string } }>(page, "add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 0,
    durationBeats: 8,
    color: "#ff0000",
  });
  const { id: bypassed } = await zvid<Effect>(page, "add_effect", {
    effectName: "Transform",
    target: "clip",
    targetId: clip.id,
  });
  for (const key of ["ScaleX", "ScaleY"]) {
    await zvid(page, "set_effect_parameter", {
      effectId: bypassed,
      key,
      value: 0.5,
    });
  }
  await zvid(page, "update_effect", { effectId: bypassed, enabled: false });
  await zvid(page, "set_playhead", { beats: 4 });
  await zvid(page, "select_clip", { clipId: clip.id });
  await expect(page.getByTestId("preview-transform-outline")).toHaveCount(1);
  return { clipId: clip.id, bypassed };
}

// The square video inside the monitor, in page coordinates.
async function videoRect(page: Page) {
  const bounds = await page
    .locator(".composition-player__canvas")
    .boundingBox();
  if (!bounds) throw new Error("The preview is not visible");
  const side = Math.min(bounds.width, bounds.height);
  return {
    left: bounds.x + (bounds.width - side) / 2,
    top: bounds.y + (bounds.height - side) / 2,
    side,
  };
}

// The picture's color at `x`, `y` (0..1 across the square video).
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

function near(actual: Rgb, expected: Rgb, tolerance = 48) {
  return actual.every(
    (channel, index) => Math.abs(channel - expected[index]) <= tolerance,
  );
}

// Polls until the picture shows each color at its point.
async function expectPicture(
  page: Page,
  samples: Array<[x: number, y: number, color: Rgb]>,
) {
  await expect
    .poll(
      async () => {
        const seen = await Promise.all(
          samples.map(([x, y]) => pictureColorAt(page, x, y)),
        );
        return samples.every(([, , color], index) => near(seen[index], color))
          ? "ok"
          : seen.map((color) => color.join(",")).join(" | ");
      },
      { timeout: 10_000 },
    )
    .toBe("ok");
}

async function clipTransforms(page: Page, clipId: string) {
  return (await session(page)).effects.filter(
    (effect) =>
      effect.effectName === "Transform" &&
      effect.target === "clip" &&
      effect.targetId === clipId,
  );
}

test("dragging a clip whose only Transform is bypassed moves it at full size", async ({
  page,
}) => {
  const { clipId, bypassed } = await openBypassedFill(page);
  // The bypassed Transform's half size doesn't show.
  await expectPicture(page, [
    [0.05, 0.5, RED],
    [0.95, 0.5, RED],
  ]);

  // A drag a tenth of the way right, grabbed away from the origin marker.
  const video = await videoRect(page);
  const grab = {
    x: video.left + video.side / 2,
    y: video.top + video.side / 4,
  };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + video.side * 0.1, grab.y, { steps: 4 });
  await page.mouse.up();

  // The fill now starts a tenth of the way in and still reaches the right
  // edge; at half size it would have ended well short of it.
  await expectPicture(page, [
    [0.05, 0.5, DARK],
    [0.15, 0.5, RED],
    [0.95, 0.5, RED],
  ]);
  const transforms = await clipTransforms(page, clipId);
  expect(transforms).toHaveLength(2);
  const off = transforms.find((effect) => effect.id === bypassed);
  expect(off?.enabled).toBe(false);
  expect(off?.parameters.ScaleX).toBe(0.5);
  expect(off?.parameters.ScaleY).toBe(0.5);
  const fresh = transforms.find((effect) => effect.id !== bypassed);
  expect(fresh?.enabled).toBe(true);
  expect(fresh?.parameters.ScaleX).toBe(1);
  expect(Number(fresh?.parameters.PositionX)).toBeCloseTo(0.1, 1);
});

test("pressing the origin marker of such a clip leaves its size alone", async ({
  page,
}) => {
  const { clipId, bypassed } = await openBypassedFill(page);
  const video = await videoRect(page);
  const center = {
    x: video.left + video.side / 2,
    y: video.top + video.side / 2,
  };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + video.side * 0.1, center.y, { steps: 4 });
  await page.mouse.up();

  await expectPicture(page, [
    [0.05, 0.5, RED],
    [0.95, 0.5, RED],
  ]);
  const off = (await clipTransforms(page, clipId)).find(
    (effect) => effect.id === bypassed,
  );
  expect(off?.enabled).toBe(false);
  expect(off?.parameters.ScaleX).toBe(0.5);
});
