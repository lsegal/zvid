import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

// Audio device stacks and the Gain and mix behavior of the Audio and mixing
// guide (#1772), in the real app: a session file's out-of-range parameters,
// clip-only devices, Copy and Paste, Clear All, a Global Gain in the Audio
// row, and values typed into the Gain fader. The session is read and driven
// through the app's control surface, window.zvid.
test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  enabled: boolean;
  parameters: Record<string, number | string>;
};

type Session = { effects: Effect[] };

// On ?sample=1, the first Music clip on the Audio layer, with a 0 dB Gain.
const MUSIC_CLIP = "selection-46";
const AUDIO_LAYER = "audio";
// The Audio row's loudest level for the opening sample.
const SAMPLE_LEVEL = 0.46;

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

async function effects(page: Page) {
  return (await zvid<Session>(page, "get_session")).effects;
}

// The effect names on one stack, in order.
async function stack(page: Page, target: string, targetId?: string) {
  return (await effects(page))
    .filter(
      (effect) => effect.target === target && effect.targetId === targetId,
    )
    .map((effect) => effect.effectName);
}

function addEffect(
  page: Page,
  effectName: string,
  target: string,
  targetId?: string,
) {
  return zvid<Effect>(page, "add_effect", { effectName, target, targetId });
}

function mixContent(page: Page) {
  return page.locator("[data-audio-row] [data-audio-mix]");
}

// The mix's loudest point as the Audio row drew it, or NaN while it's
// computing.
async function drawnLevel(page: Page) {
  const mix = mixContent(page);
  if ((await mix.getAttribute("data-audio-mix")) !== "ready") {
    return Number.NaN;
  }
  return Number(await mix.getAttribute("data-audio-mix-level"));
}

// The tallest the Audio row draws the waveform under a clip, in canvas
// pixels: a silent stretch is a flat line.
function drawnUnder(page: Page, clipId: string) {
  return page.evaluate((id) => {
    const card = document.querySelector(`.clip-card[data-clip-id="${id}"]`);
    if (!card) throw new Error(`no clip card for ${id}`);
    const clip = card.getBoundingClientRect();
    let tallest = 0;
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
      "[data-audio-row] .waveform__canvas",
    )) {
      const box = canvas.getBoundingClientRect();
      const scale = canvas.width / box.width;
      // Inset from the clip's edges, where its neighbors' waveforms meet it.
      const left = Math.max(clip.left + 4, box.left);
      const right = Math.min(clip.right - 4, box.right);
      const context = canvas.getContext("2d");
      if (right <= left || !context) continue;
      const width = Math.max(1, Math.floor((right - left) * scale));
      const pixels = context.getImageData(
        Math.floor((left - box.left) * scale),
        0,
        width,
        canvas.height,
      ).data;
      for (let column = 0; column < width; column += 1) {
        let top = -1;
        let bottom = -1;
        for (let row = 0; row < canvas.height; row += 1) {
          if (pixels[(row * width + column) * 4 + 3] > 0) {
            if (top < 0) top = row;
            bottom = row;
          }
        }
        if (top >= 0) tallest = Math.max(tallest, bottom - top + 1);
      }
    }
    return tallest;
  }, clipId);
}

async function openSample(page: Page) {
  await page.goto("/?sample=1");
  // The sample's media loads slowly beside other workers.
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  expect(await stack(page, "clip", MUSIC_CLIP)).toEqual(["Gain"]);
  await expect
    .poll(() => drawnLevel(page), { timeout: 60_000 })
    .toBeCloseTo(SAMPLE_LEVEL, 2);
}

function devicePanel(page: Page, group: string, name: string) {
  return page.locator(
    `.fx-chain .fx-device-panel[data-fx-group="${group}"][aria-label="${name}"]`,
  );
}

function deviceTitle(page: Page, effectId: string) {
  return page.locator(`.fx-chain [data-fx-focus="${effectId}"]`);
}

function menuItem(menu: Locator, name: string) {
  return menu.getByRole("menuitem", {
    name: new RegExp(`^${name}(\\s|$)`),
  });
}

