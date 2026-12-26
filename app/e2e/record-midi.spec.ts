import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { readSavedPayload } from "./saved-session.ts";

// Recording MIDI from the computer keyboard end to end (#2319): which notes
// land and where, keys still down when the pass ends, quantize, several
// armed tracks, undo, an empty pass, and a loop and a tempo change during a
// pass. record-midi.component.test.tsx covers the Record panel and a device's
// notes; these cover the real app's playback clock, undo history and saved
// session around them. Notes are read from the autosaved session, which is
// written once playback stops, and positions are checked against the
// playhead when each key went down rather than against fixed sleeps.
test.use({ viewport: { width: 1600, height: 1000 }, permissions: ["midi"] });
test.describe.configure({ timeout: 90_000 });

// How far a note may sit from the playhead read around its key press: the
// session's playhead is a committed copy of the clock, a frame or so behind.
const PLAYHEAD_SLACK = 0.15;

type SourceClip = {
  id: string;
  sourceTrackId: string;
  startBeats: number;
  durationBeats: number;
};

type Session = {
  bpm: number;
  playheadBeats: number;
  isPlaying: boolean;
  undo: string | null;
  sourceTracks: { id: string; name: string }[];
  sourceClips: SourceClip[];
};

type Note = { pitch: number; start: number; length: number };

type PlayheadWindow = { before: number; after: number };

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

function recordButton(page: Page) {
  return page.locator(".transport-button--record");
}

function trackRows(page: Page) {
  return page.locator(".track-row--source[data-source-track-id]");
}

function statusMessage(page: Page) {
  return page.locator(".status-bar__message");
}

async function addTrack(page: Page) {
  const count = await trackRows(page).count();
  await page
    .locator(".track-row--source-drop")
    .getByRole("button", { name: "Track", exact: true })
    .click();
  await expect(trackRows(page)).toHaveCount(count + 1);
}

async function arm(page: Page, index: number) {
  const row = trackRows(page).nth(index);
  await row
    .getByRole("button", { name: /^Arm .* for MIDI recording$/ })
    .click();
  await expect(row).toHaveClass(/track-row--armed/);
}

// Leaves nothing focused, so typed keys go to the keyboard entry.
async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
}

async function chooseQuantize(page: Page, value: string) {
  const quantize = page
    .getByRole("complementary", { name: "Media" })
    .getByRole("combobox", { name: "Quantize" });
  await quantize.click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await expect(quantize).toHaveText(value);
}

async function startRecording(page: Page) {
  await blur(page);
  await recordButton(page).click();
  await expect(recordButton(page)).toHaveClass(/transport-button--recording/);
  await expect(statusMessage(page)).toContainText("Recording MIDI on");
  await blur(page);
}

// Record again ends the pass and keeps playing.
async function toggleRecordOff(page: Page) {
  await recordButton(page).click();
  await expect(recordButton(page)).not.toHaveClass(
    /transport-button--recording/,
  );
}

async function pause(page: Page) {
  await page.getByRole("button", { name: "Pause playback" }).click();
  await expect(recordButton(page)).not.toHaveClass(
    /transport-button--recording/,
  );
  await expect.poll(async () => (await session(page)).isPlaying).toBe(false);
}

async function waitForPlayhead(page: Page, beats: number) {
  await expect
    .poll(async () => (await session(page)).playheadBeats, { timeout: 20_000 })
    .toBeGreaterThan(beats);
}

// Runs `action` and returns the playhead read just before and just after,
// which a note it starts should land between.
async function atPlayhead(
  page: Page,
  action: () => Promise<void>,
): Promise<PlayheadWindow> {
  const before = (await session(page)).playheadBeats;
  await action();
  const after = (await session(page)).playheadBeats;
  return { before, after };
}

function expectWithin(value: number | undefined, window: PlayheadWindow) {
  expect(value).toBeGreaterThanOrEqual(window.before - PLAYHEAD_SLACK);
  expect(value).toBeLessThanOrEqual(window.after + PLAYHEAD_SLACK);
}

async function press(page: Page, key: string) {
  await page.keyboard.down(key);
  await page.waitForTimeout(150);
  await page.keyboard.up(key);
}

