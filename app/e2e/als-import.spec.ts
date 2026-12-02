import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, type Locator, type Page, test } from "@playwright/test";

// Playwright, not a unit test: it opens Ableton Live sets through
// File › Open › Session… in the real app, so the browser's open path, the
// import notice, offline media and relinking run together (#1744). The
// parser and converter have unit tests in src/import/als and
// src/als-import.test.ts.
//
// Each set is gzip-compressed Live XML written to a temp folder by the test,
// so no binary .als is committed.
const VIDEO = new URL(
  "./fixtures/test-pattern-audio-20s.mp4",
  import.meta.url,
).pathname;
const VIDEO_NAME = "test-pattern-audio-20s.mp4";

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 90_000 });

type Clip = {
  kind: "audio" | "midi";
  start: number;
  end: number;
  /** An audio clip's sample path. */
  sample?: string;
};

type Track = { kind: "audio" | "midi"; name: string; clips: Clip[] };

function clipXml(clip: Clip, id: number) {
  const length = clip.end - clip.start;
  const loop = `<Loop>
      <LoopStart Value="0" /><LoopEnd Value="${length}" /><StartRelative Value="0" />
      <LoopOn Value="false" />
      <HiddenLoopStart Value="0" /><HiddenLoopEnd Value="${length}" />
    </Loop>`;
  if (clip.kind === "midi") {
    return `<MidiClip Id="${id}" Time="${clip.start}">
    <CurrentStart Value="${clip.start}" /><CurrentEnd Value="${clip.end}" />
    ${loop}
    <Name Value="" /><Disabled Value="false" />
  </MidiClip>`;
  }
  return `<AudioClip Id="${id}" Time="${clip.start}">
    <CurrentStart Value="${clip.start}" /><CurrentEnd Value="${clip.end}" />
    ${loop}
    <Name Value="" /><Disabled Value="false" />
    <IsWarped Value="false" /><WarpMode Value="0" />
    <SampleRef>
      <FileRef><Path Value="${clip.sample}" /><RelativePath Value="" /></FileRef>
      <DefaultDuration Value="960000" /><DefaultSampleRate Value="48000" />
    </SampleRef>
  </AudioClip>`;
}

function trackXml(track: Track, index: number) {
  const element = track.kind === "midi" ? "MidiTrack" : "AudioTrack";
  const holder = track.kind === "midi" ? "ClipTimeable" : "Sample";
  const clips = track.clips.map((clip, clipIndex) => clipXml(clip, clipIndex));
  return `<${element} Id="${index + 10}">
  <Name><EffectiveName Value="${track.name}" /></Name>
  <TrackGroupId Value="-1" />
  <DeviceChain><MainSequencer><${holder}><ArrangerAutomation><Events>
    ${clips.join("\n")}
  </Events></ArrangerAutomation></${holder}></MainSequencer></DeviceChain>
</${element}>`;
}

// A Live 12 set at 120 BPM in 4/4.
function liveSet(tracks: Track[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12049" Creator="Ableton Live 12.0.5">
  <LiveSet>
    <Tracks>${tracks.map(trackXml).join("\n")}</Tracks>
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

// One audio track whose sample is missing and one MIDI track: no video.
const NO_VIDEO_SET = liveSet([
  {
    kind: "audio",
    name: "Drums",
    clips: [
      {
        kind: "audio",
        start: 0,
        end: 4,
        sample: "/Users/nobody/Music/Samples/kick.wav",
      },
    ],
  },
  { kind: "midi", name: "Keys", clips: [{ kind: "midi", start: 4, end: 8 }] },
]);

// A set whose one video clip is an mp4 imported into Live, beside an
// audio-only track.
const VIDEO_SET = liveSet([
  {
    kind: "audio",
    name: "Video",
    clips: [
      {
        kind: "audio",
        start: 4,
        end: 12,
        sample: `/Users/nobody/Movies/${VIDEO_NAME}`,
      },
    ],
  },
  {
    kind: "audio",
    name: "Tone",
    clips: [
      {
        kind: "audio",
        start: 0,
        end: 4,
        sample: "/Users/nobody/Music/Samples/tone.wav",
      },
    ],
  },
]);

const gzip = (text: string) => gzipSync(Buffer.from(text, "utf8"));

let folder: string;

test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "zvid-als-import-"));
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function writeSet(name: string, contents: Buffer) {
  const path = join(folder, name);
  await writeFile(path, contents);
  return path;
}

