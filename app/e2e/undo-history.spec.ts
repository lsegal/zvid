import { expect, type Page, test } from "@playwright/test";

// Kept in Playwright: it loads the opening sample, holds back and restores
// its media through the media cache, and reloads the page against the
// session saved in IndexedDB.
//
// Undo history across session load, background media hydration and
// reloads (#1656, #1657). Hydrating the sample's media updates the project
// without editing it, so it adds no undo step, keeps the redo stack, and an
// undo never rolls the analyzed media back.
const SAMPLE_MEDIA = "**/samples/opening-v2/*";
// The status bar's Audio field once the music under the playhead has been
// analyzed.
const ANALYZED_AUDIO = "44100 Hz / 2 ch";
// Each history poll opens the Edit menu, which a busy runner can make slow.
const HISTORY_TIMEOUT = 15_000;

// Each load reads about 15 MB of media and analyzes it.
test.describe.configure({ timeout: 180_000 });

function lane(page: Page, id: string) {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
}

function audioStatus(page: Page) {
  return page.locator('.status-bar__item[title^="Audio:"] .status-bar__value');
}

// Waits until every sample media file is linked and analyzed.
async function expectMediaHydrated(page: Page) {
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator(".clip-card.is-syncing")).toHaveCount(0);
  await expect(audioStatus(page)).toHaveText(ANALYZED_AUDIO, {
    timeout: 30_000,
  });
}

// The Edit menu's Undo and Redo labels, without their shortcuts, and
// whether each is enabled.
async function readHistoryMenu(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu").last();
  const read = async (name: RegExp) => {
    const item = menu.getByRole("menuitem", { name }).first();
    await expect(item).toBeVisible();
    return item.evaluate((element) => ({
      label: [...element.childNodes]
        .filter(
          (child) =>
            child.nodeType === Node.TEXT_NODE ||
            !(child as Element).matches("[class*='shortcut']"),
        )
        .map((child) => child.textContent ?? "")
        .join("")
        .trim(),
      enabled:
        element.getAttribute("aria-disabled") !== "true" &&
        !element.hasAttribute("data-disabled"),
    }));
  };
  const first = await menu.getByRole("menuitem").first().textContent();
  const undo = await read(/^Undo/);
  const redo = await read(/^Redo/);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return { first: first ?? "", undo, redo };
}

// Undoes the step labelled `undoLabel` (as the Edit menu shows it) and
// waits until Redo offers it.
async function undoOnce(page: Page, undoLabel: string) {
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(async () => (await readHistoryMenu(page)).redo.label, {
      timeout: HISTORY_TIMEOUT,
    })
    .toBe(undoLabel.replace(/^Undo/, "Redo"));
}

// Every undo step's label, newest first, stopping before "Open session".
// Redoes them all afterwards, so the history is left as it was.
async function walkUndoLabels(page: Page) {
  const labels: string[] = [];
  for (let step = 0; step < 120; step += 1) {
    const { undo } = await readHistoryMenu(page);
    if (!undo.enabled || undo.label === "Undo Open session") break;
    labels.push(undo.label);
    await undoOnce(page, undo.label);
  }
  for (let step = 0; step < labels.length; step += 1) {
    await page.keyboard.press("ControlOrMeta+Shift+z");
  }
  await expect
    .poll(async () => (await readHistoryMenu(page)).undo.label, {
      timeout: HISTORY_TIMEOUT,
    })
    .toBe(labels[0] ?? "Undo Open session");
  return labels;
}

// The autosaved session payload, or null when nothing is saved.
function readSavedPayload(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open("zvid-workspace");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("sessions")) {
            database.close();
            resolve(null);
            return;
          }
          const get = database
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .get("current");
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            database.close();
            resolve(
              (get.result as { payload?: string } | undefined)?.payload ?? null,
            );
          };
        };
      }),
  );
}

