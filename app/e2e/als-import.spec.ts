import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoLabel } from "./edit-menu.ts";

// Playwright, not a unit test: it opens Ableton Live sets through
// File › Open › Session… in the real app, so the browser's open path, the
// import notice, offline media and relinking run together (#1744). The
// parser and converter have unit tests in src/import/als and
// src/als-import.test.ts.
//
// Each set is gzip-compressed Live XML written to a temp folder by the test,
// so no binary .als is committed.
const VIDEO = new URL("./fixtures/test-pattern-audio-20s.mp4", import.meta.url)
  .pathname;
const VIDEO_NAME = "test-pattern-audio-20s.mp4";

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 90_000 });

type Clip = {
  kind: "audio" | "midi";
  start: number;
  end: number;
  /** An audio clip's sample path. */
  sample?: string;
  /** Turns the clip's content loop on with this length in beats. */
  loopLength?: number;
};

type Track = { kind: "audio" | "midi"; name: string; clips: Clip[] };

function clipXml(clip: Clip, id: number) {
  const length = clip.loopLength ?? clip.end - clip.start;
  const loop = `<Loop>
      <LoopStart Value="0" /><LoopEnd Value="${length}" /><StartRelative Value="0" />
      <LoopOn Value="${clip.loopLength !== undefined}" />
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

type SetOptions = {
  /** The tempo control's saved Manual value. */
  tempo?: number;
  /** Tempo automation as `[beat, bpm]` events, in order. */
  tempoEvents?: [number, number][];
  transport?: {
    currentTime?: number;
    loopOn?: boolean;
    loopStart?: number;
    loopLength?: number;
  };
};

// A Live 12 set in 4/4, at 120 BPM unless the options say otherwise.
function liveSet(tracks: Track[], options: SetOptions = {}) {
  const { tempo = 120, tempoEvents = [], transport = {} } = options;
  const events = tempoEvents.map(
    ([beat, bpm], index) =>
      `<FloatEvent Id="${index + 1}" Time="${beat}" Value="${bpm}" />`,
  );
  const envelopes = events.length
    ? `<AutomationEnvelopes><Envelopes>
      <AutomationEnvelope Id="0">
        <EnvelopeTarget><PointeeId Value="8" /></EnvelopeTarget>
        <Automation><Events>${events.join("")}</Events></Automation>
      </AutomationEnvelope>
    </Envelopes></AutomationEnvelopes>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12049" Creator="Ableton Live 12.0.5">
  <LiveSet>
    <Tracks>${tracks.map(trackXml).join("\n")}</Tracks>
    <MainTrack>${envelopes}<DeviceChain><Mixer>
      <Tempo><Manual Value="${tempo}" /><AutomationTarget Id="8" /></Tempo>
      <TimeSignature><Manual Value="201" /></TimeSignature>
    </Mixer></DeviceChain></MainTrack>
    <Transport>
      <CurrentTime Value="${transport.currentTime ?? 0}" />
      <LoopOn Value="${transport.loopOn ?? false}" />
      <LoopStart Value="${transport.loopStart ?? 0}" />
      <LoopLength Value="${transport.loopLength ?? 16}" />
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
  // Nothing could be probed, so the session has the fallback format.
  const resolution = statusItem(page, "Resolution:");
  await expect(resolution).toHaveText("Res1080x1920 · 30 fps");

  // File › Locate Offline Media… › Locate Files… links the mp4.
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Locate Offline Media/ }).click();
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

  await expect(span.locator(".source-span__body small")).toHaveText("online", {
    timeout: 30_000,
  });
  await expect(span.locator(".source-span__body small")).toHaveCSS(
    "text-transform",
    "uppercase",
  );
  await expect(offlineCount).toHaveCount(0);
  // The session takes the relinked video's size and frame rate (#1741).
  await expect(resolution).toHaveText("Res160x90 · 12 fps", {
    timeout: 30_000,
  });
  // Its frames are drawn once the video is decoded.
  await expect
    .poll(
      () =>
        span
          .locator(".source-span__tile, .source-span__thumb")
          .evaluateAll((tiles) =>
            tiles.some((tile) =>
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
        () =>
          (window as unknown as { suggestedNames: string[] }).suggestedNames,
      ),
    )
    .toEqual(["Groove.zvd"]);
});

