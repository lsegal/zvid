import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// Playwright regressions for the musical timeline (#1899): tempo and time
// signature changes while playing, positions in signatures whose beat isn't
// a power-of-two note, and the Time Sig field's commit rules. Typed values,
// the steppers' ends and the ladder are in tempo-time-signature.spec.ts.

type Session = {
  bpm: number;
  timeSignature: string;
  playheadBeats: number;
  isPlaying: boolean;
  loop: { startBeats: number; endBeats: number } | null;
  clips: Array<{ id: string; startBeats: number; durationBeats: number }>;
};

function session(page: Page) {
  return zvid<Session>(page, "get_session");
}

async function playhead(page: Page) {
  return (await session(page)).playheadBeats;
}

function signatureField(page: Page) {
  return page.getByRole("textbox", { name: "Time signature" });
}

function tempoReadout(page: Page) {
  return page.getByRole("button", { name: /^Tempo \d+ BPM\. Edit value$/ });
}

async function addFill(page: Page, startBeats: number, durationBeats: number) {
  await zvid(page, "add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats,
    durationBeats,
  });
}

async function typeSignature(page: Page, text: string) {
  const field = signatureField(page);
  await field.fill(text);
  await field.press("Enter");
}

async function typeTempo(page: Page, text: string) {
  await tempoReadout(page).focus();
  await page.keyboard.press("Enter");
  const input = page.getByRole("textbox", { name: "Tempo in BPM" });
  await expect(input).toBeFocused();
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

// Plays from `fromBeats` and waits until the playhead has moved on from it.
async function playFrom(page: Page, fromBeats: number) {
  await zvid(page, "play", { fromBeats });
  await expect.poll(() => playhead(page)).toBeGreaterThan(fromBeats + 1);
}

// Runs `change` mid-playback and checks the playhead didn't move back, then
// that playback carries on from there.
async function expectPositionKept(page: Page, change: () => Promise<void>) {
  const before = await playhead(page);
  await change();
  const after = await playhead(page);
  expect(after).toBeGreaterThanOrEqual(before);
  const state = await session(page);
  expect(state.isPlaying).toBe(true);
  await expect.poll(() => playhead(page)).toBeGreaterThan(after + 0.5);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(tempoReadout(page)).toHaveText("120 BPM");
  await expect(signatureField(page)).toHaveValue("4/4");
});

test.describe("tempo changes during playback", () => {
  // Fails until #1897: each tempo change rewinds to where Play was pressed.
  test.fail();

  test("keep the playhead's position and keep playing", async ({ page }) => {
    await addFill(page, 0, 64);
    await playFrom(page, 8);

    await expectPositionKept(page, () =>
      page.getByRole("button", { name: "Increase tempo" }).click(),
    );
    await expect(tempoReadout(page)).toHaveText("125 BPM");
    await expectPositionKept(page, () =>
      page.getByRole("button", { name: "Decrease tempo" }).click(),
    );
    await expect(tempoReadout(page)).toHaveText("120 BPM");
    await expectPositionKept(page, () => typeTempo(page, "90"));
    await expect(tempoReadout(page)).toHaveText("90 BPM");
    await expectPositionKept(page, async () => {
      await zvid(page, "update_session", { bpm: 150 });
    });
  });
});

test("a tempo change inside a loop keeps it wrapping between in and out", async ({
  page,
}) => {
  await addFill(page, 0, 32);
  await zvid(page, "set_loop", { startBeats: 8, endBeats: 12 });
  await playFrom(page, 8);
  await page.getByRole("button", { name: "Increase tempo" }).click();
  await expect(tempoReadout(page)).toHaveText("125 BPM");

  // 4 beats at 125 BPM is under 2 s, so 3 s of samples see at least a wrap.
  const samples: number[] = [];
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    samples.push(await playhead(page));
    await page.waitForTimeout(100);
  }
  for (const beats of samples) {
    expect(beats).toBeGreaterThanOrEqual(8);
    expect(beats).toBeLessThanOrEqual(12);
  }
  expect(samples.some((beats, index) => beats < samples[index - 1])).toBe(true);
  expect((await session(page)).isPlaying).toBe(true);
});

test("a time signature change during playback keeps the position", async ({
  page,
}) => {
  await addFill(page, 0, 64);
  await playFrom(page, 8);

  await expectPositionKept(page, () =>
    page.getByRole("button", { name: "Next time signature" }).click(),
  );
  await expect(signatureField(page)).toHaveValue("4/5");
  await expectPositionKept(page, () => typeSignature(page, "7/8"));
  await expect(signatureField(page)).toHaveValue("7/8");
});

