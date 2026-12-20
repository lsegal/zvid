import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoLabel } from "./edit-menu.ts";

// Lock source tracks (#650) across every path that edits a source clip
// (#2129): the Clip panel and MIDI clip fields, mixed layer and source clip
// drags, source clip drags and trims, keys and the context menu, track
// reorder and delete, media drops and recording. While locked, each edit
// leaves the source clips as they were and adds no undo step past the lock
// itself; once unlocked, each edit works again as one undo step. The MIDI
// clip fields are the exception: they edit the clip's content, so they stay
// editable and never move the clip. The
// component tests (source-track-lock.component.test.tsx and its neighbors)
// cover the header toggle and the menus alone; this checks the whole app.
//
// Kept in Playwright for Chromium's fake camera and microphone, which the
// recording check needs.
test.use({
  viewport: { width: 1600, height: 1000 },
  permissions: ["camera", "microphone"],
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  },
});
test.describe.configure({ timeout: 90_000 });

const LOCKED = "Source tracks are locked";

type SourceClip = {
  id: string;
  sourceTrackId: string;
  startBeats: number;
  durationBeats: number;
};

type Session = {
  undo: string | null;
  layers: { id: string }[];
  clips: { id: string; layerId: string; startBeats: number }[];
  sourceTracks: { id: string; name: string }[];
  sourceClips: SourceClip[];
};

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

async function sourceClips(page: Page) {
  return (await session(page)).sourceClips;
}

async function expectUndo(page: Page, label: string | null) {
  await expect.poll(async () => (await session(page)).undo).toBe(label);
}

function lockButton(page: Page) {
  return page.getByRole("button", { name: /Lock source tracks/i });
}

async function setLocked(page: Page, locked: boolean) {
  const button = lockButton(page);
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", String(locked));
  await expectUndo(
    page,
    locked ? "Lock source tracks" : "Unlock source tracks",
  );
}

function statusBar(page: Page) {
  return page.locator(".status-bar__message");
}

// The locked edit left the source clips and tracks as `before`, added no
// undo step past the lock, and, when `notice` is set, said why in the status
// bar.
async function expectRefused(
  page: Page,
  before: Session,
  { notice = false }: { notice?: boolean } = {},
) {
  const after = await session(page);
  expect(after.sourceClips).toEqual(before.sourceClips);
  expect(after.sourceTracks).toEqual(before.sourceTracks);
  expect(after.undo).toBe("Lock source tracks");
  if (notice) {
    await expect(statusBar(page)).toContainText(LOCKED);
  }
}

function sourceClip(page: Page, id: string) {
  return page.locator(`[data-source-span-id="${id}"]`);
}

// The clip on Layer 1, not its copy in the Audio row.
function layerClip(page: Page, id: string) {
  return page.locator(
    `[data-timeline-lane-id="1"] .clip-card[data-clip-id="${id}"]`,
  );
}

function trackRows(page: Page) {
  return page.locator(".track-row--source[data-source-track-id]");
}

// A 440 Hz tone as a 16-bit mono WAV.
function toneWav(seconds: number) {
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
  return wav.toString("base64");
}

// Drops a two-second tone named `name` on `target`.
async function dropTone(page: Page, target: string, name: string) {
  const dataTransfer = await page.evaluateHandle(
    ({ name, base64 }) => {
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], name, { type: "audio/wav" }));
      return transfer;
    },
    { name, base64: toneWav(2) },
  );
  for (const type of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, type, { dataTransfer });
  }
}

