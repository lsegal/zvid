import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";

// Shared by the Export dialog specs.
const VIDEO = new URL("./fixtures/test-pattern.mp4", import.meta.url);

// Picks an option from one of the dialog's dropdowns.
export async function pick(dialog: Locator, name: string, option: string) {
  await dialog.getByRole("combobox", { name, exact: true }).click();
  await dialog
    .page()
    .getByRole("option", { name: option, exact: true })
    .click();
}

// Drops the test pattern as a source and places it on the arrangement.
export async function addVideoClip(page: Page) {
  const base64 = (await readFile(VIDEO)).toString("base64");
  const dataTransfer = await page.evaluateHandle((data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], "test-pattern.mp4", { type: "video/mp4" }),
    );
    return transfer;
  }, base64);
  const target = '[data-source-track-drop-target="new-track"]';
  for (const type of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, type, { dataTransfer });
  }
  await expect(page.locator(".source-span")).toHaveCount(1, {
    timeout: 30_000,
  });
  // Ctrl/Cmd-click on a source clip drops it on the arrangement.
  await page.locator(".source-span").click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".clip-card")).toHaveCount(1);
  await expect(page.locator(".preview-placeholder")).toHaveCount(0, {
    timeout: 30_000,
  });
}

export async function openExportDialog(page: Page) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

// The frame count in the estimate line.
export async function frameCount(dialog: Locator) {
  const text = await dialog.locator("[data-export-estimate]").textContent();
  const match = text?.match(/\((\d+) frames\)/);
  if (!match) throw new Error(`No frame count in "${text}"`);
  return Number(match[1]);
}
