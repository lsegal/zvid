import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { writeProjectArchive } from "../src/project-archive.ts";
import type { ProjectSession } from "../src/session.ts";

// Kept in Playwright: the Randomize arrangement wand (#1672) rebuilds the
// layers from decoded source media and drives the transport, undo history and
// status bar together. The window builder itself is unit and component
// tested (arrangement-wand.test.ts, random-arrangement.test.ts,
// random-arrangement.component.test.tsx).
//
// The wand is random, so these assert on structure: layer names and ids,
// clip counts, status text, undo labels and where windows end, never on the
// exact windows.
const VIDEO = new URL("./fixtures/test-pattern-audio-20s.mp4", import.meta.url);
const AUDIO = new URL("./fixtures/tone.wav", import.meta.url);
const NOTHING_TO_RANDOMIZE =
  "Open a session or import source media before randomizing the arrangement.";
const REBUILT = /Rebuilt the arrangement with (\d+) randomized windows/;
const LAYER_NAMES = ["Layer 1", "Layer 2", "Layer 3", "Audio"];
// Each history poll opens the Edit menu, which a busy runner can make slow.
const HISTORY_TIMEOUT = 15_000;

test.describe.configure({ timeout: 120_000 });

function wand(page: Page) {
  return page.getByRole("button", { name: "Randomize arrangement" });
}

function statusMessage(page: Page) {
  return page.locator(".status-bar__message");
}

function statusValue(page: Page, label: string) {
  return page
    .locator(".status-bar__item", {
      has: page.locator(".status-bar__label", { hasText: label }),
    })
    .locator(".status-bar__value");
}

// The status bar's `Clips N / M` count.
async function clipCounts(page: Page) {
  const [clips, tracks] = (await statusValue(page, "Clips").innerText())
    .split("/")
    .map((part) => Number(part.trim()));
  return { clips, tracks };
}

function layerHeaders(page: Page) {
  return page.locator("[data-layer-header-id]");
}

// Each layer as `id:name`, top to bottom.
function layers(page: Page) {
  return layerHeaders(page).evaluateAll((headers) =>
    headers.map(
      (header) =>
        `${header.getAttribute("data-layer-header-id")}:${header.querySelector(".track-label__select span")?.textContent ?? ""}`,
    ),
  );
}

function wandLayers(firstId: number) {
  return LAYER_NAMES.map((name, index) => `${firstId + index}:${name}`);
}

async function dropFiles(page: Page, files: URL[]) {
  const payload = await Promise.all(
    files.map(async (file) => ({
      name: file.pathname.split("/").pop() ?? "",
      type: file.pathname.endsWith(".wav") ? "audio/wav" : "video/mp4",
      base64: (await readFile(file)).toString("base64"),
    })),
  );
  const dataTransfer = await page.evaluateHandle((items) => {
    const transfer = new DataTransfer();
    for (const { name, type, base64 } of items) {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], name, { type }));
    }
    return transfer;
  }, payload);
  const target = '[data-source-track-drop-target="new-track"]';
  for (const type of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, type, { dataTransfer });
  }
  await expect(page.locator(".source-span")).toHaveCount(files.length, {
    timeout: 30_000,
  });
}

// A new session with the 20 s test pattern and the tone in new source
// tracks, under the session's single empty Layer 1.
async function openWithMedia(page: Page) {
  await page.goto("/");
  await expect(layerHeaders(page)).toHaveCount(1);
  await dropFiles(page, [VIDEO, AUDIO]);
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
}

// Clicks the wand and returns how many windows it reports.
async function randomize(page: Page) {
  await wand(page).click();
  // Another status can replace the wand's soon after, so the count comes
  // from the same read that matched it.
  let count = 0;
  await expect
    .poll(async () => {
      const match = (await statusMessage(page).innerText()).match(REBUILT);
      count = Number(match?.[1] ?? 0);
      return count;
    })
    .toBeGreaterThan(0);
  return count;
}

// The Edit menu's Undo label, without its shortcut.
async function undoLabel(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu").last();
  const item = menu.getByRole("menuitem", { name: /^Undo/ }).first();
  await expect(item).toBeVisible();
  const label = await item.evaluate((element) =>
    [...element.childNodes]
      .filter(
        (child) =>
          child.nodeType === Node.TEXT_NODE ||
          !(child as Element).matches("[class*='shortcut']"),
      )
      .map((child) => child.textContent ?? "")
      .join("")
      .trim(),
  );
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return label;
}

