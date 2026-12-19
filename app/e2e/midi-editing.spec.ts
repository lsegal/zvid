import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { readSavedPayload } from "./saved-session.ts";

// MIDI editing in the real app (#2054), on File → Open → Samples → MIDI: the
// piano roll's note keys and paste position, the MIDI clip's loop fields, the
// Drum Rack's pad samples, Add MIDI Clip, and how a tempo change keeps MIDI
// clips in beats. The unit and component tests cover each piece alone; these
// cover the timeline, undo history, playhead, session persistence and tempo
// around them.
//
// The piano roll reads Cmd or Ctrl from navigator.userAgentData, which the
// Desktop Chrome device reports as Windows on every host, so its shortcuts
// take Ctrl here even on a Mac.
test.use({ viewport: { width: 1600, height: 1000 } });
// Every test opens the MIDI sample, and some press 200 keys or reload it.
test.describe.configure({ timeout: 90_000 });

const TONE_WAV = path.join(import.meta.dirname, "fixtures", "tone.wav");

type Session = { bpm: number; undo: string | null };

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

async function expectUndo(page: Page, label: string | null) {
  await expect.poll(async () => (await session(page)).undo).toBe(label);
}

async function openMidiSample(page: Page) {
  await page.goto("/");
  await expect(page.getByText("No source media yet")).toBeVisible();
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Samples", exact: true }).click();
  await page.getByRole("menuitem", { name: "MIDI", exact: true }).click();
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
}

function sourceClip(page: Page, id: string) {
  return page.locator(`[data-source-span-id="source-${id}"]`);
}

function notes(page: Page) {
  return page.locator(".piano-roll__note");
}

function note(page: Page, label: string) {
  return notes(page).and(
    page.getByRole("button", { name: label, exact: true }),
  );
}

function selectedNotes(page: Page) {
  return page.locator('.piano-roll__note[aria-pressed="true"]');
}

// Selects a source clip so the FX panel shows its piano roll. Clicking a
// clip that is already selected deselects it (#1482), so this clicks once.
async function selectClip(page: Page, id: string) {
  await sourceClip(page, id).click();
  await expect(notes(page).first()).toBeVisible();
}

function field(page: Page, label: string) {
  return page.getByRole("button", {
    name: new RegExp(`^${label}: .*Edit value$`),
  });
}

async function expectField(page: Page, label: string, value: string) {
  await expect(field(page, label)).toHaveAccessibleName(
    `${label}: ${value}. Edit value`,
  );
}

async function typeField(page: Page, label: string, value: string) {
  await field(page, label).click();
  const input = page.getByRole("textbox", { name: `${label} value` });
  await input.fill(value);
  await input.press("Enter");
}

// Presses `key` on whatever has the focus, which is quicker than
// re-resolving a locator for every press.
async function pressTimes(page: Page, key: string, times: number) {
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.press(key);
  }
}

test("note keys edit the clip's notes, one undo step each", async ({
  page,
}) => {
  await openMidiSample(page);
  await selectClip(page, "bass");
  const clip = sourceClip(page, "bass");
  await expect(clip).toContainText("70 notes", { ignoreCase: true });
  await expect(notes(page)).toHaveCount(70);

  const first = note(page, "G1 at beat 1");
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");

  await first.press("Control+d");
  await expect(notes(page)).toHaveCount(71);
  await expect(clip).toContainText("71 notes", { ignoreCase: true });
  await expectUndo(page, "Duplicate Notes");

  await selectedNotes(page).first().press("Delete");
  await expect(notes(page)).toHaveCount(70);
  await expect(clip).toContainText("70 notes", { ignoreCase: true });
  await expectUndo(page, "Delete Note");
  // Delete removed the note, not the selected timeline clip.
  await expect(clip).toHaveCount(1);

  await zvid(page, "undo");
  await expect(notes(page)).toHaveCount(71);
  await expect(clip).toContainText("71 notes", { ignoreCase: true });
  await zvid(page, "undo");
  await expect(notes(page)).toHaveCount(70);
  await expect(clip).toContainText("70 notes", { ignoreCase: true });
  await expectUndo(page, "Open session");
});

test("arrow keys clamp a note's pitch to C1–C8 and its start to the clip", async ({
  page,
}) => {
  await openMidiSample(page);
  await selectClip(page, "lead");
  const a4 = note(page, "A4 at beat 1");
  await a4.click();
  await expect(a4).toHaveAttribute("aria-pressed", "true");

  const selected = selectedNotes(page);
  await pressTimes(page, "ArrowUp", 70);
  await expect(selected).toHaveAccessibleName("C8 at beat 1");
  await pressTimes(page, "ArrowDown", 140);
  await expect(selected).toHaveAccessibleName("C1 at beat 1");
  await expectUndo(page, "Transpose Notes");

  // At beat 1 the note can't move earlier, so nudging adds no undo step.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(selected).toHaveAccessibleName("C1 at beat 1");
  await expectUndo(page, "Transpose Notes");
});

