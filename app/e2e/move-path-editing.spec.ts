import { expect, type Locator, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { undoFromMenu, undoLabel } from "./edit-menu.ts";

// Editing a Move's path on the preview in the real app (#1846): clicking the
// path to add a waypoint, the waypoint limit, removing waypoints, the Move
// device's point chips, dragging the dots, undo during a drag, and the
// picture following the path drawn. Sessions are built through the app's
// control surface, window.zvid. The moved clip is a solid red fill, since an
// image imported with import_media only reaches the media library, shrunk
// to 20% at every point so its position reads from the preview's pixels.
// A point past the preview's edge keeps a dot pinned inside it (#1845).
test.use({ viewport: { width: 1600, height: 1200 } });
test.describe.configure({ timeout: 90_000 });

type Clip = { id: string };
type Effect = {
  id: string;
  effectName: string;
  parameters: Record<string, number | string>;
};
type Session = { effects: Effect[] };
type Point = { x: number; y: number };
type MovePoint = "start" | "end" | number;

const session = (page: Page) => zvid<Session>(page, "get_session");

// Start, End and every waypoint shrunk to 20%.
const SMALL = Object.fromEntries(
  ["Start", "End", "Point1", "Point2", "Point3", "Point4"].flatMap((prefix) => [
    [`${prefix}ScaleX`, 0.2],
    [`${prefix}ScaleY`, 0.2],
  ]),
);

// A new 640 × 360 session at 120 BPM, two beats a second, without its global
// Order, holding a red fill over beats 0 to 8 on Layer 1 with a Move in its
// clip stack with `waypoints` waypoints, set to `parameters`. The clip is
// selected, so the preview draws the Move's path. The Waypoints count has no
// control, on the device or the control surface, so the device's chips add
// the waypoints.
async function openMove(
  page: Page,
  {
    waypoints = 0,
    ...parameters
  }: Record<string, number | string> & {
    waypoints?: number;
  },
) {
  await page.goto("/");
  await expect(page.locator('[data-timeline-lane-id="1"]')).toBeVisible();
  await zvid(page, "update_session", {
    bpm: 120,
    fps: 30,
    canvasWidth: 640,
    canvasHeight: 360,
  });
  const order = (await session(page)).effects.filter(
    (effect) => effect.effectName === "Order",
  );
  expect(order).toHaveLength(1);
  await zvid(page, "remove_effect", { effectId: order[0].id });

  const { clip } = await zvid<{ clip: Clip }>(page, "add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 0,
    durationBeats: 8,
    color: "#ff0000",
  });
  const move = await zvid<Effect>(page, "add_effect", {
    effectName: "Move",
    target: "clip",
    targetId: clip.id,
  });
  await zvid(page, "select_clip", { clipId: clip.id });
  for (let index = 1; index <= waypoints; index += 1) {
    await chips(page)
      .getByRole("button", { name: `Add Waypoint ${index}`, exact: true })
      .click();
    await expect(dot(page, index)).toBeVisible();
  }
  for (const [key, value] of Object.entries({ ...SMALL, ...parameters })) {
    await zvid(page, "set_effect_parameter", {
      effectId: move.id,
      key,
      value,
    });
  }
  // The fill's Color fades it in and out by default; hold it steady.
  const animate = device(page, "Color").locator(".fx-device-panel__animate");
  await expect(animate).toHaveAttribute("aria-pressed", "true");
  await animate.click();
  await expect(animate).toHaveAttribute("aria-pressed", "false");
  await expect(dot(page, "start")).toBeVisible();
  return { clip, moveId: move.id };
}

function device(page: Page, name: string) {
  return page.locator(`.fx-chain .fx-device-panel[aria-label="${name}"]`);
}

function chips(page: Page) {
  return device(page, "Move").getByRole("group", { name: "Move points" });
}

function dot(page: Page, point: MovePoint) {
  return page.getByTestId(`preview-move-point-${point}`);
}

function pathLine(page: Page) {
  return page.getByTestId("preview-move-path-line");
}

// The dots drawn on the preview, in path order.
async function dotNames(page: Page) {
  return page
    .locator('[data-testid^="preview-move-point-"]')
    .evaluateAll((dots) =>
      dots.map((each) =>
        (each as HTMLElement).dataset.testid?.replace(
          "preview-move-point-",
          "",
        ),
      ),
    );
}

async function moveParameters(page: Page, moveId: string) {
  const found = (await session(page)).effects.find(
    (effect) => effect.id === moveId,
  );
  if (!found) throw new Error(`No effect ${moveId}`);
  return found.parameters;
}

