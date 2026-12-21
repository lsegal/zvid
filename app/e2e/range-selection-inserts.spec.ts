import { expect, type Page, test } from "@playwright/test";
import { undoFromMenu } from "./edit-menu.ts";
import {
  addLongClip,
  clipRanges,
  openSelectionMenu,
  openTwoTrackSession,
  selection,
  selectRange,
  selectRangeOverClips,
  session,
} from "./range-selection.ts";

// What committing a range selection makes, from the exploratory pass in
// #2231: a source track's number key refuses a range with no footage, as
// the selection menu's Insert Track does (#2229), and Insert Fill, Text and
// FX Clip trim the clips they cover, undone in one step (#2230).

test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

// Waits two frames, so a key's commit has rendered.
function settle(page: Page) {
  return page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

test("a number key commits only where Insert Track has footage", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);

  // short is beats 0-2, so beats 4-8 hold none of it.
  await selectRange(page, timeline, 4, 8);
  const menu = await openSelectionMenu(page);
  await menu.getByRole("menuitem", { name: "Insert Track" }).hover();
  const short = page.getByRole("menuitem", { name: /^short/ });
  await expect(short).toBeDisabled();
  await expect(short).toHaveAttribute("title", "No footage here");
  await expect(page.getByRole("menuitem", { name: /^long/ })).toBeEnabled();
  // Escape closes the submenu, then the menu, one at a time.
  for (const open of [2, 1]) {
    await expect(page.getByRole("menu")).toHaveCount(open);
    await page.keyboard.press("Escape");
  }
  await expect(page.getByRole("menu")).toHaveCount(0);

  await expect(selection(page)).toBeVisible();
  await page.keyboard.press("2");
  await settle(page);
  expect((await session(page)).clips).toEqual([]);

  // Beats 1-3 hold short's second half: the key still commits it.
  if (await selection(page).isVisible()) {
    await page.keyboard.press("Escape");
    await expect(selection(page)).toHaveCount(0);
  }
  await selectRange(page, timeline, 1, 3);
  await page.keyboard.press("2");
  await expect.poll(() => clipRanges(page)).toEqual([[1, 3]]);
  const [clip] = (await session(page)).clips;
  expect(clip.sourceTrackId).toBe(timeline.shortTrackId);
});

for (const item of ["Insert Fill Clip", "Insert Text Clip", "Insert FX Clip"]) {
  test(`${item} trims the clip it covers, undone in one step`, async ({
    page,
  }) => {
    const timeline = await openTwoTrackSession(page);
    const { clip: original } = await addLongClip(page, timeline, 1, 8);

    await selectRangeOverClips(page, timeline, 3, 5);
    const menu = await openSelectionMenu(page);
    await menu.getByRole("menuitem", { name: item, exact: true }).click();

    // The new clip fills beats 3-5, and the media clip keeps its longer
    // uncovered side, 5-8, as a number key over 3-5 would leave it: no two
    // clips on the layer overlap.
    await expect
      .poll(() => clipRanges(page))
      .toEqual([
        [3, 5],
        [5, 8],
      ]);

    await undoFromMenu(page);
    await expect
      .poll(async () => (await session(page)).clips)
      .toEqual([original]);
  });
}