// The autosave stores the session as a graph of nodes: an object's or an
// array's values that are one-element number arrays point at other nodes.
type SavedNode = { o?: Record<string, unknown>; a?: unknown[] };

function decodeSaved(nodes: SavedNode[], index: number): unknown {
  const node = nodes[index];
  const value = (item: unknown) =>
    Array.isArray(item) && item.length === 1 && typeof item[0] === "number"
      ? decodeSaved(nodes, item[0])
      : item;
  if (node?.o) {
    return Object.fromEntries(
      Object.entries(node.o).map(([key, item]) => [key, value(item)]),
    );
  }
  return node?.a?.map(value);
}

type SavedSpan = { id: string; notes?: Note[] };

async function savedSpans(page: Page) {
  const payload = await readSavedPayload(page);
  if (!payload) return null;
  const { nodes, present } = JSON.parse(payload) as {
    nodes: SavedNode[];
    present: number[];
  };
  const project = decodeSaved(nodes, present[0] ?? 0) as {
    sourceSpans?: SavedSpan[];
  };
  return project.sourceSpans ?? [];
}

// Each saved clip's notes by clip id, in time order, once the autosave
// holds exactly the session's source clips. Note starts are from the clip's
// start.
async function savedNotes(page: Page) {
  const ids = (await session(page)).sourceClips.map((clip) => clip.id).sort();
  let spans: SavedSpan[] = [];
  await expect
    .poll(
      async () => {
        spans = (await savedSpans(page)) ?? [];
        return spans.map((span) => span.id).sort();
      },
      { timeout: 15_000 },
    )
    .toEqual(ids);
  return new Map(
    spans.map((span) => [
      span.id,
      [...(span.notes ?? [])].sort((a, b) => a.start - b.start),
    ]),
  );
}

async function onlyClip(page: Page) {
  const { sourceClips } = await session(page);
  expect(sourceClips).toHaveLength(1);
  const [clip] = sourceClips as [SourceClip];
  return { clip, notes: (await savedNotes(page)).get(clip.id) ?? [] };
}

function noteEnd(note: Note | undefined) {
  return (note?.start ?? 0) + (note?.length ?? 0);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-layer-header-id]").first()).toBeVisible();
  await page
    .getByRole("group", { name: "MIDI input" })
    .getByRole("button", { name: "MIDI on" })
    .click();
  await page
    .getByRole("group", { name: "Media drawer" })
    .getByRole("button", { name: "Record", exact: true })
    .click();
  const drawer = page.getByRole("complementary", { name: "Media" });
  await drawer.getByRole("tab", { name: "MIDI" }).click();
  await drawer.getByRole("radio", { name: "Computer keyboard" }).check();
  await addTrack(page);
  await arm(page, 0);
});

test("records the keys' notes, and a note held across an octave shift keeps its pitch", async ({
  page,
}) => {
  await startRecording(page);
  await waitForPlayhead(page, 0.3);
  const first = await atPlayhead(page, () => page.keyboard.down("a"));
  await page.waitForTimeout(250);
  const second = await atPlayhead(page, () => page.keyboard.down("d"));
  await page.waitForTimeout(150);
  await page.keyboard.up("a");
  // Shifting the octave while D is still down leaves that note at E4.
  await page.keyboard.press("x");
  await page.waitForTimeout(150);
  await page.keyboard.up("d");
  await page.waitForTimeout(150);
  const third = await atPlayhead(page, () => press(page, "a"));
  await page.waitForTimeout(150);
  await pause(page);
  await expect(statusMessage(page)).toContainText("Recorded 1 MIDI clip.");

  const { clip, notes } = await onlyClip(page);
  expect(clip.startBeats).toBe(0);
  expect(notes.map((note) => note.pitch)).toEqual([60, 64, 72]);
  expectWithin(notes[0]?.start, first);
  expectWithin(notes[1]?.start, second);
  expectWithin(notes[2]?.start, third);
  await expect(page.locator(".source-span__midi-note")).toHaveCount(3);
});

