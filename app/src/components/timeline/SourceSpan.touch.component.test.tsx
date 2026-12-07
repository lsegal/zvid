import { beforeEach, describe, expect, test } from "vitest";
import { usePhone } from "../../component-test/viewport.ts";
import {
  addClip,
  boxOf,
  centerOf,
  chooseFromMore,
  click,
  drag,
  findByRole,
  hold,
  isVisible,
  PLAYWRIGHT_TEST_TIMEOUT,
  playheadQ,
  query,
  renderApp,
  settledPlayheadQ,
  tap,
  visibleByRole,
  wait,
} from "../../mobile/phone-app-test-utils.tsx";
import { SourceSpan } from "./SourceSpan";

// Source clips by touch on a phone (#1792): the same toolbar, long-press
// menu and hold and drag as layer clips.

const spans = () => document.querySelectorAll(".source-span");
const toolbars = () => visibleByRole("toolbar", "Clip actions");

// The editor with the eight-beat test pattern on a source track and on
// Layer 1, with the source tracks showing and the layer clip selected.
async function renderSourceClip() {
  await renderApp();
  await addClip();
  await chooseFromMore("Show Source Tracks");
  await expect.poll(() => isVisible(query(".source-span"))).toBe(true);
}

// Taps empty space in Layer 1's lane, past the clip.
async function tapAway() {
  const lane = boxOf('[data-timeline-lane-id="1"]');
  const clip = boxOf(".clip-card");
  await hold({ x: clip.right + 20, y: lane.y + lane.height / 2 }, 0);
}

// Taps the source clip near its end, inside its trim handle: its start may
// be under the labels and their resize handle.
async function tapSourceClip() {
  const span = boxOf(".source-span");
  await hold({ x: span.right - 28, y: span.y + span.height / 2 }, 0);
}

// Swipes the playhead to the middle of the clips, resting so it doesn't
// fling on.
async function scrubIntoClips() {
  const { x, y } = centerOf(".source-span");
  await drag({ x: x + 80, y }, { x: x - 40, y }, 0, 200);
  return settledPlayheadQ();
}

describe(`${SourceSpan.type.name} on a phone`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  beforeEach(async () => {
    await usePhone();
  });

  test("a tap shows the toolbar, another keeps it, and tapping away hides it", async () => {
    await renderSourceClip();
    await tapAway();
    await expect.poll(toolbars).toEqual([]);

    await tapSourceClip();
    const toolbar = await findByRole("toolbar", "Clip actions");
    await expect
      .poll(() => query(".source-span").className)
      .toContain("--selected");
    for (const name of ["Split", "Duplicate", "FX", "Delete", "More"]) {
      await findByRole("button", name, { root: toolbar });
    }
    await tapSourceClip();
    await wait(200);
    expect(toolbars()).toHaveLength(1);

    await tapAway();
    await expect.poll(toolbars).toEqual([]);
  });

  test("the toolbar splits, duplicates and deletes the source clip", async () => {
    await renderSourceClip();
    const before = boxOf(".source-span").x;
    const at = await scrubIntoClips();
    // The swipe scrubbed instead of moving the clip.
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(8);
    expect(
      Math.abs(
        boxOf(".source-span").x + query(".timeline-scroll").scrollLeft - before,
      ),
    ).toBeLessThan(2);

    await tapSourceClip();
    const toolbar = await findByRole("toolbar", "Clip actions");
    const button = (name: string) =>
      findByRole("button", name, { root: toolbar });
    await tap(await button("Split"));
    await expect.poll(() => spans().length).toBe(2);
    await tap(await button("Delete"));
    await expect.poll(() => spans().length).toBe(1);
    // Deleting it leaves its track selected, with no clip to act on.
    await expect.poll(toolbars).toEqual([]);

    await tapSourceClip();
    await tap(
      await findByRole("button", "Duplicate", {
        root: await findByRole("toolbar", "Clip actions"),
      }),
    );
    await expect.poll(() => spans().length).toBe(2);
    // The layer clip was never touched.
    expect(document.querySelectorAll(".clip-card")).toHaveLength(1);
  });

  test("a long press opens the source clip menu without a contextmenu event", async () => {
    await renderSourceClip();
    // iOS sends none, so nothing may depend on it.
    const block = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("contextmenu", block, { capture: true });
    try {
      await hold(centerOf(".source-span"));
      const sheet = await findByRole("menu", "Source clip actions");
      await findByRole("menuitem", "Copy to layer", { root: sheet });
      await click("button", "Close menu");
      await expect.poll(() => isVisible(sheet)).toBe(false);
    } finally {
      window.removeEventListener("contextmenu", block, { capture: true });
    }
  });

  test("a hold and drag moves the source clip and leaves the playhead alone", async () => {
    await renderSourceClip();
    const before = boxOf(".source-span");
    const at = playheadQ();
    const from = centerOf(".source-span");
    await drag(from, { x: from.x + 80, y: from.y }, 600);
    await expect
      .poll(() => boxOf(".source-span").x)
      .toBeGreaterThan(before.x + 40);
    expect(boxOf(".source-span").width).toBeCloseTo(before.width, 0);
    expect(await settledPlayheadQ()).toBe(at);
    expect(toolbars()).toHaveLength(1);
    expect(visibleByRole("menu", "Source clip actions")).toEqual([]);
  });

  test("locked source clips open their menu but don't move", async () => {
    await renderSourceClip();
    await click("button", /lock source tracks/i);
    const before = boxOf(".source-span").x;
    const from = centerOf(".source-span");
    await drag(from, { x: from.x + 80, y: from.y }, 600);
    await wait(200);
    expect(boxOf(".source-span").x).toBe(before);
    const toolbar = await findByRole("toolbar", "Clip actions");
    const remove = await findByRole("button", "Delete", { root: toolbar });
    expect(remove.matches(":disabled")).toBe(true);
    await hold(from);
    await findByRole("menu", "Source clip actions");
  });

  test("Loop loops the selected source clip", async () => {
    await renderSourceClip();
    await scrubIntoClips();
    await tapSourceClip();
    await findByRole("toolbar", "Clip actions");
    await tap(await findByRole("button", "Loop"));
    await expect
      .poll(() => document.querySelector(".loop-overlay"))
      .not.toBeNull();
    const loop = boxOf(".loop-overlay");
    const span = boxOf(".source-span");
    expect(Math.abs(loop.left - span.left)).toBeLessThan(3);
    expect(Math.abs(loop.width - span.width)).toBeLessThan(3);
  });
});
