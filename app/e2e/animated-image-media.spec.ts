import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { readSavedPayload } from "./saved-session.ts";

// Animated images and Lottie animations as media (#2440): GIF, WebP and APNG
// frame timing, Lottie in-frame offsets, dotLottie archives, source offsets,
// splits and Retime. Each fixture in fixtures/animated is a few solid-color
// frames, dropped as a new source track and placed on Layer 1 through the
// control surface, window.zvid. The session is a 64 × 64 canvas at 50 fps
// and 60 bpm, so a beat is a second and a 4/4 bar is 4 s. The export's
// center color at every frame is compared with the spans each frame color
// should cover.

test.describe.configure({ timeout: 120_000 });

const FPS = 50;
const FRAME = 1 / FPS;
const BAR_SECONDS = 4;

type Session = {
  clips: { id: string; layerId: string; startBeats: number }[];
  sourceClips: {
    id: string;
    sourceTrackId: string;
    mediaId: string;
    startBeats: number;
    durationBeats: number;
  }[];
  media: {
    id: string;
    name: string;
    durationSeconds: number;
    hasVideo: boolean;
  }[];
};
type SourceClip = Session["sourceClips"][number];
type Clip = { id: string };

const COLORS = {
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  white: [255, 255, 255],
  black: [0, 0, 0],
} as const;
type ColorName = keyof typeof COLORS;

// A color covering [start, end) seconds of the export.
type Span = [color: ColorName, start: number, end: number];

const TYPES: Record<string, string> = {
  gif: "image/gif",
  webp: "image/webp",
  apng: "image/apng",
  png: "image/png",
  json: "application/json",
  lottie: "application/zip",
};

// The uneven GIF, WebP and APNG: red 0.5 s, green 0.1 s, blue 1.0 s and
// white 0.4 s, a 2 s loop.
const UNEVEN: Span[] = [
  ["red", 0, 0.5],
  ["green", 0.5, 0.6],
  ["blue", 0.6, 1.6],
  ["white", 1.6, 2],
];
// The Lottie fixtures: red, green and blue for a second each, a 3 s loop.
const RGB: Span[] = [
  ["red", 0, 1],
  ["green", 1, 2],
  ["blue", 2, 3],
];

// `spans`, a loop of `period` seconds, repeated through the bar.
function looped(spans: Span[], period: number): Span[] {
  const result: Span[] = [];
  // Rounded to the microsecond so a 0.3 s loop doesn't leave a sliver of a
  // span just before the bar's end.
  const round = (seconds: number) => Math.round(seconds * 1e6) / 1e6;
  for (let loop = 0; round(loop * period) < BAR_SECONDS; loop++) {
    const offset = round(loop * period);
    for (const [color, start, end] of spans) {
      if (round(offset + start) < BAR_SECONDS) {
        result.push([
          color,
          offset + start,
          Math.min(BAR_SECONDS, offset + end),
        ]);
      }
    }
  }
  return result;
}

// `spans` with their times scaled by `factor`, as a Retime slows or speeds
// them.
function scaled(spans: Span[], factor: number): Span[] {
  return spans.map(([color, start, end]) => [
    color,
    start * factor,
    end * factor,
  ]);
}

function applySettings(page: Page) {
  return zvid(page, "update_session", {
    bpm: 60,
    fps: FPS,
    canvasWidth: 64,
    canvasHeight: 64,
  });
}

async function openSession(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await applySettings(page);
}

