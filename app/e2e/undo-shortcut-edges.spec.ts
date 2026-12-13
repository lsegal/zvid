import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { readSavedPayload } from "./saved-session.ts";

// Keyboard shortcuts and undo where the other specs don't reach (#1873):
// Undo in the middle of a drag, shortcuts while a slider has focus, the
// history cap across a reload, Undo during playback, the source-clip
// shortcuts, and tempo changes on back-to-back clips. Sessions are built and
// read through window.zvid; the keyboard and mouse drive the rest.
test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 120_000 });

type Clip = {
  id: string;
  kind: string;
  layerId: string;
  startBeats: number;
  durationBeats: number;
};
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
  redo: string | null;
  clips: Clip[];
  sourceClips: SourceClip[];
};
type Called = { ok: boolean; result?: unknown };

const session = (page: Page) => zvid<Session>(page, "get_session");

// Calls a command without throwing when it fails, as the undo counters need.
function tryCall(page: Page, command: string) {
  return page.evaluate(
    (name) =>
      (
        window as unknown as {
          zvid: { call: (name: string) => Promise<Called> };
        }
      ).zvid.call(name),
    command,
  );
}

// Undoes until the history is empty and returns how many steps it took.
async function undoAll(page: Page) {
  let steps = 0;
  while ((await tryCall(page, "undo")).ok) {
    steps += 1;
    if (steps > 500) throw new Error("undo never ran out");
  }
  return steps;
}

// A new session at 120 BPM.
async function openEmpty(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await zvid(page, "update_session", { bpm: 120 });
}

async function addClip(
  page: Page,
  kind: "fill" | "text" | "fx",
  startBeats: number,
  durationBeats: number,
) {
  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind,
    layerId: "1",
    startBeats,
    durationBeats,
    ...(kind === "fill" ? { color: "#3366ff" } : {}),
    ...(kind === "text" ? { text: "Title" } : {}),
  });
  return clip;
}

async function clipById(page: Page, id: string) {
  const clip = (await session(page)).clips.find((each) => each.id === id);
  if (!clip) throw new Error(`no clip ${id}`);
  return clip;
}

function clipCard(page: Page, id: string) {
  return page.locator(`.clip-card[data-clip-id="${id}"]`);
}

async function center(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("element is not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function status(page: Page) {
  return page.locator(".status-bar__message");
}

// Presses Undo halfway through a horizontal drag of `handle`, then keeps
// dragging and releases.
async function undoMidDrag(page: Page, handle: Locator, deltaPx: number) {
  const { x, y } = await center(handle);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaPx / 2, y, { steps: 6 });
  await page.keyboard.press("ControlOrMeta+z");
  await page.mouse.move(x + deltaPx, y, { steps: 6 });
  await page.mouse.up();
}

for (const gesture of ["move", "right-edge trim"] as const) {
  test(`Undo mid-${gesture} cancels the drag and keeps Redo`, async ({
    page,
  }) => {
    await openEmpty(page);
    const clip = await addClip(page, "fill", 0, 4);
    await zvid(page, "update_clip", { clipId: clip.id, startBeats: 4 });
    const moved = await session(page);
    const undone = moved.undo;
    expect(undone).not.toBeNull();

    const card = clipCard(page, clip.id);
    const handle =
      gesture === "move"
        ? card.locator(".clip-card__body")
        : card.locator(".clip-card__handle--end");
    await undoMidDrag(page, handle, 160);

    // Undo put the clip back at 0 and the drag added nothing after it.
    const after = await session(page);
    expect(await clipById(page, clip.id)).toMatchObject({
      startBeats: 0,
      durationBeats: 4,
    });
    expect(after.redo).toBe(undone);
    await zvid(page, "redo");
    expect(await clipById(page, clip.id)).toMatchObject({ startBeats: 4 });
  });
}

