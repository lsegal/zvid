import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";

// Shared by the Randomize arrangement (wand) specs.
export const VIDEO = new URL(
  "./fixtures/test-pattern-audio-20s.mp4",
  import.meta.url,
);
export const AUDIO = new URL("./fixtures/tone.wav", import.meta.url);
export const REBUILT = /Rebuilt the arrangement with (\d+) randomized windows/;
export const LAYER_NAMES = ["Layer 1", "Layer 2", "Layer 3", "Audio"];

export function wand(page: Page) {
  return page.getByRole("button", { name: "Randomize arrangement" });
}

export function statusMessage(page: Page) {
  return page.locator(".status-bar__message");
}

export function statusValue(page: Page, label: string) {
  return page
    .locator(".status-bar__item", {
      has: page.locator(".status-bar__label", { hasText: label }),
    })
    .locator(".status-bar__value");
}

export function layerHeaders(page: Page) {
  return page.locator("[data-layer-header-id]");
}

// Each layer as `id:name`, top to bottom.
export function layers(page: Page) {
  return layerHeaders(page).evaluateAll((headers) =>
    headers.map(
      (header) =>
        `${header.getAttribute("data-layer-header-id")}:${header.querySelector(".track-label__select span")?.textContent ?? ""}`,
    ),
  );
}

export function wandLayers(firstId: number) {
  return LAYER_NAMES.map((name, index) => `${firstId + index}:${name}`);
}

// Drops `files` into new source tracks and waits for their source clips.
export async function dropFiles(page: Page, files: URL[]) {
  const payload = await Promise.all(
    files.map(async (file) => ({
      name: file.pathname.split("/").pop() ?? "",
      type: file.pathname.endsWith(".wav") ? "audio/wav" : "video/mp4",
      base64: (await readFile(file)).toString("base64"),
    })),
  );
  const before = await page.locator(".source-span").count();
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
  await expect(page.locator(".source-span")).toHaveCount(
    before + files.length,
    { timeout: 30_000 },
  );
}

// A new session with the 20 s test pattern and the tone in new source
// tracks, under the session's single empty Layer 1.
export async function openWithMedia(page: Page) {
  await page.goto("/");
  await expect(layerHeaders(page)).toHaveCount(1);
  await dropFiles(page, [VIDEO, AUDIO]);
  await expect.poll(() => layers(page)).toEqual(["1:Layer 1"]);
}

// Clicks the wand and returns how many windows it reports.
export async function randomize(page: Page) {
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