// A new session with two source tracks, each holding one two-second tone
// (four beats at 120 bpm) at the start, and Layer 1 showing the first track
// over beats 0-2. Adding the layer clip also takes down the "Generate a
// sweet timeline" overlay, which would otherwise cover Layer 1.
async function openTones(page: Page) {
  await page.goto("/");
  await expect(page.locator("[data-layer-header-id]").first()).toBeVisible();
  const drop = '[aria-label="Source track drop area"]';
  await dropTone(page, drop, "tone-a.wav");
  await expect(page.locator("[data-source-span-id]")).toHaveCount(1, {
    timeout: 30_000,
  });
  // With a track in place, the new-track row below it takes the second.
  await dropTone(page, ".track-row--source-drop", "tone-b.wav");
  await expect(page.locator("[data-source-span-id]")).toHaveCount(2, {
    timeout: 30_000,
  });
  const { layers, sourceClips } = await session(page);
  const [first, second] = sourceClips;
  expect(first.sourceTrackId).not.toBe(second.sourceTrackId);
  expect(layers[0].id).toBe("1");
  const added = await zvid<{ clip: { id: string } }>(page, "add_clip", {
    kind: "media",
    layerId: layers[0].id,
    sourceClipId: first.id,
    startBeats: 0,
    durationBeats: 2,
  });
  const layer = layerClip(page, added.clip.id);
  await expect(layer).toBeVisible();
  await expect(page.getByText("Generate a sweet timeline")).toHaveCount(0);
  return { first, second, layerClipId: added.clip.id };
}

// Drags `target` by `dx` pixels from its center, holding `modifier` when set.
async function dragBy(
  page: Page,
  target: Locator,
  dx: number,
  { modifier, at = 0.5 }: { modifier?: string; at?: number } = {},
) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) {
    throw new Error("Drag target is not visible");
  }
  const x = box.x + box.width * at;
  const y = box.y + box.height / 2;
  if (modifier) {
    await page.keyboard.down(modifier);
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
  if (modifier) {
    await page.keyboard.up(modifier);
  }
}

// The pixels of one beat on the timeline, from the first tone's width.
async function beatWidth(page: Page, clip: SourceClip) {
  const box = await sourceClip(page, clip.id).boundingBox();
  if (!box) {
    throw new Error("Source clip is not visible");
  }
  return box.width / clip.durationBeats;
}

// Selects `id`, which isn't selected yet. Clicking a selected clip
// deselects it (#1482), so this clicks once.
async function selectSourceClip(page: Page, id: string) {
  const clip = sourceClip(page, id);
  await clip.click();
  await expect(clip).toHaveClass(/source-span--selected/);
}

// Selects a layer clip alone, clicking it only when it isn't selected.
async function selectLayerClip(clip: Locator) {
  const selected = /clip-card--selected/;
  if (!selected.test((await clip.getAttribute("class")) ?? "")) {
    await clip.click();
  }
  await expect(clip).toHaveClass(selected);
}

function field(page: Page, label: string) {
  return page.getByRole("button", {
    name: new RegExp(`^${label}: .*Edit value$`),
  });
}

function spinButton(page: Page, label: string) {
  return page.getByRole("spinbutton", { name: label, exact: true });
}

// Types `value` into a Clip field when it accepts typing. A field the lock
// disables can't be typed into, which refuses the edit too.
async function typeField(page: Page, label: string, value: string) {
  const button = field(page, label);
  if (await button.isDisabled()) {
    return false;
  }
  await button.click();
  const input = page.getByRole("textbox", { name: `${label} value` });
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  return true;
}

// Steps a Clip field up with the keyboard, as its spin button does.
async function stepField(page: Page, label: string) {
  const spin = spinButton(page, label);
  await spin.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  // Keys commit on release; leave the field so nothing stays pending.
  await spin.blur();
}

async function fieldValues(page: Page, labels: string[]) {
  return Promise.all(
    labels.map((label) =>
      spinButton(page, label).getAttribute("aria-valuetext"),
    ),
  );
}