// A span's start and end in seconds on the Time ruler, scaled by the pixel
// positions of the ruler's own timecode labels.
async function spanSeconds(page: Page, span: Locator) {
  const markers = await page.locator(".ruler-marker").evaluateAll((elements) =>
    elements.flatMap((element) => {
      const match = element.textContent?.match(/^(\d+):(\d+):(\d+)$/);
      if (!match) return [];
      // fps is 30 for these sets.
      const seconds =
        Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 30;
      return [
        { px: Number.parseFloat((element as HTMLElement).style.left), seconds },
      ];
    }),
  );
  const first = markers[0];
  const last = markers[markers.length - 1];
  const pxPerSecond = (last.px - first.px) / (last.seconds - first.seconds);
  const { left, width } = await span.evaluate((element) => ({
    left: Number.parseFloat((element as HTMLElement).style.left),
    width: Number.parseFloat((element as HTMLElement).style.width),
  }));
  return [left / pxPerSecond, (left + width) / pxPerSecond];
}

test("a set with tempo automation opens at its starting tempo and places clips by the automation", async ({
  page,
}) => {
  // 120 BPM until beat 16, then a step to 90. The saved Manual value is 90,
  // where the playhead last left the tempo control (#1742).
  const set = liveSet(
    [
      {
        kind: "audio",
        name: "Drums",
        clips: [
          { kind: "audio", start: 0, end: 4, sample: "/Users/nobody/kick.wav" },
          {
            kind: "audio",
            start: 16,
            end: 20,
            sample: "/Users/nobody/kick.wav",
          },
        ],
      },
    ],
    {
      tempo: 90,
      tempoEvents: [
        [-63072000, 120],
        [16, 120],
        [16, 90],
      ],
    },
  );
  await page.goto("/");
  await openSession(page, await writeSet("Tempo.als", gzip(set)));
  await expect(notice(page)).toContainText("Imported 1 track and 2 clips", {
    timeout: 30_000,
  });

  await expect(statusItem(page, "Timeline:")).toHaveText("Tempo120 BPM");

  // On the Time ruler, beats 0–4 at 120 BPM are 0–2 s, and beats 16–20 are
  // 8 s plus 4 beats at 90 BPM: 8–10.67 s.
  await page.getByRole("button", { name: "Time", exact: true }).click();
  await expect(statusItem(page, "Timeline:")).toHaveText("Time120 BPM");
  const spans = page.locator("[data-source-span-id]");
  await expect(spans).toHaveCount(2);
  const [firstStart, firstEnd] = await spanSeconds(page, spans.nth(0));
  expect(firstStart).toBeCloseTo(0, 2);
  expect(firstEnd).toBeCloseTo(2, 2);
  const [secondStart, secondEnd] = await spanSeconds(page, spans.nth(1));
  expect(secondStart).toBeCloseTo(8, 2);
  expect(secondEnd).toBeCloseTo(32 / 3, 2);
});

