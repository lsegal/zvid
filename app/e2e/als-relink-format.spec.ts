import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";

// Playwright, not a unit test: it checks that a Live set opened in the
// browser, which cannot read the disk and so opens its takes offline, takes
// its canvas size and frame rate from them once they are relinked.
// media-session-format.test.ts covers how the format is chosen.

// 160×90 at 12 fps.
const TAKE = fileURLToPath(
  new URL("./fixtures/test-pattern-audio-20s.mp4", import.meta.url),
);

// One audio track playing the take from beat 4 to beat 12, with no Layers
// plugin metadata to give the canvas.
const LIVE_SET = `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12049" Creator="Ableton Live 12.0">
  <LiveSet>
    <Tracks>
      <AudioTrack Id="8">
        <Name><EffectiveName Value="Video" /></Name>
        <DeviceChain><MainSequencer><Sample><ArrangerAutomation><Events>
          <AudioClip Id="1" Time="4">
            <CurrentStart Value="4" /><CurrentEnd Value="12" />
            <Loop>
              <LoopStart Value="0" /><LoopEnd Value="8" />
              <StartRelative Value="0" /><LoopOn Value="false" />
              <HiddenLoopStart Value="0" /><HiddenLoopEnd Value="8" />
            </Loop>
            <Name Value="test-pattern-audio-20s" />
            <IsWarped Value="false" />
            <SampleRef>
              <FileRef>
                <RelativePath Value="" />
                <Path Value="/Users/me/Movies/test-pattern-audio-20s.mp4" />
              </FileRef>
              <DefaultDuration Value="960000" />
              <DefaultSampleRate Value="48000" />
            </SampleRef>
          </AudioClip>
        </Events></ArrangerAutomation></Sample></MainSequencer></DeviceChain>
      </AudioTrack>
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

function resolutionItem(page: Page) {
  return page.locator(".status-bar__item--button", { hasText: "Res" });
}

test("an imported Live set takes its canvas and frame rate from relinked takes", async ({
  page,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "zvid-als-relink-"));
  try {
    const setPath = join(folder, "video.als");
    await writeFile(setPath, gzipSync(Buffer.from(LIVE_SET, "utf8")));

    await page.goto("/");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    const choosingSession = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Open", exact: true }).click();
    await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
    await (await choosingSession).setFiles(setPath);

    // The take could not be read, so the set opens on the fallback canvas.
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
    await (await choosingMedia).setFiles(TAKE);
    await expect(offlineMedia).toContainText("All media is linked", {
      timeout: 30_000,
    });
    await page.keyboard.press("Escape");

    // The session now matches its take, and the status bar no longer says
    // the media is offline.
    await expect(resolutionItem(page)).toContainText("160x90 · 12 fps", {
      timeout: 30_000,
    });
    await expect(page.locator(".status-bar__message")).toContainText(
      "Linked 1 media file. All media is online.",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
