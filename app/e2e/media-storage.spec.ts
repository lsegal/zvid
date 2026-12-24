import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

// File › Media Storage… lists cached media by session. Every unsaved session
// is named "Untitled session", so after File › New Session the previous
// session's media must not be listed as the open session's (#2274).
const AUDIO = new URL("./fixtures/tone.wav", import.meta.url);

async function dropIntoNewSourceTrack(page: Page) {
  const base64 = (await readFile(AUDIO)).toString("base64");
  const dataTransfer = await page.evaluateHandle((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "tone.wav", { type: "audio/wav" }));
    return transfer;
  }, base64);
  const target = '[data-source-track-drop-target="new-track"]';
  for (const event of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, event, { dataTransfer });
  }
}

async function chooseFileMenuItem(page: Page, name: string) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name }).click();
}

function mediaStorageDialog(page: Page) {
  return page.getByRole("dialog", { name: "Media Storage" });
}

async function closeDialog(page: Page) {
  await page.keyboard.press("Escape");
  await expect(mediaStorageDialog(page)).toBeHidden();
}

test("Media Storage doesn't call an earlier Untitled session's media Open now", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
  await dropIntoNewSourceTrack(page);
  await expect(page.locator(".source-span").first()).toBeVisible({
    timeout: 30_000,
  });

  // The file is cached in the background; reopen the dialog until it is.
  const rows = mediaStorageDialog(page).locator(".offline-media__row");
  await expect(async () => {
    await chooseFileMenuItem(page, "Media Storage…");
    try {
      await expect(rows).toHaveCount(1, { timeout: 1_000 });
    } finally {
      await closeDialog(page);
    }
  }).toPass({ timeout: 30_000 });
  await chooseFileMenuItem(page, "Media Storage…");
  await expect(rows.first()).toContainText("Untitled session");
  await expect(rows.first()).toContainText("Open now · 1 file");
  await closeDialog(page);

  await chooseFileMenuItem(page, "New Session");
  await page.getByRole("button", { name: "Don't Save" }).click();
  await expect(page.getByText("No source media yet")).toBeVisible();

  await chooseFileMenuItem(page, "Media Storage…");
  const dialog = mediaStorageDialog(page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Earlier “Untitled session”");
  await expect(rows.first()).toContainText("1 file");
  await expect(dialog.getByText(/Open now/)).toHaveCount(0);
  await expect(
    dialog.getByRole("button", {
      name: "Clear cached media for other sessions",
    }),
  ).toBeEnabled();
});
