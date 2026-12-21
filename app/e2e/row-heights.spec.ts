import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";
import { addLayers } from "./layers.ts";

// Stays in Playwright: it drags a row's separator and runs the layer menu,
// New Session and undo around the resized row, which only the whole app's
// layout state and project history show together (#2235). row-heights.test.ts
// and row-heights.component.test.tsx cover the height math and the handle
// alone.
//
// A layer row is 66px by default, 44px collapsed and at most four times its
// default, 264px.
const DEFAULT = 66;
const COLLAPSED = 44;
const MAX = DEFAULT * 4;

type Session = { layers: { id: string; name: string }[] };

function laneRow(page: Page, id: string) {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
}

function header(page: Page, id: string) {
  return page.locator(`[data-layer-header-id="${id}"]`);
}

function separator(page: Page, layer: string) {
  return page.getByRole("separator", { name: `Resize ${layer}`, exact: true });
}

async function rowHeight(page: Page, id: string) {
  const box = await laneRow(page, id).boundingBox();
  if (!box) {
    throw new Error(`layer ${id} isn't laid out`);
  }
  return Math.round(box.height);
}

function expectRowHeight(page: Page, id: string, height: number) {
  return expect.poll(() => rowHeight(page, id)).toBe(height);
}

// Drags a separator by dy pixels.
async function dragSeparator(handle: Locator, dy: number) {
  const page = handle.page();
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) {
    throw new Error("separator isn't laid out");
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
}

async function layerMenu(page: Page, id: string, item: string) {
  const target = header(page, id);
  await target.scrollIntoViewIfNeeded();
  await target.click({ button: "right" });
  await page
    .getByRole("menu", { name: "Layer header actions" })
    .getByRole("menuitem", { name: item, exact: true })
    .click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

async function layerIds(page: Page) {
  return (await zvid<Session>(page, "get_session")).layers.map(
    (layer) => layer.id,
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(laneRow(page, "1")).toBeVisible();
});

test("a row resizes between its collapsed and largest heights", async ({
  page,
}) => {
  await expectRowHeight(page, "1", DEFAULT);
  const handle = separator(page, "Layer 1");
  await expect(handle).toHaveAttribute("aria-valuenow", String(DEFAULT));

  // Dragging far down stops at four times the default.
  await dragSeparator(handle, 400);
  await expectRowHeight(page, "1", MAX);
  await expect(handle).toHaveAttribute("aria-valuenow", String(MAX));

  // Dragging far up stops at the collapsed height.
  await dragSeparator(handle, -400);
  await expectRowHeight(page, "1", COLLAPSED);

  // Double-clicking the header, away from the name, expands the row back to
  // its height before the drag.
  await header(page, "1").locator(".track-label__index").dblclick();
  await expectRowHeight(page, "1", MAX);

  // And double-clicking it again collapses it.
  await header(page, "1").locator(".track-label__index").dblclick();
  await expectRowHeight(page, "1", COLLAPSED);
});

test("double-clicking a layer's name renames it instead of collapsing", async ({
  page,
}) => {
  await header(page, "1").locator(".track-label__select").dblclick();
  const input = page.getByRole("textbox", { name: "Layer name" });
  await expect(input).toBeVisible();
  await expect(input).toHaveValue("Layer 1");
  await expectRowHeight(page, "1", DEFAULT);
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expectRowHeight(page, "1", DEFAULT);
});

// #2233: layer ids are reused, so a new layer must not take the height of a
// deleted layer with the same id.
test("a layer inserted where a resized one was deleted has the default height", async ({
  page,
}) => {
  await addLayers(page, 2);
  await dragSeparator(separator(page, "Layer 3"), 120);
  await expectRowHeight(page, "3", DEFAULT + 120);

  await layerMenu(page, "3", "Delete");
  await expect(header(page, "3")).toHaveCount(0);
  await layerMenu(page, "2", "Insert layer below");
  await expect(header(page, "3")).toHaveCount(1);
  await expectRowHeight(page, "3", DEFAULT);
});

// #2233: a new session starts every row at the default height.
test("New Session drops the old session's row heights", async ({ page }) => {
  await addLayers(page, 1);
  await dragSeparator(separator(page, "Layer 2"), 150);
  await expectRowHeight(page, "2", DEFAULT + 150);

  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Session" }).click();
  const prompt = page.getByRole("dialog", {
    name: "Save changes to this session?",
  });
  await prompt.getByRole("button", { name: "Don't Save" }).click();
  await expect(prompt).toBeHidden();
  await expect(page.locator("[data-layer-header-id]")).toHaveCount(1);
  await expectRowHeight(page, "1", DEFAULT);

  await layerMenu(page, "1", "Insert layer below");
  await expect(header(page, "2")).toHaveCount(1);
  await expectRowHeight(page, "2", DEFAULT);
});

test("undoing a layer delete brings the layer back at a sensible height", async ({
  page,
}) => {
  await addLayers(page, 2);
  await dragSeparator(separator(page, "Layer 3"), 120);
  await expectRowHeight(page, "3", DEFAULT + 120);

  await layerMenu(page, "3", "Delete");
  await expect(header(page, "3")).toHaveCount(0);
  await undoFromMenu(page);
  await expect(header(page, "3")).toHaveCount(1);
  // Deleting the layer forgets its height (#2233), so it comes back at the
  // default; keeping its old height across the undo would be fine too.
  await expect
    .poll(async () =>
      [DEFAULT + 120, DEFAULT].includes(await rowHeight(page, "3")),
    )
    .toBe(true);
  await expectRowHeight(page, "1", DEFAULT);
  await expectRowHeight(page, "2", DEFAULT);
});

test("duplicating a resized layer starts the copy at the default height", async ({
  page,
}) => {
  await addLayers(page, 1);
  await dragSeparator(separator(page, "Layer 2"), 90);
  await expectRowHeight(page, "2", DEFAULT + 90);

  const before = await layerIds(page);
  await layerMenu(page, "2", "Duplicate");
  await expect(page.locator("[data-layer-header-id]")).toHaveCount(3);
  const added = (await layerIds(page)).filter((id) => !before.includes(id));
  expect(added).toHaveLength(1);
  await expectRowHeight(page, added[0], DEFAULT);
  await expectRowHeight(page, "2", DEFAULT + 90);
});