test("the Clip panel's Start, Length and Offset refuse edits while locked", async ({
  page,
}) => {
  await page.goto("/?sample=1");
  const orbit = "source-span-orbit";
  await expect(sourceClip(page, orbit)).toBeVisible({ timeout: 60_000 });
  await setLocked(page, true);
  await selectSourceClip(page, orbit);
  const fields = ["Start", "Length", "Offset"];
  await expect(spinButton(page, "Start")).toBeVisible();
  const before = await session(page);
  const shown = await fieldValues(page, fields);

  // Typed values (#2128 A) and stepped ones change nothing.
  await typeField(page, "Start", "00:05:00");
  await typeField(page, "Length", "00:10:00");
  await typeField(page, "Offset", "00:02:00");
  for (const label of fields) {
    await stepField(page, label);
  }
  await expectRefused(page, before);
  expect(await fieldValues(page, fields)).toEqual(shown);
  // The panel says why.
  await expect(
    page.getByRole("status").filter({ hasText: LOCKED }).first(),
  ).toBeVisible();
  expect(await undoLabel(page)).toBe("Undo Lock source tracks");

  // Unlocked, a typed Start is one undo step.
  await setLocked(page, false);
  await expect(field(page, "Start")).toBeEnabled();
  await typeField(page, "Start", "00:05:00");
  await expect
    .poll(async () => (await sourceClips(page))[0].startBeats)
    .toBeGreaterThan(0);
  await expectUndo(page, "Set source clip start");
});

// The MIDI fields beside the Clip fields stay editable while locked, by
// design (#2128): like the piano roll's ruler, they edit the MIDI clip's
// content timeline, not where the source clip sits or how long it is.
test("a locked MIDI clip's Length, Start Marker and loop edit its content, not its place", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Samples", exact: true }).click();
  await page.getByRole("menuitem", { name: "MIDI", exact: true }).click();
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  await setLocked(page, true);
  await selectSourceClip(page, "source-bass");
  await expect(spinButton(page, "MIDI Length")).toBeVisible();
  // The clip's own fields are locked.
  for (const label of ["Start", "Length", "Offset"]) {
    await expect(field(page, label)).toBeDisabled();
  }
  const before = await session(page);

  // Each MIDI field edit is one undo step and leaves every source clip
  // where it was.
  const edits = [
    ["Loop End", "5.1.1"],
    ["Loop Start", "2.1.1"],
    ["Start Marker", "2.1.1"],
    ["MIDI Length", "6.0.0"],
  ];
  for (const [label, value] of edits) {
    const undo = (await session(page)).undo;
    expect(await typeField(page, label, value)).toBe(true);
    await expect(spinButton(page, label)).toHaveAttribute(
      "aria-valuetext",
      value,
    );
    await expect.poll(async () => (await session(page)).undo).not.toBe(undo);
    expect(await sourceClips(page)).toEqual(before.sourceClips);
  }
});

test("dragging a layer clip in a mixed selection leaves locked source clips in place", async ({
  page,
}) => {
  const { first, layerClipId } = await openTones(page);
  const beat = await beatWidth(page, first);
  await setLocked(page, true);

  // The layer clip and the source clip, together. add_clip left the layer
  // clip selected, and clicking it again would deselect it (#1482).
  const layer = layerClip(page, layerClipId);
  await selectLayerClip(layer);
  await sourceClip(page, first.id).click({ modifiers: ["Shift"] });
  await expect(sourceClip(page, first.id)).toHaveClass(/source-span--selected/);
  await expect(layer).toHaveClass(/clip-card--selected/);
  const before = await session(page);

  // A plain drag (#2128 B), a Ctrl/Cmd-drag duplicate and Cmd/Ctrl+D move or
  // copy layer clips only, never the locked source clip.
  await dragBy(page, layer, beat * 8);
  await expect.poll(() => sourceClips(page)).toEqual(before.sourceClips);
  expect((await session(page)).undo).not.toMatch(/2 clips/);
  await dragBy(page, layer, beat * 4, { modifier: "ControlOrMeta" });
  await expect.poll(() => sourceClips(page)).toEqual(before.sourceClips);
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(() => sourceClips(page)).toEqual(before.sourceClips);
  expect((await session(page)).sourceTracks).toEqual(before.sourceTracks);
  expect((await session(page)).undo).not.toMatch(/2 clips/);

  // Unlocked, the same drag moves both clips as one undo step.
  await setLocked(page, false);
  const unlocked = await session(page);
  const start = unlocked.sourceClips[0].startBeats;
  await page.keyboard.press("Escape");
  await selectLayerClip(layer);
  await sourceClip(page, first.id).click({ modifiers: ["Shift"] });
  await expect(sourceClip(page, first.id)).toHaveClass(/source-span--selected/);
  await dragBy(page, layer, beat * 4);
  await expect
    .poll(async () => (await sourceClips(page))[0].startBeats)
    .toBeGreaterThan(start);
  await expectUndo(page, "Move 2 clips");
});