test("a set's loop brace sets the session length and its playhead position is kept", async ({
  page,
}) => {
  // The loop brace covers beats 0–2 and the playhead is at beat 400.
  const set = liveSet(
    [
      {
        kind: "midi",
        name: "Keys",
        clips: [{ kind: "midi", start: 0, end: 8 }],
      },
    ],
    {
      transport: {
        loopOn: true,
        loopStart: 0,
        loopLength: 2,
        currentTime: 400,
      },
    },
  );
  await page.goto("/");
  await openSession(page, await writeSet("Transport.als", gzip(set)));
  await expect(notice(page)).toContainText("Imported 1 track and 1 clip", {
    timeout: 30_000,
  });

  // Beat 400 in 4/4 is bar 101.
  await expect(
    page.locator(".status-bar__item", { hasText: /^Pos/ }),
  ).toHaveText("Pos101.1.1");

  // The session ends at the brace's end, 2 beats in, rather than after the
  // 8-beat clip.
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Session Settings…", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Session Settings" });
  const length = dialog.getByRole("group", { name: "Session length" });
  await expect(
    length.getByRole("button", { name: "Beats: 0.2.0. Edit value" }),
  ).toBeVisible();
  await expect(
    length.getByRole("button", { name: "Timecode: 00:01:00. Edit value" }),
  ).toBeVisible();
  await expect(
    length.getByText("Set: the timeline, preview and export end here."),
  ).toBeVisible();
});

test("a 0 BPM set is reported with a readable message", async ({ page }) => {
  await openNoVideoSet(page);
  const set = liveSet(
    [
      {
        kind: "midi",
        name: "Keys",
        clips: [{ kind: "midi", start: 0, end: 8 }],
      },
    ],
    { tempo: 0 },
  );

  await openSession(page, await writeSet("Zero.als", gzip(set)));

  const error = page.locator(".import-notice--error");
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error.locator(".import-notice__title")).toHaveText(
    "Could not open Zero.als",
  );
  await expect(error).toContainText(
    "Zero.als could not be read: its tempo (0 BPM) is out of range.",
  );
  // Nothing was imported over the previous session.
  await expect(sourceTracks(page)).toHaveCount(2);
  await expect(statusItem(page, "Session:")).toContainText("Groove.als");
});

test("a clip with a tiny loop is skipped with a readable message and the rest opens", async ({
  page,
}) => {
  const set = liveSet([
    {
      kind: "midi",
      name: "Keys",
      clips: [
        { kind: "midi", start: 0, end: 8, loopLength: 0.00001 },
        { kind: "midi", start: 8, end: 12 },
      ],
    },
  ]);
  await page.goto("/");
  await openSession(page, await writeSet("Tiny.als", gzip(set)));

  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".import-notice--error")).toHaveCount(0);
  await expect(notice(page).locator(".import-notice__title")).toHaveText(
    "Imported Tiny.als",
  );
  await expect(notice(page)).toContainText(
    "Imported 1 track and 1 clip as placeholders.",
  );
  await expect(notice(page)).toContainText("(loop too short to import)");
  await expect(page.locator("[data-source-span-id]")).toHaveCount(1);
});

type SourceClip = {
  id: string;
  sourceTrackId: string;
  startBeats: number;
  durationBeats: number;
};

type SessionSummary = {
  sourceTracks: { id: string; name: string }[];
  sourceClips: SourceClip[];
};

// get_session rounds each value to 1e-6, so a start and a duration can each
// be off by half of that.
const BEAT_TOLERANCE = 2e-6;

