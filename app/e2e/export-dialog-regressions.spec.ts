import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  addVideoClip,
  frameCount,
  openExportDialog,
  pick,
} from "./export-dialog-helpers.ts";

// Export dialog edge cases found in exploratory testing (#1701): file names,
// typed timecodes, frame-rate changes, reopening, bitrate bounds and keys.
// They assert on the DOM and download names, and use a dropped fixture rather
// than the sample, whose late load status can overwrite the dialog's.

test.use({ viewport: { width: 1600, height: 1200 } });

test.beforeEach(async ({ page }) => {
  // Without the save picker the web harness saves through a download.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto("/");
  await expect(page.locator("[data-timeline-lane-id]").first()).toBeVisible();
  await addVideoClip(page);
});

const fileName = (dialog: Locator) => dialog.getByLabel("File name");
const inField = (dialog: Locator) => dialog.getByLabel("In timecode");
const outField = (dialog: Locator) => dialog.getByLabel("Out timecode");

// Exports and returns the downloaded file's name.
async function exportedName(page: Page, dialog: Locator) {
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const name = (await download).suggestedFilename();
  await expect(dialog.getByRole("status")).toContainText(`Exported ${name}`);
  return name;
}

// Types a timecode and commits it with Enter.
async function typeTimecode(field: Locator, text: string) {
  await field.fill(text);
  await field.press("Enter");
}

test("Reset to session settings keeps the file name in step with the codec", async ({
  page,
}) => {
  const dialog = await openExportDialog(page);
  await pick(dialog, "Video codec", "VP9 (WebM)");
  await expect(fileName(dialog)).toHaveValue("zvid-session.webm");

  await dialog
    .getByRole("button", { name: "Reset to session settings" })
    .click();
  await expect(
    dialog.getByRole("combobox", { name: "Video codec" }),
  ).toHaveText(/Auto/);
  await expect(fileName(dialog)).toHaveValue("zvid-session.mp4");
  expect(await exportedName(page, dialog)).toBe("zvid-session.mp4");
});

test.describe("typed file names", () => {
  test("a typed .mp4 extension follows a WebM codec", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await pick(dialog, "Video codec", "VP8 (WebM)");
    await fileName(dialog).fill("clip.mp4");
    expect(await exportedName(page, dialog)).toBe("clip.webm");
  });

  test("a name that is only an extension falls back to the default", async ({
    page,
  }) => {
    const dialog = await openExportDialog(page);
    await fileName(dialog).fill(".mp4");
    expect(await exportedName(page, dialog)).toBe("zvid-session.mp4");
  });

  test("characters files can't use are replaced", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await fileName(dialog).fill("a/b:c");
    expect(await exportedName(page, dialog)).toBe("a-b-c.mp4");
  });
});

test.describe("typed In and Out timecodes", () => {
  test("invalid input reverts to the previous value", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await expect(
      dialog.getByRole("combobox", { name: "Frame rate" }),
    ).toHaveText("15 fps");
    for (const field of [inField(dialog), outField(dialog)]) {
      const before = await field.inputValue();
      // Frames must be under the frame rate, 15 here.
      for (const text of ["abc", "1e1", "-1", "0:0:0:0:1", "0:30"]) {
        await typeTimecode(field, text);
        await expect(field, `typed "${text}"`).toHaveValue(before);
      }
    }
  });

  test("seconds snap to the nearest frame", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await typeTimecode(inField(dialog), "1.5");
    await expect(inField(dialog)).toHaveValue("00:01:08");
  });

  test("In and Out clamp to one frame apart", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await typeTimecode(inField(dialog), "0");
    await typeTimecode(outField(dialog), "00:02:00");
    await expect(outField(dialog)).toHaveValue("00:02:00");

    // In typed past Out stops one frame before it.
    await typeTimecode(inField(dialog), "00:03:00");
    await expect(inField(dialog)).toHaveValue("00:01:14");
    await expect.poll(() => frameCount(dialog)).toBe(1);

    // Out typed before In stops one frame after it.
    await typeTimecode(inField(dialog), "00:01:00");
    await typeTimecode(outField(dialog), "0");
    await expect(outField(dialog)).toHaveValue("00:01:01");
    await expect.poll(() => frameCount(dialog)).toBe(1);
  });

  test("Out past the content extends the range", async ({ page }) => {
    const dialog = await openExportDialog(page);
    await typeTimecode(inField(dialog), "0");
    const contentFrames = await frameCount(dialog);
    await typeTimecode(outField(dialog), "120");
    await expect(outField(dialog)).toHaveValue("02:00:00");
    await expect.poll(() => frameCount(dialog)).toBe(120 * 15);
    expect(contentFrames).toBeLessThan(120 * 15);
  });
});