test("a key held when playback stops ends at the clip's end", async ({
  page,
}) => {
  await startRecording(page);
  await waitForPlayhead(page, 0.3);
  const pressed = await atPlayhead(page, () => page.keyboard.down("g"));
  await page.waitForTimeout(600);
  await pause(page);
  await page.keyboard.up("g");
  await expect(statusMessage(page)).toContainText("Recorded 1 MIDI clip.");

  const { clip, notes } = await onlyClip(page);
  expect(notes.map((note) => note.pitch)).toEqual([67]);
  expectWithin(notes[0]?.start, pressed);
  expect(noteEnd(notes[0])).toBeCloseTo(clip.durationBeats, 2);
});

test("Record pressed again with a key down ends that note there, and later keys add nothing", async ({
  page,
}) => {
  await startRecording(page);
  await waitForPlayhead(page, 0.3);
  await page.keyboard.down("a");
  await page.waitForTimeout(500);
  await toggleRecordOff(page);
  await blur(page);
  // Playback runs on after the pass, and keys pressed now aren't recorded.
  await expect(
    page.getByRole("button", { name: "Pause playback" }),
  ).toBeVisible();
  await page.keyboard.up("a");
  await press(page, "d");
  await press(page, "g");
  const { playheadBeats } = await session(page);
  await pause(page);
  await expect(statusMessage(page)).toContainText("Recorded 1 MIDI clip.");

  const { clip, notes } = await onlyClip(page);
  // The clip ends where the pass did, before the keys pressed after it.
  expect(clip.durationBeats).toBeLessThan(playheadBeats);
  expect(notes.map((note) => note.pitch)).toEqual([60]);
  expect(noteEnd(notes[0])).toBeCloseTo(clip.durationBeats, 2);
});

test("quantize starts the clip on the grid at or before the playhead, and lands notes on it", async ({
  page,
}) => {
  await chooseQuantize(page, "1/4");
  await zvid(page, "set_playhead", { beats: 1.5 });
  await startRecording(page);
  await waitForPlayhead(page, 1.8);
  await press(page, "a");
  await pause(page);
  const quarter = await onlyClip(page);
  expect(quarter.clip.startBeats).toBe(1);
  expect(quarter.notes).toHaveLength(1);
  expect(Number.isInteger(quarter.notes[0]?.start)).toBe(true);

  // Triplet eighths: the grid is a third of a beat.
  await zvid(page, "undo");
  await expect.poll(async () => (await session(page)).sourceClips).toEqual([]);
  await chooseQuantize(page, "1/8T");
  await zvid(page, "set_playhead", { beats: 0.3 });
  await startRecording(page);
  await waitForPlayhead(page, 0.5);
  await press(page, "a");
  await page.waitForTimeout(170);
  await press(page, "s");
  await page.waitForTimeout(230);
  await press(page, "d");
  await pause(page);
  const triplet = await onlyClip(page);
  expect(triplet.clip.startBeats).toBe(0);
  expect(triplet.notes.map((note) => note.pitch)).toEqual([60, 62, 64]);
  for (const note of triplet.notes) {
    const thirds = note.start * 3;
    expect(Math.abs(thirds - Math.round(thirds))).toBeLessThan(1e-6);
  }
});

test("two armed tracks each get the take, and one undo removes both", async ({
  page,
}) => {
  await addTrack(page);
  await arm(page, 1);
  await startRecording(page);
  await expect(statusMessage(page)).toContainText(
    "Recording MIDI on 2 tracks.",
  );
  await waitForPlayhead(page, 0.3);
  await press(page, "a");
  await page.waitForTimeout(150);
  await press(page, "h");
  await pause(page);
  await expect(statusMessage(page)).toContainText("Recorded 2 MIDI clips.");

  const { sourceTracks, sourceClips, undo } = await session(page);
  expect(undo).toBe("Record");
  expect(sourceClips.map((clip) => clip.sourceTrackId).sort()).toEqual(
    sourceTracks.map((track) => track.id).sort(),
  );
  const saved = await savedNotes(page);
  const [one, two] = sourceClips.map((clip) => saved.get(clip.id) ?? []);
  expect(one?.map((note) => note.pitch)).toEqual([60, 69]);
  expect(two).toEqual(one);

  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  const undoItem = page.getByRole("menuitem", { name: /^Undo/ });
  await edit.click();
  await undoItem.click();
  await expect.poll(async () => (await session(page)).sourceClips).toEqual([]);
  await expect(trackRows(page)).toHaveCount(2);
  await edit.click();
  await expect(undoItem).toHaveText(/^Undo Create source track/);
  await page.keyboard.press("Escape");
});

