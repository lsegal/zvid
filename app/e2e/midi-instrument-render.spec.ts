import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// What a MIDI clip sounds like in an export (#2060): which instrument plays
// it (the clip's own or the track's first enabled one), what bypass and the
// track's fx switch do, how the Clip panel's Length, Loop, Start Marker and
// Loop Start place the hits, that Split at playhead keeps the notes and the
// sound, that Granular and the Arpeggiator render the same every time, and
// that moving the clip to a track with no instrument brings a Synth with it,
// and that typing a loop field's current value adds no undo step (#2059).
// The midi-lane and midi-clip-timeline component tests cover the editing
// itself. The exported sound is the oracle: its peak level in quarter-second
// windows, which are half a beat at 120 BPM.

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 300_000 });

type Effect = {
  id: string;
  effectName: string;
  target: string;
  targetId?: string;
  enabled: boolean;
};
type SourceClip = {
  id: string;
  sourceTrackId: string;
  label: string;
  startBeats: number;
  durationBeats: number;
};
type Session = {
  layers: { id: string }[];
  sourceClips: SourceClip[];
  effects: Effect[];
  undo: string | null;
};

const BPM = 120;
const SAMPLE_RATE = 48_000;
// The exported range: 16 beats, 8 seconds, 32 windows.
const EXPORT_BEATS = 16;
const WINDOWS_PER_BEAT = 2;
// A hit's window is well above this, and silence well below it.
const LOUD = 0.05;
const QUIET = 0.005;
// Renders of the same notes differ by float rounding alone, under a millionth
// (-110 dB); a different note or grain differs by tenths.
const SAME_SOUND = 1e-4;

const session = (page: Page) => zvid<Session>(page, "get_session");