// Drops fixtures/animated/`name` (or `contents`) into a new source track
// and returns its source clip once its media is analyzed.
async function dropMedia(page: Page, name: string, contents?: string | Buffer) {
  const before = (await zvid<Session>(page, "get_session")).sourceClips.length;
  const base64 = (
    contents === undefined
      ? await readFile(new URL(`./fixtures/animated/${name}`, import.meta.url))
      : Buffer.from(contents)
  ).toString("base64");
  const type = TYPES[name.split(".").pop() ?? ""];
  const dataTransfer = await page.evaluateHandle(
    ({ data, fileName, mimeType }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: mimeType }));
      return transfer;
    },
    { data: base64, fileName: name, mimeType: type },
  );
  const target = '[data-source-track-drop-target="new-track"]';
  for (const event of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, event, { dataTransfer });
  }
  let sourceClip: SourceClip | undefined;
  await expect
    .poll(
      async () => {
        const { sourceClips } = await zvid<Session>(page, "get_session");
        sourceClip =
          sourceClips.length > before ? sourceClips.at(-1) : undefined;
        return sourceClip !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  // The first media dropped into a session sizes its canvas, so the
  // settings are put back.
  await applySettings(page);
  return sourceClip as SourceClip;
}

async function media(page: Page, sourceClip: SourceClip) {
  const session = await zvid<Session>(page, "get_session");
  const item = session.media.find((each) => each.id === sourceClip.mediaId);
  if (!item) throw new Error(`No media for ${sourceClip.id}`);
  return item;
}

// Puts `sourceClip` on Layer 1 for the whole bar and returns the new clip.
async function placeOnLayer(
  page: Page,
  sourceClip: SourceClip,
  durationBeats = BAR_SECONDS,
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "media",
    layerId: "1",
    startBeats: 0,
    durationBeats,
    sourceClipId: sourceClip.id,
  });
  return clip;
}

async function retime(page: Page, clip: Clip, speed: number) {
  const effect = await zvid<{ id: string }>(page, "add_effect", {
    effectName: "Retime",
    target: "clip",
    targetId: clip.id,
  });
  await zvid(page, "set_effect_parameter", {
    effectId: effect.id,
    key: "Speed",
    value: speed,
  });
}

// The nearest named color to each frame's center of the exported bar.
async function exportedFrameColors(page: Page) {
  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    startBeats: 0,
    endBeats: BAR_SECONDS,
  });
  const pixels = await page.evaluate(
    async ({ blobUrl, frames, fps }) => {
      const video = document.createElement("video");
      video.muted = true;
      video.src = blobUrl;
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () => reject(new Error("The export does not play."));
      });
      const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context is unavailable.");
      const colors: number[][] = [];
      for (let frame = 0; frame < frames; frame++) {
        const seeked = new Promise((resolve) => {
          video.onseeked = resolve;
        });
        // The middle of the frame, so rounding can't land on a neighbor.
        video.currentTime = (frame + 0.5) / fps;
        await seeked;
        context.drawImage(video, 0, 0);
        const pixel = context.getImageData(
          canvas.width / 2,
          canvas.height / 2,
          1,
          1,
        ).data;
        colors.push([pixel[0], pixel[1], pixel[2]]);
      }
      return colors;
    },
    { blobUrl: url, frames: BAR_SECONDS * FPS, fps: FPS },
  );
  return pixels.map(nearestColor);
}

function nearestColor(pixel: number[]) {
  let nearest: ColorName = "black";
  let best = Number.POSITIVE_INFINITY;
  for (const [name, color] of Object.entries(COLORS)) {
    const distance = color.reduce<number>(
      (sum, channel, index) => sum + (channel - pixel[index]) ** 2,
      0,
    );
    if (distance < best) {
      best = distance;
      nearest = name as ColorName;
    }
  }
  return nearest;
}

// Each frame shows the color of the span it falls in. A frame within one
// frame of a span's edge may show either side, so only the frames clear of
// every edge are checked; every span has some.
function expectSpans(colors: ColorName[], spans: Span[]) {
  const edges = spans.flatMap(([, start, end]) => [start, end]);
  const wrong: string[] = [];
  for (const [color, start, end] of spans) {
    let checked = 0;
    colors.forEach((actual, frame) => {
      const time = frame * FRAME;
      if (time < start || time >= end) return;
      if (edges.some((edge) => Math.abs(time - edge) < FRAME * 1.01)) return;
      checked++;
      if (actual !== color) {
        wrong.push(`${time.toFixed(2)} s is ${actual}, not ${color}`);
      }
    });
    expect(
      checked,
      `frames checked in ${color} ${start}–${end} s`,
    ).toBeGreaterThan(0);
  }
  expect(wrong).toEqual([]);
}