// The px width of a quarter note, read off the ruler: bar 2's marker sits one
// bar of `barQuarters` quarters in.
async function quarterPx(page: Page, barQuarters: number) {
  const left = await page
    .locator(".ruler-marker")
    .nth(1)
    .evaluate((element) =>
      Number.parseFloat((element as HTMLElement).style.left),
    );
  return left / barQuarters;
}

// Where each clip in the timeline's layers ends, in px from the start.
function layerClipEnds(page: Page) {
  return page
    .locator("[data-timeline-lane-id] .clip-card")
    .evaluateAll((clips) =>
      clips.map((clip) => {
        const { left, width } = (clip as HTMLElement).style;
        return Number.parseFloat(left) + Number.parseFloat(width);
      }),
    );
}

// Where the last source clip ends, in px from the start.
async function sourceEnd(page: Page) {
  const ends = await page.locator(".source-span").evaluateAll((spans) =>
    spans.map((span) => {
      const { left, width } = (span as HTMLElement).style;
      return Number.parseFloat(left) + Number.parseFloat(width);
    }),
  );
  return Math.max(...ends);
}

test("the wand rebuilds the layers from dropped media", async ({ page }) => {
  await openWithMedia(page);

  const count = await randomize(page);

  await expect.poll(() => layers(page)).toEqual(wandLayers(2));
  await expect
    .poll(() => clipCounts(page))
    .toEqual({
      clips: count,
      tracks: 4,
    });
});

test("each wand take gets fresh layer ids", async ({ page }) => {
  await openWithMedia(page);

  await randomize(page);
  await expect.poll(() => layers(page)).toEqual(wandLayers(2));
  await randomize(page);
  await expect.poll(() => layers(page)).toEqual(wandLayers(6));
  await randomize(page);
  await expect.poll(() => layers(page)).toEqual(wandLayers(10));
});

test("undo and redo step through wand takes one at a time", async ({
  page,
}) => {
  await openWithMedia(page);
  const takes: { layers: string[]; clips: number }[] = [];
  for (const firstId of [2, 6, 10]) {
    const clips = await randomize(page);
    await expect.poll(() => layers(page)).toEqual(wandLayers(firstId));
    takes.push({ layers: wandLayers(firstId), clips });
  }
  await expect
    .poll(() => undoLabel(page), { timeout: HISTORY_TIMEOUT })
    .toBe("Undo Randomize arrangement");

  // Back take by take to the drop's single empty Layer 1.
  for (const take of [takes[1], takes[0]]) {
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => layers(page)).toEqual(take.layers);
    await expect
      .poll(() => clipCounts(page))
      .toEqual({
        clips: take.clips,
        tracks: 4,
      });
  }
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
  await expect.poll(() => clipCounts(page)).toEqual({ clips: 0, tracks: 1 });

  // A fourth undo takes back the drop itself.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(statusMessage(page)).toHaveText(
    "Undid: Drop media into source tracks.",
  );
  await expect(page.locator(".source-span")).toHaveCount(0);

  // Redo replays the drop, then each take in order.
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(page.locator(".source-span")).toHaveCount(2);
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
  for (const take of takes) {
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => layers(page)).toEqual(take.layers);
    await expect
      .poll(() => clipCounts(page))
      .toEqual({
        clips: take.clips,
        tracks: 4,
      });
  }
});

test("the wand stops playback and rewinds to the start", async ({ page }) => {
  await openWithMedia(page);
  await randomize(page);
  const position = statusValue(page, "Pos");
  await expect(position).toHaveText("1.1.1");

  await page.getByRole("button", { name: /^Play timeline/ }).click();
  await expect(
    page.getByRole("button", { name: /^Pause playback/ }),
  ).toBeVisible();
  await expect(position).not.toHaveText("1.1.1", { timeout: 15_000 });

  await randomize(page);

  await expect(
    page.getByRole("button", { name: /^Play timeline/ }),
  ).toBeVisible();
  await expect(position).toHaveText("1.1.1");
});

test("the wand leaves a blank session alone", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);

  await wand(page).click();

  await expect(statusMessage(page)).toHaveText(NOTHING_TO_RANDOMIZE);
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
  await expect.poll(() => clipCounts(page)).toEqual({ clips: 0, tracks: 1 });
});

