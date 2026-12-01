import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";

// Kept in Playwright: these drive the top menu bar's File, Edit and Help
// menus through the real app with a loaded session (#1736). The component
// tests (TopBar.menubar, TopBar.edit-menu, layer-menu, menus.test.ts) check
// the menus' contents and keyboard navigation against a harness.
const VIDEO = new URL("./fixtures/test-pattern.mp4", import.meta.url);
// The sample's clips and layers, as the status bar counts them.
const SAMPLE_CLIPS = 97;
const SAMPLE_LAYERS = 12;
const SAMPLE_NAME = "zvid opening sample";
// The status bar's Audio field once the sample's music has been analyzed.
const ANALYZED_AUDIO = "44100 Hz / 2 ch";

// Each sample load reads about 15 MB of media and analyzes it.
test.describe.configure({ timeout: 180_000 });

function status(page: Page) {
  return page.locator(".status-bar__message");
}

function statusItem(page: Page, title: string) {
  return page.locator(`.status-bar__item[title^="${title}"]`);
}

function clipCount(page: Page) {
  return page.locator(".status-bar__item").filter({ hasText: /^Clips/ });
}

function lane(page: Page, id: string) {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
}

// Opens the sample and waits until its media is linked and analyzed and the
// load's last status, which lands late and would replace an action's, is up.
async function openSample(page: Page) {
  await page.goto("/?sample=1");
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator(".clip-card.is-syncing")).toHaveCount(0);
  await expect(
    statusItem(page, "Audio:").locator(".status-bar__value"),
  ).toHaveText(ANALYZED_AUDIO, { timeout: 30_000 });
  await expect(status(page)).toHaveText(
    /^Loaded zvid opening sample\.(?! Checking)/,
    { timeout: 30_000 },
  );
  await expect(clipCount(page)).toContainText(
    `${SAMPLE_CLIPS} / ${SAMPLE_LAYERS}`,
  );
}

async function openMenu(page: Page, name: "File" | "Edit" | "Help") {
  await page.getByRole("menuitem", { name, exact: true }).click();
  const menu = page.getByRole("menu").last();
  await expect(menu).toBeVisible();
  return menu;
}

async function closeMenus(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

// A menu item's label without its shortcut.
function itemLabel(item: Locator) {
  return item.evaluate((element) =>
    [...element.childNodes]
      .filter(
        (child) =>
          child.nodeType === Node.TEXT_NODE ||
          !(child as Element).matches("[class*='shortcut']"),
      )
      .map((child) => child.textContent ?? "")
      .join("")
      .trim(),
  );
}

// The Edit menu's Undo and Redo labels, without their shortcuts.
async function readHistory(page: Page) {
  const menu = await openMenu(page, "Edit");
  const undo = await itemLabel(
    menu.getByRole("menuitem", { name: /^Undo/ }).first(),
  );
  const redo = await itemLabel(
    menu.getByRole("menuitem", { name: /^Redo/ }).first(),
  );
  await closeMenus(page);
  return { undo, redo };
}

async function chooseEdit(page: Page, name: RegExp | string) {
  const menu = await openMenu(page, "Edit");
  await menu.getByRole("menuitem", { name }).first().click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

// Chooses `item` from Edit › Layer.
async function chooseLayerItem(page: Page, item: string) {
  const menu = await openMenu(page, "Edit");
  await menu.getByRole("menuitem", { name: /^Layer: / }).hover();
  await page
    .getByRole("menu")
    .last()
    .getByRole("menuitem", { name: item, exact: true })
    .click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

function isDisabled(item: Locator) {
  return item.evaluate(
    (element) =>
      element.getAttribute("aria-disabled") === "true" ||
      element.hasAttribute("data-disabled"),
  );
}

async function dropIntoNewSourceTrack(page: Page, url: URL, name: string) {
  const base64 = (await readFile(url)).toString("base64");
  const dataTransfer = await page.evaluateHandle(
    ({ base64, name }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: "video/mp4" }));
      return transfer;
    },
    { base64, name },
  );
  const target = '[data-source-track-drop-target="new-track"]';
  for (const event of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, event, { dataTransfer });
  }
}

