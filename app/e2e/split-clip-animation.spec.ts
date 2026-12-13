import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { previewColorAt } from "./preview-color.ts";

// Splitting a clip leaves the picture as it was (#1880): the pieces' Clip-
// mode animations, such as a fill's default Color fade, don't fade out and
// back in at the split.
test.use({ viewport: { width: 1600, height: 1200 } });

type Clip = { id: string; layerId: string; startBeats: number };

// The beats around the split at beat 4.
const AROUND_SPLIT = [3.6, 3.8, 3.93, 4, 4.07, 4.2, 4.4];

async function expectRedAround(page: Page) {
  for (const beats of AROUND_SPLIT) {
    await zvid(page, "set_playhead", { beats });
    await expect
      .poll(async () => (await previewColorAt(page))[0], {
        message: `red at beat ${beats}`,
        timeout: 10_000,
      })
      .toBeGreaterThan(240);
  }
}

test("splitting a fill clip keeps it solid at the split", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    canvasWidth: 640,
    canvasHeight: 360,
  });
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 0,
    durationBeats: 8,
    color: "#ff0000",
  });
  await expectRedAround(page);

  // Clicking a selected clip deselects it, so only an unselected one is
  // clicked.
  const card = page.locator(`.clip-card[data-clip-id="${clip.id}"]`);
  if (!/clip-card--selected/.test((await card.getAttribute("class")) ?? "")) {
    await card.locator(".clip-card__body").click();
  }
  await expect(card).toHaveClass(/clip-card--selected/);
  await zvid(page, "set_playhead", { beats: 4 });
  await page.keyboard.press("ControlOrMeta+e");
  await expect
    .poll(async () => {
      const { clips } = await zvid<{ clips: Clip[] }>(page, "get_session");
      return clips
        .filter((each) => each.layerId === "1")
        .map((each) => each.startBeats)
        .sort((left, right) => left - right);
    })
    .toEqual([0, 4]);
  await expectRedAround(page);
});
