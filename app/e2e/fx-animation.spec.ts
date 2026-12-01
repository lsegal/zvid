// Needs the whole app: sessions opened from a .zvd, the Edit menu's
// history, the device context menu, and the autosave a reload restores.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { addEffect } from "../src/fx/stack/ops.ts";
import type { SessionEffect } from "../src/fx/stack/types.ts";
import { writeProjectArchive } from "../src/project-archive.ts";
import type { ProjectSession } from "../src/session.ts";

// The FX Animation section (#1730) in the running app: malformed animation
// settings in an opened session load clamped, typed knob values clamp, and
// the section's settings survive Sync, the Animation toggle, Undo,
// Duplicate and a reload. Its rendering is covered in
// FxAnimationPanel.component.test.tsx.

test.use({ viewport: { width: 1280, height: 800 } });

// A session with one layer per entry, each holding a Layout and a Pixelate
// carrying that entry as its saved `animation`, malformed or not.
async function animationArchive(animations: unknown[]) {
  const ids = animations.map((_, index) => String(index + 1));
  let effects: SessionEffect[] = [];
  for (const id of ids) {
    effects = addEffect(effects, id, "Layout");
    effects = addEffect(effects, id, "Pixelate");
  }
  const project: ProjectSession = {
    mainTracks: ids.map((id) => ({ id, name: `Layer ${id}`, colorIndex: -1 })),
    effects: effects.map(({ parameters, animation, ...effect }) => ({
      ...effect,
      parameters: Object.fromEntries(
        parameters.map(({ key, value, numericValue }) => [
          key,
          typeof numericValue === "number"
            ? { floatValue: numericValue }
            : { stringValue: value },
        ]),
      ),
      ...(effect.effectName === "Pixelate"
        ? {
            animation: animations[
              Number(effect.trackId) - 1
            ] as typeof animation,
          }
        : {}),
    })),
    clipContentEffects: true,
    audioGainDefaulted: true,
  };
  const blob = await writeProjectArchive({ project, media: [] });
  return Buffer.from(await blob.arrayBuffer());
}

// Opens a session built by animationArchive with File › Open › Session…,
// and selects Layer 1.
async function openSession(page: Page, animations: unknown[]) {
  const buffer = await animationArchive(animations);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "Session…", exact: true }).click();
  await (await choosing).setFiles({
    name: "Animation.zvd",
    mimeType: "application/gzip",
    buffer,
  });
  await selectLayer(page, "1");
}

async function selectLayer(page: Page, id: string) {
  await page.locator(`[data-layer-header-id="${id}"]`).click();
  await expect(device(page)).toHaveCount(1);
}

// The selected layer's Pixelate device, and its Animation section.
function device(page: Page) {
  return page.locator(
    '.fx-panel section.fx-device-panel[aria-label="Pixelate"]',
  );
}

function section(page: Page) {
  return page.locator(
    '.fx-panel section.fx-animation-panel[aria-label="Pixelate animation"]',
  );
}

function knob(scope: Locator, label: string) {
  return scope.getByRole("slider", { name: label, exact: true });
}

function segment(scope: Locator, legend: string, option: string) {
  return scope
    .locator("fieldset.fx-segmented")
    .filter({ has: scope.page().locator("legend", { hasText: legend }) })
    .getByRole("button", { name: option, exact: true });
}

function select(scope: Locator, label: string) {
  return scope.getByRole("combobox", { name: label, exact: true });
}

function toggle(page: Page) {
  return device(page).locator(".fx-device-panel__animate");
}

