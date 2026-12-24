import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { waitForSave } from "./saved-session.ts";
import { toneWav } from "./session-files.ts";

// Playwright, not a component test: File › Media Storage… reads and clears
// the browser's real media cache, and its effects only show after a reload
// or a New Session.
//
// Each test starts with an empty cache, because every Playwright test gets a
// fresh browser context.

const WAV = toneWav(1);
// A 1×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

// Same as formatBytes in src/storage-manager.ts.
function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`;
}

type DroppedFile = { name: string; type: string; bytes: Buffer };

const TONE: DroppedFile = { name: "a.wav", type: "audio/wav", bytes: WAV };
const DOT: DroppedFile = { name: "dot.png", type: "image/png", bytes: PNG };

async function dropIntoNewSourceTrack(page: Page, files: DroppedFile[]) {
  const dataTransfer = await page.evaluateHandle(
    (files) => {
      const transfer = new DataTransfer();
      for (const { name, type, base64 } of files) {
        const bytes = Uint8Array.from(atob(base64), (char) =>
          char.charCodeAt(0),
        );
        transfer.items.add(new File([bytes], name, { type }));
      }
      return transfer;
    },
    files.map(({ name, type, bytes }) => ({
      name,
      type,
      base64: bytes.toString("base64"),
    })),
  );
  const target = '[data-source-track-drop-target="new-track"]';
  for (const event of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, event, { dataTransfer });
  }
  await expect(page.locator(".source-span")).toHaveCount(files.length, {
    timeout: 30_000,
  });
}

async function start(page: Page) {
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
}

async function openFileMenu(page: Page) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await expect(page.getByRole("menu").first()).toBeVisible();
}

// Opens File › Media Storage… and waits for the cache status to load.
async function openMediaStorage(page: Page) {
  await openFileMenu(page);
  await page.getByRole("menuitem", { name: "Media Storage…" }).click();
  const dialog = page.locator(".media-storage-dialog");
  await expect(dialog.locator("dl")).toBeVisible();
  return dialog;
}

// Media is cached in the background after an import or a relink, and the
// dialog reads the cache once when it opens, so reopen it until it lists
// `count` cached files. Leaves the dialog open.
async function openMediaStorageWithCached(page: Page, count: number) {
  let dialog = page.locator(".media-storage-dialog");
  await expect(async () => {
    if (await dialog.isVisible()) {
      await closeDialog(dialog);
    }
    dialog = await openMediaStorage(page);
    await expect(cachedMedia(dialog)).toHaveText(
      new RegExp(`· ${count} files?$`),
      { timeout: 1_000 },
    );
  }).toPass({ timeout: 30_000 });
  return dialog;
}

async function closeDialog(dialog: Locator) {
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
}

function cachedMedia(dialog: Locator) {
  return dialog
    .locator("dt", { hasText: "Cached media" })
    .locator("xpath=following-sibling::dd");
}

function rows(dialog: Locator) {
  return dialog.locator(".offline-media__list .offline-media__row");
}

function clearOthersButton(dialog: Locator) {
  return dialog.getByRole("button", {
    name: "Clear cached media for other sessions",
  });
}

// The footer's Clear all, which asks for confirmation.
function clearAllButton(dialog: Locator) {
  return dialog
    .locator(".offline-media__footer")
    .getByRole("button", { name: "Clear all", exact: true });
}

async function clearAll(dialog: Locator) {
  await clearAllButton(dialog).click();
  const confirm = dialog.locator(".offline-media__confirm");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(dialog.getByText("No media is cached.")).toBeVisible();
}

async function expectOpenSessionRow(dialog: Locator, files: DroppedFile[]) {
  const bytes = files.reduce((total, file) => total + file.bytes.length, 0);
  await expect(rows(dialog)).toHaveCount(1);
  await expect(rows(dialog).locator(".offline-media__usage")).toHaveText(
    `Open now · ${files.length} ${files.length === 1 ? "file" : "files"}`,
  );
  await expect(rows(dialog).locator(".media-storage__bytes")).toHaveText(
    formatBytes(bytes),
  );
}

// The File menu's offline-media item: "Locate Offline Media…" while media is
// offline, otherwise a disabled "All Media Linked".
async function expectOfflineMediaItem(page: Page, offline: boolean) {
  await openFileMenu(page);
  const item = offline
    ? page.getByRole("menuitem", { name: "Locate Offline Media…" })
    : page.getByRole("menuitem", { name: "All Media Linked" });
  await expect(item).toBeVisible();
  if (offline) {
    await expect(item).toBeEnabled();
  } else {
    await expect(item).toBeDisabled();
  }
  await page.keyboard.press("Escape");
}

// Reloads once the autosave has written the session with the tone, then waits
// for the restored session's source clips.
async function reload(page: Page, clips: number) {
  await waitForSave(page, TONE.name);
  await page.reload();
  await expect(page.locator(".source-span")).toHaveCount(clips, {
    timeout: 30_000,
  });
}

test("an empty cache lists nothing and disables clearing", async ({ page }) => {
  await start(page);
  const dialog = await openMediaStorage(page);
  await expect(dialog.getByText("No media is cached.")).toBeVisible();
  await expect(cachedMedia(dialog)).toHaveText("0 B · 0 files");
  await expect(rows(dialog)).toHaveCount(0);
  await expect(clearOthersButton(dialog)).toBeDisabled();
  await expect(clearAllButton(dialog)).toBeDisabled();
});

test("imported media is the open session's; Cancel keeps it", async ({
  page,
}) => {
  await start(page);
  await dropIntoNewSourceTrack(page, [TONE, DOT]);

  const dialog = await openMediaStorageWithCached(page, 2);
  await expectOpenSessionRow(dialog, [TONE, DOT]);
  await expect(cachedMedia(dialog)).toHaveText(
    `${formatBytes(WAV.length + PNG.length)} · 2 files`,
  );
  await expect(clearOthersButton(dialog)).toBeDisabled();
  await expect(clearAllButton(dialog)).toBeEnabled();

  // Clear all asks first; Cancel removes the question and clears nothing.
  await clearAllButton(dialog).click();
  const confirm = dialog.locator(".offline-media__confirm");
  await expect(confirm).toContainText("Clear all cached media?");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expectOpenSessionRow(dialog, [TONE, DOT]);
  await closeDialog(dialog);
  await expect(page.locator(".status-bar")).not.toContainText("Cleared");

  // Still cached after reopening.
  await expectOpenSessionRow(await openMediaStorage(page), [TONE, DOT]);
});

// #2274: the previous untitled session's media isn't the new one's.
test("after New Session, the earlier media belongs to another session", async ({
  page,
}) => {
  await start(page);
  await dropIntoNewSourceTrack(page, [TONE, DOT]);
  await closeDialog(await openMediaStorageWithCached(page, 2));

  await openFileMenu(page);
  await page.getByRole("menuitem", { name: "New Session" }).click();
  const prompt = page.getByRole("dialog", {
    name: "Save changes to this session?",
  });
  await prompt.getByRole("button", { name: "Don't Save" }).click();
  await expect(page.getByText("No source media yet")).toBeVisible();

  const dialog = await openMediaStorage(page);
  await expect(cachedMedia(dialog)).toHaveText(
    `${formatBytes(WAV.length + PNG.length)} · 2 files`,
  );
  await expect(rows(dialog)).toHaveCount(1);
  await expect(rows(dialog).locator(".offline-media__name")).toHaveText(
    "Earlier “Untitled session”",
  );
  await expect(rows(dialog)).not.toContainText("Open now");
  await expect(rows(dialog).locator(".offline-media__usage")).toHaveText(
    "2 files",
  );
  await expect(clearOthersButton(dialog)).toBeEnabled();

  await clearOthersButton(dialog).click();
  await expect(dialog.getByText("No media is cached.")).toBeVisible();
  await expect(cachedMedia(dialog)).toHaveText("0 B · 0 files");
  await expect(page.locator(".status-bar")).toContainText(
    "Cleared 2 cached media files.",
  );
});

test("Clear all after a reload takes the session's media offline until it is relinked", async ({
  page,
}) => {
  await start(page);
  await dropIntoNewSourceTrack(page, [TONE]);
  await closeDialog(await openMediaStorageWithCached(page, 1));
  await reload(page, 1);
  await expectOfflineMediaItem(page, false);

  let dialog = await openMediaStorage(page);
  await expectOpenSessionRow(dialog, [TONE]);
  await clearAll(dialog);
  await closeDialog(dialog);
  await expect(page.locator(".status-bar")).toContainText(
    "1 file in this session went offline. Relink from File → Locate Offline Media…",
  );
  await expectOfflineMediaItem(page, true);

  // Relinking the same file caches it again.
  const folder = await mkdtemp(path.join(tmpdir(), "zvid-media-storage-"));
  const file = path.join(folder, TONE.name);
  await writeFile(file, WAV);
  await openFileMenu(page);
  await page.getByRole("menuitem", { name: "Locate Offline Media…" }).click();
  const offlineMedia = page.getByRole("dialog", { name: "Offline Media" });
  const choosing = page.waitForEvent("filechooser");
  await offlineMedia.getByRole("button", { name: "Locate Files…" }).click();
  await (await choosing).setFiles(file);
  await expect(page.locator(".status-bar")).toContainText(
    "Linked 1 media file. All media is online.",
    { timeout: 30_000 },
  );
  await page.keyboard.press("Escape");
  await expect(offlineMedia).toBeHidden();

  dialog = await openMediaStorageWithCached(page, 1);
  await expectOpenSessionRow(dialog, [TONE]);
  await closeDialog(dialog);

  await reload(page, 1);
  await expectOfflineMediaItem(page, false);
  await expect(page.locator(".track-label__offline")).toHaveCount(0);
});

// #2275: media imported in this tab keeps playing from memory after Clear
// all, but the status bar warns that it will be offline after a reload.
test("Clear all warns that media imported in this tab goes offline on reload", async ({
  page,
}) => {
  await start(page);
  await dropIntoNewSourceTrack(page, [TONE]);

  const dialog = await openMediaStorageWithCached(page, 1);
  await expectOpenSessionRow(dialog, [TONE]);
  await clearAll(dialog);
  await closeDialog(dialog);
  await expect(page.locator(".status-bar")).toContainText(
    "Cleared 1 cached media file. 1 file in this session will be offline after a reload.",
  );
  await expectOfflineMediaItem(page, false);

  await reload(page, 1);
  await expectOfflineMediaItem(page, true);
  await expect(page.locator(".track-label__offline")).toHaveCount(1);
});

// The open session's undo and redo history survives a reload, so media only
// the history uses still belongs to it. Deleting a clip keeps its media in the
// session; undoing the import is what leaves only the redo history using it.
test("media only the undo history uses is not another session's", async ({
  page,
}) => {
  await start(page);
  await dropIntoNewSourceTrack(page, [TONE]);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".source-span")).toHaveCount(0);
  await expect
    .poll(
      async () => (await zvid<{ media: unknown[] }>(page, "get_session")).media,
    )
    .toEqual([]);

  const dialog = await openMediaStorageWithCached(page, 1);
  await expectOpenSessionRow(dialog, [TONE]);
  await expect(clearOthersButton(dialog)).toBeDisabled();
});
