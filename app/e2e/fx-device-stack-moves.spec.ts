import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// Moving a device between the Clip, Layer or Track, and Global stacks from
// the keyboard and the device menu (#2332), in the real app on the opening
// sample: Alt+Shift+arrows across stacks, Alt+arrows within one, each move
// one undo step, Delete and Undo, and a source clip's device sent to its
// source track, which the layer clips playing it then show under From
// source. The session is read through the app's control surface,
// window.zvid.
test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  parameters: Record<string, number | string>;
};

type Session = { undo: string | null; redo: string | null; effects: Effect[] };

// On ?sample=1, the first Music clip on the Audio layer, with a 0 dB Gain.
const MUSIC_CLIP = "selection-46";
const AUDIO_LAYER = "audio";
// The Orbit source clip, on the Orbit source track, and a layer clip on the
// Orbit layer that plays it.
const ORBIT_SOURCE_CLIP = "source-span-orbit";
const ORBIT_SOURCE_TRACK = "source-orbit";
const ORBIT_LAYER_CLIP = "selection-2";

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

// The stack an effect is on, as `target` and `targetId`.
async function placeOf(page: Page, effectId: string) {
  const effect = (await session(page)).effects.find(
    (candidate) => candidate.id === effectId,
  );
  return effect ? [effect.target, effect.targetId] : null;
}

async function effectById(page: Page, effectId: string) {
  return (await session(page)).effects.find(
    (effect) => effect.id === effectId,
  );
}

// The effect ids on one stack, in order.
async function stackIds(page: Page, target: string, targetId?: string) {
  return (await session(page)).effects
    .filter(
      (effect) => effect.target === target && effect.targetId === targetId,
    )
    .map((effect) => effect.id);
}

async function expectPlace(
  page: Page,
  effectId: string,
  target: string,
  targetId?: string,
) {
  await expect
    .poll(() => placeOf(page, effectId), {
      message: `${effectId} on ${target}`,
    })
    .toEqual([target, targetId]);
}

async function expectUndo(page: Page, undo: string | null) {
  await expect.poll(async () => (await session(page)).undo).toBe(undo);
}

function deviceTitle(page: Page, effectId: string) {
  return page.locator(`.fx-chain [data-fx-focus="${effectId}"]`);
}

function menuItem(menu: Locator, name: string) {
  return menu.getByRole("menuitem", {
    name: new RegExp(`^${name}(\\s|$)`),
  });
}

async function openSample(page: Page) {
  await page.goto("/?sample=1");
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
}

// Adds a Compressor to a stack and focuses its title bar.
async function addCompressor(page: Page, target: string, targetId: string) {
  const compressor = await zvid<Effect>(page, "add_effect", {
    effectName: "Compressor",
    target,
    targetId,
  });
  const title = deviceTitle(page, compressor.id);
  await expect(title).toBeVisible();
  await title.focus();
  return compressor;
}

// Presses a key with the device's title focused, as after the last move,
// which hands focus to the moved device.
async function pressOnDevice(page: Page, effectId: string, key: string) {
  const title = deviceTitle(page, effectId);
  await expect(title).toBeFocused();
  await page.keyboard.press(key);
}

test("Alt+Shift+arrows move a clip's device to its layer, Global and back, one undo step each", async ({
  page,
}) => {
  await openSample(page);
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });
  const compressor = await addCompressor(page, "clip", MUSIC_CLIP);
  const parameters = compressor.parameters;
  await expectUndo(page, "Add Compressor");

  // Left goes from the clip to its layer, then to Global, then nowhere.
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowLeft");
  await expectPlace(page, compressor.id, "layer", AUDIO_LAYER);
  await expectUndo(page, "Move Compressor");
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowLeft");
  await expectPlace(page, compressor.id, "global");
  await expectUndo(page, "Move Compressor");
  const atGlobal = await session(page);
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowLeft");
  await expect.poll(() => session(page)).toEqual(atGlobal);

  // Right brings it back through the layer to the clip.
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowRight");
  await expectPlace(page, compressor.id, "layer", AUDIO_LAYER);
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowRight");
  await expectPlace(page, compressor.id, "clip", MUSIC_CLIP);
  // The same device the whole way, with its parameters.
  expect((await effectById(page, compressor.id))?.parameters).toEqual(
    parameters,
  );

  // Each move undoes alone: back to the layer, Global, then the layer.
  for (const [target, targetId] of [
    ["layer", AUDIO_LAYER],
    ["global", undefined],
    ["layer", AUDIO_LAYER],
  ] as const) {
    await page.keyboard.press("Control+z");
    await expectPlace(page, compressor.id, target, targetId);
  }
  await expectUndo(page, "Move Compressor");
  // And redoes alone.
  await page.keyboard.press("Control+Shift+z");
  await expectPlace(page, compressor.id, "global");
  await page.keyboard.press("Control+Shift+z");
  await expectPlace(page, compressor.id, "layer", AUDIO_LAYER);
  await page.keyboard.press("Control+Shift+z");
  await expectPlace(page, compressor.id, "clip", MUSIC_CLIP);
  expect((await effectById(page, compressor.id))?.parameters).toEqual(
    parameters,
  );
});

