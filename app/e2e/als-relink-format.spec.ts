import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";

// Playwright, not a unit test: it checks that a Live set opened in the
// browser, which cannot read the disk and so opens its takes offline, takes
// its canvas size and frame rate from them once they are relinked, and says
// so when they differ in size. media-session-format.test.ts covers how the
// format is chosen.

// 160×90 at 12 fps, 20 s.
const TAKE = fileURLToPath(
  new URL("./fixtures/test-pattern-audio-20s.mp4", import.meta.url),
);
// 320×180 at 24 fps, 3 s. Live sets take only MP4 and QuickTime video.
const WIDE_TAKE = fileURLToPath(
  new URL("./fixtures/test-pattern-320x180.mp4", import.meta.url),
);

// One audio track per take, each playing it from beat 4 for two beats, with
// no Layers plugin metadata to give the canvas.
function liveSet(files: string[]) {
  const tracks = files.map((file, index) => {
    const name = file.split("/").pop() ?? file;
    return `
      <AudioTrack Id="${8 + index}">
        <Name><EffectiveName Value="Video ${index + 1}" /></Name>
        <DeviceChain><MainSequencer><Sample><ArrangerAutomation><Events>
          <AudioClip Id="${1 + index}" Time="4">
            <CurrentStart Value="4" /><CurrentEnd Value="6" />
            <Loop>
              <LoopStart Value="0" /><LoopEnd Value="2" />
              <StartRelative Value="0" /><LoopOn Value="false" />
              <HiddenLoopStart Value="0" /><HiddenLoopEnd Value="2" />
            </Loop>
            <Name Value="${name.replace(/\.[^.]+$/, "")}" />
            <IsWarped Value="false" />
            <SampleRef>
              <FileRef>
                <RelativePath Value="" />
                <Path Value="/Users/me/Movies/${name}" />
              </FileRef>
              <DefaultDuration Value="144000" />
              <DefaultSampleRate Value="48000" />
            </SampleRef>
          </AudioClip>
        </Events></ArrangerAutomation></Sample></MainSequencer></DeviceChain>
      </AudioTrack>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12049" Creator="Ableton Live 12.0">
  <LiveSet>
    <Tracks>${tracks.join("")}
    </Tracks>
    <MainTrack><DeviceChain><Mixer>
      <Tempo><Manual Value="120" /></Tempo>
      <TimeSignature><Manual Value="201" /></TimeSignature>
    </Mixer></DeviceChain></MainTrack>
    <Transport>
      <CurrentTime Value="0" /><LoopOn Value="false" />
      <LoopStart Value="0" /><LoopLength Value="16" />
    </Transport>
  </LiveSet>
</Ableton>`;
}

function resolutionItem(page: Page) {
  return page.locator(".status-bar__item--button", { hasText: "Res" });
}

// Opens a Live set of `files` in the browser, which opens its takes
// offline on the fallback canvas, then relinks them all.
async function openAndRelink(page: Page, folder: string, files: string[]) {
  const setPath = join(folder, "video.als");
  await writeFile(setPath, gzipSync(Buffer.from(liveSet(files), "utf8")));

  await page.goto("/");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const choosingSession = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
  await (await choosingSession).setFiles(setPath);

  // The takes could not be read, so the set opens on the fallback canvas.
  await expect(page.getByText("will open offline")).toBeVisible();
  await expect(resolutionItem(page)).toContainText("1080x1920 · 30 fps");

  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menuitem", { name: /^Locate Offline Media/ })
    .first()
    .click();
  const offlineMedia = page.getByRole("dialog", { name: "Offline Media" });
  const choosingMedia = page.waitForEvent("filechooser");
  await offlineMedia.getByRole("button", { name: "Locate Files…" }).click();
  await (await choosingMedia).setFiles(files);
  await expect(offlineMedia).toContainText("All media is linked", {
    timeout: 30_000,
  });
  await page.keyboard.press("Escape");
}

test("an imported Live set takes its canvas and frame rate from relinked takes", async ({
  page,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "zvid-als-relink-"));
  try {
    await openAndRelink(page, folder, [TAKE]);

    // The session now matches its take, and the status bar no longer says
    // the media is offline, with no note on sizes for a single take.
    await expect(resolutionItem(page)).toContainText("160x90 · 12 fps", {
      timeout: 30_000,
    });
    const message = page.locator(".status-bar__message");
    await expect(message).toHaveText(
      "Linked 1 media file. All media is online.",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("relinked takes of mixed sizes say which size the canvas took", async ({
  page,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "zvid-als-relink-"));
  try {
    await openAndRelink(page, folder, [TAKE, WIDE_TAKE]);

    // On a tie the first take's size wins, as at import.
    await expect(resolutionItem(page)).toContainText("160x90", {
      timeout: 30_000,
    });
    await expect(page.locator(".status-bar__message")).toHaveText(
      "Linked 2 media files. All media is online. 1 recording was 160×90, 1 was 320×180; canvas set to 160×90.",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