test("a frame-rate change keeps the range's time", async ({ page }) => {
  const dialog = await openExportDialog(page);
  await pick(dialog, "Frame rate", "29.97 fps");
  await typeTimecode(inField(dialog), "0");
  await typeTimecode(outField(dialog), "00:02:29");
  await expect(outField(dialog)).toHaveValue("00:02:29");
  await expect.poll(() => frameCount(dialog)).toBe(89);

  await pick(dialog, "Frame rate", "24 fps");
  await expect(outField(dialog)).toHaveValue("00:02:23");
  await expect.poll(() => frameCount(dialog)).toBe(71);
});

test("reopening keeps this export's overrides", async ({ page }) => {
  let dialog = await openExportDialog(page);
  await pick(dialog, "Frame rate", "24 fps");
  await pick(dialog, "Video codec", "VP9 (WebM)");
  await typeTimecode(inField(dialog), "00:01:00");
  await typeTimecode(outField(dialog), "00:03:00");

  const expectOverrides = async () => {
    await expect(
      dialog.getByRole("combobox", { name: "Frame rate" }),
    ).toHaveText("24 fps");
    await expect(
      dialog.getByRole("combobox", { name: "Video codec" }),
    ).toHaveText("VP9 (WebM)");
    await expect(fileName(dialog)).toHaveValue("zvid-session.webm");
    await expect(inField(dialog)).toHaveValue("00:01:00");
    await expect(outField(dialog)).toHaveValue("00:03:00");
    for (const field of ["fps", "videoCodec"]) {
      await expect(
        dialog
          .locator(`[data-export-field="${field}"]`)
          .getByLabel("Changed from Session Settings"),
      ).toBeVisible();
    }
  };
  await expectOverrides();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  dialog = await openExportDialog(page);
  await expectOverrides();

  // Editing the arrangement in between keeps them too.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.locator(".source-span").click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".clip-card")).toHaveCount(2);
  dialog = await openExportDialog(page);
  await expectOverrides();
});

test.describe("custom bitrate bounds", () => {
  async function customBitrate(page: Page) {
    const dialog = await openExportDialog(page);
    await pick(dialog, "Quality", "Custom");
    const field = dialog.getByLabel("Video bitrate (Mbps)");
    const error = dialog
      .locator('[data-export-field="quality"]')
      .getByRole("alert");
    const exportButton = dialog.getByRole("button", {
      name: "Export",
      exact: true,
    });
    return { dialog, field, error, exportButton };
  }

  test("values below 0.5 Mbps are rejected", async ({ page }) => {
    const { dialog, field, error, exportButton } = await customBitrate(page);
    await field.fill("0.001");
    await expect(error).toBeVisible();
    await expect(exportButton).toBeDisabled();
    await expect(dialog).not.toContainText(/\b0 Mbps/);

    await field.fill("0.5");
    await expect(error).toHaveCount(0);
    await expect(exportButton).toBeEnabled();
  });

  test("zero, negative and empty values show the error and disable Export", async ({
    page,
  }) => {
    const { field, error, exportButton } = await customBitrate(page);
    for (const value of ["0", "-1", ""]) {
      await field.fill(value);
      await expect(error, `bitrate "${value}"`).toBeVisible();
      await expect(exportButton, `bitrate "${value}"`).toBeDisabled();
    }
  });
});

test.describe("keyboard", () => {
  test("Enter on Reset range only resets the range", async ({ page }) => {
    const dialog = await openExportDialog(page);
    const defaultOut = await outField(dialog).inputValue();
    await typeTimecode(outField(dialog), "00:01:00");
    await expect(outField(dialog)).toHaveValue("00:01:00");

    let downloads = 0;
    page.on("download", () => downloads++);
    await dialog.getByRole("button", { name: "Reset range" }).focus();
    await page.keyboard.press("Enter");
    await expect(outField(dialog)).toHaveValue(defaultOut);
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    await expect(dialog.getByRole("status")).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Export", exact: true }),
    ).toBeEnabled();
    expect(downloads).toBe(0);
  });

  test("Esc on a closed dropdown closes the dialog", async ({ page }) => {
    const dialog = await openExportDialog(page);
    const codec = dialog.getByRole("combobox", { name: "Video codec" });
    await codec.focus();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