test("Alt+arrows reorder a device within its stack and stop at the edges", async ({
  page,
}) => {
  await openSample(page);
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });
  const compressor = await addCompressor(page, "clip", MUSIC_CLIP);
  const gain = (await stackIds(page, "clip", MUSIC_CLIP))[0];
  expect(await stackIds(page, "clip", MUSIC_CLIP)).toEqual([
    gain,
    compressor.id,
  ]);

  await pressOnDevice(page, compressor.id, "Alt+ArrowLeft");
  await expect
    .poll(() => stackIds(page, "clip", MUSIC_CLIP))
    .toEqual([compressor.id, gain]);
  await expectUndo(page, "Move Compressor");

  // Already first: the order and the undo history stay.
  const first = await session(page);
  await pressOnDevice(page, compressor.id, "Alt+ArrowLeft");
  await expect.poll(() => session(page)).toEqual(first);

  await pressOnDevice(page, compressor.id, "Alt+ArrowRight");
  await expect
    .poll(() => stackIds(page, "clip", MUSIC_CLIP))
    .toEqual([gain, compressor.id]);
  // Already last.
  const last = await session(page);
  await pressOnDevice(page, compressor.id, "Alt+ArrowRight");
  await expect.poll(() => session(page)).toEqual(last);
});

test("Delete removes a device, and Undo puts it back on the same stack", async ({
  page,
}) => {
  await openSample(page);
  await zvid(page, "select_clip", { clipId: MUSIC_CLIP });
  const compressor = await addCompressor(page, "clip", MUSIC_CLIP);
  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowLeft");
  await expectPlace(page, compressor.id, "layer", AUDIO_LAYER);
  const before = await stackIds(page, "layer", AUDIO_LAYER);

  await pressOnDevice(page, compressor.id, "Delete");
  await expect.poll(() => placeOf(page, compressor.id)).toBeNull();
  await expect(deviceTitle(page, compressor.id)).toHaveCount(0);
  await expectUndo(page, "Remove Compressor");

  await page.keyboard.press("Control+z");
  await expect
    .poll(() => stackIds(page, "layer", AUDIO_LAYER))
    .toEqual(before);
  await expect(deviceTitle(page, compressor.id)).toBeVisible();
});

test("a source clip's device moves to its track, and layer clips show it from source", async ({
  page,
}) => {
  await openSample(page);
  const span = page.locator(`[data-source-span-id="${ORBIT_SOURCE_CLIP}"]`);
  await span.click();
  await expect(span).toHaveClass(/source-span--selected/);
  const compressor = await addCompressor(
    page,
    "source-clip",
    ORBIT_SOURCE_CLIP,
  );

  await pressOnDevice(page, compressor.id, "Alt+Shift+ArrowLeft");
  await expectPlace(page, compressor.id, "source-track", ORBIT_SOURCE_TRACK);
  await expectUndo(page, "Move Compressor");

  // On the Track stack, it can go to Global or back to the clip.
  await deviceTitle(page, compressor.id).click({ button: "right" });
  const actions = page.getByRole("menu", { name: "Compressor actions" });
  await menuItem(actions, "Move").hover();
  const move = page.getByRole("menu", { name: "Move" });
  await expect(menuItem(move, "to Track")).toBeDisabled();
  await expect(menuItem(move, "to Global")).toBeEnabled();
  await expect(menuItem(move, "to Clip")).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // A layer clip playing Orbit lists it, read-only, under From source.
  await zvid(page, "select_clip", { clipId: ORBIT_LAYER_CLIP });
  const inherited = page.getByRole("region", { name: "Inherited from source" });
  await expect(inherited.getByText("From source")).toBeVisible();
  await expect(inherited.getByRole("listitem")).toContainText(["Compressor"]);
  await expect(deviceTitle(page, compressor.id)).toHaveCount(0);
});