test("dragging a locked source clip's body or edges is refused", async ({
  page,
}) => {
  const { first } = await openTones(page);
  const beat = await beatWidth(page, first);
  await setLocked(page, true);
  const clip = sourceClip(page, first.id);
  const before = await session(page);

  await dragBy(page, clip, beat * 4);
  await dragBy(page, clip, beat, { at: 0.01 });
  await dragBy(page, clip, -beat, { at: 0.99 });
  await expectRefused(page, before);
  // Locked clips have no trim handles.
  await expect(clip.locator(".source-span__handle")).toHaveCount(0);

  // Unlocked, moving the body is one undo step.
  await setLocked(page, false);
  await expect(clip.locator(".source-span__handle")).toHaveCount(2);
  await dragBy(page, clip, beat * 4);
  await expect
    .poll(async () => (await sourceClips(page))[0].startBeats)
    .toBeGreaterThan(0);
  await expectUndo(page, "Move source clip");
});

test("keys and the context menu refuse cutting, duplicating, splitting and deleting a locked source clip", async ({
  page,
}) => {
  const { first, second } = await openTones(page);
  await setLocked(page, true);
  await selectSourceClip(page, first.id);
  const before = await session(page);

  for (const key of ["ControlOrMeta+x", "ControlOrMeta+d", "Delete"]) {
    await page.keyboard.press(key);
    await expectRefused(page, before, { notice: true });
  }

  // Copy still works, and pasting into the locked track is refused.
  await page.keyboard.press("ControlOrMeta+c");
  await expect(statusBar(page)).toContainText(/Copied/i);
  await page.keyboard.press("ControlOrMeta+v");
  await expectRefused(page, before);

  const menu = page.getByRole("menu");
  const item = (name: string) =>
    menu.getByRole("menuitem", { name: new RegExp(`^${name}`) });
  await sourceClip(page, first.id).click({ button: "right" });
  for (const name of ["Cut", "Paste", "Duplicate", "Split", "Delete"]) {
    await expect(item(name)).toBeDisabled();
    await expect(item(name)).toHaveAttribute("title", LOCKED);
  }
  await expect(item("Copy$|Copy\\b(?! to)")).toBeEnabled();
  // Copy to layer still adds a layer clip.
  await item("Copy to layer").click();
  await page
    .getByRole("menuitem")
    .filter({ hasText: /Layer 1/ })
    .click();
  await expect
    .poll(async () => (await session(page)).clips)
    .not.toEqual(before.clips);
  expect(await sourceClips(page)).toEqual(before.sourceClips);

  // Unlocked, Delete removes the clip as one undo step.
  await setLocked(page, false);
  await page.keyboard.press("Escape");
  await selectSourceClip(page, second.id);
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await sourceClips(page)).length).toBe(1);
  await expectUndo(page, "Delete source clip");
});