for (const signature of ["3/4", "7/8", "13/16"]) {
  test(`the wand fills Layer 1 inside the session in ${signature}`, async ({
    page,
  }) => {
    await openWithMedia(page);
    const field = page.getByRole("textbox", { name: "Time signature" });
    await field.fill(signature);
    await field.press("Enter");
    await expect(field).toHaveValue(signature);

    await randomize(page);

    await expect.poll(() => layers(page)).toEqual(wandLayers(2));
    const layer1 = page.locator('[data-timeline-lane-id="2"] .clip-card');
    expect(await layer1.count()).toBeGreaterThan(0);
    const end = await sourceEnd(page);
    for (const clipEnd of await layerClipEnds(page)) {
      expect(clipEnd).toBeLessThanOrEqual(end + 0.5);
    }
  });
}

// File ▸ Session Settings… ▸ Session length, typed as bars.beats.sixteenths.
async function setSessionLength(page: Page, length: string) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Session Settings…", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Session Settings" });
  await dialog.getByRole("button", { name: /^Beats: .*Edit value$/ }).click();
  const input = dialog.getByRole("textbox", { name: /^Beats/ });
  await input.press("ControlOrMeta+a");
  await input.pressSequentially(length);
  await input.press("Enter");
  await expect(
    dialog.getByText("Set: the timeline, preview and export end here."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: /^(Save|Done|Apply|OK)$/ }).click();
  await expect(dialog).toBeHidden();
}

// Clicks the wand on the sample. The sample's load status can land after
// the wand's and replace it, so this waits for the wand's four layers
// instead.
async function randomizeSample(page: Page) {
  await wand(page).click();
  await expect
    .poll(() =>
      layerHeaders(page).evaluateAll((headers) =>
        headers.map(
          (header) =>
            header.querySelector(".track-label__select span")?.textContent,
        ),
      ),
    )
    .toEqual(LAYER_NAMES);
}

test.describe("on the opening sample", () => {
  // Each load reads about 15 MB of media and analyzes it.
  test.describe.configure({ timeout: 180_000 });

  test.beforeEach(async ({ page }) => {
    await page.goto("/?sample=1");
    // Wait until every sample media file is linked and analyzed.
    await expect(page.getByText("Media linked")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.locator(".clip-card.is-syncing")).toHaveCount(0);
    await expect(statusValue(page, "Audio")).toHaveText("44100 Hz / 2 ch", {
      timeout: 30_000,
    });
  });

  test("a short session length keeps every window inside it", async ({
    page,
  }) => {
    await setSessionLength(page, "4.0.0");

    await randomizeSample(page);

    // The sample is in 4/4; bar 5's marker is where bar 4 ends.
    const barEnd = 16 * (await quarterPx(page, 4));
    const ends = await layerClipEnds(page);
    expect(ends.length).toBeGreaterThan(0);
    for (const end of ends) {
      expect(end).toBeLessThanOrEqual(barEnd + 0.5);
    }
  });

  test("a long session length stops video at the sources and splits the music", async ({
    page,
  }) => {
    await setSessionLength(page, "20.0.0");

    await randomizeSample(page);

    const end = await sourceEnd(page);
    const video = await page
      .locator("[data-timeline-lane-id] .clip-card:not(.clip-card--audio)")
      .evaluateAll((clips) =>
        clips.map((clip) => {
          const { left, width } = (clip as HTMLElement).style;
          return Number.parseFloat(left) + Number.parseFloat(width);
        }),
      );
    expect(video.length).toBeGreaterThan(0);
    for (const clipEnd of video) {
      expect(clipEnd).toBeLessThanOrEqual(end + 0.5);
    }
    // The music is shorter than the session, so the Audio layer gets more
    // than one window onto it.
    const audioLayer = layerHeaders(page).filter({ hasText: "Audio" });
    const audioId = await audioLayer.getAttribute("data-layer-header-id");
    expect(
      await page
        .locator(`[data-timeline-lane-id="${audioId}"] .clip-card`)
        .count(),
    ).toBeGreaterThan(1);
  });

  test("hidden source tracks get no windows", async ({ page }) => {
    for (const name of ["Ribbon source", "Corridor source"]) {
      const hide = page.getByRole("button", { name: `Hide ${name}` });
      await hide.click();
      await expect(hide).toHaveAttribute("aria-pressed", "true");
    }

    // Several takes, so the test isn't passing by luck: before #1674 the
    // hidden tracks got about two thirds of every take's windows.
    for (let take = 0; take < 3; take += 1) {
      await randomizeSample(page);

      const titles = (clips: string) =>
        page
          .locator(`[data-timeline-lane-id] ${clips} .clip-card__text strong`)
          .allInnerTexts();
      const all = await titles(".clip-card");
      expect(all.filter((title) => /Ribbon|Corridor/.test(title))).toEqual([]);
      const video = await titles(".clip-card:not(.clip-card--audio)");
      expect(video.length).toBeGreaterThan(0);
      expect(new Set(video)).toEqual(new Set(["Orbit source"]));
    }
  });
});