// Types `value` into a knob's value editor, as a double-click opens it.
async function typeValue(scope: Locator, label: string, value: string) {
  await scope
    .getByRole("button", { name: new RegExp(`^${label}: .*Edit value$`) })
    .dblclick();
  const input = scope.getByRole("textbox", { name: `${label} value` });
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

async function pickOption(scope: Locator, label: string, option: string) {
  await select(scope, label).click();
  await scope.page().getByRole("option", { name: option, exact: true }).click();
  await expect(select(scope, label)).toHaveText(option);
}

// The Edit menu's Undo and Redo labels, without their shortcuts.
async function historyLabels(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu").last();
  const read = (name: RegExp) =>
    menu
      .getByRole("menuitem", { name })
      .first()
      .evaluate((element) =>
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
  const labels = { undo: await read(/^Undo/), redo: await read(/^Redo/) };
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return labels;
}

async function expectUndo(page: Page, label: string) {
  await expect.poll(async () => (await historyLabels(page)).undo).toBe(label);
}

// The autosaved session, as the reload restores it.
function readSavedPayload(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open("zvid-workspace");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("sessions")) {
            database.close();
            resolve(null);
            return;
          }
          const get = database
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .get("current");
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            database.close();
            resolve(
              (get.result as { payload?: string } | undefined)?.payload ?? null,
            );
          };
        };
      }),
  );
}

