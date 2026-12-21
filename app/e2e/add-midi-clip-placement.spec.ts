import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu } from "./edit-menu.ts";

// Stays in Playwright: it imports audio and right-clicks the timeline at
// pixel positions, so the pointer-to-beat mapping, snapping and the source
// track menu run together (#2235). source-clip-edits.test.ts covers the clip
// fitting alone.
//
// A 1.8 s tone at 120 BPM spans beats 0–3.6, which is off the half-beat grid
// a new session snaps to. Add MIDI Clip in the empty space after it has to
// land inside the gap and end where the next clip begins.
test.use({ viewport: { width: 1600, height: 1000 } });

const SECONDS = 1.8;
const AUDIO_END = 3.6;
const MIDI_START = 4.5;
const BAR = 4;

type SourceClip = {
  id: string;
  sourceTrackId: string;
  label: string;
  mediaId?: string;
  startBeats: number;
  durationBeats: number;
};
type Session = {
  bpm: number;
  sourceTracks: { id: string }[];
  sourceClips: SourceClip[];
};

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

// A mono 16-bit sine tone `seconds` long, as WAV bytes.
function toneWav(seconds: number) {
  const rate = 44_100;
  const samples = Math.round(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index += 1) {
    const value = Math.sin((2 * Math.PI * 440 * index) / rate) * 0.3;
    buffer.writeInt16LE(Math.round(value * 32_767), 44 + index * 2);
  }
  return buffer;
}

async function dropTone(page: Page) {
  const dataTransfer = await page.evaluateHandle((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "short.wav", { type: "audio/wav" }));
    return transfer;
  }, toneWav(SECONDS).toString("base64"));
  const target = '[data-source-track-drop-target="new-track"]';
  for (const event of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, event, { dataTransfer });
  }
}

type Track = {
  lane: Locator;
  trackId: string;
  // The page x of beat 0 and the width of one beat.
  originX: number;
  beatPx: number;
  y: number;
};

// A new session at 120 BPM with the tone at beat 0 of its own source track.
async function openWithTone(page: Page): Promise<Track> {
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
  await dropTone(page);
  const span = page.locator(".source-span");
  await expect(span).toHaveCount(1, { timeout: 30_000 });
  await expect(span).toHaveClass(/source-span--audio/, { timeout: 30_000 });
  const dismiss = page.getByRole("button", { name: /or dismiss/ });
  if (await dismiss.isVisible()) {
    await dismiss.click();
  }

  const current = await session(page);
  expect(current.bpm).toBe(120);
  expect(current.sourceClips).toHaveLength(1);
  const [audio] = current.sourceClips;
  expect(audio.startBeats).toBe(0);
  expect(audio.durationBeats).toBeCloseTo(AUDIO_END, 2);

  const trackId = audio.sourceTrackId;
  const lane = page.locator(
    `.track-row--source[data-source-track-id="${trackId}"]`,
  );
  await span.scrollIntoViewIfNeeded();
  const box = await span.boundingBox();
  if (!box) {
    throw new Error("the audio clip isn't laid out");
  }
  return {
    lane,
    trackId,
    originX: box.x,
    beatPx: box.width / audio.durationBeats,
    y: box.y + box.height / 2,
  };
}

// Right-clicks the track's empty space at `beat` and chooses Add MIDI Clip.
async function addMidiClipAt(page: Page, track: Track, beat: number) {
  const row = await track.lane.boundingBox();
  if (!row) {
    throw new Error("the source track isn't laid out");
  }
  await track.lane.click({
    button: "right",
    position: {
      x: track.originX + beat * track.beatPx - row.x,
      y: track.y - row.y,
    },
  });
  await page
    .getByRole("menu")
    .locator("[role^=menuitem]", { hasText: "Add MIDI Clip" })
    .click();
}

async function midiClips(page: Page, track: Track) {
  const { sourceClips } = await session(page);
  return sourceClips
    .filter((clip) => clip.sourceTrackId === track.trackId && !clip.mediaId)
    .sort((a, b) => a.startBeats - b.startBeats);
}

async function expectMidiClipCount(page: Page, track: Track, count: number) {
  await expect
    .poll(async () => (await midiClips(page, track)).length)
    .toBe(count);
}

// Adds the MIDI clip at 4.5 that the gap tests fill up to.
async function addNextClip(page: Page, track: Track) {
  await addMidiClipAt(page, track, MIDI_START);
  await expect(page.getByText("Added a MIDI clip.")).toBeVisible();
  await expectMidiClipCount(page, track, 1);
  // In open space a MIDI clip is one bar long.
  const [next] = await midiClips(page, track);
  expect(next.startBeats).toBeCloseTo(MIDI_START, 3);
  expect(next.durationBeats).toBeCloseTo(BAR, 3);
}

// The clip added in the gap between the audio and the clip at 4.5.
async function expectClipFillsGap(page: Page, track: Track) {
  await expectMidiClipCount(page, track, 2);
  const [gap] = await midiClips(page, track);
  expect(gap.startBeats).toBeGreaterThanOrEqual(AUDIO_END - 0.001);
  expect(gap.startBeats).toBeLessThan(MIDI_START);
  expect(gap.durationBeats).toBeGreaterThan(0);
  // It ends where the next clip begins.
  expect(gap.startBeats + gap.durationBeats).toBeCloseTo(MIDI_START, 3);
}

// #2234: snapping must not move the start into a neighboring clip.
test("Add MIDI Clip fits a gap that starts off the grid", async ({ page }) => {
  const track = await openWithTone(page);
  await addNextClip(page, track);

  // Just after the audio's end: the nearest grid line, 3.5, is inside it.
  await addMidiClipAt(page, track, 3.65);
  await expect(page.getByText("Added a MIDI clip.")).toBeVisible();
  await expectClipFillsGap(page, track);
  await undoFromMenu(page);
  await expectMidiClipCount(page, track, 1);

  // Just before the next clip: the nearest grid line, 4.5, is its start.
  await addMidiClipAt(page, track, 4.35);
  await expectClipFillsGap(page, track);
});

test("Add MIDI Clip with Snap off starts at the pointer", async ({ page }) => {
  const track = await openWithTone(page);
  await addNextClip(page, track);

  await page.getByRole("button", { name: "Snap", exact: true }).click();
  await addMidiClipAt(page, track, 3.65);
  await expectClipFillsGap(page, track);
  const [gap] = await midiClips(page, track);
  // Within a pixel of the pointer.
  expect(Math.abs(gap.startBeats - 3.65)).toBeLessThan(1 / track.beatPx);
});

test("Add MIDI Clip ends where the next clip begins", async ({ page }) => {
  const track = await openWithTone(page);
  await addNextClip(page, track);

  // Half a beat before the clip at 4.5, on the grid.
  await addMidiClipAt(page, track, 4);
  await expectMidiClipCount(page, track, 2);
  const [added] = await midiClips(page, track);
  expect(added.startBeats).toBeCloseTo(4, 3);
  expect(added.durationBeats).toBeCloseTo(0.5, 3);
});