// Paste puts the clipboard's first note at the Start marker while the
// playhead is outside the clip, and at the note the playhead sounds inside
// it, looping included.
test.describe("paste position", () => {
  async function copyFirstBassNote(page: Page) {
    await selectClip(page, "bass");
    const first = note(page, "G1 at beat 1");
    await first.click();
    await first.press("Control+c");
    return first;
  }

  async function pasteAt(page: Page, target: Locator, beats: number) {
    await zvid(page, "set_playhead", { beats });
    await target.press("Control+v");
    await expect(notes(page)).toHaveCount(71);
    await expectUndo(page, "Paste Notes");
  }

  test("outside the clip it lands at the Start marker", async ({ page }) => {
    await openMidiSample(page);
    const first = await copyFirstBassNote(page);
    await typeField(page, "Start Marker", "2.1.1");
    await expectField(page, "Start Marker", "2.1.1");
    // Bass starts at beat 8, so beat 0 is before it.
    await pasteAt(page, first, 0);
    await expect(selectedNotes(page)).toHaveAccessibleName("G1 at beat 5");
  });

  test("inside the clip it lands at the sounding position", async ({
    page,
  }) => {
    await openMidiSample(page);
    const first = await copyFirstBassNote(page);
    await typeField(page, "Start Marker", "2.1.1");
    // One beat into the clip sounds one beat past the Start marker.
    await pasteAt(page, first, 9);
    await expect(selectedNotes(page)).toHaveAccessibleName("G1 at beat 6");
  });

  test("inside a looped clip it lands at the looped position", async ({
    page,
  }) => {
    await openMidiSample(page);
    const first = await copyFirstBassNote(page);
    await page
      .locator("[data-midi-loop-fields]")
      .getByRole("button", { name: "On", exact: true })
      .click();
    await typeField(page, "Loop End", "2.1.1");
    await expectField(page, "Loop Start", "1.1.1");
    await expectField(page, "Loop End", "2.1.1");
    // Nine beats into a four-beat loop sounds its second beat.
    await pasteAt(page, first, 17);
    await expect(selectedNotes(page)).toHaveAccessibleName("G1 at beat 2");
  });
});

test("Loop Start typed at Loop End clamps to just before it", async ({
  page,
}) => {
  await openMidiSample(page);
  await selectClip(page, "bass");
  await typeField(page, "Loop End", "2.1.1");
  await expectField(page, "Loop End", "2.1.1");
  await typeField(page, "Loop Start", "2.1.1");
  await expectField(page, "Loop Start", "1.4.4");
  await expectField(page, "Loop End", "2.1.1");
});

