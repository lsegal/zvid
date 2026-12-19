import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// MIDI editing in the real app (#2054), on File → Open → Samples → MIDI: the
// piano roll's note keys and paste position, the MIDI clip's loop fields, the
// Drum Rack's pad samples, Add MIDI Clip, and how a tempo change keeps MIDI
// clips in beats. The unit and component tests cover each piece alone; these
// cover the timeline, undo history, playhead, session persistence and tempo
// around them.
test.use({ viewport: { width: 1600, height: 1000 } });

// The piano roll reads Cmd or Ctrl from navigator.userAgentData, which the
// Desktop Chrome device reports as Windows on every host, so its shortcuts
// take Ctrl here even on a Mac.

type Session = {
  bpm: number;
  undo: string | null;
  redo: string | null;
  sourceClips: {
    id: string;
    sourceTrackId: string;
    startBeats: number;
    durationBeats: number;
  }[];
};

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
  return notes(page).and(page.getByRole("button", { name: label, exact: true }));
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
