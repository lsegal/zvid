import { expect, type Page } from "@playwright/test";

// A 440 Hz tone as a 16-bit mono WAV, at about -13 dBFS RMS.
export function toneWav(seconds: number) {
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

// Opens a session file with File › Open › Session….
export async function openSession(page: Page, sessionPath: string) {
  await page.goto("/");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const choosingSession = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
  await (await choosingSession).setFiles(sessionPath);
}

// Opens a session file, then links its offline media with Offline Media ›
// Locate Files…, since a lone session file carries none.
export async function openSessionLocatingMedia(
  page: Page,
  sessionPath: string,
  mediaPath: string,
) {
  await openSession(page, sessionPath);

  await page.locator(".track-label__offline").click();
  const offlineMedia = page.getByRole("dialog", { name: "Offline Media" });
  const choosingMedia = page.waitForEvent("filechooser");
  await offlineMedia.getByRole("button", { name: "Locate Files…" }).click();
  await (await choosingMedia).setFiles(mediaPath);
  await expect(page.locator(".track-label__offline")).toHaveCount(0, {
    timeout: 30_000,
  });
  await page.keyboard.press("Escape");
}