// The Edit menu's Undo label, without its shortcut.
async function undoLabel(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const undo = page.getByRole("menu").last().getByRole("menuitem", {
    name: /^Undo/,
  });
  const label = await undo.evaluate((element) =>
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
  return { label, undo };
}

// A 440 Hz tone as a 16-bit mono WAV, at about -13 dBFS RMS.
function toneWav(seconds: number) {
  const sampleRate = 8000;
  const frames = Math.round(seconds * sampleRate);
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index++) {
    const sample = Math.sin((2 * Math.PI * 440 * index) / sampleRate);
    wav.writeInt16LE(Math.round(sample * 10_000), 44 + index * 2);
  }
  return wav;
}

// The transport meter's readout in dB.
async function meterDb(page: Page) {
  const text = (await page.locator(".vu-meter__readout").textContent()) ?? "";
  return text.includes("inf")
    ? -Infinity
    : Number(text.replace(" dB", "").replace("−", "-"));
}

test("a session's out-of-range audio parameters open clamped (#1771)", async ({
  page,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "zvid-fx-clamp-"));
  try {
    await writeFile(join(folder, "Song.wav"), toneWav(8));
    await writeFile(
      join(folder, "Clamp.lvp"),
      JSON.stringify({
        timeline: { bpm: 120, fps: 30, projectDuration: 8 },
        mainTracks: [{ id: "1", name: "Layer 1" }],
        tracks: [],
        clips: [],
        selections: [],
        audioFilename: "Song.wav",
        effects: [
          {
            id: "e0",
            trackId: "__group_main",
            effectName: "Delay",
            parameters: {
              Sync: { stringValue: "Off" },
              Time: { floatValue: 137 },
              Feedback: { floatValue: 5 },
              Mix: { floatValue: 1 },
            },
          },
          {
            id: "e1",
            trackId: "__group_main",
            effectName: "Gain",
            parameters: { Gain: { floatValue: 1_000_000 } },
          },
          {
            id: "e2",
            trackId: "__group_main",
            effectName: "Saturation",
            parameters: { Type: { stringValue: "Bogus" } },
          },
          {
            id: "e3",
            trackId: "__group_main",
            effectName: "Phaser",
            parameters: { Stages: { stringValue: "1000" } },
          },
        ],
      }),
    );

    await page.goto("/");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    const choosingSession = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Open", exact: true }).click();
    await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
    await (await choosingSession).setFiles(join(folder, "Clamp.lvp"));

    // A lone session file carries no media, so locate the main audio.
    await page.locator(".track-label__offline").click();
    const offlineMedia = page.getByRole("dialog", { name: "Offline Media" });
    const choosingMedia = page.waitForEvent("filechooser");
    await offlineMedia.getByRole("button", { name: "Locate Files…" }).click();
    await (await choosingMedia).setFiles(join(folder, "Song.wav"));
    await expect(page.locator(".track-label__offline")).toHaveCount(0, {
      timeout: 30_000,
    });
    await page.keyboard.press("Escape");

    // The session holds the clamped values and the enums' defaults.
    const byName = Object.fromEntries(
      (await effects(page))
        .filter((effect) => effect.target === "global")
        .map((effect) => [effect.effectName, effect.parameters]),
    );
    expect(byName.Delay.Feedback).toBe(0.95);
    expect(byName.Gain.Gain).toBe(10);
    expect(byName.Saturation.Type).toBe("Soft");
    expect(byName.Phaser.Stages).toBe("4");

    // The Global stack's controls show them, with no extra options.
    await expect(
      devicePanel(page, "global", "Delay").getByRole("slider", {
        name: "Feedback",
      }),
    ).toHaveAttribute("aria-valuetext", "95%");
    await expect(
      devicePanel(page, "global", "Gain").getByRole("slider", {
        name: "Gain",
      }),
    ).toHaveAttribute("aria-valuetext", "+10.0 dB");
    const saturationType = devicePanel(page, "global", "Saturation")
      .locator("fieldset")
      .filter({ hasText: "Type" });
    await expect(
      saturationType.getByRole("button", { pressed: true }),
    ).toHaveText("Soft");
    await expect(saturationType.getByRole("button")).toHaveText([
      "Soft",
      "Hard",
      "Tape",
      "Tube",
    ]);
    const phaserStages = devicePanel(page, "global", "Phaser")
      .locator("fieldset")
      .filter({ hasText: "Stages" });
    await expect(phaserStages.getByRole("button", { pressed: true })).toHaveText(
      "4",
    );
    await expect(phaserStages.getByRole("button")).toHaveText([
      "2",
      "4",
      "6",
      "8",
      "12",
    ]);

    // The Delay's echoes decay instead of pinning the meter at 0 dB.
    await page.getByRole("button", { name: "Play timeline" }).click();
    await expect
      .poll(() => meterDb(page), { timeout: 15_000 })
      .toBeGreaterThan(-60);
    let loudest = -Infinity;
    for (let read = 0; read < 20; read += 1) {
      loudest = Math.max(loudest, await meterDb(page));
      await page.waitForTimeout(150);
    }
    await page.getByRole("button", { name: "Pause playback" }).click();
    expect(loudest).toBeLessThan(-1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a clip-only device stays on the clip", async ({ page }) => {
  await openSample(page);
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });
  const reverse = await addEffect(page, "Reverse", "clip", MUSIC_CLIP);
  const title = deviceTitle(page, reverse.id);
  await expect(title).toBeVisible();

  // Alt+Shift+arrows send a device to the neighboring stack; Reverse has
  // none it can go to.
  await title.focus();
  await page.keyboard.press("Alt+Shift+ArrowLeft");
  await page.keyboard.press("Alt+Shift+ArrowRight");
  expect(await stack(page, "clip", MUSIC_CLIP)).toEqual(["Gain", "Reverse"]);
  expect(await stack(page, "layer", AUDIO_LAYER)).not.toContain("Reverse");
  expect(await stack(page, "global")).not.toContain("Reverse");

  await devicePanel(page, "clip", "Reverse")
    .locator(".fx-device-panel__title")
    .click({ button: "right" });
  const actions = page.getByRole("menu", { name: "Reverse actions" });
  await menuItem(actions, "Move").hover();
  const move = page.getByRole("menu", { name: "Move" });
  for (const name of ["to Global", "to Layer", "to Clip"]) {
    await expect(menuItem(move, name)).toBeDisabled();
  }
});