// A silent mono 16-bit WAV, as a data: URL. Importing it makes a source track
// that adds nothing to the mix.
function silentWav(seconds: number) {
  const data = Buffer.alloc(Math.round(seconds * SAMPLE_RATE) * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, data]).toString("base64")}`;
}

// Imports a silent WAV onto a new source track and returns the track's id.
async function addSourceTrack(page: Page, name: string) {
  const { sourceClips } = await zvid<{ sourceClips: SourceClip[] }>(
    page,
    "import_media",
    { url: silentWav(1), name: `${name}.wav` },
  );
  return sourceClips[0].sourceTrackId;
}

function lane(page: Page, trackId: string) {
  return page.locator(`.track-row--source[data-source-track-id="${trackId}"]`);
}

function clipCard(page: Page, clipId: string) {
  return page.locator(`[data-source-span-id="${clipId}"]`);
}

// Types `value` into one of the Clip panel's time fields.
async function setField(page: Page, label: string, value: string) {
  const panel = page.locator(".source-clip-properties");
  await panel
    .getByRole("button", { name: new RegExp(`^${label}: .*Edit value$`) })
    .click();
  const input = panel.getByRole("textbox", { name: `${label} value` });
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

function field(page: Page, label: string) {
  return page
    .locator(".source-clip-properties")
    .getByRole("spinbutton", { name: label, exact: true });
}

// Selects a source clip unless it is already selected: clicking a selected
// one deselects it (#1482).
async function selectSourceClip(page: Page, clipId: string) {
  const card = clipCard(page, clipId);
  if (
    !(await card.evaluate((element) =>
      element.classList.contains("source-span--selected"),
    ))
  ) {
    await card.click();
  }
  await expect(card).toHaveClass(/source-span--selected/);
  await expect(page.locator("[data-piano-roll-grid]")).toBeVisible();
}

// Adds a note at beat 0 of the selected MIDI clip, on `pitch`'s row.
async function addNote(page: Page, pitch: string) {
  const key = page.getByRole("button", { name: `Play ${pitch}`, exact: true });
  await key.scrollIntoViewIfNeeded();
  const row = await key.boundingBox();
  const grid = await page.locator("[data-piano-roll-grid]").boundingBox();
  if (!row || !grid) throw new Error("The piano roll is not on screen.");
  await page.mouse.click(grid.x + 4, row.y + row.height / 2);
  await expect(
    page.locator(`.piano-roll__note[aria-label="${pitch} at beat 1"]`),
  ).toBeVisible();
}

// A new session with a source track holding a MIDI clip at 1.1.1 with a C4
// at its start, and a fill on Layer 1 so the export has a picture. The track
// has the Synth that Add MIDI Clip puts on it.
async function openMidiSession(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", { bpm: BPM, fps: 10 });
  const trackId = await addSourceTrack(page, "keys");
  // Importing media sets the canvas from it. Only the sound matters, so a
  // tiny 10 fps picture keeps each export quick. VP8 exports Opus sound;
  // MP4's AAC encoder is missing from Linux Chromium.
  await zvid(page, "update_session", {
    canvasWidth: 64,
    canvasHeight: 36,
    videoCodec: "vp8",
  });
  const { layers } = await session(page);
  await zvid(page, "add_clip", {
    kind: "fill",
    layerId: layers[0].id,
    startBeats: 0,
    durationBeats: EXPORT_BEATS,
    color: "#336699",
  });

  // Right-click empty lane space, well past the WAV's source clip.
  await lane(page, trackId).click({
    button: "right",
    position: { x: 900, y: 40 },
  });
  await page.getByRole("menuitem", { name: /^Add MIDI Clip/ }).click();
  const midi = (await session(page)).sourceClips.find(
    (clip) => clip.label === "MIDI clip",
  );
  if (!midi) throw new Error("Add MIDI Clip added no clip.");
  await expect(page.locator("[data-piano-roll-grid]")).toBeVisible();
  await setField(page, "Start", "1.1.1");
  await addNote(page, "C4");
  await expect(clipCard(page, midi.id)).toContainText("MIDI · 1 note");
  return { trackId, clipId: midi.id };
}

function stack(s: Session, target: string, targetId: string) {
  return s.effects.filter(
    (effect) => effect.target === target && effect.targetId === targetId,
  );
}

async function addEffect(
  page: Page,
  effectName: string,
  target: "source-track" | "source-clip",
  targetId: string,
  index?: number,
) {
  return zvid<Effect>(page, "add_effect", {
    effectName,
    target,
    targetId,
    ...(index === undefined ? {} : { index }),
  });
}

// Bypasses a device on the FX panel with its power button, which then
// offers to enable it again.
async function bypass(page: Page, group: "layer" | "clip", name: string) {
  const device = page.locator(
    `.fx-chain .fx-device-panel[data-fx-group="${group}"][aria-label="${name}"]`,
  );
  await device.getByRole("button", { name: `Bypass ${name}` }).click();
  await expect(
    device.getByRole("button", { name: `Enable ${name}` }),
  ).toBeVisible();
}

// Exports the first EXPORT_BEATS beats into memory and decodes its sound,
// mixed to mono. An export with nothing audible has no audio stream at all
// (renderAudioMixOffline returns null), which reads as silence: null.
async function exportSamples(page: Page): Promise<number[] | null> {
  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    startBeats: 0,
    endBeats: EXPORT_BEATS,
  });
  return page.evaluate(
    async ({ blobUrl, rate }) => {
      const bytes = await (await fetch(blobUrl)).arrayBuffer();
      const context = new OfflineAudioContext(1, 1, rate);
      let audio: AudioBuffer;
      try {
        audio = await context.decodeAudioData(bytes);
      } catch {
        return null;
      }
      const mixed = new Array<number>(audio.length).fill(0);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const samples = audio.getChannelData(channel);
        for (let index = 0; index < samples.length; index++) {
          mixed[index] += samples[index];
        }
      }
      return mixed;
    },
    { blobUrl: url, rate: SAMPLE_RATE },
  );
}

// The peak level of each half-beat window of an export.
function windows(samples: number[] | null) {
  const count = EXPORT_BEATS * WINDOWS_PER_BEAT;
  if (!samples) return new Array<number>(count).fill(0);
  const size = SAMPLE_RATE / 4;
  return Array.from({ length: count }, (_, window) => {
    let peak = 0;
    const end = Math.min(samples.length, (window + 1) * size);
    for (let index = window * size; index < end; index++) {
      peak = Math.max(peak, Math.abs(samples[index]));
    }
    return peak;
  });
}

// The beats where hits start: a loud window after a much quieter one.
function hitBeats(levels: number[]) {
  const hits: number[] = [];
  levels.forEach((level, window) => {
    const before = window === 0 ? 0 : levels[window - 1];
    if (level > LOUD && before < level / 2) {
      hits.push(window / WINDOWS_PER_BEAT);
    }
  });
  return hits;
}

// Expects two exports to have the same samples, to within float rounding.
function expectSameSound(actual: number[] | null, expected: number[] | null) {
  expect(actual?.length).toBe(expected?.length);
  let difference = 0;
  expected?.forEach((sample, index) => {
    difference = Math.max(
      difference,
      Math.abs(sample - (actual?.[index] ?? 0)),
    );
  });
  expect(difference).toBeLessThan(SAME_SOUND);
}

async function exportLevels(page: Page) {
  return windows(await exportSamples(page));
}

async function expectSilent(page: Page) {
  expect(Math.max(...(await exportLevels(page)))).toBeLessThan(QUIET);
}

async function expectHits(page: Page, beats: number[]) {
  expect(hitBeats(await exportLevels(page))).toEqual(beats);
}

let pageErrors: Error[];

test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test("the clip's own instrument, else the track's first enabled one, plays a MIDI clip", async ({
  page,
}) => {
  const { trackId, clipId } = await openMidiSession(page);
  const trackStack = async () =>
    stack(await session(page), "source-track", trackId).map(
      (effect) => effect.effectName,
    );
  expect(await trackStack()).toContain("Synth");

  // The track's Synth plays the C4 at beat 0.
  await expectHits(page, [0]);

  // A Drum Rack in the clip's own stack replaces the track's Synth. C4 is
  // on none of its pads (36–51), so nothing sounds.
  const drums = await addEffect(page, "Drum Rack", "source-clip", clipId);
  await expectSilent(page);

  // A bypassed clip instrument doesn't fall back to the track's Synth.
  await bypass(page, "clip", "Drum Rack");
  await expectSilent(page);

  // With no instrument in the clip's stack, the track's first enabled one
  // plays: a Granular after a bypassed Synth.
  await zvid(page, "remove_effect", { effectId: drums.id });
  await expectHits(page, [0]);
  await bypass(page, "layer", "Synth");
  await addEffect(
    page,
    "Granular",
    "source-track",
    trackId,
    (await trackStack()).indexOf("Synth") + 1,
  );
  await expectHits(page, [0]);

  // The track's fx switch off silences the clip.
  const fxSwitch = page.getByRole("button", {
    name: "keys effects",
    exact: true,
  });
  await expect(fxSwitch).toHaveAttribute("aria-pressed", "true");
  await fxSwitch.click();
  await expect(fxSwitch).toHaveAttribute("aria-pressed", "false");
  await expectSilent(page);
});

test("Length, Start Marker and Loop Start place a looped MIDI clip's hits", async ({
  page,
}) => {
  await openMidiSession(page);
  await expect(field(page, "MIDI Length")).toHaveAttribute(
    "aria-valuetext",
    "1.0.0",
  );

  // Three bars of a one-bar loop: the note at beats 0, 4 and 8.
  await setField(page, "Length", "3.0.0");
  await expectHits(page, [0, 4, 8]);

  // Starting a beat into the loop plays the note at each loop restart.
  await setField(page, "Start Marker", "1.2.1");
  await expectHits(page, [3, 7, 11]);

  // A loop from beat 2 leaves the note, at beat 0, outside both the loop and
  // the Start Marker's first pass.
  await setField(page, "Loop Start", "1.3.1");
  await expectSilent(page);
});

test("Split at playhead keeps every note in both halves and the sound", async ({
  page,
}) => {
  const { clipId } = await openMidiSession(page);
  await setField(page, "Length", "3.0.0");
  const before = await exportLevels(page);
  expect(hitBeats(before)).toEqual([0, 4, 8]);

  await zvid(page, "set_playhead", { beats: 6 });
  await clipCard(page, clipId).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Split at playhead/ }).click();

  const halves = (await session(page)).sourceClips
    .filter((clip) => clip.label === "MIDI clip")
    .sort((a, b) => a.startBeats - b.startBeats);
  expect(halves.map((clip) => [clip.startBeats, clip.durationBeats])).toEqual([
    [0, 6],
    [6, 6],
  ]);
  for (const half of halves) {
    await expect(clipCard(page, half.id)).toContainText("MIDI · 1 note");
  }
  await selectSourceClip(page, halves[1].id);
  await expect(field(page, "Offset")).toHaveAttribute("aria-valuenow", "6");

  const after = await exportLevels(page);
  expect(hitBeats(after)).toEqual([0, 4, 8]);
  after.forEach((level, window) => {
    expect(level).toBeCloseTo(before[window], 3);
  });
});

// Granular, then an Arpeggiator after the Synth with each pattern, on the
// track playing a C major chord.
const RENDERS: [string, Record<string, string>][] = [
  ["Granular", {}],
  ["Arpeggiator", { Pattern: "Up" }],
  ["Arpeggiator", { Pattern: "Random" }],
];

for (const [instrument, parameters] of RENDERS) {
  const pattern = parameters.Pattern ? ` ${parameters.Pattern}` : "";
  test(`${instrument}${pattern} renders the same sound every time`, async ({
    page,
  }) => {
    const { trackId, clipId } = await openMidiSession(page);
    await addNote(page, "E4");
    await addNote(page, "G4");
    await expect(clipCard(page, clipId)).toContainText("MIDI · 3 notes");

    const synth = stack(await session(page), "source-track", trackId).find(
      (effect) => effect.effectName === "Synth",
    );
    if (instrument === "Granular") {
      await zvid(page, "update_effect", {
        effectId: synth?.id,
        enabled: false,
      });
    }
    const effect = await addEffect(
      page,
      instrument,
      "source-track",
      trackId,
      0,
    );
    for (const [key, value] of Object.entries(parameters)) {
      await zvid(page, "set_effect_parameter", {
        effectId: effect.id,
        key,
        value,
      });
    }

    // The same samples twice in a row, and again after moving the clip a bar
    // away and back.
    const first = await exportSamples(page);
    expect(Math.max(...windows(first))).toBeGreaterThan(LOUD);
    expectSameSound(await exportSamples(page), first);
    await selectSourceClip(page, clipId);
    await setField(page, "Start", "2.1.1");
    await setField(page, "Start", "1.1.1");
    expectSameSound(await exportSamples(page), first);
  });
}

test("a MIDI clip moved to a track with no instrument takes a Synth with it", async ({
  page,
}) => {
  const { trackId, clipId } = await openMidiSession(page);
  const target = await addSourceTrack(page, "drums");
  const names = (s: Session, id: string) =>
    stack(s, "source-track", id).map((effect) => effect.effectName);
  expect(names(await session(page), target)).not.toContain("Synth");

  const card = await clipCard(page, clipId).boundingBox();
  const row = await lane(page, target).boundingBox();
  if (!card || !row) throw new Error("The clip or lane is not on screen.");
  const x = card.x + card.width / 2;
  await page.mouse.move(x, card.y + card.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, row.y + row.height / 2, { steps: 10 });
  await page.mouse.up();

  await expect
    .poll(
      async () =>
        (await session(page)).sourceClips.find((clip) => clip.id === clipId)
          ?.sourceTrackId,
    )
    .toBe(target);
  const s = await session(page);
  expect(names(s, target)).toContain("Synth");
  expect(names(s, trackId)).toContain("Synth");
  await expectHits(page, [0]);
});

test("typing a MIDI clip's current Loop Start, Loop End or MIDI Length adds no undo step (#2059)", async ({
  page,
}) => {
  await openMidiSession(page);
  const undo = (await session(page)).undo;
  expect(undo).toBeTruthy();
  for (const [label, value] of [
    ["Loop Start", "1.1.1"],
    ["Loop End", "2.1.1"],
    ["MIDI Length", "1.0.0"],
  ]) {
    await expect(field(page, label)).toHaveAttribute("aria-valuetext", value);
    await setField(page, label, value);
    expect((await session(page)).undo).toBe(undo);
  }
});