async function parameter(page: Page, moveId: string, key: string) {
  return Number((await moveParameters(page, moveId))[key] ?? Number.NaN);
}

async function waypointCount(page: Page, moveId: string) {
  return parameter(page, moveId, "Waypoints");
}

async function center(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// The page position `fraction` of the way along the drawn path, by length.
async function alongPath(page: Page, fraction: number): Promise<Point> {
  const line = pathLine(page);
  const points = (await line.getAttribute("points"))
    ?.trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x, y };
    });
  const box = await page.getByTestId("preview-move-path").boundingBox();
  if (!points || points.length < 2 || !box) {
    throw new Error("No path is drawn");
  }
  const lengths = points
    .slice(1)
    .map((point, index) => distance(points[index], point));
  let left = lengths.reduce((sum, length) => sum + length, 0) * fraction;
  for (const [index, length] of lengths.entries()) {
    if (left <= length) {
      const t = length > 0 ? left / length : 0;
      const from = points[index];
      const to = points[index + 1];
      return {
        x: box.x + from.x + (to.x - from.x) * t,
        y: box.y + from.y + (to.y - from.y) * t,
      };
    }
    left -= length;
  }
  const last = points[points.length - 1];
  return { x: box.x + last.x, y: box.y + last.y };
}

// Drags from `from` by `by` CSS pixels in steps, holding Shift if asked.
async function drag(
  page: Page,
  from: Point,
  by: Point,
  { shift = false }: { shift?: boolean } = {},
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 12 });
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
}

// Start left, End right, and two waypoints above and below the line between
// them, on a smooth curve.
const TWO_WAYPOINTS = {
  StartPositionX: -0.35,
  StartPositionY: 0,
  EndPositionX: 0.35,
  EndPositionY: 0,
  waypoints: 2,
  Path: "Curve",
  Point1PositionX: -0.12,
  Point1PositionY: -0.25,
  Point2PositionX: 0.12,
  Point2PositionY: 0.25,
};

// The undo label of every path edit, the chips' included (#1845).
const UNDO_PATH_EDIT = "Undo Edit Move path";

const FOUR_WAYPOINTS = {
  ...TWO_WAYPOINTS,
  waypoints: 4,
  Point1PositionX: -0.21,
  Point2PositionX: -0.07,
  Point3PositionX: 0.07,
  Point3PositionY: -0.25,
  Point4PositionX: 0.21,
  Point4PositionY: 0.25,
};

