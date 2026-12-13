import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { readSavedPayload } from "./saved-session.ts";

// What Animation and Modulation render (#1881), read from the preview's
// pixels and from exported frames and sound: a synced LFO's bars, under
// other time signatures too, Random's steps in the preview, the export and
// after a reload, an audio Modulation LFO beside a video one in an export,
// Reactive at audio hits in an export, Clip mode at the session's edges,
// and the picture across a split. fx-animation.spec.ts covers the settings
// themselves. Sessions are built through the app's control surface,
// window.zvid, with the Global Order removed and an Opacity at 0.5 on a
// white fill over the black background, so brightness reads the effect.

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 120_000 });

type Clip = { id: string; layerId: string };
type Effect = { id: string; effectName: string; target: string };
type Session = {
  clips: Clip[];
  layers: { id: string }[];
  effects: Effect[];
  canvasWidth: number;
  canvasHeight: number;
};

// 120 BPM at 30 fps: a beat is half a second and 15 frames.
const BPM = 120;
const FPS = 30;
const SAMPLE_RATE = 48_000;
const secondsAt = (beats: number) => (beats * 60) / BPM;

const session = (page: Page) => zvid<Session>(page, "get_session");

// A new 320 × 180 session at 120 BPM and 30 fps without the Global Order.
// Returns its first layer's id.
async function openSession(page: Page, settings: Record<string, unknown> = {}) {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", {
    bpm: BPM,
    fps: FPS,
    canvasWidth: 320,
    canvasHeight: 180,
    ...settings,
  });
  for (const effect of (await session(page)).effects) {
    if (effect.target === "global" && effect.effectName === "Order") {
      await zvid(page, "remove_effect", { effectId: effect.id });
    }
  }
  return (await session(page)).layers[0].id;
}

async function addLayer(page: Page) {
  const layer = await zvid<{ id: string }>(page, "add_layer");
  return layer.id;
}

async function addFill(
  page: Page,
  layerId: string,
  startBeats: number,
  durationBeats: number,
  color = "#ffffff",
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fill",
    layerId,
    startBeats,
    durationBeats,
    color,
  });
  return clip.id;
}