// The playhead's toolbar readout, the status bar's Pos and the start of
// the clip card that starts at the playhead all read `label`.
async function expectPositionLabels(page: Page, label: string) {
  await expect(
    page.getByRole("button", { name: "Swap time mode" }).locator("strong"),
  ).toHaveText(label);
  await expect(
    page.locator(".status-bar__item", { hasText: /^Pos/ }),
  ).toHaveText(`Pos${label}`);
  await expect(page.locator(".clip-card .clip-card__meta")).toHaveText(
    new RegExp(`^${label.replaceAll(".", "\\.")} /`),
  );
}

test.describe("positions on beats in /3, /5 and /7 signatures", () => {
  // Fails until #1898: exact beats read one sixteenth early.
  test.fail();

  test("4/5 reads 2.2.1 at beat 4, in the Export dialog too", async ({
    page,
  }) => {
    await addFill(page, 4, 4);
    await typeSignature(page, "4/5");
    await expect(signatureField(page)).toHaveValue("4/5");
    await zvid(page, "set_playhead", { beats: 4 });
    await expectPositionLabels(page, "2.2.1");

    await page.getByRole("button", { name: "Export", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator('[data-export-readout="position"]')).toHaveText(
      /^2\.2\.1 · /,
    );
    await expect(dialog.locator('[data-export-readout="in"]')).toHaveText(
      /^2\.2\.1 · /,
    );
    await expect(dialog.locator('[data-export-readout="out"]')).toHaveText(
      /^3\.3\.1 · /,
    );
  });

  for (const [signature, beats, label] of [
    ["3/3", 16 / 3, "2.2.1"],
    ["7/5", 8, "2.4.1"],
  ] as const) {
    test(`${signature} reads ${label} at beat ${beats.toFixed(3)}`, async ({
      page,
    }) => {
      await addFill(page, beats, 4);
      await typeSignature(page, signature);
      await expect(signatureField(page)).toHaveValue(signature);
      await zvid(page, "set_playhead", { beats });
      await expectPositionLabels(page, label);
    });
  }
});

test("signature changes leave clips, the loop and the playhead in place in beats", async ({
  page,
}) => {
  await addFill(page, 8, 4);
  await zvid(page, "set_loop", { startBeats: 4, endBeats: 8 });
  await zvid(page, "set_playhead", { beats: 6 });
  const before = await session(page);
  expect(before.clips).toHaveLength(1);
  expect(before.clips[0]).toMatchObject({ startBeats: 8, durationBeats: 4 });
  expect(before.loop).toEqual({ startBeats: 4, endBeats: 8 });
  expect(before.playheadBeats).toBe(6);

  for (const signature of ["7/8", "3/3", "5/1", "13/16", "1/99"]) {
    await typeSignature(page, signature);
    await expect(signatureField(page)).toHaveValue(signature);
    const after = await session(page);
    expect(after.timeSignature).toBe(signature);
    expect(after.clips).toEqual(before.clips);
    expect(after.loop).toEqual(before.loop);
    expect(after.playheadBeats).toBe(before.playheadBeats);
  }
});

test("the Time Sig field commits on blur and Tab and reverts on Escape", async ({
  page,
}) => {
  const field = signatureField(page);

  // Blurring by clicking elsewhere applies the draft.
  await field.fill("5/4");
  await page.getByText("Time Sig", { exact: true }).click();
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue("5/4");
  expect((await session(page)).timeSignature).toBe("5/4");

  await field.fill("6/8");
  await field.press("Tab");
  await expect(field).toHaveValue("6/8");
  expect((await session(page)).timeSignature).toBe("6/8");

  await field.fill("7/4");
  await field.press("Escape");
  await expect(field).toHaveValue("6/8");
  await field.blur();
  expect((await session(page)).timeSignature).toBe("6/8");

  // Rejected text puts the current signature back.
  for (const text of ["0/4", "4/4/4", "４/４"]) {
    await typeSignature(page, text);
    await expect(field).toHaveValue("6/8");
  }
  expect((await session(page)).timeSignature).toBe("6/8");

  await typeSignature(page, "3 / 4");
  await expect(field).toHaveValue("3/4");
  expect((await session(page)).timeSignature).toBe("3/4");
});

test("a custom signature past the ladder's top only steps down", async ({
  page,
}) => {
  const field = signatureField(page);
  const next = page.getByRole("button", { name: "Next time signature" });

  await typeSignature(page, "13/16");
  await expect(next).toBeDisabled();
  await field.press("ArrowDown");
  await expect(field).toHaveValue("12/8");

  await typeSignature(page, "12/9");
  await expect(next).toBeDisabled();
  await field.press("ArrowUp");
  await expect(field).toHaveValue("12/9");
  expect((await session(page)).timeSignature).toBe("12/9");
});

test("re-entering the current signature adds no undo step", async ({
  page,
}) => {
  const field = signatureField(page);
  for (let index = 0; index < 3; index += 1) {
    await typeSignature(page, "3/4");
    await expect(field).toHaveValue("3/4");
  }
  await field.blur();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveValue("4/4");
  expect((await session(page)).timeSignature).toBe("4/4");
});