test.describe("animated image media", () => {
  test.beforeEach(async ({ page }) => {
    await openSession(page);
  });

  for (const name of ["uneven.gif", "uneven.webp", "uneven.apng"]) {
    test(`${name} plays its uneven frame delays and loops at 2 s`, async ({
      page,
    }) => {
      const sourceClip = await dropMedia(page, name);
      expect((await media(page, sourceClip)).durationSeconds).toBe(2);
      expect(sourceClip.durationBeats).toBe(BAR_SECONDS);
      await placeOnLayer(page, sourceClip);
      expectSpans(await exportedFrameColors(page), looped(UNEVEN, 2));
    });
  }

  test("0-delay GIF frames play for 100 ms each", async ({ page }) => {
    const sourceClip = await dropMedia(page, "zero-delay.gif");
    expect((await media(page, sourceClip)).durationSeconds).toBe(0.3);
    expect(sourceClip.durationBeats).toBe(BAR_SECONDS);
    await placeOnLayer(page, sourceClip);
    const spans: Span[] = [
      ["red", 0, 0.1],
      ["green", 0.1, 0.2],
      ["blue", 0.2, 0.3],
    ];
    expectSpans(await exportedFrameColors(page), looped(spans, 0.3));
  });

  test("a Lottie with an in-frame offset plays as one starting at 0", async ({
    page,
  }) => {
    for (const name of ["rgb.json", "rgb-offset.json"]) {
      const sourceClip = await dropMedia(page, name);
      expect((await media(page, sourceClip)).durationSeconds).toBe(3);
      expect(sourceClip.durationBeats).toBe(BAR_SECONDS);
      const clip = await placeOnLayer(page, sourceClip);
      expectSpans(await exportedFrameColors(page), looped(RGB, 3));
      await zvid(page, "delete_clip", { clipId: clip.id });
    }
  });

  test("dotLottie version 1 and 2 archives play their first animation", async ({
    page,
  }) => {
    // Each archive's manifest lists the offset RGB animation, then a black
    // one.
    for (const name of ["rgb-v1.lottie", "rgb-v2.lottie"]) {
      const sourceClip = await dropMedia(page, name);
      expect((await media(page, sourceClip)).durationSeconds).toBe(3);
      const clip = await placeOnLayer(page, sourceClip);
      expectSpans(await exportedFrameColors(page), looped(RGB, 3));
      await zvid(page, "delete_clip", { clipId: clip.id });
    }
  });

  test("a layer clip from a source offset starts partway through the GIF", async ({
    page,
  }) => {
    const sourceClip = await dropMedia(page, "uneven.gif");
    await zvid(page, "add_clip", {
      kind: "media",
      layerId: "1",
      startBeats: 0,
      durationBeats: 3,
      sourceTrackId: sourceClip.sourceTrackId,
      sourceStartBeats: sourceClip.startBeats + 1,
    });
    // One second in, the GIF is on blue, 0.6 s from white. The last second
    // of the bar is empty.
    const spans: Span[] = [
      ["blue", 0, 0.6],
      ["white", 0.6, 1],
      ["red", 1, 1.5],
      ["green", 1.5, 1.6],
      ["blue", 1.6, 2.6],
      ["white", 2.6, 3],
    ];
    expectSpans((await exportedFrameColors(page)).slice(0, 3 * FPS), spans);
  });

  test("splitting a GIF layer clip keeps its second half in sequence", async ({
    page,
  }) => {
    const sourceClip = await dropMedia(page, "uneven.gif");
    const clip = await placeOnLayer(page, sourceClip);
    const card = page.locator(`.clip-card[data-clip-id="${clip.id}"]`);
    // Clicking a selected clip deselects it.
    if (!/clip-card--selected/.test((await card.getAttribute("class")) ?? "")) {
      await card.locator(".clip-card__body").click();
    }
    await expect(card).toHaveClass(/clip-card--selected/);
    await zvid(page, "set_playhead", { beats: 1.5 });
    await page.keyboard.press("ControlOrMeta+e");
    await expect
      .poll(async () =>
        (await zvid<Session>(page, "get_session")).clips
          .filter((each) => each.layerId === "1")
          .map((each) => each.startBeats)
          .sort((left, right) => left - right),
      )
      .toEqual([0, 1.5]);
    // Restarted, the second half would be red at 1.5 s.
    expectSpans(await exportedFrameColors(page), looped(UNEVEN, 2));
  });

  test("Retime slows, reverses and speeds up animations", async ({ page }) => {
    const gif = await dropMedia(page, "uneven.gif");
    const lottie = await dropMedia(page, "rgb.json");

    // Half speed doubles every span.
    let clip = await placeOnLayer(page, gif);
    await retime(page, clip, 0.5);
    expectSpans(await exportedFrameColors(page), looped(scaled(UNEVEN, 2), 4));
    await zvid(page, "delete_clip", { clipId: clip.id });

    // Backwards, the GIF plays white, blue, green, red from its end.
    clip = await placeOnLayer(page, gif);
    await retime(page, clip, -1);
    const backwards: Span[] = [
      ["white", 0, 0.4],
      ["blue", 0.4, 1.4],
      ["green", 1.4, 1.5],
      ["red", 1.5, 2],
    ];
    expectSpans(await exportedFrameColors(page), looped(backwards, 2));
    await zvid(page, "delete_clip", { clipId: clip.id });

    // Double speed halves each of the Lottie's spans.
    clip = await placeOnLayer(page, lottie);
    await retime(page, clip, 2);
    expectSpans(await exportedFrameColors(page), looped(scaled(RGB, 0.5), 1.5));
  });

  test("JSON that isn't a Lottie stays offline and draws nothing", async ({
    page,
  }) => {
    const sourceClip = await dropMedia(page, "hello.json", '{"hello":1}');
    const item = await media(page, sourceClip);
    expect(item.hasVideo).toBe(false);
    expect(item.durationSeconds).toBe(0);
    // The session records it offline.
    await expect
      .poll(async () => {
        const payload = await readSavedPayload(page);
        return payload?.match(
          /"name":"hello\.json"[^}]*"availability":"(\w+)"/,
        )?.[1];
      })
      .toBe("offline");
    // The tab shows it offline too (#2446), with the reason in the Offline
    // Media dialog.
    await page.getByRole("button", { name: "Media", exact: true }).click();
    const tile = page
      .getByRole("complementary", { name: "Media" })
      .getByRole("option")
      .filter({ hasText: "hello.json" });
    await expect(tile).toHaveAttribute("data-availability", "offline");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Locate Offline Media…" }).click();
    const offlineMedia = page.getByRole("dialog", { name: "Offline Media" });
    await expect(offlineMedia).toContainText("Failed: Not a Lottie animation");
    await page.keyboard.press("Escape");
    await expect(offlineMedia).toBeHidden();
    await placeOnLayer(page, sourceClip);
    expect(new Set(await exportedFrameColors(page))).toEqual(
      new Set(["black"]),
    );
  });

  // Larger than the GPU's texture limit (#2439), the image is drawn scaled
  // down rather than black. It is made in the page: as a file it would be
  // tens of KB.
  test("a 9000 × 3000 image draws, scaled down", async ({ page }) => {
    const png = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(9000, 3000);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas 2D context is unavailable.");
      context.fillStyle = "#ff0000";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const bytes = new Uint8Array(
        await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer(),
      );
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(
          ...bytes.subarray(offset, offset + 0x8000),
        );
      }
      return btoa(binary);
    });
    const sourceClip = await dropMedia(
      page,
      "oversized.png",
      Buffer.from(png, "base64"),
    );
    await placeOnLayer(page, sourceClip);
    expect(new Set(await exportedFrameColors(page))).toEqual(new Set(["red"]));
  });
});