async function openSession(page: Page, path: string) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
  await (await choosing).setFiles(path);
}

function notice(page: Page) {
  return page.locator(".import-notice");
}

function statusItem(page: Page, title: string) {
  return page.locator(`.status-bar__item[title^="${title}"]`);
}

function sourceTracks(page: Page) {
  return page.locator("[data-source-track-label-id]");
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
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return label;
}

// A span's start and end in quarter notes, from its inline position and
// width in pixels: `startQ * quarterPx` and `lengthQ * quarterPx`.
async function spanEdgesRatio(span: Locator) {
  return span.evaluate((element) => {
    const { left, width } = (element as HTMLElement).style;
    const start = Number.parseFloat(left);
    return start / (start + Number.parseFloat(width));
  });
}

async function openNoVideoSet(page: Page) {
  const path = await writeSet("Groove.als", gzip(NO_VIDEO_SET));
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
  await openSession(page, path);
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await expect(sourceTracks(page)).toHaveCount(2);
}

test("a set with no video imports its tracks as locked placeholders", async ({
  page,
}) => {
  await openNoVideoSet(page);

  await expect(notice(page)).toHaveClass(/import-notice--warning/);
  await expect(notice(page).locator(".import-notice__title")).toHaveText(
    "Imported Groove.als",
  );
  await expect(notice(page)).toContainText(
    "No Layers video in Groove.als. Imported 2 tracks and 2 clips as placeholders.",
  );
  await expect(notice(page)).toContainText(
    "1 media file could not be found and will open offline: kick.wav.",
  );

  // Both tracks are locked source tracks; the arrangement has only Layer 1.
  await expect(sourceTracks(page).nth(0)).toContainText("Drums");
  await expect(sourceTracks(page).nth(1)).toContainText("Keys");
  await expect(
    page.getByRole("button", { name: "Unlock source tracks" }),
  ).toHaveAttribute("aria-pressed", "true");
  const layers = page.locator("[data-layer-header-id]");
  await expect(layers).toHaveCount(1);
  await expect(layers).toContainText("Layer 1");
  await expect(statusItem(page, "Session:")).toContainText("Groove.als");

  // The audio clip spans beats 0–4 and the MIDI clip beats 4–8.
  const spans = page.locator("[data-source-span-id]");
  await expect(spans).toHaveCount(2);
  expect(await spanEdgesRatio(spans.nth(1))).toBeCloseTo(0.5, 2);

  // The import is one undoable step and has never been saved.
  expect(await undoLabel(page)).toBe("Undo Open session");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Session" }).click();
  const prompt = page.getByRole("dialog", {
    name: "Save changes to this session?",
  });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Cancel" }).click();
  await expect(sourceTracks(page)).toHaveCount(2);
});

