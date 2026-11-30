import { expect, type Page, test } from "@playwright/test";

// Playwright, not a component test: these check the timeline toolbar's BPM
// and Time Sig controls against the app's undo history, read from the Edit
// menu (#1697). Dragging the readout and the -/+ tempo steps are covered by
// TimelineToolbar.component.test.tsx, and Undo while typing a tempo by
// undo-history.spec.ts.

const ADJUST_BPM = "Undo Adjust BPM";
const CHANGE_SIGNATURE = "Undo Change time signature";

function readout(page: Page) {
  return page.getByRole("button", { name: /^Tempo \d+ BPM\. Edit value$/ });
}

function signatureField(page: Page) {
  return page.getByRole("textbox", { name: "Time signature" });
}

// The Edit menu's Undo label, without its shortcut. Closing the menu hands
// focus back to its trigger, so this waits for the menu to hide first: a
// late focus return would otherwise blur, and close, a tempo editor opened
// next.
async function undoLabel(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu").last();
  const item = menu.getByRole("menuitem", { name: /^Undo/ }).first();
  await expect(item).toBeVisible();
  const label = await item.evaluate((element) =>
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
  await expect(menu).toBeHidden();
  await expect(
    page.getByRole("menuitem", { name: "Edit", exact: true }),
  ).toBeFocused();
  return label;
}

// Opens the tempo editor from the readout with Enter, types `text` over
// the seeded value, and confirms it with Enter.
async function typeTempo(page: Page, text: string) {
  await readout(page).focus();
  await page.keyboard.press("Enter");
  const input = page.getByRole("textbox", { name: "Tempo in BPM" });
  await expect(input).toBeFocused();
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

// Types `text` into the Time signature field and confirms it with Enter.
async function typeSignature(page: Page, text: string) {
  const field = signatureField(page);
  await field.fill(text);
  await field.press("Enter");
}

async function expectTempo(page: Page, bpm: number) {
  await expect(readout(page)).toHaveText(`${bpm} BPM`);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expectTempo(page, 120);
  await expect(signatureField(page)).toHaveValue("4/4");
});

test("a typed tempo is parsed, rounded and clamped to 60–220", async ({
  page,
}) => {
  const start = await undoLabel(page);
  expect(start).not.toBe(ADJUST_BPM);

  // Text that isn't a number, and an empty field, put the tempo back.
  for (const text of ["abc", ""]) {
    await typeTempo(page, text);
    await expectTempo(page, 120);
    expect(await undoLabel(page)).toBe(start);
  }

  const cases: Array<[string, number]> = [
    ["1e3", 220],
    ["-10", 60],
    ["150bpm", 150],
    ["0", 60],
    ["219.6", 220],
    ["60.4", 60],
  ];
  for (const [text, bpm] of cases) {
    await typeTempo(page, text);
    await expectTempo(page, bpm);
  }
  expect(await undoLabel(page)).toBe(ADJUST_BPM);
});

test("the tempo steppers are disabled at the ends of the range", async ({
  page,
}) => {
  const decrease = page.getByRole("button", { name: "Decrease tempo" });
  const increase = page.getByRole("button", { name: "Increase tempo" });
  await expect(decrease).toBeEnabled();
  await expect(increase).toBeEnabled();

  await typeTempo(page, "215");
  await increase.click();
  await expectTempo(page, 220);
  await expect(increase).toBeDisabled();
  await expect(decrease).toBeEnabled();

  // A step of its own after the tempo's, so an extra tempo step would show.
  await typeSignature(page, "3/4");
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);
  // Typing the tempo it already has adds no step either.
  await typeTempo(page, "300");
  await expectTempo(page, 220);
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);

  await typeTempo(page, "65");
  await decrease.click();
  await expectTempo(page, 60);
  await expect(decrease).toBeDisabled();
  await expect(increase).toBeEnabled();
  await typeSignature(page, "4/4");
  await typeTempo(page, "-1");
  await expectTempo(page, 60);
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);

  await increase.click();
  await expectTempo(page, 65);
  await expect(decrease).toBeEnabled();
});

test("a typed time signature is validated and normalized", async ({ page }) => {
  const field = signatureField(page);
  const start = await undoLabel(page);
  expect(start).not.toBe(CHANGE_SIGNATURE);

  for (const text of ["0/4", "4/0", "100/4", "4/4/4", "4", "4:4"]) {
    await typeSignature(page, text);
    await expect(field).toHaveValue("4/4");
  }
  expect(await undoLabel(page)).toBe(start);

  const cases: Array<[string, string]> = [
    [" 3 / 6 ", "3/6"],
    ["07/05", "7/5"],
    ["99/99", "99/99"],
  ];
  for (const [text, id] of cases) {
    await typeSignature(page, text);
    await expect(field).toHaveValue(id);
  }
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);
});

test("the signature steppers follow the ladder and stop at its ends", async ({
  page,
}) => {
  const field = signatureField(page);
  const previous = page.getByRole("button", {
    name: "Previous time signature",
  });
  const next = page.getByRole("button", { name: "Next time signature" });

  await typeSignature(page, "1/1");
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();

  await typeSignature(page, "12/8");
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();

  // A custom signature past the ladder's top steps down onto it.
  await typeSignature(page, "13/4");
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(field).toHaveValue("12/8");

  // One between two rungs steps to the nearer rung.
  await typeSignature(page, "3/6");
  await next.click();
  await expect(field).toHaveValue("3/7");

  // Arrow keys step from a typed draft, or from the current signature when
  // the draft doesn't parse.
  await field.fill("5/4");
  await field.press("ArrowUp");
  await expect(field).toHaveValue("5/5");
  await field.fill("garbage");
  await field.press("ArrowDown");
  await expect(field).toHaveValue("5/4");

  // Escape drops a draft.
  await field.fill("9/8");
  await field.press("Escape");
  await expect(field).toHaveValue("5/4");

  // Clicking + over a draft applies the draft, then steps from it.
  await field.fill("6/4");
  await next.click();
  await expect(field).toHaveValue("6/5");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveValue("6/4");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveValue("5/4");
});

test("each signature change is one undo step", async ({ page }) => {
  const field = signatureField(page);
  const start = await undoLabel(page);

  await page.getByRole("button", { name: "Next time signature" }).click();
  await expect(field).toHaveValue("4/5");
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);

  await typeSignature(page, "7/8");
  await expect(field).toHaveValue("7/8");
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);

  // Global Undo, away from the field, which keeps its own text undo.
  await field.blur();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveValue("4/5");
  expect(await undoLabel(page)).toBe(CHANGE_SIGNATURE);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveValue("4/4");
  expect(await undoLabel(page)).toBe(start);
});
