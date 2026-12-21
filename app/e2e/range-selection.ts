import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// Shared setup for the range selection specs (#2231): two source tracks at
// 120 BPM, "long" (a 4 s video, beats 0-8) and "short" (a 1 s video, beats
// 0-2), and helpers that make and read Layer 1's range selection in beats.

export type Clip = {
  id: string;
  kind: string;
  layerId: string;
  startBeats: number;
  durationBeats: number;
  sourceTrackId?: string;
};

type Session = {
  bpm: number;
  layers: { id: string }[];
  clips: Clip[];
  sourceTracks: { id: string; name: string }[];
  sourceClips: { id: string; sourceTrackId: string }[];
};

export type Timeline = {
  // The page x of beat 0 and the width of one beat, at the current zoom.
  originX: number;
  beatPx: number;
  longTrackId: string;
  shortTrackId: string;
};

async function importVideo(page: Page, fixture: string, name: string) {
  const file = new URL(`./fixtures/${fixture}`, import.meta.url);
  const base64 = (await readFile(file)).toString("base64");
  await zvid(page, "import_media", {
    url: `data:video/mp4;base64,${base64}`,
    name,
  });
}

export function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

export function lane(page: Page, id = "1") {
  return page.locator(`[data-timeline-lane-id="${id}"]`);
}

export function selection(page: Page, laneId = "1") {
  return lane(page, laneId).locator(".timeline-selection");
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) {
    throw new Error("element is not visible");
  }
  return bounds;
}

export async function openTwoTrackSession(page: Page): Promise<Timeline> {
  await page.goto("/");
  await expect(lane(page)).toBeVisible();
  await importVideo(page, "test-pattern.mp4", "long.mp4");
  await importVideo(page, "red-1s.mp4", "short.mp4");
  await expect(page.locator(".source-span")).toHaveCount(2, {
    timeout: 30_000,
  });
  // The "Generate a sweet timeline" prompt covers an empty Layer 1.
  await page.getByRole("button", { name: /dismiss/i }).click();

  const { bpm, sourceTracks } = await session(page);
  expect(bpm).toBe(120);
  const trackId = (name: string) => {
    const track = sourceTracks.find((candidate) => candidate.name === name);
    if (!track) {
      throw new Error(`no source track named ${name}`);
    }
    return track.id;
  };
  // The long source clip spans beats 0-8.
  const long = await box(page.locator(".source-span").first());
  return {
    originX: long.x,
    beatPx: long.width / 8,
    longTrackId: trackId("long"),
    shortTrackId: trackId("short"),
  };
}

export function xAt(timeline: Timeline, beats: number) {
  return timeline.originX + beats * timeline.beatPx;
}

// The middle of Layer 1's row, in page pixels.
export async function laneY(page: Page, laneId = "1") {
  const bounds = await box(lane(page, laneId));
  return bounds.y + bounds.height / 2;
}

export async function drag(
  page: Page,
  from: { x: number; y: number },
  toX: number,
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(toX, from.y, { steps: 10 });
  await page.mouse.up();
}

// Drags a range selection across empty space on Layer 1.
export async function selectRange(
  page: Page,
  timeline: Timeline,
  fromBeats: number,
  toBeats: number,
) {
  const y = await laneY(page);
  await drag(page, { x: xAt(timeline, fromBeats), y }, xAt(timeline, toBeats));
  await expect(selection(page)).toBeVisible();
  expect(await selectionBeats(page, timeline)).toEqual({
    startBeats: fromBeats,
    durationBeats: toBeats - fromBeats,
  });
}

// Selects [fromBeats, toBeats) over whatever Layer 1 holds there. Pressing on
// a clip selects the clip, so the range is drawn on empty space past
// `clearBeats` and its body is then dragged into place.
export async function selectRangeOverClips(
  page: Page,
  timeline: Timeline,
  fromBeats: number,
  toBeats: number,
  clearBeats = 10,
) {
  const length = toBeats - fromBeats;
  await selectRange(page, timeline, clearBeats, clearBeats + length);
  const y = await laneY(page);
  await drag(
    page,
    { x: xAt(timeline, clearBeats + length / 2), y },
    xAt(timeline, fromBeats + length / 2),
  );
  await expect
    .poll(() => selectionBeats(page, timeline))
    .toEqual({ startBeats: fromBeats, durationBeats: length });
}

// Layer 1's selection in beats, rounded to hundredths.
export async function selectionBeats(page: Page, timeline: Timeline) {
  const bounds = await box(selection(page));
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    startBeats: round((bounds.x - timeline.originX) / timeline.beatPx),
    durationBeats: round(bounds.width / timeline.beatPx),
  };
}

// A media clip on Layer 1 showing the long source track over [start, end).
export function addLongClip(
  page: Page,
  timeline: Timeline,
  startBeats: number,
  endBeats: number,
) {
  return zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "media",
    layerId: "1",
    startBeats,
    durationBeats: endBeats - startBeats,
    sourceTrackId: timeline.longTrackId,
  });
}

// Layer `laneId`'s clips as [start, end] beats, left to right.
export async function clipRanges(page: Page, laneId = "1") {
  const { clips } = await session(page);
  return clips
    .filter((clip) => clip.layerId === laneId)
    .map((clip) => [clip.startBeats, clip.startBeats + clip.durationBeats])
    .toSorted((a, b) => a[0] - b[0]);
}

// Opens the selection's right-click menu.
export async function openSelectionMenu(page: Page) {
  await selection(page).click({ button: "right" });
  const menu = page.getByRole("menu").last();
  await expect(
    menu.getByRole("menuitem", { name: "Insert Track" }),
  ).toBeVisible();
  return menu;
}
