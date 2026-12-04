import { expect, type Page, test } from "@playwright/test";

// Recording edge cases beyond record.spec.ts (#1763): recording from the
// middle of the timeline while playing, an armed track with no inputs, a
// loop, a tempo change mid-take, and Space. Kept in Playwright for
// Chromium's fake camera and microphone. The session is read and driven
// through the app's control surface, window.zvid.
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

type SourceClip = {
  sourceTrackId: string;
  mediaId: string;
  startBeats: number;
  durationBeats: number;
};

type Session = {
  bpm: number;
  playheadBeats: number;
  isPlaying: boolean;
  layers: { id: string }[];
  sourceTracks: { id: string; name: string }[];
  sourceClips: SourceClip[];
  media: { id: string; durationSeconds: number }[];
};

async function zvid<T = unknown>(
  page: Page,
  command: string,
  input: Record<string, unknown> = {},
) {
  const response = await page.evaluate(
    ([name, args]) =>
      (
        window as unknown as {
          zvid: {
            call: (
              name: string,
              args: unknown,
            ) => Promise<{ ok: boolean; result?: unknown; error?: unknown }>;
          };
        }
      ).zvid.call(name, args),
    [command, input] as const,
  );
  if (!response.ok) {
    throw new Error(`${command} failed: ${JSON.stringify(response.error)}`);
  }
  return response.result as T;
}

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

function recordButton(page: Page) {
  return page.locator(".transport-button--record");
}

function trackRows(page: Page) {
  return page.locator(".track-row--source[data-source-track-id]");
}

async function addTrack(page: Page) {
  await page
    .locator(".track-row--source-drop")
    .getByRole("button", { name: "Track", exact: true })
    .click();
}

async function arm(page: Page, index: number) {
  await trackRows(page)
    .nth(index)
    .getByRole("button", { name: /^Arm .* for recording$/ })
    .click();
}

async function expectRecording(page: Page) {
  await expect(recordButton(page)).toHaveClass(/transport-button--recording/);
  await expect(page.locator(".live-recording-clip")).toBeVisible();
}

// Record again ends the take and keeps playing; pausing then stops.
async function stopAndSave(page: Page, spans = 1) {
  await recordButton(page).click();
  await expect(recordButton(page)).not.toHaveClass(
    /transport-button--recording/,
  );
  await expect(page.locator(".source-span")).toHaveCount(spans, {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Pause playback" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-layer-header-id]").first()).toBeVisible();
  await addTrack(page);
  await expect(trackRows(page)).toHaveCount(1);
});

test("recording while playing from mid-timeline starts the take where Record was pressed", async ({
  page,
}) => {
  test.setTimeout(90_000);
  // Playback needs something to play; a long fill keeps it running.
  const { layers } = await session(page);
  await zvid(page, "add_clip", {
    kind: "fill",
    layerId: layers[0]?.id,
    startBeats: 0,
    durationBeats: 64,
  });
  await arm(page, 0);
  await zvid(page, "play", { fromBeats: 4 });
  await expect(
    page.getByRole("button", { name: "Pause playback" }),
  ).toBeVisible();
  await expect
    .poll(async () => (await session(page)).playheadBeats)
    .toBeGreaterThan(5);

  const pressedAt = (await session(page)).playheadBeats;
  await recordButton(page).click();
  await expectRecording(page);
  const startedBy = (await session(page)).playheadBeats;
  const liveLeft = await page
    .locator(".live-recording-clip")
    .evaluate((node) => Number.parseFloat((node as HTMLElement).style.left));
  // The live clip starts where Record was pressed, not at 0.
  expect(liveLeft).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  await stopAndSave(page);

  const [clip] = (await session(page)).sourceClips;
  expect(clip?.startBeats).toBeGreaterThanOrEqual(pressedAt);
  expect(clip?.startBeats).toBeLessThanOrEqual(startedBy);
  // The saved span sits where the live clip did.
  const spanLeft = await page
    .locator(".source-span")
    .evaluate((node) => Number.parseFloat((node as HTMLElement).style.left));
  expect(spanLeft).toBeCloseTo(liveLeft, 0);
});

test("an armed track with no camera or microphone is skipped and named", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await addTrack(page);
  await expect(trackRows(page)).toHaveCount(2);
  await arm(page, 0);
  await arm(page, 1);

  // Source Track 2's Record device sets both inputs to None.
  await trackRows(page).nth(1).locator(".track-label--source").click();
  const device = page.locator(".track-record-device");
  for (const name of ["Video input", "Audio input"]) {
    const input = device.getByRole("combobox", { name });
    await input.click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await expect(input).toHaveText("None");
  }

  await recordButton(page).click();
  await expectRecording(page);
  await expect(page.locator(".status-bar")).toContainText(
    "Recording 1 track. Source Track 2 has no camera or microphone selected.",
  );
  await expect(page.locator(".live-recording-clip")).toHaveCount(1);
  await page.waitForTimeout(1500);
  await stopAndSave(page);

  await expect(trackRows(page).nth(0).locator(".source-span")).toHaveCount(1);
  await expect(trackRows(page).nth(1).locator(".source-span")).toHaveCount(0);
  const { sourceTracks, sourceClips } = await session(page);
  expect(sourceClips.map((clip) => clip.sourceTrackId)).toEqual([
    sourceTracks[0]?.id,
  ]);
});

test("recording runs past the loop end and keeps a take longer than the loop", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await zvid(page, "set_loop", { startBeats: 0, endBeats: 2 });
  await arm(page, 0);
  await recordButton(page).click();
  await expectRecording(page);
  // At 120 bpm the 2-beat loop lasts 1 s; playback carries on past it.
  await expect
    .poll(async () => (await session(page)).playheadBeats, {
      timeout: 10_000,
    })
    .toBeGreaterThan(3);
  await stopAndSave(page);

  const [clip] = (await session(page)).sourceClips;
  expect(clip?.startBeats).toBe(0);
  expect(clip?.durationBeats).toBeGreaterThan(3);
});

test("a tempo change mid-take keeps the take's length in step with its media", async ({
  page,
}) => {
  test.setTimeout(90_000);
  expect((await session(page)).bpm).toBe(120);
  await arm(page, 0);
  await recordButton(page).click();
  await expectRecording(page);
  await page.waitForTimeout(1000);
  await zvid(page, "update_session", { bpm: 60 });
  await expect(recordButton(page)).toHaveClass(/transport-button--recording/);
  await page.waitForTimeout(1000);
  await stopAndSave(page);

  const { bpm, sourceClips, media } = await session(page);
  expect(bpm).toBe(60);
  const [clip] = sourceClips;
  const item = media.find((entry) => entry.id === clip?.mediaId);
  expect(item?.durationSeconds).toBeGreaterThan(1.5);
  // At 60 bpm a beat is a second.
  expect(clip?.durationBeats).toBeCloseTo(
    ((item?.durationSeconds ?? 0) * bpm) / 60,
    1,
  );
});

test("Space while recording ends playback and recording and saves the take", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await arm(page, 0);
  await recordButton(page).click();
  await expectRecording(page);
  await page.waitForTimeout(1500);
  // Space on the focused Record button would press it instead.
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("Space");

  await expect(recordButton(page)).not.toHaveClass(
    /transport-button--recording/,
  );
  await expect(
    page.getByRole("button", { name: "Play timeline" }),
  ).toBeVisible();
  await expect(trackRows(page).first().locator(".source-span")).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(page.locator(".status-bar")).toContainText("Recorded 1 clip.");
  const state = await session(page);
  expect(state.isPlaying).toBe(false);
  expect(state.sourceClips).toHaveLength(1);
});
