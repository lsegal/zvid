import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { openWithMedia, wand } from "./randomize-wand.ts";

// The Randomize arrangement wand pressed mid-recording (#1891), with
// Chromium's fake camera and microphone as record.spec.ts uses them.
test.use({
  viewport: { width: 1600, height: 1000 },
  permissions: ["camera", "microphone"],
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  },
});
test.describe.configure({ timeout: 120_000 });

type Session = {
  isPlaying: boolean;
  undo: string | null;
  layers: { id: string; name: string }[];
  clips: {
    id: string;
    kind: string;
    layerId: string;
    sourceTrackId?: string;
  }[];
  sourceTracks: { id: string }[];
  sourceClips: { id: string; sourceTrackId: string }[];
};

const session = (page: Page) => zvid<Session>(page, "get_session");

async function arrangement(page: Page) {
  const { layers, clips, sourceTracks, sourceClips } = await session(page);
  return JSON.stringify({ layers, clips, sourceTracks, sourceClips });
}

function recordButton(page: Page) {
  return page.locator(".transport-button--record");
}

test("the wand mid-recording ends the take on its track and keeps windows on the existing footage", async ({
  page,
}) => {
  await openWithMedia(page);
  await page
    .locator(".track-row--source-drop")
    .getByRole("button", { name: "Track", exact: true })
    .click();
  const footage = await session(page);
  const recordTrack = footage.sourceTracks.find(
    (track) =>
      !footage.sourceClips.some((clip) => clip.sourceTrackId === track.id),
  );
  expect(recordTrack).toBeDefined();
  const recordTrackId = recordTrack?.id ?? "";
  const row = page.locator(
    `.track-row--source[data-source-track-id="${recordTrackId}"]`,
  );
  await row.getByRole("button", { name: /^Arm .* for recording$/ }).click();
  const before = await arrangement(page);

  await recordButton(page).click();
  await expect(recordButton(page)).toHaveClass(/transport-button--recording/);
  await expect(page.locator(".live-recording-clip")).toBeVisible();
  await page.waitForTimeout(2000);
  await wand(page).click();

  // The take ends and lands on its own track, on top of the wand's take in
  // the history.
  await expect(recordButton(page)).not.toHaveClass(
    /transport-button--recording/,
  );
  await expect(row.locator(".source-span")).toHaveCount(1, { timeout: 30_000 });
  await expect
    .poll(async () => (await session(page)).undo, { timeout: 30_000 })
    .toBe("Record");
  const after = await session(page);
  expect(after.isPlaying).toBe(false);
  expect(after.layers.map((layer) => layer.name)).toEqual([
    "Layer 1",
    "Layer 2",
    "Layer 3",
    "Audio",
  ]);
  // The wand's windows come only from the footage already there.
  const windows = after.clips.filter((clip) => clip.kind === "media");
  expect(windows.length).toBeGreaterThan(0);
  const footageTracks = new Set(
    footage.sourceClips.map((clip) => clip.sourceTrackId),
  );
  for (const window of windows) {
    expect(footageTracks).toContain(window.sourceTrackId);
  }

  await zvid(page, "undo");
  await expect
    .poll(async () => (await session(page)).undo)
    .toBe("Randomize arrangement");
  await zvid(page, "undo");
  expect(await arrangement(page)).toBe(before);
});