test("a locked source track can't be reordered or deleted", async ({
  page,
}) => {
  await openTones(page);
  await setLocked(page, true);
  const before = await session(page);
  const rows = trackRows(page);
  const grip = rows.first().locator("[data-source-track-grip]");

  // The grip is disabled, so neither a drag nor Enter and arrows reorder.
  await expect(grip).toBeDisabled();
  await expect(grip).toHaveAttribute("title", LOCKED);
  const box = await grip.boundingBox();
  const next = await rows.nth(1).boundingBox();
  if (!box || !next) {
    throw new Error("Track rows are not visible");
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, next.y + next.height, {
    steps: 6,
  });
  await page.mouse.up();
  await grip.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expectRefused(page, before);

  // The label menu's Delete and Move down are disabled.
  await rows.first().locator(".track-label--source").click({
    button: "right",
  });
  const menu = page.getByRole("menu");
  for (const name of ["Delete", "Move down"]) {
    const item = menu.getByRole("menuitem", { name, exact: true });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAttribute("title", LOCKED);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expectRefused(page, before);

  // Unlocked, Move down reorders the tracks as one undo step.
  await setLocked(page, false);
  await expect(grip).toBeEnabled();
  await rows.first().locator(".track-label--source").click({
    button: "right",
  });
  await menu.getByRole("menuitem", { name: "Move down", exact: true }).click();
  await expect
    .poll(async () => (await session(page)).sourceTracks.map(({ id }) => id))
    .toEqual(before.sourceTracks.map(({ id }) => id).toReversed());
  await expect
    .poll(async () => (await session(page)).undo)
    .toMatch(/^Move tone-a down$/);
});

test("media dropped on a locked track lands after its last clip, and a recorded take lands where it was recorded", async ({
  page,
}) => {
  const { first } = await openTones(page);
  await setLocked(page, true);
  const before = await session(page);

  // Dropped on the first track's clip: added after it, moving nothing.
  await dropTone(page, `[data-source-span-id="${first.id}"]`, "tone-c.wav");
  await expect
    .poll(async () => (await sourceClips(page)).length)
    .toBe(before.sourceClips.length + 1);
  const dropped = await sourceClips(page);
  for (const clip of before.sourceClips) {
    expect(dropped).toContainEqual(clip);
  }
  const added = dropped.find(
    ({ id }) => !before.sourceClips.some((clip) => clip.id === id),
  );
  expect(added?.sourceTrackId).toBe(first.sourceTrackId);
  expect(added?.startBeats).toBeCloseTo(
    first.startBeats + first.durationBeats,
    3,
  );

  // A take recorded on the locked second track while playing from beat 8,
  // past every clip, lands where Record was pressed. Playback needs
  // something to play; a long fill after the layer clip keeps it running.
  await zvid(page, "add_clip", {
    kind: "fill",
    layerId: before.layers[0].id,
    startBeats: 2,
    durationBeats: 62,
  });
  await trackRows(page)
    .nth(1)
    .getByRole("button", { name: /^Arm .* for recording$/ })
    .click();
  await zvid(page, "play", { fromBeats: 8 });
  await expect
    .poll(
      async () =>
        (await zvid<{ playheadBeats: number }>(page, "get_session"))
          .playheadBeats,
    )
    .toBeGreaterThan(8);
  const record = page.locator(".transport-button--record");
  await record.click();
  await expect(record).toHaveClass(/transport-button--recording/);
  await page.waitForTimeout(1_500);
  await record.click();
  await expect(record).not.toHaveClass(/transport-button--recording/);
  await page.getByRole("button", { name: "Pause playback" }).click();
  await expect
    .poll(async () => (await sourceClips(page)).length, { timeout: 30_000 })
    .toBe(dropped.length + 1);
  const recorded = await sourceClips(page);
  for (const clip of dropped) {
    expect(recorded).toContainEqual(clip);
  }
  const take = recorded.find(
    ({ id }) => !dropped.some((clip) => clip.id === id),
  );
  expect(take?.sourceTrackId).toBe(before.sourceTracks[1].id);
  expect(take?.startBeats).toBeGreaterThan(8);
  expect(take?.startBeats).toBeLessThan(16);
});