test("a pass stopped before any note adds no clip and no undo step", async ({
  page,
}) => {
  await startRecording(page);
  await waitForPlayhead(page, 0.5);
  await pause(page);
  await expect(statusMessage(page)).toContainText(
    "Recording stopped before any notes were played.",
  );
  const { sourceClips, undo } = await session(page);
  expect(sourceClips).toEqual([]);
  expect(undo).toBe("Create source track");
  await expect(page.locator(".source-span")).toHaveCount(0);
});

test("a pass runs past the loop's end, and a tempo change keeps notes where they were played", async ({
  page,
}) => {
  await zvid(page, "set_loop", { startBeats: 0, endBeats: 2 });
  await startRecording(page);
  await waitForPlayhead(page, 2.3);
  const pastLoop = await atPlayhead(page, () => press(page, "a"));
  // At half the tempo the playhead moves half as many beats a second, and
  // later notes still land on the beat they were played at.
  await zvid(page, "update_session", { bpm: 60 });
  await expect.poll(async () => (await session(page)).bpm).toBe(60);
  await waitForPlayhead(page, (await session(page)).playheadBeats + 0.5);
  const slow = await atPlayhead(page, () => press(page, "d"));
  await pause(page);
  await expect(statusMessage(page)).toContainText("Recorded 1 MIDI clip.");

  const { clip, notes } = await onlyClip(page);
  expect(clip.startBeats).toBe(0);
  expect(notes.map((note) => note.pitch)).toEqual([60, 64]);
  expect(notes[0]?.start).toBeGreaterThan(2);
  expectWithin(notes[0]?.start, pastLoop);
  expectWithin(notes[1]?.start, slow);
  expect(clip.durationBeats).toBeGreaterThan(noteEnd(notes[1]) - 0.01);
});

// Re-recording the middle of a take keeps the take on both sides of it.
// Fails until #2318 lands; drop test.fail with that fix.
test("recording over the middle of an earlier take keeps both of its sides", async ({
  page,
}) => {
  test.fail(true, "#2318: the earlier take's left side is lost");
  await startRecording(page);
  await waitForPlayhead(page, 0.6);
  await press(page, "a");
  await waitForPlayhead(page, 3.7);
  await pause(page);
  const take = await onlyClip(page);
  const takeEnd = take.clip.startBeats + take.clip.durationBeats;
  expect(take.notes.map((note) => note.pitch)).toEqual([60]);

  await zvid(page, "set_playhead", { beats: 1 });
  await startRecording(page);
  await waitForPlayhead(page, 1.4);
  await press(page, "g");
  await waitForPlayhead(page, 2.3);
  await pause(page);

  const clips = [...(await session(page)).sourceClips].sort(
    (a, b) => a.startBeats - b.startBeats,
  );
  expect(clips).toHaveLength(3);
  const [left, middle, right] = clips as [SourceClip, SourceClip, SourceClip];
  expect(left.startBeats).toBe(0);
  expect(left.durationBeats).toBeCloseTo(1, 2);
  expect(middle.startBeats).toBe(1);
  expect(right.startBeats).toBeCloseTo(
    middle.startBeats + middle.durationBeats,
    2,
  );
  expect(right.startBeats + right.durationBeats).toBeCloseTo(takeEnd, 2);
  const saved = await savedNotes(page);
  const leftNotes = saved.get(left.id) ?? [];
  expect(leftNotes.map((note) => note.pitch)).toEqual([60]);
  expect(leftNotes[0]?.start).toBeCloseTo(take.notes[0]?.start ?? -1, 6);
  expect(saved.get(middle.id)?.map((note) => note.pitch)).toEqual([67]);
});
