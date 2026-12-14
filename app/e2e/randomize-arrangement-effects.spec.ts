import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import {
  AUDIO,
  dropFiles,
  layers,
  openWithMedia,
  REBUILT,
  randomize,
  statusMessage,
  VIDEO,
  wand,
} from "./randomize-wand.ts";
import { readSavedPayload } from "./saved-session.ts";

// The Randomize arrangement wand (#1891) beyond randomize-arrangement.spec.ts:
// layer, clip and global effects and the global Order's exclusions across a
// take, a read-only tab, and a scrolled timeline. The wand is random, so
// these check structure, never which windows it picks.
test.describe.configure({ timeout: 120_000 });

type Clip = {
  id: string;
  kind: string;
  layerId: string;
  startBeats: number;
  durationBeats: number;
};
type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  parameters: Record<string, number | string>;
};
type Session = {
  playheadBeats: number;
  isPlaying: boolean;
  loop: { startBeats: number; endBeats: number } | null;
  selectedClipId: string | null;
  undo: string | null;
  layers: { id: string; name: string; hidden: boolean }[];
  clips: Clip[];
  effects: Effect[];
};

const session = (page: Page) => zvid<Session>(page, "get_session");

// What an Undo has to bring back exactly.
async function arrangement(page: Page) {
  const { layers, clips, effects, loop } = await session(page);
  return JSON.stringify({ layers, clips, effects, loop });
}

async function addEffect(
  page: Page,
  effectName: string,
  target: string,
  targetId?: string,
) {
  return zvid<Effect>(page, "add_effect", { effectName, target, targetId });
}

test("the wand prunes layer, clip and Order effects, rewinds inside a loop, and undoes exactly", async ({
  page,
}) => {
  await openWithMedia(page);
  // Layer 1 with its own Exposure and an FX clip with a Colorize.
  await addEffect(page, "Exposure", "layer", "1");
  const { clip: fxClip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fx",
    layerId: "1",
    startBeats: 0,
    durationBeats: 32,
  });
  await addEffect(page, "Colorize", "clip", fxClip.id);
  // A hidden Overlay layer with a text clip, which the global Order leaves
  // out.
  const overlay = await zvid<{ id: string }>(page, "add_layer", {
    name: "Overlay",
  });
  expect(overlay.id).toBe("2");
  await zvid(page, "add_clip", {
    kind: "text",
    layerId: overlay.id,
    startBeats: 0,
    durationBeats: 32,
    text: "Overlay",
  });
  await zvid(page, "update_layer", { layerId: overlay.id, hidden: true });
  await zvid(page, "set_effect_parameter", {
    effectId: "order-global",
    key: "ExcludedLayers",
    value: overlay.id,
  });
  await addEffect(page, "Contrast", "global");
  await zvid(page, "set_loop", { startBeats: 8, endBeats: 16 });
  const before = await arrangement(page);

  await zvid(page, "play", { fromBeats: 12 });
  await expect.poll(async () => (await session(page)).isPlaying).toBe(true);
  await randomize(page);

  const after = await session(page);
  // Only the global stack outlives the old layers and clips, and the Order
  // no longer leaves out a layer that's gone.
  const global = after.effects.filter((effect) => effect.target === "global");
  expect(global.map((effect) => effect.effectName).sort()).toEqual([
    "Contrast",
    "Order",
  ]);
  expect(
    global.find((effect) => effect.effectName === "Order")?.parameters
      .ExcludedLayers,
  ).toBe("");
  expect(after.layers.map((layer) => layer.name)).toEqual([
    "Layer 1",
    "Layer 2",
    "Layer 3",
    "Audio",
  ]);
  for (const layer of after.layers) {
    const layouts = after.effects.filter(
      (effect) =>
        effect.target === "layer" &&
        effect.targetId === layer.id &&
        effect.effectName === "Layout",
    );
    expect(layouts, `${layer.name} Layouts`).toHaveLength(1);
  }
  const layerIds = new Set(after.layers.map((layer) => layer.id));
  const clipIds = new Set(after.clips.map((clip) => clip.id));
  for (const effect of after.effects) {
    if (effect.target === "layer") {
      expect(layerIds, `${effect.effectName}'s layer`).toContain(
        effect.targetId,
      );
    } else if (effect.target === "clip") {
      expect(clipIds, `${effect.effectName}'s clip`).toContain(
        effect.targetId,
      );
    }
  }
  expect(after.effects.map((effect) => effect.effectName)).not.toContain(
    "Exposure",
  );
  expect(after.effects.map((effect) => effect.effectName)).not.toContain(
    "Colorize",
  );

  // Playback stops at the start, inside the same loop, with the first
  // Layer 1 window selected.
  expect(after.isPlaying).toBe(false);
  expect(after.playheadBeats).toBe(0);
  expect(after.loop).toEqual({ startBeats: 8, endBeats: 16 });
  const selected = after.clips.find((clip) => clip.id === after.selectedClipId);
  expect(selected?.layerId).toBe(after.layers[0].id);
  expect(selected?.startBeats).toBe(0);

  // One Undo brings everything back.
  expect(after.undo).toBe("Randomize arrangement");
  await zvid(page, "undo");
  expect(await arrangement(page)).toBe(before);
});