test("a copied device pastes onto the stack right-clicked past the chain", async ({
  page,
}) => {
  await openSample(page);
  await addEffect(page, "Reverb", "global");
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });

  await devicePanel(page, "global", "Reverb")
    .locator(".fx-device-panel__title")
    .click({ button: "right" });
  await menuItem(page.getByRole("menu", { name: "Reverb actions" }), "Copy")
    .click();

  // The empty space right of the last stack belongs to the Clip stack.
  const chain = page.locator(".fx-chain");
  const box = await chain.boundingBox();
  if (!box) throw new Error("no FX chain box");
  await chain.click({
    button: "right",
    position: { x: box.width - 20, y: box.height / 2 },
  });
  const surface = page.getByRole("menu", { name: /stack actions$/ });
  await menuItem(surface, "Paste").click();

  await expect
    .poll(() => stack(page, "clip", MUSIC_CLIP))
    .toEqual(["Gain", "Reverb"]);
  expect(await stack(page, "global")).toEqual(["Reverb"]);
});

test("Clear All keeps the Global stack, and Undo brings the rest back", async ({
  page,
}) => {
  await openSample(page);
  await addEffect(page, "Reverb", "global");
  await addEffect(page, "Delay", "layer", AUDIO_LAYER);
  await addEffect(page, "Reverse", "clip", MUSIC_CLIP);
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });
  await expect(devicePanel(page, "clip", "Reverse")).toBeVisible();
  const before = await effects(page);
  await expect.poll(() => drawnUnder(page, MUSIC_CLIP)).toBeGreaterThan(8);
  const drawn = await drawnUnder(page, MUSIC_CLIP);

  const chain = page.locator(".fx-chain");
  const box = await chain.boundingBox();
  if (!box) throw new Error("no FX chain box");
  await chain.click({
    button: "right",
    position: { x: box.width - 20, y: box.height / 2 },
  });
  await menuItem(
    page.getByRole("menu", { name: /stack actions$/ }),
    "Clear All",
  ).click();

  // Only the Global devices are left; the layer keeps its fixed Layout.
  await expect.poll(() => stack(page, "clip", MUSIC_CLIP)).toEqual([]);
  expect(await stack(page, "layer", AUDIO_LAYER)).toEqual(["Layout"]);
  expect(await stack(page, "global")).toEqual(["Reverb"]);
  // Without its Gain, the clip is silent, and the Audio row draws it flat.
  await expect
    .poll(() => drawnUnder(page, MUSIC_CLIP), { timeout: 30_000 })
    .toBeLessThan(4);

  const { label, undo } = await undoLabel(page);
  expect(label).toBe("Undo Clear All Effects");
  await undo.click();
  await expect.poll(() => effects(page)).toEqual(before);
  await expect
    .poll(() => drawnUnder(page, MUSIC_CLIP), { timeout: 30_000 })
    .toBe(drawn);
});