// Adds an effect to a clip's stack with the given parameters.
async function addClipEffect(
  page: Page,
  effectName: string,
  clipId: string,
  parameters: Record<string, number | string> = {},
) {
  const { id } = await zvid<Effect>(page, "add_effect", {
    effectName,
    target: "clip",
    targetId: clipId,
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", { effectId: id, key, value });
  }
  return id;
}

// A white fill over beats [start, start + duration) with an Opacity at 0.5,
// selected so the FX panel shows its stack.
async function addDimmedFill(
  page: Page,
  layerId: string,
  startBeats = 0,
  durationBeats = 16,
) {
  const clipId = await addFill(page, layerId, startBeats, durationBeats);
  await addClipEffect(page, "Opacity", clipId, { Opacity: 0.5 });
  await selectClip(page, clipId);
  // The fill's own Color fades it in and out in Clip mode; only the Opacity
  // is to move it here.
  const color = device(page, "Color").locator(".fx-device-panel__animate");
  await color.click();
  await expect(color).toHaveAttribute("aria-pressed", "false");
  return clipId;
}

async function selectClip(page: Page, clipId: string) {
  await zvid(page, "select_clip", { clipId });
}

// ---- The FX panel's Animation and Modulation sections ----

function device(page: Page, name: string) {
  return page.locator(`.fx-chain .fx-device-panel[aria-label="${name}"]`);
}

function modifierSection(page: Page, name: string, kind: Modifier) {
  return page.locator(
    `.fx-panel section[aria-label="${name} ${kind === "Animation" ? "animation" : "modulation"}"]`,
  );
}

type Modifier = "Animation" | "Modulation";

type ModifierSettings = {
  mode: string;
  shape?: string;
  rate?: string;
  depth?: string;
  amplitude?: string;
};

function segment(scope: Locator, legend: string, option: string) {
  return scope
    .locator("fieldset.fx-segmented")
    .filter({ has: scope.page().locator("legend", { hasText: legend }) })
    .getByRole("button", { name: option, exact: true });
}

async function pickOption(scope: Locator, label: string, option: string) {
  const select = scope.getByRole("combobox", { name: label, exact: true });
  await select.click();
  await scope.page().getByRole("option", { name: option, exact: true }).click();
  await expect(select).toHaveText(option);
}

// Types `value` into a knob's value editor, as a double-click opens it.
async function typeValue(scope: Locator, label: string, value: string) {
  await scope
    .getByRole("button", { name: new RegExp(`^${label}: .*Edit value$`) })
    .dblclick();
  const input = scope.getByRole("textbox", { name: `${label} value` });
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

// Turns on a device's Animation or Modulation and sets it, as a user does.
async function setModifier(
  page: Page,
  name: string,
  kind: Modifier,
  settings: ModifierSettings,
) {
  // Opacity starts with its Animation on; Gain with its Modulation off.
  const toggle = device(page, name).locator(".fx-device-panel__animate");
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAccessibleName(`Turn ${kind} Off for ${name}`);
  const section = modifierSection(page, name, kind);
  await expect(section).toBeVisible();
  await segment(section, "Mode", settings.mode).click();
  await expect(segment(section, "Mode", settings.mode)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  if (settings.shape) {
    await pickOption(section, "Shape", settings.shape);
  }
  if (settings.rate) {
    await pickOption(section, "Rate", settings.rate);
  }
  if (settings.depth) {
    await typeValue(section, "Depth", settings.depth);
    await expect(
      section.getByRole("slider", { name: "Depth", exact: true }),
    ).toHaveAttribute("aria-valuetext", `${settings.depth}x`);
  }
  if (settings.amplitude) {
    await typeValue(section, "Amplitude", settings.amplitude);
    await expect(
      section.getByRole("slider", { name: "Amplitude", exact: true }),
    ).toHaveAttribute("aria-valuetext", `${settings.amplitude}x`);
  }
}

// ---- The preview's pixels ----

// The page position of a point left of the picture's center, clear of a
// selected clip's transform handles.
async function samplePoint(page: Page) {
  const { canvasWidth, canvasHeight } = await session(page);
  const bounds = await page
    .locator(".composition-player__canvas")
    .boundingBox();
  if (!bounds) {
    throw new Error("The preview is not visible");
  }
  const scale = Math.min(
    bounds.width / canvasWidth,
    bounds.height / canvasHeight,
  );
  return {
    x: bounds.x + bounds.width / 2 - 0.25 * canvasWidth * scale,
    y: bounds.y + bounds.height / 2,
  };
}

// The brightness, 0..255, of the preview at the sample point. Read from a screenshot
// so the WebGL canvas needn't keep its drawing buffer.
async function previewLevel(page: Page) {
  const { x, y } = await samplePoint(page);
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 2, height: 2 },
    animations: "disabled",
  });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D context");
    context.drawImage(image, 0, 0);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return Math.round((r + g + b) / 3);
  }, png.toString("base64"));
}

// The preview's settled brightness with the playhead at `beats`.
async function levelAt(page: Page, beats: number) {
  await zvid(page, "set_playhead", { beats });
  let previous = -1;
  let level = -2;
  // Two equal reads in a row: the frame for the new playhead has drawn.
  await expect
    .poll(
      async () => {
        previous = level;
        level = await previewLevel(page);
        return level === previous;
      },
      { timeout: 10_000, intervals: [100] },
    )
    .toBe(true);
  return level;
}

// Polls until the preview at `beats` is within `tolerance` of `expected`.
async function expectLevelAt(
  page: Page,
  beats: number,
  expected: number,
  tolerance = 12,
) {
  await zvid(page, "set_playhead", { beats });
  await expect
    .poll(async () => previewLevel(page), {
      message: `the preview's brightness at beat ${beats}`,
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(expected - tolerance);
  await expect
    .poll(async () => previewLevel(page), { timeout: 10_000 })
    .toBeLessThanOrEqual(expected + tolerance);
}

// ---- Exports ----

// Exports into memory and returns the file's blob: URL. The next export
// releases it, so read it before exporting again.
async function exportUrl(page: Page, range?: [number, number]) {
  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    ...(range ? { startBeats: range[0], endBeats: range[1] } : {}),
  });
  return url;
}

// The brightness of the exported picture's center at each time in seconds,
// decoded by a video element.
function exportLevels(page: Page, url: string, times: number[]) {
  return page.evaluate(
    async ({ blobUrl, seconds }) => {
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
      const levels: number[] = [];
      for (const time of seconds) {
        const seeked = new Promise((resolve) => {
          video.onseeked = resolve;
        });
        video.currentTime = time;
        await seeked;
        context.drawImage(video, 0, 0);
        const [r, g, b] = context.getImageData(
          canvas.width / 2,
          canvas.height / 2,
          1,
          1,
        ).data;
        levels.push(Math.round((r + g + b) / 3));
      }
      return levels;
    },
    { blobUrl: url, seconds: times },
  );
}