// The saved Pixelate animations, once the autosave includes `ready`.
async function savedAnimations(
  page: Page,
  ready: (animations: Record<string, unknown>[]) => boolean,
) {
  let animations: Record<string, unknown>[] = [];
  await expect
    .poll(
      async () => {
        const payload = await readSavedPayload(page);
        animations = payload ? findAnimations(savedPresent(payload)) : [];
        return ready(animations);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return animations;
}

// The saved session's present state. The payload stores each object once
// in a node table, as `{ a: [...] }` or `{ o: {...} }`, and refers to it
// as `[id]`.
function savedPresent(payload: string) {
  const { nodes, present } = JSON.parse(payload) as {
    nodes: ({ a: unknown[] } | { o: Record<string, unknown> })[];
    present: unknown;
  };
  const decode = (child: unknown): unknown => {
    if (!Array.isArray(child)) {
      return child;
    }
    const node = nodes[child[0] as number];
    return "a" in node
      ? node.a.map(decode)
      : Object.fromEntries(
          Object.entries(node.o).map(([key, value]) => [key, decode(value)]),
        );
  };
  return decode(present);
}

// Every Pixelate effect's `animation` in a saved state.
function findAnimations(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap(findAnimations);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const record = value as Record<string, unknown>;
  if (record.effectName === "Pixelate" && record.animation) {
    return [record.animation as Record<string, unknown>];
  }
  return Object.values(record).flatMap(findAnimations);
}

const LFO = {
  shape: "Sine",
  sync: false,
  rate: 1,
  syncRate: "1/8",
  depth: 0.5,
  phase: 0,
  parameters: ["_NumPixels"],
};

const lfoAnimation = (lfo: Record<string, unknown> = {}) => ({
  enabled: true,
  mode: "lfo",
  clip: { motionIn: "Ease Out", motionOut: "Ease In", timing: "Normal" },
  lfo: { ...LFO, ...lfo },
});

let pageErrors: Error[];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.goto("/");
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test("malformed animation settings in an opened session load clamped", async ({
  page,
}) => {
  // Four layers and a wait for the autosave.
  test.slow();
  await openSession(page, [
    lfoAnimation({
      rate: 0,
      depth: 999,
      phase: -30,
      shape: "bogus",
      syncRate: "1/3",
      sync: "yes",
      parameters: ["_NumPixels", "_NumPixels", 5, null],
    }),
    lfoAnimation({ rate: 1e9, depth: -1e9, phase: 1e9 }),
    {
      enabled: true,
      mode: "reactive",
      clip: {},
      reactive: {
        motion: "Single",
        timing: "Normal",
        reactivity: 5,
        amplitude: -50,
        parameters: [7, "_NumPixels", "_NumPixels"],
        version: 2,
      },
    },
    { ...lfoAnimation(), enabled: "true" },
  ]);

  // Layer 1: unknown Shape and synced Rate fall back to Sine and 1/8, a
  // non-boolean Sync to its default (On), Depth and Phase clamp, and the
  // duplicate and non-string Parameters are dropped.
  const animation = section(page);
  await expect(segment(animation, "Mode", "LFO")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(segment(animation, "Sync", "On")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(select(animation, "Shape")).toHaveText("Sine");
  await expect(select(animation, "Rate")).toHaveText("1/8");
  await expect(knob(animation, "Depth")).toHaveAttribute(
    "aria-valuetext",
    "10.0x",
  );
  await expect(knob(animation, "Phase")).toHaveAttribute(
    "aria-valuetext",
    "0°",
  );
  await expect(animation).toContainText("Parameters: 1 of 1");
  // A free Rate of 0 clamps to the slowest.
  await segment(animation, "Sync", "Off").click();
  await expect(knob(animation, "Rate")).toHaveAttribute(
    "aria-valuetext",
    "0.05 Hz",
  );
  const [saved] = await savedAnimations(
    page,
    (animations) =>
      (animations[0]?.lfo as { sync?: unknown } | undefined)?.sync === false,
  );
  expect((saved.lfo as { parameters: unknown }).parameters).toEqual([
    "_NumPixels",
  ]);

  // Layer 2: huge Rate, Depth and Phase clamp to their maximums.
  await selectLayer(page, "2");
  await expect(knob(animation, "Rate")).toHaveAttribute(
    "aria-valuetext",
    "20.00 Hz",
  );
  await expect(knob(animation, "Depth")).toHaveAttribute(
    "aria-valuetext",
    "-10.0x",
  );
  await expect(knob(animation, "Phase")).toHaveAttribute(
    "aria-valuetext",
    "360°",
  );

  // Layer 3: Reactive's Reactivity and Amplitude clamp.
  await selectLayer(page, "3");
  await expect(segment(animation, "Mode", "Reactive")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(knob(animation, "Reactivity")).toHaveAttribute(
    "aria-valuetext",
    "100%",
  );
  await expect(knob(animation, "Amplitude")).toHaveAttribute(
    "aria-valuetext",
    "-10.0x",
  );
  await expect(animation).toContainText("Parameters: 1 of 1");

  // Layer 4: an `enabled` that isn't `true` loads with Animation off.
  await selectLayer(page, "4");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(page)).toHaveAccessibleName(
    "Turn Animation On for Pixelate",
  );
  await expect(animation).toHaveCount(0);
});

test("typed knob values clamp to each knob's range", async ({ page }) => {
  await openSession(page, [
    lfoAnimation(),
    {
      enabled: true,
      mode: "reactive",
      clip: {},
      reactive: {
        motion: "Single",
        timing: "Normal",
        reactivity: 1,
        amplitude: 0.5,
        parameters: ["_NumPixels"],
        version: 2,
      },
    },
  ]);
  const animation = section(page);
  const expectKnob = (label: string, text: string) =>
    expect(knob(animation, label)).toHaveAttribute("aria-valuetext", text);

  await typeValue(animation, "Rate", "0");
  await expectKnob("Rate", "0.05 Hz");
  await typeValue(animation, "Rate", "100");
  await expectKnob("Rate", "20.00 Hz");
  // A non-numeric entry leaves the value as it was.
  await typeValue(animation, "Rate", "fast");
  await expectKnob("Rate", "20.00 Hz");

  await typeValue(animation, "Depth", "25");
  await expectKnob("Depth", "10.0x");

  await typeValue(animation, "Phase", "-90");
  await expectKnob("Phase", "0°");
  await typeValue(animation, "Phase", "720");
  await expectKnob("Phase", "360°");

  await selectLayer(page, "2");
  await typeValue(animation, "Amplitude", "-20");
  await expectKnob("Amplitude", "-10.0x");
});

test("Sync restores the synced and the free rate", async ({ page }) => {
  await openSession(page, [lfoAnimation({ sync: true, rate: 3 })]);
  const animation = section(page);
  await expect(select(animation, "Rate")).toHaveText("1/8");

  await segment(animation, "Sync", "Off").click();
  await expect(knob(animation, "Rate")).toHaveAttribute(
    "aria-valuetext",
    "3.00 Hz",
  );
  await segment(animation, "Sync", "On").click();
  await expect(select(animation, "Rate")).toHaveText("1/8");
  await segment(animation, "Sync", "Off").click();
  await expect(knob(animation, "Rate")).toHaveAttribute(
    "aria-valuetext",
    "3.00 Hz",
  );
});

test("turning Animation off and on keeps its settings and collapsed state", async ({
  page,
}) => {
  await openSession(page, [lfoAnimation()]);
  const animation = section(page);
  await pickOption(animation, "Shape", "Square");

  // Unticking the only knob leaves none moving.
  await animation.getByRole("button", { name: "Parameters: 1 of 1" }).click();
  await page.getByRole("menuitemcheckbox").first().click();
  await expect(animation).toContainText("Parameters: 0 of 1");
  await page.keyboard.press("Escape");

  await toggle(page).click();
  await expect(animation).toHaveCount(0);
  await toggle(page).click();
  await expect(segment(animation, "Mode", "LFO")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(select(animation, "Shape")).toHaveText("Square");
  await expect(animation).toContainText("Parameters: 0 of 1");

  // A collapsed section comes back collapsed.
  await animation
    .getByRole("button", { name: "Collapse Pixelate animation" })
    .click();
  const expand = animation.getByRole("button", {
    name: "Expand Pixelate animation",
  });
  await expect(expand).toBeVisible();
  await toggle(page).click();
  await expect(animation).toHaveCount(0);
  await toggle(page).click();
  await expect(expand).toBeVisible();
});

test("each Animation change is one undo step", async ({ page }) => {
  await openSession(page, [lfoAnimation()]);
  const animation = section(page);

  await pickOption(animation, "Shape", "Triangle");
  await expectUndo(page, "Undo Change Pixelate Animation");
  await typeValue(animation, "Depth", "2");
  await expect(knob(animation, "Depth")).toHaveAttribute(
    "aria-valuetext",
    "2.0x",
  );
  await expectUndo(page, "Undo Change Pixelate Animation");

  // One Undo takes back the Depth alone.
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Undo Change Pixelate/ }).click();
  await expect(knob(animation, "Depth")).toHaveAttribute(
    "aria-valuetext",
    "0.5x",
  );
  await expect(select(animation, "Shape")).toHaveText("Triangle");

  await toggle(page).click();
  await expect(animation).toHaveCount(0);
  await expectUndo(page, "Undo Turn Animation Off for Pixelate");

  // The shortcut brings the section back with its settings.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(select(animation, "Shape")).toHaveText("Triangle");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await historyLabels(page)).redo)
    .toBe("Redo Turn Animation Off for Pixelate");
});

test("Duplicate copies the Animation settings", async ({ page }) => {
  await openSession(page, [lfoAnimation({ shape: "Saw Up", phase: 90 })]);

  await device(page)
    .locator(".fx-device-panel__title")
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Pixelate actions" })
    .getByRole("menuitem", { name: "Duplicate" })
    .click();

  const sections = page.locator(
    '.fx-panel section.fx-animation-panel[aria-label="Pixelate animation"]',
  );
  await expect(sections).toHaveCount(2);
  for (const copy of await sections.all()) {
    await expect(segment(copy, "Mode", "LFO")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(select(copy, "Shape")).toHaveText("Saw Up");
    await expect(knob(copy, "Phase")).toHaveAttribute("aria-valuetext", "90°");
  }
});

test("a reload keeps the mode, LFO settings and collapsed state", async ({
  page,
}) => {
  // Waits for the autosave and reloads twice.
  test.slow();
  await openSession(page, [lfoAnimation()]);
  const animation = section(page);
  await pickOption(animation, "Shape", "Saw Down");
  await typeValue(animation, "Phase", "45");
  await expect(knob(animation, "Phase")).toHaveAttribute(
    "aria-valuetext",
    "45°",
  );
  await savedAnimations(
    page,
    ([saved]) =>
      (saved?.lfo as { phase?: unknown } | undefined)?.phase === 45 &&
      (saved?.lfo as { shape?: unknown }).shape === "Saw Down",
  );

  await page.reload();
  await selectLayer(page, "1");
  await expect(segment(animation, "Mode", "LFO")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(select(animation, "Shape")).toHaveText("Saw Down");
  await expect(knob(animation, "Phase")).toHaveAttribute(
    "aria-valuetext",
    "45°",
  );

  await animation
    .getByRole("button", { name: "Collapse Pixelate animation" })
    .click();
  await page.reload();
  await selectLayer(page, "1");
  await expect(
    animation.getByRole("button", { name: "Expand Pixelate animation" }),
  ).toBeVisible();
});