test.fixme("Undo mid knob-drag keeps the earlier edit redoable (#1871)", async ({
  page,
}) => {
  await openEmpty(page);
  const clip = await addClip(page, "fill", 0, 8);
  const beforeTempo = (await session(page)).undo;
  await zvid(page, "update_session", { bpm: 125 });
  const tempoStep = (await session(page)).undo;
  await zvid(page, "select_clip", { clipId: clip.id });

  const knob = page
    .locator('.fx-chain section[aria-label="Color"]')
    .getByRole("slider", { name: "Opacity", exact: true });
  const { x, y } = await center(knob);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 40, { steps: 6 });
  await page.keyboard.press("ControlOrMeta+z");
  await page.mouse.move(x, y + 80, { steps: 6 });
  await page.mouse.up();

  // Undo reached no further than the gesture: the tempo change is undone
  // at most, and stays redoable.
  const after = await session(page);
  if (after.bpm === 120) {
    expect(after.redo).toBe(tempoStep);
  } else {
    expect(after.bpm).toBe(125);
  }
  // The gesture is at most one step on top of the one before it.
  if (after.undo !== beforeTempo && after.undo !== tempoStep) {
    await zvid(page, "undo");
    expect([beforeTempo, tempoStep]).toContain((await session(page)).undo);
  }
});

for (const slider of ["Timeline zoom", "Preview volume"]) {
  test.fixme(`Delete, Undo and Redo act on the session with ${slider} focused (#1872)`, async ({
    page,
  }) => {
    await openEmpty(page);
    const clip = await addClip(page, "fill", 0, 4);
    await zvid(page, "select_clip", { clipId: clip.id });
    await page.getByRole("slider", { name: slider }).focus();

    await page.keyboard.press("Delete");
    await expect.poll(async () => (await session(page)).clips).toHaveLength(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await session(page)).clips).toHaveLength(1);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await session(page)).clips).toHaveLength(0);
  });
}

