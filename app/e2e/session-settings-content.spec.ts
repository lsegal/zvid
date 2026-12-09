import { readFile, writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { openSession } from "./session-files.ts";

// Session Settings on sessions with content, and on session files with values
// the dialog would never accept (#1830). session-settings.spec.ts covers the
// dialog's presets, Apply/Cancel and Undo on an empty session.

type Clip = { id: string; startBeats: number; durationBeats: number };
type Session = {
  bpm: number;
  fps: number;
  layers: { id: string }[];
  clips: Clip[];
};

function resolutionItem(page: Page) {
  return page.locator(".status-bar__item--button", { hasText: "Res" });
}

function statusValue(page: Page, label: string) {
  return page
    .locator(".status-bar__item", {
      has: page.locator(".status-bar__label", { hasText: label }),
    })
    .locator(".status-bar__value");
}

function dialog(page: Page) {
  return page.getByRole("dialog", { name: "Session Settings" });
}

// Opens the app and waits for its control surface, window.zvid.
async function goto(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => "zvid" in window);
}

async function openSettings(page: Page) {
  await resolutionItem(page).click();
  await expect(dialog(page)).toBeVisible();
  return dialog(page);
}

async function chooseFrameRate(page: Page, label: string) {
  await dialog(page).getByRole("combobox", { name: "Frame rate" }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

async function apply(page: Page) {
  await dialog(page).getByRole("button", { name: "Apply" }).click();
  await expect(dialog(page)).toBeHidden();
}

function clipTimes(session: Session) {
  return session.clips
    .map(({ id, startBeats, durationBeats }) => ({
      id,
      startBeats,
      durationBeats,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

// update_session's raw response, which the zvid() helper would throw on.
function callUpdateSession(page: Page, input: Record<string, unknown>) {
  return page.evaluate(
    (args) =>
      (
        window as unknown as {
          zvid: {
            call: (name: string, args: unknown) => Promise<{ ok: boolean }>;
          };
        }
      ).zvid.call("update_session", args),
    input,
  );
}

for (const { bpm, fps } of [
  { bpm: 128, fps: 30 },
  { bpm: 80, fps: 24000 / 1001 },
]) {
  test(`an exported project at ${bpm} BPM / ${fps.toFixed(3)} fps reopens with back-to-back clips still adjacent (#1827)`, async ({
    page,
  }) => {
    // Export ▸ Project… downloads instead of asking where to save.
    await page.addInitScript(() => {
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    await goto(page, "/");
    const { layers } = await zvid<Session>(page, "update_session", {
      bpm,
      fps,
    });
    // Enough beats for rounding to drift a whole frame at either rate.
    const beats = Array.from({ length: 32 }, (_, beat) => beat);
    for (const beat of beats) {
      await zvid(page, "add_clip", {
        kind: "fill",
        layerId: layers[0].id,
        startBeats: beat,
        durationBeats: 1,
      });
    }

    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Project…", exact: true }).click();
    const exportDialog = page.getByRole("dialog", { name: "Export Project" });
    const downloading = page.waitForEvent("download");
    await exportDialog
      .getByRole("button", { name: "Export", exact: true })
      .click();
    const bytes = await readFile((await (await downloading).path()) as string);

    await zvid(page, "new_session", { discardUnsavedChanges: true });
    await expect
      .poll(async () => (await zvid<Session>(page, "get_session")).clips)
      .toHaveLength(0);
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Open", exact: true }).click();
    await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
    await (await choosing).setFiles({
      name: "Adjacent.zvd",
      mimeType: "application/gzip",
      buffer: bytes,
    });
    await expect
      .poll(async () => (await zvid<Session>(page, "get_session")).clips)
      .toHaveLength(beats.length);

    const reopened = await zvid<Session>(page, "get_session");
    expect(reopened.bpm).toBeCloseTo(bpm, 6);
    expect(reopened.fps).toBeCloseTo(fps, 6);
    // get_session rounds beats to 1e-6, and some beats fall exactly halfway
    // between frames (beat 8 at 128 BPM / 30 fps is frame 112.5).
    const halfFrameBeats = (0.5 * bpm) / 60 / fps + 1e-6;
    const clips = [...reopened.clips].sort(
      (a, b) => a.startBeats - b.startBeats,
    );
    clips.forEach((clip, index) => {
      expect(Math.abs(clip.startBeats - beats[index])).toBeLessThanOrEqual(
        halfFrameBeats,
      );
      const next = clips[index + 1];
      if (next) {
        // No gap and no overlap: each clip ends where the next starts.
        expect(clip.startBeats + clip.durationBeats).toBeCloseTo(
          next.startBeats,
          5,
        );
      }
    });
  });
}

const BAD_SESSIONS: { name: string; timeline: Record<string, unknown> }[] = [
  { name: "fps 0", timeline: { fps: 0 } },
  { name: "fps -30", timeline: { fps: -30 } },
  { name: 'fps "abc"', timeline: { fps: "abc" } },
  { name: 'canvasWidth "abc"', timeline: { canvasWidth: "abc" } },
  { name: "canvasWidth 99999", timeline: { canvasWidth: 99999 } },
  {
    name: "canvasWidth 1001",
    timeline: { canvasWidth: 1001, canvasHeight: 777 },
  },
  { name: "canvasWidth 640.5", timeline: { canvasWidth: 640.5 } },
];

for (const { name, timeline } of BAD_SESSIONS) {
  test(`a session file with ${name} opens with a usable frame rate and canvas (#1828)`, async ({
    page,
  }, testInfo) => {
    const path = testInfo.outputPath("Bad values.lvp");
    await writeFile(
      path,
      JSON.stringify({
        timeline: {
          bpm: 120,
          fps: 30,
          canvasWidth: 1920,
          canvasHeight: 1080,
          ...timeline,
        },
        mainTracks: [{ id: "1", name: "Bad values" }],
        tracks: [],
        clips: [],
        selections: [],
        fills: [{ id: "f1", mainTrackId: "1", frameStart: 0, frameEnd: 120 }],
        effects: [],
      }),
    );
    await openSession(page, path);
    await expect(page.locator('[data-layer-header-id="1"]')).toBeVisible();

    await expect(statusValue(page, "Res")).not.toHaveText(/NaN/);
    await expect(statusValue(page, "Pos")).not.toHaveText(/NaN/);
    const canvas = page.locator(".preview-monitor .composition-player__canvas");
    await expect
      .poll(async () => {
        const box = await canvas.boundingBox();
        return Math.min(box?.width ?? 0, box?.height ?? 0);
      })
      .toBeGreaterThan(0);

    // The settings it opened with are valid, so Apply works with no edits.
    const settings = await openSettings(page);
    await expect(settings.getByRole("button", { name: "Apply" })).toBeEnabled();
    await settings.getByRole("button", { name: "Cancel" }).click();
    await expect(settings).toBeHidden();

    // An edit that doesn't touch the canvas or frame rate goes through.
    const renamed = await zvid<{ name: string }>(page, "update_session", {
      name: "Renamed",
    });
    expect(renamed.name).toBe("Renamed");
  });
}

test("Custom frame rates out of range show an error and can't be applied (#1829)", async ({
  page,
}) => {
  await goto(page, "/");
  await expect(resolutionItem(page)).toContainText("1920x1080 · 30 fps");
  const settings = await openSettings(page);
  await chooseFrameRate(page, "Custom…");
  const custom = settings.getByLabel("Custom frame rate");
  const applyButton = settings.getByRole("button", { name: "Apply" });

  for (const fps of ["0.01", "100000"]) {
    await custom.fill(fps);
    await expect(custom).toHaveAttribute("aria-invalid", "true");
    await expect(settings.getByRole("alert")).toBeVisible();
    await expect(applyButton).toBeDisabled();
  }
  await custom.fill("24");
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(applyButton).toBeEnabled();
  await settings.getByRole("button", { name: "Cancel" }).click();

  for (const fps of [0.01, 100_000]) {
    expect((await callUpdateSession(page, { fps })).ok).toBe(false);
  }
  await expect(resolutionItem(page)).toContainText("1920x1080 · 30 fps");
});

test("a set session length survives frame-rate changes", async ({ page }) => {
  await page.goto("/");
  await expect(resolutionItem(page)).toContainText("1920x1080 · 30 fps");
  let settings = await openSettings(page);
  const beats = () => settings.getByRole("spinbutton", { name: "Beats" });
  await beats().getByRole("button").click();
  await beats().getByRole("textbox").fill("4.0.0");
  await page.keyboard.press("Enter");
  await expect(beats()).toHaveText("4.0.0");
  await apply(page);

  for (const fps of ["23.976", "25", "60", "30"]) {
    settings = await openSettings(page);
    await chooseFrameRate(page, `${fps} fps`);
    await apply(page);
    await expect(resolutionItem(page)).toContainText(`· ${fps} fps`);
  }

  settings = await openSettings(page);
  await expect(beats()).toHaveText("4.0.0");
  await expect(
    settings.getByText("Set: the timeline, preview and export end here."),
  ).toBeVisible();
});

test("changing the opening sample's frame rate and canvas keeps every clip on its beats, and Undo restores them in one step", async ({
  page,
}) => {
  await goto(page, "/?sample=1");
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  const before = clipTimes(await zvid<Session>(page, "get_session"));
  expect(before.length).toBeGreaterThan(0);
  const resolution = (await statusValue(page, "Res").textContent()) ?? "";

  const settings = await openSettings(page);
  await settings.getByRole("combobox", { name: "Canvas preset" }).click();
  await page.getByRole("option", { name: "1080×1920 9:16" }).click();
  await chooseFrameRate(page, "25 fps");
  await apply(page);
  await expect(statusValue(page, "Res")).toHaveText(/1080x1920 · 25 fps/);
  expect(clipTimes(await zvid<Session>(page, "get_session"))).toEqual(before);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(statusValue(page, "Res")).toHaveText(resolution);
  expect(clipTimes(await zvid<Session>(page, "get_session"))).toEqual(before);
});