// A one-pixel red PNG.
const RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

// A `.zvd` at 120 BPM and 30 fps in 4/4, so a bar is 60 frames: the test
// pattern over bars 1–2, ending at bar 3, then a still over bars 3–8, ending
// at bar 9, each on its own source track and bundled under `media/`.
async function videoThenStillArchive() {
  const project: ProjectSession = {
    mainTracks: [{ id: "1", name: "Layer 1", colorIndex: -1 }],
    tracks: [
      { id: "video", name: "Video", colorIndex: 0 },
      { id: "still", name: "Still", colorIndex: 1 },
    ],
    clips: [
      {
        id: "clip-video",
        trackId: "video",
        name: "test-pattern-audio-20s.mp4",
        frameStart: 0,
        frameCount: 2 * 60,
        filePath: "media/test-pattern-audio-20s.mp4",
      },
      {
        id: "clip-still",
        trackId: "still",
        name: "red.png",
        frameStart: 2 * 60,
        frameCount: 6 * 60,
        filePath: "media/red.png",
      },
    ],
    timeline: { bpm: 120, fps: 30, timeSignature: "4/4" },
    orderDefaulted: true,
    clipContentEffects: true,
    audioGainDefaulted: true,
    midiClipEffects: true,
    midiTrackEffects: true,
  };
  const blob = await writeProjectArchive({
    project,
    media: [
      {
        path: "media/test-pattern-audio-20s.mp4",
        blob: new Blob([new Uint8Array(await readFile(VIDEO))], {
          type: "video/mp4",
        }),
      },
      {
        path: "media/red.png",
        blob: new Blob([Buffer.from(RED_PNG, "base64")], {
          type: "image/png",
        }),
      },
    ],
  });
  return Buffer.from(await blob.arrayBuffer());
}

// Where each clip in a layer starts and ends, in px, left to right.
function laneClipSpans(page: Page, laneId: string) {
  return page
    .locator(`[data-timeline-lane-id="${laneId}"] .clip-card`)
    .evaluateAll((clips) =>
      clips
        .map((clip) => {
          const { left, width } = (clip as HTMLElement).style;
          const start = Number.parseFloat(left);
          return { start, end: start + Number.parseFloat(width) };
        })
        .sort((a, b) => a.start - b.start),
    );
}

test("the wand runs Layer 1 on to the end of a still past the last video", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
  await (await choosing).setFiles({
    name: "Still.zvd",
    mimeType: "application/gzip",
    buffer: await videoThenStillArchive(),
  });
  await expect(page.locator(".source-span")).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(page.locator(".clip-card.is-syncing")).toHaveCount(0);

  await randomize(page);

  await expect.poll(() => layers(page)).toEqual(wandLayers(2));
  const quarter = await quarterPx(page, 4);
  const videoEnd = 2 * 4 * quarter;
  const stillEnd = 8 * 4 * quarter;
  // The still ends at bar 9 and sets the sources' end.
  expect(await sourceEnd(page)).toBeCloseTo(stillEnd, 0);
  // Layer 1 runs from the start past the video to the still's end, gap-free.
  const layer1 = await laneClipSpans(page, "2");
  expect(layer1.length).toBeGreaterThan(0);
  expect(layer1[0].start).toBeCloseTo(0, 0);
  for (const [index, clip] of layer1.slice(1).entries()) {
    expect(clip.start).toBeCloseTo(layer1[index].end, 0);
  }
  expect(layer1.at(-1)?.end).toBeCloseTo(stillEnd, 0);
  expect(layer1.some((clip) => clip.end > videoEnd + 0.5)).toBe(true);
  // No window runs past the still.
  for (const clipEnd of await layerClipEnds(page)) {
    expect(clipEnd).toBeLessThanOrEqual(stillEnd + 0.5);
  }
});