test.describe("long clip names (#1735)", () => {
  const LONG_NAME = `Screen Recording 2026-12-01 at 10.23.45 AM ${"very long clip name ".repeat(7)}final cut.mp4`;

  for (const width of [1280, 900]) {
    test(`the Edit menu and its Clip submenu stay on screen at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/");
      await expect(lane(page, "1")).toBeVisible();
      await dropIntoNewSourceTrack(page, VIDEO, LONG_NAME);
      const span = page.locator(".source-span");
      await expect(span).toHaveCount(1, { timeout: 30_000 });

      // Ctrl/Cmd-click adds the source clip to Layer 1 and selects the new
      // layer clip.
      await span.click({ modifiers: ["ControlOrMeta"] });
      const clip = lane(page, "1").locator(".clip-card");
      await expect(clip).toHaveCount(1);
      await expect(clip).toHaveClass(/clip-card--selected/);

      const trigger = page.getByRole("menuitem", { name: "Edit", exact: true });
      const menu = await openMenu(page, "Edit");
      const clipItem = menu.getByRole("menuitem", { name: /^Clip: / });
      await expect(clipItem).toBeVisible();
      expect(LONG_NAME.length).toBeGreaterThanOrEqual(150);

      const triggerBox = await trigger.boundingBox();
      const menuBox = await menu.boundingBox();
      if (!triggerBox || !menuBox) throw new Error("menu not laid out");
      // Under its trigger, aligned to its start, and inside the viewport.
      expect(Math.abs(menuBox.x - triggerBox.x)).toBeLessThanOrEqual(2);
      expect(menuBox.y).toBeGreaterThanOrEqual(
        triggerBox.y + triggerBox.height - 2,
      );
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);

      await clipItem.hover();
      const submenu = page.getByRole("menu").last();
      await expect(
        submenu.getByRole("menuitem", { name: /^Delete/ }),
      ).toBeVisible();
      const submenuBox = await submenu.boundingBox();
      if (!submenuBox) throw new Error("submenu not laid out");
      expect(submenuBox.x).toBeGreaterThanOrEqual(0);
      expect(submenuBox.y).toBeGreaterThanOrEqual(0);
      expect(submenuBox.x + submenuBox.width).toBeLessThanOrEqual(width);
      expect(submenuBox.y + submenuBox.height).toBeLessThanOrEqual(720);
    });
  }
});

test("undoing Open session empties the session and redo restores it", async ({
  page,
}) => {
  await openSample(page);
  expect(await readHistory(page)).toEqual({
    undo: "Undo Open session",
    redo: "Redo",
  });

  await chooseEdit(page, /^Undo Open session/);
  await expect(status(page)).toHaveText("Undid: Open session.");
  await expect(page.locator(".clip-card")).toHaveCount(0);
  await expect(clipCount(page)).toContainText("0 / 1");
  expect((await readHistory(page)).redo).toBe("Redo Open session");

  await chooseEdit(page, /^Redo Open session/);
  await expect(status(page)).toHaveText("Redid: Open session.");
  await expect(page.locator(".clip-card")).toHaveCount(SAMPLE_CLIPS);
  await expect(clipCount(page)).toContainText(
    `${SAMPLE_CLIPS} / ${SAMPLE_LAYERS}`,
  );
  await expect(statusItem(page, "Timeline:")).toContainText("80 BPM");
  await expect(statusItem(page, "Session:")).toContainText(SAMPLE_NAME);
  expect((await readHistory(page)).undo).toBe("Undo Open session");
});

test("Edit menu Copy, Paste and Cut act on a selected sample clip", async ({
  page,
}) => {
  await openSample(page);
  const clips = page.locator(".clip-card");
  await lane(page, "fx-regions").locator(".clip-card").first().click();
  await expect(
    lane(page, "fx-regions").locator(".clip-card--selected"),
  ).toHaveCount(1);
  const name = (
    await itemLabel(
      (await openMenu(page, "Edit")).getByRole("menuitem", { name: /^Clip: / }),
    )
  ).replace(/^Clip: /, "");
  await closeMenus(page);

  let menu = await openMenu(page, "Edit");
  expect(await isDisabled(menu.getByRole("menuitem", { name: /^Paste/ }))).toBe(
    true,
  );
  await menu.getByRole("menuitem", { name: /^Copy/ }).click();
  await expect(status(page)).toHaveText(`Copied ${name}.`);

  menu = await openMenu(page, "Edit");
  const paste = menu.getByRole("menuitem", { name: /^Paste/ });
  expect(await isDisabled(paste)).toBe(false);
  await paste.click();
  await expect(status(page)).toHaveText(`Pasted ${name}.`);
  await expect(clips).toHaveCount(SAMPLE_CLIPS + 1);

  await chooseEdit(page, /^Cut/);
  await expect(status(page)).toHaveText(`Cut ${name}.`);
  await expect(clips).toHaveCount(SAMPLE_CLIPS);
  expect((await readHistory(page)).undo).toBe("Undo Cut clip");
});

test("Edit › Layer › Delete removes layers down to the last one", async ({
  page,
}) => {
  await openSample(page);
  const headers = page.locator("[data-layer-header-id]");
  await expect(headers).toHaveCount(SAMPLE_LAYERS);

  for (let layers = SAMPLE_LAYERS; layers > 1; layers -= 1) {
    const menu = await openMenu(page, "Edit");
    const layerItem = menu.getByRole("menuitem", { name: /^Layer: / });
    const layerName = (await itemLabel(layerItem)).replace(/^Layer: /, "");
    const laneId = await headers
      .filter({ hasText: layerName })
      .first()
      .getAttribute("data-layer-header-id");
    const laneClips = laneId
      ? await lane(page, laneId).locator(".clip-card").count()
      : 0;
    const before = await page.locator(".clip-card").count();
    await layerItem.hover();
    await page
      .getByRole("menu")
      .last()
      .getByRole("menuitem", { name: "Delete", exact: true })
      .click();
    await expect(headers).toHaveCount(layers - 1);
    await expect(
      page.locator(`[data-layer-header-id="${laneId}"]`),
    ).toHaveCount(0);
    await expect(page.locator(".clip-card")).toHaveCount(before - laneClips);
  }

  const menu = await openMenu(page, "Edit");
  await menu.getByRole("menuitem", { name: /^Layer: / }).hover();
  const submenu = page.getByRole("menu").last();
  for (const name of ["Delete", "Move up", "Move down"]) {
    const item = submenu.getByRole("menuitem", { name, exact: true });
    await expect(item).toBeVisible();
    expect(await isDisabled(item), name).toBe(true);
  }
});

test("Edit › Layer › Rename… edits the selected layer's name", async ({
  page,
}) => {
  await openSample(page);
  const field = page.getByRole("textbox", { name: "Layer name" });
  // The sample opens with its first layer selected.
  const header = page.locator('[data-layer-header-id="transitions"]');
  const history = await readHistory(page);

  // Escape keeps the old name.
  await chooseLayerItem(page, "Rename…");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Transitions");
  await field.fill("Discarded");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(header).toContainText("Transitions");

  // Only spaces keep the old name and add no undo step.
  await chooseLayerItem(page, "Rename…");
  await expect(field).toBeFocused();
  await field.fill("   ");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(header).toContainText("Transitions");
  expect(await readHistory(page)).toEqual(history);

  // A long name is capped at 64 characters.
  await chooseLayerItem(page, "Rename…");
  await expect(field).toBeFocused();
  await field.fill("x".repeat(300));
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(header).toContainText("x".repeat(64));
  await expect(header).not.toContainText("x".repeat(65));
});

test("Help menu items post their status and open the build's commit", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(lane(page, "1")).toBeVisible();
  await (await openMenu(page, "Help"))
    .getByRole("menuitem", { name: "Getting Started" })
    .click();
  await expect(status(page)).toHaveText(/^Use File → Open → Session…/);

  // Keep the commit page offline.
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>commit</title>" }),
  );
  const build = (await openMenu(page, "Help")).getByRole("menuitem", {
    name: /^zvid · [0-9a-f]{7} · built /,
  });
  const short = /^zvid · ([0-9a-f]{7}) ·/.exec(
    (await build.textContent()) ?? "",
  )?.[1];
  const opened = context.waitForEvent("page");
  await build.click();
  const commitPage = await opened;
  await expect
    .poll(() => commitPage.url())
    .toMatch(
      new RegExp(
        `^https://github\\.com/lsegal/zvid/commit/${short}[0-9a-f]{33}$`,
      ),
    );
  await expect(status(page)).toHaveText(`Opened build ${short} on GitHub.`);
});