// Checks one source track's clips through get_session and on the timeline:
// each starts where the previous one ends, the last ends on the frame nearest
// `endBeat`, and no span overlaps the one before it.
async function expectContiguous(
  page: Page,
  trackName: string,
  count: number,
  endBeat: number,
  bpm: number,
) {
  const session = await zvid<SessionSummary>(page, "get_session");
  const track = session.sourceTracks.find(({ name }) => name === trackName);
  expect(track, trackName).toBeDefined();
  const clips = session.sourceClips
    .filter((clip) => clip.sourceTrackId === track?.id)
    .sort((a, b) => a.startBeats - b.startBeats);
  expect(clips).toHaveLength(count);
  expect(clips[0]?.startBeats).toBeCloseTo(0, 6);
  for (let index = 1; index < clips.length; index++) {
    const previous = clips[index - 1] as SourceClip;
    const gap =
      (clips[index] as SourceClip).startBeats -
      (previous.startBeats + previous.durationBeats);
    expect(Math.abs(gap), `${trackName} clip ${index}`).toBeLessThanOrEqual(
      BEAT_TOLERANCE,
    );
  }
  // fps is 30 for these sets.
  const framesPerBeat = (30 * 60) / bpm;
  const last = clips[clips.length - 1] as SourceClip;
  expect(
    Math.abs(
      last.startBeats +
        last.durationBeats -
        Math.round(endBeat * framesPerBeat) / framesPerBeat,
    ),
  ).toBeLessThanOrEqual(BEAT_TOLERANCE);

  const spans = [];
  for (const clip of clips) {
    const span = page.locator(`[data-source-span-id="${clip.id}"]`);
    await expect(span).toHaveCount(1);
    spans.push(
      await span.evaluate((element) => ({
        left: Number.parseFloat((element as HTMLElement).style.left),
        width: Number.parseFloat((element as HTMLElement).style.width),
      })),
    );
  }
  for (let index = 1; index < spans.length; index++) {
    const previous = spans[index - 1] as { left: number; width: number };
    expect(
      spans[index]?.left,
      `${trackName} span ${index}`,
    ).toBeGreaterThanOrEqual(previous.left + previous.width - 0.01);
  }
}

// A set at `bpm` with four back-to-back `clipBeats`-long audio clips on
// "Hits", and on "Keys" a 4-beat MIDI clip looping every beat, which unrolls
// into 4 passes. Neither tempo is a whole number of frames per beat at 30 fps.
function contiguousSet(bpm: number, clipBeats: number) {
  const sample = "/Users/nobody/Music/Samples/hit.wav";
  return liveSet(
    [
      {
        kind: "audio",
        name: "Hits",
        clips: [0, 1, 2, 3].map((index) => ({
          kind: "audio" as const,
          start: index * clipBeats,
          end: (index + 1) * clipBeats,
          sample,
        })),
      },
      {
        kind: "midi",
        name: "Keys",
        clips: [{ kind: "midi", start: 0, end: 4, loopLength: 1 }],
      },
    ],
    { tempo: bpm },
  );
}

for (const { bpm, clipBeats } of [
  { bpm: 125, clipBeats: 1 },
  { bpm: 128, clipBeats: 0.25 },
]) {
  test(`at ${bpm} BPM back-to-back clips and loop passes open contiguous and stay so after a .zvd export`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    const path = await writeSet(
      `Contiguous ${bpm}.als`,
      gzip(contiguousSet(bpm, clipBeats)),
    );
    await page.goto("/");
    await openSession(page, path);
    await expect(notice(page)).toContainText(
      "Imported 2 tracks and 5 clips as placeholders.",
      { timeout: 30_000 },
    );
    await expect(statusItem(page, "Timeline:")).toContainText(`${bpm} BPM`);
    await expectContiguous(page, "Hits", 4, 4 * clipBeats, bpm);
    await expectContiguous(page, "Keys", 4, 4, bpm);

    // Export the imported set as a .zvd and reopen it (#1827).
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Project…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Export Project" });
    await dialog
      .getByRole("checkbox", { name: "Include media files" })
      .setChecked(false);
    const downloading = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Export", exact: true }).click();
    const download = await downloading;
    const saved = await writeSet(
      `Contiguous ${bpm}.zvd`,
      await readFile(await download.path()),
    );

    await page.goto("/");
    await openSession(page, saved);
    await expect(statusItem(page, "Session:")).toContainText(
      `Contiguous ${bpm}.zvd`,
      { timeout: 30_000 },
    );
    await expect(page.locator("[data-source-span-id]")).toHaveCount(8);
    await expectContiguous(page, "Hits", 4, 4 * clipBeats, bpm);
    await expectContiguous(page, "Keys", 4, 4, bpm);
  });
}
