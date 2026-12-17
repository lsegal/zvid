import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import {
  addVideoClip,
  frameCount,
  openExportDialog,
  pick,
} from "./export-dialog-helpers.ts";

// Timecode readouts and typed In/Out round trips across frame rates (#1970).
// A frame-aligned time must show its own frame number, and typing a displayed
// timecode back must keep the marker on that frame (#1969). The older specs
// use 15 fps and 29.97/24 values that happen to round correctly. These assert
// on the DOM; only the playhead is set through window.zvid.

test.use({ viewport: { width: 1600, height: 1200 } });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-timeline-lane-id]").first()).toBeVisible();
  // Seconds and beats line up only at a known tempo.
  await zvid(page, "update_session", { bpm: 120 });
  await addVideoClip(page);
});

const inField = (dialog: Locator) => dialog.getByLabel("In timecode");
const outField = (dialog: Locator) => dialog.getByLabel("Out timecode");

// Types a timecode and commits it with Enter.
async function typeTimecode(field: Locator, text: string) {
  await field.fill(text);
  await field.press("Enter");
}

// Opens the dialog at `rate` with In at 0 and Out at 30 s.
async function exportRange(page: Page, rate: string) {
  const dialog = await openExportDialog(page);
  await pick(dialog, "Frame rate", rate);
  await typeTimecode(inField(dialog), "0");
  await typeTimecode(outField(dialog), "30");
  // At 29.97 fps, 30 s snaps to frame 899, which falls in second 29.
  if (!rate.startsWith("29.97")) {
    await expect(outField(dialog)).toHaveValue("00:30:00");
  }
  return dialog;
}

for (const fps of [24, 30]) {
  test(`typed In 00:04:02 reads back as typed at ${fps} fps`, async ({
    page,
  }) => {
    const dialog = await exportRange(page, `${fps} fps`);
    await typeTimecode(inField(dialog), "00:04:02");
    await expect(inField(dialog)).toHaveValue("00:04:02");
    await expect.poll(() => frameCount(dialog)).toBe(30 * fps - (4 * fps + 2));
  });
}

test("displayed In timecodes type back to the same frame at 29.97 fps", async ({
  page,
}) => {
  const dialog = await exportRange(page, "29.97 fps");
  for (const typed of ["00:17:00", "00:16:29", "00:01:00", "00:04:02"]) {
    await typeTimecode(inField(dialog), typed);
    await expect(inField(dialog), `typed ${typed}`).toHaveValue(typed);
    const frames = await frameCount(dialog);

    // Type the displayed value back: the range must not move.
    const shown = await inField(dialog).inputValue();
    await typeTimecode(inField(dialog), shown);
    await expect(inField(dialog)).toHaveValue(shown);
    await expect
      .poll(() => frameCount(dialog), { message: `retyped ${shown}` })
      .toBe(frames);
  }
});

test("the status bar Pos shows the playhead's own frame at 24 fps", async ({
  page,
}) => {
  await zvid(page, "update_session", { fps: 24 });
  // Frame 98 is 4 s + 2 frames, 98 / 24 s, or 49 / 6 beats at 120 BPM.
  await zvid(page, "set_playhead", { beats: 49 / 6 });
  await page.getByRole("button", { name: "Time", exact: true }).click();
  const pos = page
    .locator(".status-bar__item", {
      has: page.locator(".status-bar__label", { hasText: "Pos" }),
    })
    .locator(".status-bar__value");
  await expect(pos).toHaveText("00:04:02");
});

test("the Export length readout agrees with the frame count at 24 fps", async ({
  page,
}) => {
  const dialog = await exportRange(page, "24 fps");
  await typeTimecode(inField(dialog), "00:04:02");
  await expect.poll(() => frameCount(dialog)).toBe(622);
  await expect(dialog.locator('[data-export-readout="in"]')).toHaveText(
    /· 00:04:02$/,
  );
  // 622 frames at 24 fps is 25 s + 22 frames.
  await expect(dialog.locator('[data-export-readout="duration"]')).toHaveText(
    /· 00:25:22$/,
  );
  await expect(dialog.locator("[data-export-estimate]")).toContainText(
    "00:25:22 (622 frames)",
  );
});