test("a Drum Rack pad loads a sample file, and the bank resets it", async ({
  page,
}) => {
  await openMidiSample(page);
  await selectClip(page, "drums");
  const pad1 = page.getByRole("button", { name: /^Pad 1: / });
  await expect(pad1).toHaveAccessibleName("Pad 1: Kick");
  const bank = page.getByRole("button", { name: /^Bank: / });
  const startBank = await bank.getAttribute("aria-label");

  await page.getByRole("button", { name: "Pad 1 sample", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("[role^=menuitem]", { hasText: "Load file…" }).click();
  await (await chooser).setFiles(TONE_WAV);
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");
  await expectUndo(page, "Change Pads");
  await zvid(page, "undo");
  await expectUndo(page, "Import pad sample");
  await zvid(page, "redo");
  await expectUndo(page, "Change Pads");
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");

  // The sample is imported as media.
  await page.getByRole("button", { name: "Media", exact: true }).click();
  await expect(
    page
      .getByRole("complementary", { name: "Media" })
      .getByRole("option", { name: /tone/ }),
  ).toBeVisible();

  // Picking another bank clears the pad's custom sample.
  await bank.click();
  await page.locator("[role^=menuitem]", { hasText: "TR-909" }).click();
  await expect(bank).toHaveAccessibleName("Bank: TR-909");
  await expect(pad1).not.toHaveAccessibleName("Pad 1: tone.wav");
  const bank909Pad1 = await pad1.getAttribute("aria-label");

  // Undo walks back through the bank, the custom sample and the Kick; Redo
  // forward again.
  await zvid(page, "undo");
  await expect(bank).toHaveAccessibleName(startBank ?? "");
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");
  await zvid(page, "undo");
  await zvid(page, "undo");
  await expect(pad1).toHaveAccessibleName("Pad 1: Kick");
  await zvid(page, "redo");
  await zvid(page, "redo");
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");
  await zvid(page, "redo");
  await expect(pad1).toHaveAccessibleName(bank909Pad1 ?? "");
  await zvid(page, "undo");
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");

  // Wait for an autosave with exactly one redo step, which since the bank
  // change only this state (or the same state before the last redo) has, then
  // reload: the custom pad stays. The selection may come back with it, and
  // clicking a selected clip deselects it (#1482), so click Drums only when
  // it isn't selected.
  await expect
    .poll(async () => {
      const saved = await readSavedPayload(page);
      return saved
        ? (JSON.parse(saved) as { future: unknown[] }).future.length
        : 0;
    })
    .toBe(1);
  await page.reload();
  await expect(page.getByText("Media linked")).toBeVisible({
    timeout: 60_000,
  });
  const drums = sourceClip(page, "drums");
  await expect(drums).toBeVisible();
  if (
    !/source-span--selected/.test((await drums.getAttribute("class")) ?? "")
  ) {
    await drums.click();
  }
  await expect(pad1).toHaveAccessibleName("Pad 1: tone.wav");
});

type Effect = { effectName: string; target: string; targetId?: string };

async function trackStack(page: Page, sourceTrackId: string) {
  const { effects } = await zvid<{ effects: Effect[] }>(page, "get_session");
  return effects
    .filter(
      (effect) =>
        effect.target === "source-track" && effect.targetId === sourceTrackId,
    )
    .map((effect) => effect.effectName);
}

test("Add MIDI Clip on a video source track's empty space", async ({
  page,
}) => {
  await openMidiSample(page);
  const track = "source-forest";
  const lane = page.locator(
    `.track-row--source[data-source-track-id="${track}"]`,
  );
  const clips = lane.locator("[data-source-span-id]");
  await expect(clips).toHaveCount(2);
  const stackBefore = await trackStack(page, track);

  // Right-clicking inside a clip opens the clip's menu instead.
  await clips.first().click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(
    menu.locator("[role^=menuitem]", { hasText: "Duplicate" }),
  ).toHaveCount(1);
  await expect(
    menu.locator("[role^=menuitem]", { hasText: "Add MIDI Clip" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The Forest Morning clips end at beat 40; the lane is empty after them.
  const last = await clips.last().boundingBox();
  const row = await lane.boundingBox();
  if (!last || !row) {
    throw new Error("Forest Morning lane isn't laid out");
  }
  await lane.click({
    button: "right",
    position: {
      x: (last.x + last.width + row.x + row.width) / 2 - row.x,
      y: last.y + last.height / 2 - row.y,
    },
  });
  await page
    .getByRole("menu")
    .locator("[role^=menuitem]", { hasText: "Add MIDI Clip" })
    .click();

  await expect(page.getByText("Added a MIDI clip.")).toBeVisible();
  await expect(clips).toHaveCount(3);
  await expectUndo(page, "Add MIDI Clip");
  const added = lane.locator(".source-span--selected");
  await expect(added).toHaveCount(1);
  await expect(added).toContainText("MIDI", { ignoreCase: true });
  await expect
    .poll(() => trackStack(page, track))
    .toEqual([...stackBefore, "Synth", "Gain"]);
});

// A MIDI clip's length is musical, like a layer clip's, so a tempo change
// keeps its Length and MIDI Length in bars and every note still plays (#2053).
test("a tempo change keeps MIDI clips' lengths in beats", async ({ page }) => {
  await openMidiSample(page);
  await selectClip(page, "lead");
  await page
    .locator("[data-midi-loop-fields]")
    .getByRole("button", { name: "On", exact: true })
    .click();
  await expectUndo(page, "Enable Clip Loop");
  await expectField(page, "Length", "4.0.0");
  await expectField(page, "MIDI Length", "4.0.0");

  await sourceClip(page, "bass").click();
  await expectField(page, "Length", "10.0.0");
  await expectField(page, "MIDI Length", "10.0.0");

  const decrease = page.getByRole("button", { name: "Decrease tempo" });
  for (let i = 0; i < 6; i += 1) {
    await decrease.click();
  }
  await expect.poll(async () => (await session(page)).bpm).toBe(90);
  await expectField(page, "Length", "10.0.0");
  await expectField(page, "MIDI Length", "10.0.0");
  await expect(notes(page)).toHaveCount(70);

  await zvid(page, "update_session", { bpm: 60 });
  await expectField(page, "Length", "10.0.0");
  await expectField(page, "MIDI Length", "10.0.0");

  await sourceClip(page, "lead").click();
  await expectField(page, "Length", "4.0.0");
  await expectField(page, "MIDI Length", "4.0.0");
});