// The RMS level of the exported sound over each [from, to) span in seconds.
function exportRms(page: Page, url: string, spans: [number, number][]) {
  return page.evaluate(
    async ({ blobUrl, rate, windows }) => {
      const bytes = await (await fetch(blobUrl)).arrayBuffer();
      const context = new OfflineAudioContext(1, 1, rate);
      const audio = await context.decodeAudioData(bytes);
      const samples = audio.getChannelData(0);
      return windows.map(([from, to]) => {
        const start = Math.round(from * audio.sampleRate);
        const end = Math.min(samples.length, Math.round(to * audio.sampleRate));
        let total = 0;
        for (let index = start; index < end; index++) {
          total += samples[index] * samples[index];
        }
        return end > start ? Math.sqrt(total / (end - start)) : 0;
      });
    },
    { blobUrl: url, rate: SAMPLE_RATE, windows: spans },
  );
}

// ---- Audio ----

// A `seconds`-long 48 kHz stereo 16-bit WAV, as a data: URL. `sample(t)`
// gives the signal at t seconds.
function wavUrl(seconds: number, sample: (seconds: number) => number) {
  const frames = Math.round(seconds * SAMPLE_RATE);
  const channels = 2;
  const data = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame++) {
    const value = Math.round(sample(frame / SAMPLE_RATE) * 32_767);
    for (let channel = 0; channel < channels; channel++) {
      data.writeInt16LE(value, (frame * channels + channel) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, data]).toString("base64")}`;
}

// Imports a WAV and puts it on `layerId` from beat 0 for `durationBeats`.
async function addAudio(
  page: Page,
  layerId: string,
  url: string,
  durationBeats: number,
) {
  const { sourceClips } = await zvid<{ sourceClips: { id: string }[] }>(
    page,
    "import_media",
    { url, name: "signal.wav" },
  );
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "media",
    layerId,
    startBeats: 0,
    durationBeats,
    sourceClipId: sourceClips[0].id,
  });
  return clip.id;
}

// ---- Specs ----

let pageErrors: Error[];

test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test("a synced 1 Bar Square LFO at Depth 2x shows the fill for half of each bar", async ({
  page,
}) => {
  const layerId = await openSession(page);
  await addDimmedFill(page, layerId);
  // The Opacity alone shows the fill at half brightness.
  const half = await levelAt(page, 1);
  expect(half).toBeGreaterThan(100);
  expect(half).toBeLessThan(160);
  // The session's background, after the fill ends.
  const background = await levelAt(page, 20);
  expect(background).toBeLessThan(40);

  await setModifier(page, "Opacity", "Animation", {
    mode: "LFO",
    shape: "Square",
    rate: "1 Bar",
    depth: "2.0",
  });

  // A 4/4 bar is 4 beats: full white for its first half, the background
  // for its second.
  for (const beat of [0.5, 1, 1.5, 4.5]) {
    await expectLevelAt(page, beat, 255);
  }
  for (const beat of [2.5, 3, 3.5, 6.5]) {
    await expectLevelAt(page, beat, background);
  }
});

test("a synced bar follows the time signature", async ({ page }) => {
  const layerId = await openSession(page);
  await addDimmedFill(page, layerId);
  await setModifier(page, "Opacity", "Animation", {
    mode: "LFO",
    shape: "Saw Up",
    rate: "1 Bar",
    depth: "1.0",
  });

  // The Saw Up climbs once a bar and drops back at its start. The darkest
  // point is just after each downbeat and the brightest just before it.
  async function expectCycle(quarters: number) {
    const early = await levelAt(page, quarters + 0.1);
    const late = await levelAt(page, quarters * 2 - 0.1);
    const next = await levelAt(page, quarters * 2 + 0.1);
    expect(
      late - early,
      `a bar of ${quarters} quarters climbs`,
    ).toBeGreaterThan(100);
    expect(late - next, `a bar of ${quarters} quarters ends`).toBeGreaterThan(
      100,
    );
  }
  await expectCycle(4);

  // The − button steps from 4/4 to 4/3, whose bar is 4 × 4 / 3 quarters.
  const signature = page.getByRole("textbox", { name: "Time signature" });
  await page.getByRole("button", { name: "Previous time signature" }).click();
  await expect(signature).toHaveValue("4/3");
  await expectCycle(16 / 3);

  // A typed 6/8 has a bar of three quarters.
  await signature.fill("6/8");
  await signature.press("Enter");
  await expect(signature).toHaveValue("6/8");
  await expectCycle(3);
});

test("a Random LFO is the same in the preview, the export and after a reload", async ({
  page,
}) => {
  // Exports and reloads.
  test.slow();
  const layerId = await openSession(page);
  await addDimmedFill(page, layerId, 0, 8);
  await setModifier(page, "Opacity", "Animation", {
    mode: "LFO",
    shape: "Random",
    rate: "1/4",
    depth: "1.0",
  });

  // The middle of each of the first eight beats, one random step each.
  const beats = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5];
  const preview: number[] = [];
  for (const beat of beats) {
    preview.push(await levelAt(page, beat));
  }
  // The steps differ, so a match below means something.
  expect(Math.max(...preview) - Math.min(...preview)).toBeGreaterThan(40);

  const exported = await exportLevels(
    page,
    await exportUrl(page, [0, 8]),
    beats.map(secondsAt),
  );
  for (const [index, level] of exported.entries()) {
    expect(
      Math.abs(level - preview[index]),
      `beat ${beats[index]}: export ${level}, preview ${preview[index]}`,
    ).toBeLessThanOrEqual(8);
  }

  // The autosave brings the same steps back.
  await expect
    .poll(async () => (await readSavedPayload(page))?.includes('"Random"'), {
      timeout: 30_000,
    })
    .toBe(true);
  await page.reload();
  await page.waitForFunction(() => "zvid" in window);
  for (const [index, beat] of beats.entries()) {
    expect(
      Math.abs((await levelAt(page, beat)) - preview[index]),
      `beat ${beat} after a reload`,
    ).toBeLessThanOrEqual(8);
  }
});

test("an audio Modulation LFO and a video Animation LFO flip together in an export", async ({
  page,
}) => {
  test.slow();
  // WebM, whose Opus every Chromium encodes; Linux Chromium has no AAC.
  const layerId = await openSession(page, { videoCodec: "vp9" });
  const toneLayer = await addLayer(page);
  const toneClip = await addAudio(
    page,
    toneLayer,
    wavUrl(4, (t) => 0.5 * Math.sin(2 * Math.PI * 440 * t)),
    8,
  );
  await addDimmedFill(page, layerId, 0, 8);
  await setModifier(page, "Opacity", "Animation", {
    mode: "LFO",
    shape: "Square",
    rate: "1 Bar",
    depth: "2.0",
  });

  // A media clip comes with its own Gain.
  await selectClip(page, toneClip);
  await setModifier(page, "Gain", "Modulation", {
    mode: "LFO",
    shape: "Square",
    rate: "1 Bar",
    depth: "2.0",
  });

  // A 1 Bar cycle is 2 s: the first second of each is bright and loud, the
  // second dark and quiet.
  const url = await exportUrl(page, [0, 8]);
  const halves: [number, number][] = [
    [0.1, 0.9],
    [1.1, 1.9],
    [2.1, 2.9],
    [3.1, 3.9],
  ];
  const levels = await exportLevels(page, url, [0.5, 1.5, 2.5, 3.5]);
  const rms = await exportRms(page, url, halves);
  expect(levels[0]).toBeGreaterThan(200);
  expect(levels[1]).toBeLessThan(40);
  expect(levels[2]).toBeGreaterThan(200);
  expect(levels[3]).toBeLessThan(40);
  expect(rms[0]).toBeGreaterThan(rms[1] * 2);
  expect(rms[2]).toBeGreaterThan(rms[3] * 2);

  // Both flip at the same 1 s boundaries, within a frame either side.
  const edges = [1, 2, 3];
  const before = await exportLevels(
    page,
    url,
    edges.map((edge) => edge - 1.5 / FPS),
  );
  const after = await exportLevels(
    page,
    url,
    edges.map((edge) => edge + 1.5 / FPS),
  );
  const soundBefore = await exportRms(
    page,
    url,
    edges.map((edge): [number, number] => [edge - 0.05, edge - 0.01]),
  );
  const soundAfter = await exportRms(
    page,
    url,
    edges.map((edge): [number, number] => [edge + 0.01, edge + 0.05]),
  );
  for (const [index, edge] of edges.entries()) {
    const brightening = after[index] > before[index];
    const louder = soundAfter[index] > soundBefore[index];
    expect(
      Math.abs(after[index] - before[index]),
      `the picture flips at ${edge} s`,
    ).toBeGreaterThan(150);
    expect(louder, `the sound flips the same way at ${edge} s`).toBe(
      brightening,
    );
  }
});

test("Reactive Opacity moves at audio hits in an export", async ({ page }) => {
  test.slow();
  const layerId = await openSession(page, { videoCodec: "vp9" });
  // Quiet, apart from 100 ms 60 Hz bursts at 1 s, 2 s and 3 s.
  const hits = [1, 2, 3];
  const burst = wavUrl(4, (t) =>
    hits.some((hit) => t >= hit && t < hit + 0.1)
      ? 0.9 * Math.sin(2 * Math.PI * 60 * t)
      : 0,
  );
  const toneLayer = await addLayer(page);
  await addAudio(page, toneLayer, burst, 8);
  await addDimmedFill(page, layerId, 0, 8);
  await setModifier(page, "Opacity", "Animation", {
    mode: "Reactive",
    amplitude: "2.0",
  });

  const url = await exportUrl(page, [0, 8]);
  // At rest between hits, the Opacity's own 0.5.
  const rest = await exportLevels(page, url, [0.5, 1.7, 2.7, 3.7]);
  for (const level of rest) {
    expect(Math.abs(level - rest[0]), `at rest: ${rest}`).toBeLessThan(10);
  }
  // A hit moves the picture off its rest within about 100 ms, three
  // frames. Reactive swings each hit its own seeded way and amount, which
  // can be next to nothing, so most hits, not every one, must move.
  let moving = 0;
  for (const hit of hits) {
    const levels = await exportLevels(
      page,
      url,
      [0, 1, 2, 3, 4, 5, 6].map((frame) => hit + frame / FPS),
    );
    const moves = levels.map((level) => Math.abs(level - rest[0]));
    expect(moves[0], `before the hit at ${hit} s: ${levels}`).toBeLessThan(4);
    const first = moves.findIndex((move) => move >= 4);
    if (first >= 0) {
      moving += 1;
      expect(
        first,
        `the hit at ${hit} s moves late: ${levels}`,
      ).toBeLessThanOrEqual(3);
    }
  }
  expect(moving).toBeGreaterThanOrEqual(2);
});

test("Clip mode fades in and out at the session's edges", async ({ page }) => {
  const layerId = await openSession(page);
  // Beats 2–6, ending on the session's last frame.
  await addDimmedFill(page, layerId, 2, 4);
  await setModifier(page, "Opacity", "Animation", { mode: "Clip" });
  const frame = 1 / (FPS * (60 / BPM));

  // Starting after beat 0, it fades in from its first frame.
  const first = await levelAt(page, 2);
  const settled = await levelAt(page, 4);
  expect(settled).toBeGreaterThan(100);
  expect(first, "its first frame is still fading in").toBeLessThan(
    settled - 40,
  );

  // Ending with the session, it doesn't fade out.
  const last = await levelAt(page, 6 - frame);
  expect(
    Math.abs(last - settled),
    "its last frame doesn't fade out",
  ).toBeLessThan(10);

  // A later clip on another layer makes it fade out over its last frames.
  const otherLayer = await addLayer(page);
  await addFill(page, otherLayer, 6, 2, "#000000");
  await expect
    .poll(() => levelAt(page, 6 - frame), {
      message: "its last frame fades out",
    })
    .toBeLessThan(settled - 40);
});

test.fixme("a split leaves the picture unchanged around it (#1880)", async ({
  page,
}) => {
  const layerId = await openSession(page);
  const clipId = await addDimmedFill(page, layerId, 0, 8);
  await setModifier(page, "Opacity", "Animation", { mode: "Clip" });

  const around = [-2, -1, 0, 1, 2].map((offset) => 4 + offset / 15);
  const before: number[] = [];
  for (const beat of around) {
    before.push(await levelAt(page, beat));
  }

  await zvid(page, "set_playhead", { beats: 4 });
  await selectClip(page, clipId);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+e");
  await expect.poll(async () => (await session(page)).clips.length).toBe(2);

  for (const [index, beat] of around.entries()) {
    expect(
      Math.abs((await levelAt(page, beat)) - before[index]),
      `beat ${beat} after the split`,
    ).toBeLessThanOrEqual(4);
  }
});