test("clicking the path adds a waypoint under the pointer", async ({
  page,
}) => {
  const { moveId } = await openMove(page, TWO_WAYPOINTS);
  await expect(dot(page, 2)).toBeVisible();
  const before = await moveParameters(page, moveId);

  const click = await alongPath(page, 0.15);
  await page.mouse.click(click.x, click.y);

  await expect.poll(() => waypointCount(page, moveId)).toBe(3);
  // The click lands on the first leg, so the new point is waypoint 1 and
  // the old ones move up.
  await expect(dot(page, 3)).toBeVisible();
  expect(distance(await center(dot(page, 1)), click)).toBeLessThanOrEqual(2);
  await expect(dot(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect(
    chips(page).getByRole("button", { name: "Waypoint 1", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const after = await moveParameters(page, moveId);
  expect(Number(after.Point2PositionX)).toBeCloseTo(
    Number(before.Point1PositionX),
  );
  expect(Number(after.Point3PositionY)).toBeCloseTo(
    Number(before.Point2PositionY),
  );

  // One undo step takes it away again.
  await undoFromMenu(page);
  await expect.poll(() => waypointCount(page, moveId)).toBe(2);
  await expect(dot(page, 3)).toHaveCount(0);
  const undone = await moveParameters(page, moveId);
  for (const key of [
    "Point1PositionX",
    "Point1PositionY",
    "Point2PositionX",
    "Point2PositionY",
  ]) {
    expect(Number(undone[key])).toBeCloseTo(Number(before[key]));
  }
});

test("at four waypoints, clicking the path only shows the limit", async ({
  page,
}) => {
  const { moveId } = await openMove(page, FOUR_WAYPOINTS);
  await expect(dot(page, 4)).toBeVisible();
  const before = await moveParameters(page, moveId);

  const click = await alongPath(page, 0.3);
  await page.mouse.click(click.x, click.y);

  await expect(
    page.getByRole("status").filter({
      hasText: "A Move has at most 4 waypoints",
    }),
  ).toBeVisible();
  expect(await moveParameters(page, moveId)).toEqual(before);
  expect(await dotNames(page)).toEqual(["start", "1", "2", "3", "4", "end"]);
});

for (const how of ["right-click", "Alt-click"] as const) {
  test(`${how} on a waypoint removes it`, async ({ page }) => {
    const { moveId } = await openMove(page, TWO_WAYPOINTS);
    await dot(page, 2).click();
    await expect(dot(page, 2)).toHaveAttribute("aria-pressed", "true");

    if (how === "right-click") {
      await dot(page, 1).click({ button: "right" });
    } else {
      await dot(page, 1).click({ modifiers: ["Alt"] });
    }

    await expect.poll(() => waypointCount(page, moveId)).toBe(1);
    expect(await dotNames(page)).toEqual(["start", "1", "end"]);
    // The old waypoint 2 is now waypoint 1.
    expect(await parameter(page, moveId, "Point1PositionX")).toBeCloseTo(0.12);
    expect(await parameter(page, moveId, "Point1PositionY")).toBeCloseTo(0.25);
    // Removing waypoint 1 selects the point before it, the Start.
    await expect(dot(page, "start")).toHaveAttribute("aria-pressed", "true");
    await expect(
      chips(page).getByRole("button", { name: "Start", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    // The page's own context menu doesn't open over the preview.
    await expect(page.getByRole("menu")).toHaveCount(0);

    await undoFromMenu(page);
    await expect.poll(() => waypointCount(page, moveId)).toBe(2);
    expect(await parameter(page, moveId, "Point1PositionX")).toBeCloseTo(-0.12);
    expect(await parameter(page, moveId, "Point2PositionX")).toBeCloseTo(0.12);
    expect(await dotNames(page)).toEqual(["start", "1", "2", "end"]);
  });
}

test("the device's chips add the next waypoint and remove the selected one", async ({
  page,
}) => {
  const { moveId } = await openMove(page, {
    StartPositionX: -0.35,
    EndPositionX: 0.35,
  });
  const group = chips(page);
  const add = (index: number) =>
    group.getByRole("button", { name: `Add Waypoint ${index}`, exact: true });

  // Only the next waypoint's chip is enabled.
  await expect(add(1)).toBeEnabled();
  for (const index of [2, 3, 4]) {
    await expect(add(index)).toBeDisabled();
  }

  await add(1).click();
  await expect.poll(() => waypointCount(page, moveId)).toBe(1);
  await expect(dot(page, 1)).toHaveAttribute("aria-pressed", "true");
  expect(await undoLabel(page)).toBe(UNDO_PATH_EDIT);
  // Halfway along the only leg.
  expect(await parameter(page, moveId, "Point1PositionX")).toBeCloseTo(0);
  await expect(add(2)).toBeEnabled();
  await expect(add(3)).toBeDisabled();

  await add(2).click();
  await expect.poll(() => waypointCount(page, moveId)).toBe(2);
  await expect(
    group.getByRole("button", { name: "Waypoint 2", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  // Remove deletes the selected waypoint and selects the one before it.
  await group.getByRole("button", { name: "Waypoint 1", exact: true }).click();
  const point2 = await parameter(page, moveId, "Point2PositionX");
  await group.getByRole("button", { name: "Remove Waypoint 1" }).click();
  await expect.poll(() => waypointCount(page, moveId)).toBe(1);
  expect(await undoLabel(page)).toBe(UNDO_PATH_EDIT);
  expect(await parameter(page, moveId, "Point1PositionX")).toBeCloseTo(point2);
  await expect(
    group.getByRole("button", { name: "Start", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await dotNames(page)).toEqual(["start", "1", "end"]);

  // Each was one undo step.
  await undoFromMenu(page);
  await expect.poll(() => waypointCount(page, moveId)).toBe(2);
  await undoFromMenu(page);
  await expect.poll(() => waypointCount(page, moveId)).toBe(1);
  await undoFromMenu(page);
  await expect.poll(() => waypointCount(page, moveId)).toBe(0);
  expect(await dotNames(page)).toEqual(["start", "end"]);
});

test("dragging a dot moves only that point, as one undo step", async ({
  page,
}) => {
  const { moveId } = await openMove(page, TWO_WAYPOINTS);
  const before = await moveParameters(page, moveId);
  const from = await center(dot(page, 1));

  await drag(page, from, { x: 40, y: 30 });

  await expect
    .poll(() => parameter(page, moveId, "Point1PositionX"))
    .toBeGreaterThan(-0.12);
  const after = await moveParameters(page, moveId);
  expect(Number(after.Point1PositionY)).toBeGreaterThan(-0.25);
  const changed = Object.keys(after).filter(
    (key) => String(after[key]) !== String(before[key]),
  );
  expect(changed.sort()).toEqual(["Point1PositionX", "Point1PositionY"]);
  // The dot followed the pointer.
  expect(
    distance(await center(dot(page, 1)), { x: from.x + 40, y: from.y + 30 }),
  ).toBeLessThanOrEqual(2);

  await undoFromMenu(page);
  await expect
    .poll(() => parameter(page, moveId, "Point1PositionX"))
    .toBeCloseTo(-0.12);
  expect(await parameter(page, moveId, "Point1PositionY")).toBeCloseTo(-0.25);
});

test("dragging a dot far off the canvas clamps it to ±200%", async ({
  page,
}) => {
  const { moveId } = await openMove(page, TWO_WAYPOINTS);
  const from = await center(dot(page, "end"));

  await drag(page, from, { x: 2000, y: 2000 });

  await expect.poll(() => parameter(page, moveId, "EndPositionX")).toBe(2);
  expect(await parameter(page, moveId, "EndPositionY")).toBe(2);

  const start = await center(dot(page, "start"));
  await drag(page, start, { x: -2000, y: -2000 });
  await expect.poll(() => parameter(page, moveId, "StartPositionX")).toBe(-2);
  expect(await parameter(page, moveId, "StartPositionY")).toBe(-2);
});

test("a point off the canvas keeps a grabbable dot that drags it back, as one undo step", async ({
  page,
}) => {
  const { moveId } = await openMove(page, {
    StartPositionX: 0.35,
    StartPositionY: 0,
    EndPositionX: -1.5,
    EndPositionY: 0,
  });
  const end = dot(page, "end");
  await expect(end).toBeVisible();
  await expect(end).toHaveAttribute("data-pinned", "true");
  await expect(end).toHaveAttribute("title", /^End is off the preview\./);
  // Pinned just inside the preview's left edge, level with the point.
  const preview = await page.getByTestId("preview-move-path").boundingBox();
  if (!preview) throw new Error("The path is not drawn");
  const from = await center(end);
  expect(from.x - preview.x).toBeGreaterThan(0);
  expect(from.x - preview.x).toBeLessThanOrEqual(20);
  expect(Math.abs(from.y - (await center(dot(page, "start"))).y)).toBeLessThan(
    2,
  );
  const before = await moveParameters(page, moveId);

  // The dot moves the point by the pointer's travel: 1.3 canvas widths
  // right brings X from −150% to −20%, and a tenth of its height down.
  const canvas = await page
    .locator(".composition-player__canvas")
    .boundingBox();
  if (!canvas) throw new Error("The preview is not visible");
  await drag(page, from, { x: canvas.width * 1.3, y: canvas.height * 0.1 });

  await expect
    .poll(() => parameter(page, moveId, "EndPositionX"))
    .toBeGreaterThan(-0.3);
  expect(await parameter(page, moveId, "EndPositionX")).toBeLessThan(-0.1);
  expect(await parameter(page, moveId, "EndPositionY")).toBeCloseTo(0.1, 1);
  const after = await moveParameters(page, moveId);
  const changed = Object.keys(after).filter(
    (key) => String(after[key]) !== String(before[key]),
  );
  expect(changed.sort()).toEqual(["EndPositionX", "EndPositionY"]);
  // Back on the canvas, the dot sits on the point again.
  await expect(end).not.toHaveAttribute("data-pinned", /.*/);
  await expect(end).toHaveAttribute("title", /^End\. Drag/);

  await undoFromMenu(page);
  await expect
    .poll(() => parameter(page, moveId, "EndPositionX"))
    .toBeCloseTo(-1.5);
  expect(await parameter(page, moveId, "EndPositionY")).toBeCloseTo(0);
  await expect(end).toHaveAttribute("data-pinned", "true");
});

test("Shift keeps a dot's drag to one axis", async ({ page }) => {
  const { moveId } = await openMove(page, TWO_WAYPOINTS);

  // Mostly sideways: only X changes.
  await drag(
    page,
    await center(dot(page, 2)),
    { x: 60, y: 15 },
    {
      shift: true,
    },
  );
  await expect
    .poll(() => parameter(page, moveId, "Point2PositionX"))
    .toBeGreaterThan(0.2);
  expect(await parameter(page, moveId, "Point2PositionY")).toBeCloseTo(0.25);

  // Mostly down: only Y changes.
  const x = await parameter(page, moveId, "Point1PositionX");
  await drag(
    page,
    await center(dot(page, 1)),
    { x: 12, y: 50 },
    {
      shift: true,
    },
  );
  await expect
    .poll(() => parameter(page, moveId, "Point1PositionY"))
    .toBeGreaterThan(-0.25);
  expect(await parameter(page, moveId, "Point1PositionX")).toBeCloseTo(x);
});

test("undo in the middle of a dot drag leaves a consistent session", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { moveId } = await openMove(page, TWO_WAYPOINTS);
  // An earlier edit for the undo to reach: a third waypoint from the chips.
  await chips(page)
    .getByRole("button", { name: "Add Waypoint 3", exact: true })
    .click();
  await expect.poll(() => waypointCount(page, moveId)).toBe(3);

  const from = await center(dot(page, 3));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 20, { steps: 6 });
  await page.keyboard.press("ControlOrMeta+z");
  await page.mouse.move(from.x + 60, from.y + 40, { steps: 6 });
  await page.mouse.up();

  // Whatever the undo took, the dots drawn match the stored waypoints, and
  // the app is still responsive.
  await expect
    .poll(async () => {
      const count = await waypointCount(page, moveId);
      const names = await dotNames(page);
      return names.length === count + 2 ? "consistent" : `${count} ${names}`;
    })
    .toBe("consistent");
  await expect(dot(page, "start")).toBeVisible();
  await expect(page.locator(".composition-player__canvas")).toBeVisible();
  expect(errors).toEqual([]);
  const count = await waypointCount(page, moveId);
  await undoFromMenu(page);
  await expect.poll(() => waypointCount(page, moveId)).toBeLessThan(count + 1);
  expect(errors).toEqual([]);
});

test.describe("rendering", () => {
  // The centroid of the preview's red pixels, in page coordinates. Read from
  // a screenshot so the WebGL canvas needn't keep its drawing buffer.
  async function redCentroid(page: Page): Promise<Point> {
    const canvas = page.locator(".composition-player__canvas");
    const box = await canvas.boundingBox();
    if (!box) throw new Error("The preview is not visible");
    const png = await canvas.screenshot({ animations: "disabled" });
    const local = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const surface = document.createElement("canvas");
      surface.width = image.width;
      surface.height = image.height;
      const context = surface.getContext("2d");
      if (!context) throw new Error("No 2D context");
      context.drawImage(image, 0, 0);
      const { data: pixels } = context.getImageData(
        0,
        0,
        image.width,
        image.height,
      );
      let x = 0;
      let y = 0;
      let count = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (
          pixels[index] > 200 &&
          pixels[index + 1] < 60 &&
          pixels[index + 2] < 60
        ) {
          const pixel = index / 4;
          x += pixel % image.width;
          y += Math.floor(pixel / image.width);
          count += 1;
        }
      }
      return count > 0
        ? {
            x: x / count,
            y: y / count,
            scale: window.devicePixelRatio,
            count,
          }
        : null;
    }, png.toString("base64"));
    if (!local) throw new Error("No red is drawn");
    return {
      x: box.x + local.x / local.scale,
      y: box.y + local.y / local.scale,
    };
  }

  test("the picture follows the path the dots draw", async ({ page }) => {
    await openMove(page, {
      Motion: "Linear",
      StartPositionX: -0.3,
      StartPositionY: -0.2,
      EndPositionX: 0.3,
      EndPositionY: -0.2,
      waypoints: 1,
      Point1PositionX: 0,
      Point1PositionY: 0.2,
    });

    // With a Linear Motion and one waypoint, the clip reaches the waypoint
    // halfway through and runs straight along each leg.
    const points = [
      await center(dot(page, "start")),
      await center(dot(page, 1)),
      await center(dot(page, "end")),
    ];
    // The clip's last frame is a frame before its end at beat 8.
    for (const beats of [0, 4, 8 - 2 / 30]) {
      const along = (beats / 8) * 2;
      const leg = Math.min(1, Math.floor(along));
      const t = along - leg;
      const expected = {
        x: points[leg].x + (points[leg + 1].x - points[leg].x) * t,
        y: points[leg].y + (points[leg + 1].y - points[leg].y) * t,
      };
      await zvid(page, "set_playhead", { beats });
      await expect
        .poll(async () => distance(await redCentroid(page), expected), {
          message: `the clip is drawn on the path at beat ${beats}`,
          timeout: 15_000,
        })
        .toBeLessThanOrEqual(3);
    }
  });
});
