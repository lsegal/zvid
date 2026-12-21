import { expect, test } from "@playwright/test";
import {
  addLongClip,
  clipRanges,
  drag,
  lane,
  laneY,
  openSelectionMenu,
  openTwoTrackSession,
  selection,
  selectionBeats,
  selectRange,
  selectRangeOverClips,
  session,
  xAt,
} from "./range-selection.ts";

// Range selection edits from the exploratory pass in #2231: the selection
// menu's Delete and Cut split a clip they cover in the middle, moving and
// resizing a selection clamps at the song start and at its minimum width, a
// double-click on empty lane space selects one grid-aligned range, and Copy
// to layer trims what it lands on.

test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

test("selection Delete and Cut split a clip in the middle, and Undo restores it", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);
  await addLongClip(page, timeline, 1, 8);
  expect(await clipRanges(page)).toEqual([[1, 8]]);

  await selectRangeOverClips(page, timeline, 3, 5);
  const menu = await openSelectionMenu(page);
  await menu.getByRole("menuitem", { name: /^Delete/ }).click();
  await expect
    .poll(() => clipRanges(page))
    .toEqual([
      [1, 3],
      [5, 8],
    ]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => clipRanges(page)).toEqual([[1, 8]]);

  await selectRangeOverClips(page, timeline, 2, 3);
  const cutMenu = await openSelectionMenu(page);
  await cutMenu.getByRole("menuitem", { name: /^Cut/ }).click();
  await expect
    .poll(() => clipRanges(page))
    .toEqual([
      [1, 2],
      [3, 8],
    ]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => clipRanges(page)).toEqual([[1, 8]]);
});

test("moving a selection stops at the song start and keeps its length", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);
  await selectRange(page, timeline, 3, 5);

  const y = await laneY(page);
  await drag(page, { x: xAt(timeline, 4), y }, xAt(timeline, 4) - 300);
  await expect
    .poll(() => selectionBeats(page, timeline))
    .toEqual({ startBeats: 0, durationBeats: 2 });
});

test("resizing a selection past its other edge clamps and never inverts", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);
  const handle = (edge: "start" | "end") =>
    selection(page).getByRole("button", { name: `Resize selection ${edge}` });

  // The start handle dragged past the end keeps the end where it was.
  await selectRange(page, timeline, 3, 6);
  const start = await handle("start").boundingBox();
  if (!start) {
    throw new Error("the start handle is not visible");
  }
  await drag(
    page,
    { x: start.x + start.width / 2, y: start.y + start.height / 2 },
    xAt(timeline, 10),
  );
  const shrunkFromStart = await selectionBeats(page, timeline);
  expect(shrunkFromStart.durationBeats).toBeGreaterThan(0);
  expect(shrunkFromStart.durationBeats).toBeLessThanOrEqual(1);
  expect(
    shrunkFromStart.startBeats + shrunkFromStart.durationBeats,
  ).toBeCloseTo(6, 1);

  // The end handle dragged past the start keeps the start where it was, at
  // the same minimum width.
  await page.keyboard.press("Escape");
  await expect(selection(page)).toHaveCount(0);
  await selectRange(page, timeline, 3, 6);
  const end = await handle("end").boundingBox();
  if (!end) {
    throw new Error("the end handle is not visible");
  }
  await drag(
    page,
    { x: end.x + end.width / 2, y: end.y + end.height / 2 },
    xAt(timeline, 0.5),
  );
  const shrunkFromEnd = await selectionBeats(page, timeline);
  expect(shrunkFromEnd).toEqual({
    startBeats: 3,
    durationBeats: shrunkFromStart.durationBeats,
  });
});

test("a double-click on empty lane space selects a grid-aligned range", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);
  const y = await laneY(page);
  // Between the grid lines at beats 3 and 3.5: Snap's default grid at 100%
  // zoom is an eighth note.
  await page.mouse.dblclick(xAt(timeline, 3.3), y);
  await expect(selection(page)).toBeVisible();
  const selected = await selectionBeats(page, timeline);
  expect(selected.startBeats).toBe(3);
  // The fewest whole eighth-note cells at least MIN_GRID_SELECTION_PX (64px)
  // wide: five, at 28px a beat.
  expect(selected.durationBeats * timeline.beatPx).toBeGreaterThanOrEqual(64);
  expect(selected).toEqual({ startBeats: 3, durationBeats: 2.5 });
});

test("Copy to layer onto an occupied layer trims what it covers; Auto takes a new layer", async ({
  page,
}) => {
  const timeline = await openTwoTrackSession(page);
  await addLongClip(page, timeline, 1, 8);

  const copyTo = async (target: string | RegExp) => {
    await page.locator(".source-span").nth(1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy to layer" }).hover();
    await page
      .getByRole("menuitem", {
        name: target,
        exact: typeof target === "string",
      })
      .click();
  };

  // short (beats 0-2) onto Layer 1 trims its clip to start at beat 2.
  await copyTo("Layer 1");
  await expect
    .poll(() => clipRanges(page))
    .toEqual([
      [0, 2],
      [2, 8],
    ]);
  const { clips } = await session(page);
  expect(clips.find((clip) => clip.startBeats === 0)?.sourceTrackId).toBe(
    timeline.shortTrackId,
  );

  // Auto leaves Layer 1 alone and puts it on a new layer.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => clipRanges(page)).toEqual([[1, 8]]);
  await copyTo(/^Auto \(last free layer\)/);
  await expect.poll(async () => (await session(page)).layers.length).toBe(2);
  const { layers } = await session(page);
  const added = layers.find((layer) => layer.id !== "1");
  if (!added) {
    throw new Error("no new layer");
  }
  expect(await clipRanges(page, added.id)).toEqual([[0, 2]]);
  expect(await clipRanges(page)).toEqual([[1, 8]]);
  await expect(lane(page, added.id).locator(".clip-card")).toHaveCount(1);
});
