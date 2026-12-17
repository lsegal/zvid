import { expect, type Locator, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { addVideoClip, openExportDialog } from "./export-dialog-helpers.ts";

// Export dialog keyboard shortcuts and range-strip markers, from exploratory
// testing (#1978): I/O/Space from the output dropdowns (#1976), marker arrow
// keys (#1977), overlapping markers and Esc during the dialog's preview.
// The test pattern runs at 15 fps and 120 BPM, so a quarter is 0.5 s and a
// frame is 2/15 of a quarter.

test.use({ viewport: { width: 1600, height: 1200 } });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-timeline-lane-id]").first()).toBeVisible();
  await addVideoClip(page);
});

const FRAME_Q = 2 / 15;

const DROPDOWNS = [
  "Resolution preset",
  "Frame rate",
  "Video codec",
  "Quality",
  "Audio bitrate",
  "Audio sample rate",
];

// An open list hides the dialog from the accessibility tree, so its state is
// read through CSS rather than the dialog role.
const content = (dialog: Locator) => dialog.page().locator(".export-dialog");
const body = (dialog: Locator) =>
  content(dialog).locator(".export-dialog__body");
const readout = (dialog: Locator, name: string) =>
  content(dialog).locator(`[data-export-readout="${name}"]`);
const marker = (dialog: Locator, kind: "in" | "out") =>
  content(dialog).locator(`[data-export-marker="${kind}"]`);

async function markerQ(dialog: Locator, kind: "in" | "out") {
  return Number(await marker(dialog, kind).getAttribute("aria-valuenow"));
}

// Types a timecode and commits it with Enter.
async function typeTimecode(
  dialog: Locator,
  which: "In" | "Out",
  text: string,
) {
  const field = dialog.getByLabel(`${which} timecode`);
  await field.fill(text);
  await field.press("Enter");
}

// Sets the range to 1–3 s (2–6 quarters), away from the playhead at 0, so
// I or O reaching the dialog would visibly move a marker.
async function openWithRange(dialog: Promise<Locator>) {
  const opened = await dialog;
  await typeTimecode(opened, "Out", "3");
  await typeTimecode(opened, "In", "1");
  await expect(marker(opened, "in")).toHaveAttribute("aria-valuenow", "2");
  await expect(marker(opened, "out")).toHaveAttribute("aria-valuenow", "6");
  await expect(body(opened)).toHaveAttribute("data-playhead-q", "0");
  return opened;
}

async function rangeState(dialog: Locator) {
  return {
    in: await readout(dialog, "in").textContent(),
    out: await readout(dialog, "out").textContent(),
    duration: await readout(dialog, "duration").textContent(),
    inQ: await marker(dialog, "in").getAttribute("aria-valuenow"),
    outQ: await marker(dialog, "out").getAttribute("aria-valuenow"),
  };
}

test.describe("shortcuts from the output dropdowns (#1976)", () => {
  test("I and O on a focused dropdown leave the range alone", async ({
    page,
  }) => {
    const dialog = await openWithRange(openExportDialog(page));
    const before = await rangeState(dialog);
    for (const name of DROPDOWNS) {
      const combobox = dialog.getByRole("combobox", { name, exact: true });
      await combobox.focus();
      await expect(combobox).toBeFocused();
      for (const key of ["i", "o"]) {
        await page.keyboard.press(key);
        expect(await rangeState(dialog), `${key} on ${name}`).toEqual(before);
      }
      // Type-ahead never opens the list.
      await expect(page.getByRole("listbox")).toHaveCount(0);
    }
  });

  test("O typed into an open list leaves Out alone", async ({ page }) => {
    const dialog = await openWithRange(openExportDialog(page));
    const before = await rangeState(dialog);
    await dialog.getByRole("combobox", { name: "Frame rate" }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("o");
    expect(await rangeState(dialog)).toEqual(before);
  });

  test("Space on a focused dropdown plays without opening its list", async ({
    page,
  }) => {
    const dialog = await openWithRange(openExportDialog(page));
    await expect(body(dialog)).toHaveAttribute("data-playing", "false");
    const codec = content(dialog).getByRole("combobox", {
      name: "Video codec",
      includeHidden: true,
    });
    await codec.focus();
    await page.keyboard.press("Space");
    await expect(body(dialog)).toHaveAttribute("data-playing", "true");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(codec).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("range markers", () => {
  test("arrow keys step to the neighboring beat from off-beat (#1977)", async ({
    page,
  }) => {
    const dialog = await openExportDialog(page);
    await typeTimecode(dialog, "Out", "3");
    const inMarker = marker(dialog, "in");

    // 9 frames is 1.2 quarters: ← lands on beat 1, not 0.
    await typeTimecode(dialog, "In", "00:09");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(1.2);
    await inMarker.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(1);

    // 12 frames is 1.6 quarters: → lands on beat 2, not 3.
    await typeTimecode(dialog, "In", "00:12");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(1.6);
    await inMarker.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(2);

    // Shift moves one frame.
    await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(2 + FRAME_Q);
    await page.keyboard.press("Shift+ArrowLeft");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(2);
    await page.keyboard.press("Shift+ArrowLeft");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(2 - FRAME_Q);
  });

  test("In on top of Out can still be grabbed and dragged left", async ({
    page,
  }) => {
    const dialog = await openExportDialog(page);
    const outQ = await markerQ(dialog, "out");
    // In typed past the end stops one frame before Out.
    await typeTimecode(dialog, "In", "99");
    await expect.poll(() => markerQ(dialog, "in")).toBeCloseTo(outQ - FRAME_Q);

    const box = await marker(dialog, "in").boundingBox();
    if (!box) throw new Error("In marker has no box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const hit = await page.evaluate(
      ([px, py]) =>
        document
          .elementFromPoint(px, py)
          ?.closest<HTMLElement>("[data-export-marker]")?.dataset.exportMarker,
      [x, y] as const,
    );
    expect(hit).toBe("in");

    const before = await markerQ(dialog, "in");
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Drags snap to beats, about 130 px apart here.
    await page.mouse.move(x - 300, y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => markerQ(dialog, "in")).toBeLessThan(before - 1);
    expect(await markerQ(dialog, "out")).toBeCloseTo(outQ);
  });
});

test("Esc while the dialog preview plays leaves the editor stopped", async ({
  page,
}) => {
  type Session = { isPlaying: boolean; playheadBeats: number };
  const before = await zvid<Session>(page, "get_session");
  expect(before.isPlaying).toBe(false);

  const dialog = await openExportDialog(page);
  await page.keyboard.press("Space");
  await expect(body(dialog)).toHaveAttribute("data-playing", "true");
  await expect
    .poll(async () =>
      Number(await body(dialog).getAttribute("data-playhead-q")),
    )
    .toBeGreaterThan(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const after = await zvid<Session>(page, "get_session");
  expect(after.isPlaying).toBe(false);
  expect(after.playheadBeats).toBe(before.playheadBeats);
});