// Waits until the autosave has written a session that mentions `text`.
async function waitForSave(page: Page, text: string) {
  await expect
    .poll(async () => (await readSavedPayload(page))?.includes(text) ?? false, {
      timeout: 10_000,
    })
    .toBe(true);
}

test("a read-only tab's wand and Ctrl/Cmd-click change nothing", async ({
  page,
  context,
}) => {
  // #1889: both report success and the wand rewinds, though nothing changed.
  test.fail(true, "https://github.com/lsegal/zvid/issues/1889");
  await openWithMedia(page);
  await waitForSave(page, "tone.wav");

  const second = await context.newPage();
  await second.goto("/");
  await second
    .getByRole("dialog", { name: "This session is open in another tab" })
    .getByRole("button", { name: "Open read-only" })
    .click();
  await expect(second.locator(".source-span")).toHaveCount(2);
  const prompt = second.getByRole("dialog", { name: "This tab is read-only" });
  await zvid(second, "set_playhead", { beats: 10 });
  const start = await session(second);
  const unchanged = async () => {
    const now = await session(second);
    return {
      layers: now.layers.map((layer) => layer.name),
      clips: now.clips.length,
      playheadBeats: now.playheadBeats,
      selectedClipId: now.selectedClipId,
    };
  };
  const expected = {
    layers: ["Layer 1"],
    clips: 0,
    playheadBeats: 10,
    selectedClipId: start.selectedClipId,
  };

  await wand(second).click();
  await expect(prompt).toBeVisible();
  await expect(statusMessage(second)).not.toHaveText(REBUILT);
  expect(await unchanged()).toEqual(expected);
  await prompt.getByRole("button", { name: "Stay read-only" }).click();
  await expect(prompt).toBeHidden();

  await second
    .locator(".source-span")
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(prompt).toBeVisible();
  await expect(statusMessage(second)).not.toHaveText(/^Added /);
  expect(await unchanged()).toEqual(expected);
});

test("the wand scrolls a scrolled timeline back to the playhead", async ({
  page,
}) => {
  // #1890: the timeline stays scrolled, with the playhead off-screen.
  test.fail(true, "https://github.com/lsegal/zvid/issues/1890");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await dropFiles(page, [VIDEO, AUDIO]);
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
  const scroller = page.locator(".timeline-scroll");
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  await expect
    .poll(async () => {
      await zoomIn.click();
      return scroller.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      );
    })
    .toBeGreaterThan(200);
  await scroller.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(200);

  await randomize(page);

  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBe(0);
  const { selectedClipId } = await session(page);
  const selected = page.locator(`.clip-card[data-clip-id="${selectedClipId}"]`);
  await expect(selected).toBeInViewport();
});