test("the history keeps every edit in the tab and the newest 100 across a reload", async ({
  page,
}) => {
  await openEmpty(page);
  const baseline = await undoAll(page);
  const clip = await addClip(page, "fill", 0, 1);
  for (let edit = 1; edit <= 130; edit += 1) {
    await zvid(page, "update_clip", { clipId: clip.id, startBeats: edit });
  }

  // All 130 moves and the first edit, the add, undo in this tab.
  expect(await undoAll(page)).toBe(131);
  expect((await session(page)).clips).toHaveLength(0);
  let redone = 0;
  while ((await tryCall(page, "redo")).ok) redone += 1;
  expect(redone).toBe(131 + baseline);
  expect(await clipById(page, clip.id)).toMatchObject({ startBeats: 130 });

  // Let the autosave settle so the reload restores the last edit.
  let last: string | null = null;
  await expect
    .poll(
      async () => {
        const payload = await readSavedPayload(page);
        const settled = payload?.includes('"startQ":130') && payload === last;
        last = payload;
        return settled;
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBe(true);
  await page.reload();
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await expect
    .poll(async () => (await clipById(page, clip.id)).startBeats)
    .toBe(130);

  // A reload keeps the newest 100: the oldest state left is move #30's.
  expect(await undoAll(page)).toBe(100);
  expect(await clipById(page, clip.id)).toMatchObject({ startBeats: 30 });
});

test("Undo stops playback", async ({ page }) => {
  await openEmpty(page);
  await addClip(page, "fill", 0, 64);
  await addClip(page, "text", 0, 8);
  await zvid(page, "play");
  await expect.poll(async () => (await session(page)).isPlaying).toBe(true);

  await page.locator("body").press("ControlOrMeta+z");
  await expect.poll(async () => (await session(page)).isPlaying).toBe(false);
  await expect(status(page)).toHaveText(/^Undid/);
  expect((await session(page)).clips).toHaveLength(1);
});

// A 440 Hz tone as a 16-bit mono WAV `data:` URL.
function toneWavUrl(seconds: number) {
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
  return `data:audio/wav;base64,${wav.toString("base64")}`;
}

async function sourceClips(page: Page) {
  return [...(await session(page)).sourceClips].sort(
    (a, b) => a.startBeats - b.startBeats,
  );
}

// Clicking a selected source clip deselects it, so only an unselected one
// is clicked.
async function selectSourceClip(page: Page, id: string) {
  const span = page.locator(`.source-span[data-source-span-id="${id}"]`);
  if (!/source-span--selected/.test((await span.getAttribute("class")) ?? "")) {
    await span.locator(".source-span__body").click();
  }
  await expect(span).toHaveClass(/source-span--selected/);
}

test("source-clip shortcuts duplicate, paste and cut, and ⌘E adds no step", async ({
  page,
}) => {
  await openEmpty(page);
  // Two seconds at 120 BPM is four beats.
  await zvid(page, "import_media", { url: toneWavUrl(2), name: "tone.wav" });
  await expect.poll(async () => (await sourceClips(page)).length).toBe(1);
  const [original] = await sourceClips(page);
  expect(original).toMatchObject({ startBeats: 0, durationBeats: 4 });

  // ⌘D appends a copy right after it.
  await selectSourceClip(page, original.id);
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(async () => (await sourceClips(page)).length).toBe(2);
  expect((await sourceClips(page))[1]).toMatchObject({
    sourceTrackId: original.sourceTrackId,
    startBeats: 4,
    durationBeats: 4,
  });
  expect((await session(page)).undo).toBe("Duplicate source clip");

  // ⌘C, then ⌘V at beat 2 overwrites what the copy covers there.
  await selectSourceClip(page, original.id);
  await page.keyboard.press("ControlOrMeta+c");
  await zvid(page, "set_playhead", { beats: 2 });
  await page.keyboard.press("ControlOrMeta+v");
  await expect
    .poll(async () => (await session(page)).undo)
    .toBe("Paste source clip");
  const pasted = await sourceClips(page);
  expect(
    pasted.map(({ startBeats, durationBeats }) => [startBeats, durationBeats]),
  ).toEqual([
    [0, 2],
    [2, 4],
    [6, 2],
  ]);

  // ⌘X cuts the pasted clip.
  await selectSourceClip(page, pasted[1].id);
  await page.keyboard.press("ControlOrMeta+x");
  await expect
    .poll(async () => (await session(page)).undo)
    .toBe("Cut source clip");
  expect((await sourceClips(page)).map((clip) => clip.id)).not.toContain(
    pasted[1].id,
  );

  // ⌘E never splits a source clip, even with the playhead inside it: that
  // is done from its menu, so it adds no undo step.
  const last = (await sourceClips(page)).at(-1) as SourceClip;
  await zvid(page, "set_playhead", { beats: last.startBeats + 1 });
  await selectSourceClip(page, last.id);
  const before = await session(page);
  await page.keyboard.press("ControlOrMeta+e");
  // Give a split, were there one, the time an edit takes to commit.
  await page.waitForTimeout(500);
  const after = await session(page);
  expect(after.undo).toBe(before.undo);
  expect(after.sourceClips).toEqual(before.sourceClips);
});

test.fixme("a tempo change keeps back-to-back clips contiguous (#1870)", async ({
  page,
}) => {
  await openEmpty(page);
  await addClip(page, "fill", 0, 4);
  await addClip(page, "text", 4, 4);
  await addClip(page, "fx", 8, 4);

  for (const bpm of [125, 115]) {
    await zvid(page, "update_session", { bpm });
    const clips = [...(await session(page)).clips].sort(
      (a, b) => a.startBeats - b.startBeats,
    );
    expect(clips).toHaveLength(3);
    for (let index = 1; index < clips.length; index += 1) {
      const previous = clips[index - 1];
      expect(
        previous.startBeats + previous.durationBeats,
        `${previous.kind} to ${clips[index].kind} at ${bpm} BPM`,
      ).toBeCloseTo(clips[index].startBeats, 3);
    }
  }
});