test("a Global Gain scales the Audio row's mix", async ({ page }) => {
  await openSample(page);
  const gain = await addEffect(page, "Gain", "global");
  const panel = devicePanel(page, "global", "Gain");
  const fader = panel.getByRole("slider", { name: "Gain" });
  await expect(fader).toHaveAttribute("aria-valuetext", "0.0 dB");

  // Mute silences the mix, and turning it off brings it back.
  const mute = panel.getByRole("button", { name: /^Mute / });
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => drawnLevel(page)).toBe(0);
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => drawnLevel(page)).toBeCloseTo(SAMPLE_LEVEL, 2);

  // The bottom of the fader is silent too.
  await fader.press("Home");
  await expect(fader).toHaveAttribute("aria-valuetext", "Mute");
  await expect.poll(() => drawnLevel(page)).toBe(0);

  // +10 dB is about 3.16 times as loud.
  await fader.press("End");
  await expect(fader).toHaveAttribute("aria-valuetext", "+10.0 dB");
  await expect
    .poll(() => drawnLevel(page))
    .toBeCloseTo(SAMPLE_LEVEL * 10 ** 0.5, 1);

  // Bypassed, it leaves the mix as it was.
  await panel.getByRole("button", { name: "Bypass Gain" }).click();
  await expect.poll(async () =>
    (await effects(page)).find((effect) => effect.id === gain.id)?.enabled,
  ).toBe(false);
  await expect.poll(() => drawnLevel(page)).toBeCloseTo(SAMPLE_LEVEL, 2);
});

test("values typed into the Gain fader are clamped and parsed", async ({
  page,
}) => {
  await openSample(page);
  const gain = await addEffect(page, "Gain", "global");
  const panel = devicePanel(page, "global", "Gain");
  const fader = panel.getByRole("slider", { name: "Gain" });
  const gainValue = async () =>
    (await effects(page)).find((effect) => effect.id === gain.id)?.parameters
      .Gain;

  async function type(text: string) {
    await panel.getByRole("button", { name: /^Gain: .*Edit value$/ }).click();
    const input = panel.getByRole("textbox", { name: "Gain value" });
    await input.fill(text);
    await input.press("Enter");
    await expect(input).toHaveCount(0);
  }

  for (const [text, shown, value] of [
    ["-100", "Mute", -68],
    ["3dB", "+3.0 dB", 3],
    ["Mute", "Mute", -68],
    ["20", "+10.0 dB", 10],
    ["-inf", "Mute", -68],
    ["1e3", "+10.0 dB", 10],
    // Not a number: the value stays.
    ["abc", "+10.0 dB", 10],
  ] as const) {
    await type(text);
    await expect(fader, `typing ${text}`).toHaveAttribute(
      "aria-valuetext",
      shown,
    );
    await expect.poll(gainValue, { message: `typing ${text}` }).toBe(value);
  }

  // Home goes to the bottom of the fader, Mute.
  await fader.press("Home");
  await expect(fader).toHaveAttribute("aria-valuetext", "Mute");
  await expect.poll(gainValue).toBe(-68);
});