test("File › Light Theme switches the theme without an undo step", async ({
  page,
}) => {
  await page.goto("/");
  await expect(lane(page, "1")).toBeVisible();
  const root = page.locator("html");
  // Dark is the first-run look, with no data-theme set.
  await expect(root).not.toHaveAttribute("data-theme", "light");
  const history = await readHistory(page);

  await (await openMenu(page, "File"))
    .getByRole("menuitem", { name: "Light Theme" })
    .click();
  await expect(root).toHaveAttribute("data-theme", "light");
  const menu = await openMenu(page, "File");
  await expect(
    menu.getByRole("menuitem", { name: "Dark Theme" }),
  ).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Light Theme" })).toHaveCount(
    0,
  );
  await closeMenus(page);
  expect(await readHistory(page)).toEqual(history);

  await page.reload();
  await expect(lane(page, "1")).toBeVisible();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(
    (await openMenu(page, "File")).getByRole("menuitem", {
      name: "Dark Theme",
    }),
  ).toBeVisible();
});

test("the Edit menu offers Cut and Copy but no Clip submenu for a source clip", async ({
  page,
}) => {
  await openSample(page);
  const span = page.locator(".source-span").first();
  await span.click();
  await expect(page.locator(".clip-card--selected")).toHaveCount(0);
  const menu = await openMenu(page, "Edit");
  await expect(menu.getByRole("menuitem", { name: /^Cut/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Copy/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Clip: / })).toHaveCount(0);
});
