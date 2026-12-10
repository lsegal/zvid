import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// The Text device's font picker in the real app (#1846): searching it,
// a font that can't be loaded, and a weight the next font lacks. Sessions
// are built through the app's control surface, window.zvid. Google Fonts are
// blocked, so nothing here depends on the network: the bundled fonts are
// served with the app, and a Google font fails to load as it would offline.
// The network-recovery check (#1844) then serves the font hosts from a local
// fixture, still without the live network.
test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Effect = {
  id: string;
  effectName: string;
  parameters: Record<string, number | string>;
};
type Session = { effects: Effect[] };

const FONT_HOSTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;

test.beforeEach(async ({ context }) => {
  await context.route(FONT_HOSTS, (route) => route.abort());
});

// A new 640 × 360 session holding a selected text clip over beats 0 to 8,
// with its playhead inside it. Returns its Text effect's id.
async function openText(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    canvasWidth: 640,
    canvasHeight: 360,
  });
  const { clip } = await zvid<{ clip: { id: string } }>(page, "add_clip", {
    kind: "text",
    layerId: "1",
    startBeats: 0,
    durationBeats: 8,
    text: "Hello",
  });
  await zvid(page, "select_clip", { clipId: clip.id });
  await zvid(page, "set_playhead", { beats: 4 });
  await expect(fontButton(page)).toBeVisible();
  const texts = (await zvid<Session>(page, "get_session")).effects.filter(
    (effect) => effect.effectName === "Text",
  );
  expect(texts).toHaveLength(1);
  return texts[0].id;
}

function device(page: Page) {
  return page.locator('.fx-chain .fx-device-panel[aria-label="Text"]');
}

function fontButton(page: Page, family?: string) {
  return device(page).getByRole("button", {
    name: family ? `Font: ${family}` : /^Font: /,
  });
}

function weight(page: Page) {
  return device(page).getByRole("combobox", { name: "Weight" });
}

async function textParameter(page: Page, effectId: string, key: string) {
  const found = (await zvid<Session>(page, "get_session")).effects.find(
    (effect) => effect.id === effectId,
  );
  return found?.parameters[key];
}

// Opens the font list and types `search` into it.
async function searchFonts(page: Page, search: string) {
  await fontButton(page).click();
  const picker = page.locator(".font-picker");
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder("Search fonts").fill(search);
  return picker;
}

async function chooseWeight(page: Page, label: string) {
  await weight(page).click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect(weight(page)).toHaveText(label);
}

async function chooseFont(page: Page, family: string) {
  const picker = await searchFonts(page, family);
  await picker.getByRole("option", { name: family, exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(fontButton(page, family)).toBeVisible();
}

// How many of the preview's pixels are lit, as the text draws them. Read
// from a screenshot so the WebGL canvas needn't keep its drawing buffer.
async function litPixels(page: Page) {
  const png = await page
    .locator(".composition-player__canvas")
    .screenshot({ animations: "disabled" });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D context");
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(
      0,
      0,
      image.width,
      image.height,
    );
    let lit = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 384) {
        lit += 1;
      }
    }
    return lit;
  }, png.toString("base64"));
}

test("searching lists a bundled match first, and offers any other name from Google Fonts", async ({
  page,
}) => {
  const effectId = await openText(page);

  const picker = await searchFonts(page, "Bebas");
  const options = picker.getByRole("option");
  await expect(options.first()).toHaveText("Bebas Neue");
  await expect(
    picker.locator("[cmdk-group-heading]").filter({ visible: true }).first(),
  ).toHaveText("Bundled");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(fontButton(page, "Bebas Neue")).toBeVisible();
  await expect
    .poll(() => textParameter(page, effectId, "FontFamily"))
    .toBe("Bebas Neue");

  const unknown = await searchFonts(page, "Zzqx Grotesque");
  await expect(
    unknown.getByRole("option", {
      name: "Use Google Font “Zzqx Grotesque”",
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(unknown).toHaveCount(0);
  // Closing the list leaves the font as it was.
  expect(await textParameter(page, effectId, "FontFamily")).toBe("Bebas Neue");
});

test("a font that can't be loaded is flagged, and the text still draws in Inter", async ({
  page,
}) => {
  const effectId = await openText(page);
  await expect.poll(() => litPixels(page)).toBeGreaterThan(200);
  const inInter = await litPixels(page);

  const picker = await searchFonts(page, "zzqx nonfont");
  await picker
    .getByRole("option", { name: "Use Google Font “zzqx nonfont”" })
    .click();
  await expect(picker).toHaveCount(0);
  await expect
    .poll(() => textParameter(page, effectId, "FontFamily"))
    .toBe("google:zzqx nonfont");
  await expect(device(page)).toContainText("Font not available: zzqx nonfont");

  // Drawn in the default font instead, so just as many pixels are lit.
  await expect
    .poll(async () => Math.abs((await litPixels(page)) - inInter) / inInter)
    .toBeLessThan(0.02);
});

test("a weight the next font lacks shows as Regular and comes back with a font that has it", async ({
  page,
}) => {
  const effectId = await openText(page);
  await expect(fontButton(page, "Inter")).toBeVisible();
  await chooseWeight(page, "Black");
  await expect
    .poll(() => textParameter(page, effectId, "FontWeight"))
    .toBe("Black");

  // Bebas Neue only has a regular weight.
  await chooseFont(page, "Bebas Neue");
  await expect(weight(page)).toHaveText("Regular");
  await weight(page).click();
  await expect(page.getByRole("option")).toHaveText(["Regular"]);
  await page.keyboard.press("Escape");
  expect(await textParameter(page, effectId, "FontWeight")).toBe("Black");

  await chooseFont(page, "Inter");
  await expect(weight(page)).toHaveText("Black");
  expect(await textParameter(page, effectId, "FontWeight")).toBe("Black");
});

test("a Google font that failed offline loads once the network is back", async ({
  page,
  context,
}) => {
  const effectId = await openText(page);
  await chooseFont(page, "Lobster");
  await expect
    .poll(() => textParameter(page, effectId, "FontFamily"))
    .toBe("google:Lobster");
  await expect(device(page)).toContainText("Font not available: Lobster");

  // The network comes back: serve the font hosts from a local fixture, a
  // stylesheet naming any font file as Lobster and a bundled font as it.
  const font = readFileSync(
    path.join(
      import.meta.dirname,
      "../node_modules/@fontsource/anton/files/anton-latin-400-normal.woff2",
    ),
  );
  const served: string[] = [];
  await context.unroute(FONT_HOSTS);
  await context.route(FONT_HOSTS, (route) => {
    const url = new URL(route.request().url());
    served.push(url.hostname);
    const cors = { "access-control-allow-origin": "*" };
    if (url.hostname === "fonts.googleapis.com") {
      return route.fulfill({
        headers: cors,
        contentType: "text/css",
        body: `@font-face { font-family: "Lobster"; src: url(https://fonts.gstatic.com/s/lobster/fixture.woff2) format("woff2"); }`,
      });
    }
    return route.fulfill({
      headers: cors,
      contentType: "font/woff2",
      body: font,
    });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await chooseFont(page, "Lobster");
  await expect(device(page)).not.toContainText("Font not available");
  expect(served).toContain("fonts.googleapis.com");
  expect(served).toContain("fonts.gstatic.com");
  expect(await textParameter(page, effectId, "FontFamily")).toBe(
    "google:Lobster",
  );
});