test("a set whose sample is a video imports it offline, and relinking brings it online", async ({
  page,
}) => {
  const path = await writeSet("Clip Video.als", gzip(VIDEO_SET));
  await page.goto("/");
  await openSession(page, path);

  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await expect(notice(page).locator(".import-notice__title")).toHaveText(
    "Imported Clip Video.als",
  );
  await expect(notice(page)).toContainText("Imported 1 track and 1 clip.");
  await expect(notice(page)).not.toContainText("placeholders");
  await expect(notice(page)).toContainText(
    `1 media file could not be found and will open offline: ${VIDEO_NAME}.`,
  );

  // The audio-only track is left out.
  await expect(sourceTracks(page)).toHaveCount(1);
  await expect(sourceTracks(page)).toContainText("Video");
  await expect(page.getByText("Tone", { exact: true })).toHaveCount(0);

  // Beats 4–12 at 120 BPM in 4/4 are bar 2 to bar 4, so the span starts a
  // third of the way to its end, and it is offline.
  const span = page.locator("[data-source-span-id]");
  await expect(span).toHaveCount(1);
  expect(await spanEdgesRatio(span)).toBeCloseTo(4 / 12, 2);
  await expect(span.locator(".source-span__body small")).toHaveText(
    "offline clip",
  );
  const offlineCount = page.locator(".track-label__offline");
  await expect(offlineCount).toHaveCount(1);

  // File › Locate Offline Media… › Locate Files… links the mp4.
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menuitem", { name: /^Locate Offline Media/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Offline Media" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(VIDEO_NAME);
  const choosing = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Locate Files…" }).click();
  await (await choosing).setFiles(VIDEO);
  await expect(dialog.getByText("All media is linked ✓")).toBeVisible({
    timeout: 30_000,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await expect(span.locator(".source-span__body small")).toHaveText(
    "online",
    { timeout: 30_000 },
  );
  await expect(span.locator(".source-span__body small")).toHaveCSS(
    "text-transform",
    "uppercase",
  );
  await expect(offlineCount).toHaveCount(0);
  // Its frames are drawn once the video is decoded.
  await expect
    .poll(
      () =>
        span
          .locator(".source-span__tile, .source-span__thumb")
          .evaluateAll((tiles) =>
            tiles.some(
              (tile) =>
                (tile as HTMLElement).style.backgroundImage.startsWith("url("),
            ),
          ),
      { timeout: 30_000 },
    )
    .toBe(true);
});

test("a file that is not gzip is reported and the open session is kept", async ({
  page,
}) => {
  await openNoVideoSet(page);
  const path = await writeSet(
    "notAls.als",
    Buffer.from("<Ableton><LiveSet /></Ableton>"),
  );

  await openSession(page, path);

  const error = page.locator(".import-notice--error");
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error.locator(".import-notice__title")).toHaveText(
    "Could not open notAls.als",
  );
  await expect(error).toContainText(
    "notAls.als is not an Ableton Live set: Live sets are gzip-compressed and this file is not.",
  );
  // Nothing was imported over the previous session.
  await expect(sourceTracks(page)).toHaveCount(2);
  await expect(statusItem(page, "Session:")).toContainText("Groove.als");
  expect(await undoLabel(page)).toBe("Undo Open session");
});

test("a gzip file without an Ableton document is rejected as not a Live set", async ({
  page,
}) => {
  await openNoVideoSet(page);
  const path = await writeSet(
    "Archive.als",
    gzip('<?xml version="1.0"?><Project><Tracks /></Project>'),
  );

  await openSession(page, path);

  const error = page.locator(".import-notice--error");
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error.locator(".import-notice__title")).toHaveText(
    "Could not open Archive.als",
  );
  await expect(error).toContainText("Archive.als is not an Ableton Live set.");
  await expect(sourceTracks(page)).toHaveCount(2);
  await expect(statusItem(page, "Session:")).toContainText("Groove.als");
});

test("a Live set renamed to .lvp is detected by its contents", async ({
  page,
}) => {
  const path = await writeSet("renamed.lvp", gzip(NO_VIDEO_SET));
  await page.goto("/");
  await openSession(page, path);

  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await expect(notice(page).locator(".import-notice__title")).toHaveText(
    "Imported renamed.lvp",
  );
  await expect(notice(page)).toContainText(
    "No Layers video in renamed.lvp. Imported 2 tracks and 2 clips as placeholders.",
  );
  await expect(sourceTracks(page)).toHaveCount(2);
});

test("Export Project suggests a .zvd name for an imported set", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const probe = window as unknown as {
      suggestedNames: string[];
      showSaveFilePicker: (options: { suggestedName?: string }) => unknown;
    };
    probe.suggestedNames = [];
    probe.showSaveFilePicker = async (options) => {
      probe.suggestedNames.push(options.suggestedName ?? "");
      return {
        createWritable: async () => ({
          write: async () => {},
          close: async () => {},
        }),
      };
    };
  });
  await openNoVideoSet(page);

  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Project…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export Project" });
  await dialog.getByRole("button", { name: "Export", exact: true }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { suggestedNames: string[] }).suggestedNames,
      ),
    )
    .toEqual(["Groove.zvd"]);
});