// Waits until the autosave has stopped changing and returns it. A reload
// only flushes the session asynchronously, so one made while an autosave
// is pending could restore an older state.
async function settledPayload(page: Page) {
  let last: string | null = null;
  await expect
    .poll(
      async () => {
        const payload = await readSavedPayload(page);
        const settled = payload !== null && payload === last;
        last = payload;
        return settled;
      },
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(true);
  return last as unknown as string;
}

async function deleteClip(page: Page) {
  const clip = lane(page, "orbit").locator(".clip-card").first();
  const clips = await lane(page, "orbit").locator(".clip-card").count();
  await clip.click();
  await page.keyboard.press("Delete");
  await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(
    clips - 1,
  );
  return clips;
}

test("loading the sample and restoring its media adds no undo steps", async ({
  page,
}) => {
  await page.goto("/?sample=1");
  await expectMediaHydrated(page);
  let menu = await readHistoryMenu(page);
  expect(menu.first).not.toContain("Hydrate media");
  expect(menu.undo.label).not.toContain("Hydrate media");

  // A reload restores the media from the media cache, and hydrates it again.
  await page.reload();
  await expectMediaHydrated(page);
  menu = await readHistoryMenu(page);
  expect(menu.first).not.toContain("Hydrate media");
  expect(menu.undo.label).not.toContain("Hydrate media");
});

test("redo survives media hydration that finishes after an undo", async ({
  page,
}) => {
  // Hold the media back so the edit and its undo come first.
  const held: (() => Promise<void>)[] = [];
  let holding = true;
  await page.route(SAMPLE_MEDIA, (route) => {
    if (holding) {
      held.push(() => route.continue());
    } else {
      void route.continue();
    }
  });
  await page.goto("/?sample=1");
  await expect(page.locator(".clip-card.is-syncing").first()).toBeVisible();

  const clips = await deleteClip(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(clips);
  expect((await readHistoryMenu(page)).redo).toEqual({
    label: "Redo Delete clip",
    enabled: true,
  });

  holding = false;
  for (const release of held.splice(0)) {
    await release();
  }
  await expectMediaHydrated(page);

  const menu = await readHistoryMenu(page);
  expect(menu.undo.label).not.toContain("Hydrate media");
  expect(menu.redo).toEqual({ label: "Redo Delete clip", enabled: true });
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(
    clips - 1,
  );
});

test("a saved history stays the same across reloads", async ({ page }) => {
  await page.goto("/?sample=1");
  await expectMediaHydrated(page);
  const clips = await deleteClip(page);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText(/^Saved .* to Sessions\./)).toBeVisible();

  await settledPayload(page);
  const history = await walkUndoLabels(page);
  expect(history[0]).toBe("Undo Delete clip");
  expect(history).not.toContain("Undo Hydrate media");

  for (let load = 1; load <= 3; load += 1) {
    // Walking the history redid every step; let that autosave land.
    await settledPayload(page);
    await page.reload();
    await expectMediaHydrated(page);
    await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(
      clips - 1,
    );
    expect(await walkUndoLabels(page), `after reload ${load}`).toEqual(history);
  }
});

test("undo never rolls back analyzed media", async ({ page }) => {
  await page.goto("/?sample=1");
  await expectMediaHydrated(page);
  await deleteClip(page);

  // Undo back to "Open session".
  for (let step = 0; step < 120; step += 1) {
    const { undo } = await readHistoryMenu(page);
    if (!undo.enabled || undo.label === "Undo Open session") break;
    await undoOnce(page, undo.label);
    await expect(audioStatus(page)).toHaveText(ANALYZED_AUDIO);
  }
  expect((await readHistoryMenu(page)).undo.label).toBe("Undo Open session");
  await expect(audioStatus(page)).toHaveText(ANALYZED_AUDIO);
});

// Keyboard guards checked by hand when #1656 was found; they already pass.
test("Undo while typing a tempo undoes the text, not the last edit", async ({
  page,
}) => {
  await page.goto("/?sample=1");
  await expectMediaHydrated(page);
  const clips = await deleteClip(page);
  const before = await readHistoryMenu(page);

  const readout = page.locator(".tempo-pill__readout");
  const tempo = (await readout.textContent()) ?? "";
  await readout.focus();
  await page.keyboard.press("Enter");
  const input = page.getByRole("textbox", { name: "Tempo in BPM" });
  await expect(input).toBeFocused();
  const typedFrom = await input.inputValue();
  await input.press("End");
  await page.keyboard.type("5");
  await expect(input).toHaveValue(`${typedFrom}5`);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(input).toHaveValue(typedFrom);
  await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(
    clips - 1,
  );

  await page.keyboard.press("Escape");
  await expect(readout).toHaveText(tempo);
  expect((await readHistoryMenu(page)).undo).toEqual(before.undo);
});

test("Split with the playhead outside the clip adds no undo step", async ({
  page,
}) => {
  await page.goto("/?sample=1");
  await expectMediaHydrated(page);
  const before = await readHistoryMenu(page);

  // The playhead is at the start; the lane's last clip starts later.
  const clip = lane(page, "orbit").locator(".clip-card").last();
  const clips = await lane(page, "orbit").locator(".clip-card").count();
  await clip.click();
  await page.keyboard.press("ControlOrMeta+e");
  await expect(
    page.getByText(/^Move the playhead inside .* to split it\./),
  ).toBeVisible();
  await expect(lane(page, "orbit").locator(".clip-card")).toHaveCount(clips);
  const after = await readHistoryMenu(page);
  expect(after.undo).toEqual(before.undo);
});
