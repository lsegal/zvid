import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { callZvid } from "../../component-test/control.ts";
import { usePhone } from "../../component-test/viewport.ts";
import {
  boxOf,
  centerOf,
  drag,
  findByRole,
  hold,
  isVisible,
  PLAYWRIGHT_TEST_TIMEOUT,
  query,
  renderApp,
  tap,
  wait,
} from "../../mobile/phone-app-test-utils.tsx";
import { Timeline } from "./Timeline";

// The phone's timeline by touch at its very start, where the label column's
// resize handle meets beat 0 (#2351), and a lane range's whole life: drawn,
// moved, resized, filled with text and looped (#2352). These mount the whole
// editor on a Pixel 7 and touch it through CDP.

type Session = {
  playheadBeats: number;
  loop: { startBeats: number; endBeats: number } | null;
  selectedClipId: string | null;
  undo: string | null;
  clips: {
    id: string;
    kind: string;
    layerId: string;
    startBeats: number;
    durationBeats: number;
  }[];
};

const session = () => callZvid<Session>("get_session");

const selection = () =>
  document.querySelector('[data-timeline-lane-id="1"] .timeline-selection');

// The labels' width, which a touch meant for the timeline mustn't change.
const labelWidth = () =>
  Number(query(".label-resize-handle").getAttribute("aria-valuenow"));

// Layer 1's clips as [start, end] beats, left to right.
async function clipRanges() {
  const { clips } = await session();
  return clips
    .filter((clip) => clip.layerId === "1")
    .map((clip) => [clip.startBeats, clip.startBeats + clip.durationBeats])
    .toSorted((a, b) => a[0] - b[0]);
}

type Beats = { originX: number; beatPx: number; y: number };

// Where beat 0 is and how wide a beat is at the default zoom, from a fill
// clip far past the screen's right edge, where no touch reaches it.
async function measureBeats(): Promise<Beats> {
  const { clip } = await callZvid<{ clip: { id: string } }>("add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 64,
    durationBeats: 8,
  });
  await expect
    .poll(() => document.querySelector(`[data-clip-id="${clip.id}"]`))
    .not.toBeNull();
  const box = boxOf(`[data-clip-id="${clip.id}"]`);
  const beatPx = box.width / 8;
  const lane = boxOf('[data-timeline-lane-id="1"]');
  return {
    originX: box.x - 64 * beatPx,
    beatPx,
    y: lane.y + lane.height / 2,
  };
}

const xAt = (beats: Beats, at: number) => beats.originX + at * beats.beatPx;

// Layer 1's range in beats, rounded to hundredths.
function rangeBeats(beats: Beats) {
  const box = boxOf('[data-timeline-lane-id="1"] .timeline-selection');
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    startBeats: round((box.x - beats.originX) / beats.beatPx),
    endBeats: round((box.right - beats.originX) / beats.beatPx),
  };
}

// Holds still on empty lane space, then drags: a range from `from` to `to`.
async function drawRange(beats: Beats, from: number, to: number) {
  await drag(
    { x: xAt(beats, from), y: beats.y },
    { x: xAt(beats, to), y: beats.y },
    600,
    200,
  );
  await expect.poll(() => isVisible(selection())).toBe(true);
  return findByRole("toolbar", "Selection actions");
}

async function handleCenter(name: string) {
  return centerOf(await findByRole("button", name));
}

// Two quick taps at `at`.
async function doubleTap(at: { x: number; y: number }) {
  await hold(at, 30);
  await wait(80);
  await hold(at, 30);
}

describe(`${Timeline.name} on a phone, at its start`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  // #2351: the label resize handle's finger target reached past the labels
  // and took every touch on the lane's first beat.
  test("a clip at beat 0 takes taps and trims from its start", async () => {
    await usePhone();
    await renderApp();
    const beats = await measureBeats();
    const { clip } = await callZvid<{ clip: { id: string } }>("add_clip", {
      kind: "fill",
      layerId: "1",
      startBeats: 0,
      durationBeats: 8,
    });
    await userEvent.keyboard("{Escape}");
    await expect.poll(async () => (await session()).selectedClipId).toBe(null);
    const width = labelWidth();

    // A tap 10px into the clip selects it.
    await hold({ x: xAt(beats, 0) + 10, y: beats.y }, 0);
    await expect
      .poll(async () => (await session()).selectedClipId)
      .toBe(clip.id);
    await findByRole("toolbar", "Clip actions");

    // Its start handle trims it, two beats to the right.
    const startHandle = `[data-clip-id="${clip.id}"] .clip-card__handle--start`;
    await expect
      .poll(() => getComputedStyle(query(startHandle)).opacity)
      .toBe("1");
    const handle = centerOf(startHandle);
    await drag(handle, { x: handle.x + 2 * beats.beatPx, y: handle.y }, 0, 200);
    await expect.poll(clipRanges).toEqual([
      [2, 8],
      [64, 72],
    ]);
    expect((await session()).undo).toBe("Trim clip start");
    expect(labelWidth()).toBe(width);

    // A double tap half a beat into the lane, now empty there, selects cells
    // around it, and leaves the labels alone. Closer to the edge, Chromium's
    // touch adjustment moves a tap on empty space onto the focusable handle
    // (#2355).
    await userEvent.keyboard("{Escape}");
    await expect.poll(async () => (await session()).selectedClipId).toBe(null);
    await doubleTap({ x: xAt(beats, 0.5), y: beats.y });
    await expect.poll(() => isVisible(selection())).toBe(true);
    await findByRole("toolbar", "Selection actions");
    const cells = rangeBeats(beats);
    expect(cells.startBeats).toBeLessThanOrEqual(0.5);
    expect(cells.endBeats).toBeGreaterThan(0.5);
    expect(labelWidth()).toBe(width);
  });

  test("a range from beat 0 shrinks from its start handle", async () => {
    await usePhone();
    await renderApp();
    const beats = await measureBeats();
    await userEvent.keyboard("{Escape}");
    const width = labelWidth();

    // Drawn from beat 4 back to the lane's edge.
    await drawRange(beats, 4, 0);
    expect(rangeBeats(beats)).toEqual({ startBeats: 0, endBeats: 4 });

    // The handle's 44px target is centered on the range's edge, half of it
    // under the labels, so a finger takes it from inside the lane.
    const start = { x: xAt(beats, 0) + 12, y: beats.y };
    expect(
      document
        .elementFromPoint(start.x, start.y)
        ?.closest(".timeline-selection__handle--start"),
    ).not.toBeNull();
    await drag(start, { x: start.x + beats.beatPx, y: start.y }, 0, 200);
    await expect
      .poll(() => rangeBeats(beats))
      .toEqual({
        startBeats: 1,
        endBeats: 4,
      });
    expect(labelWidth()).toBe(width);
  });
});

describe(`${Timeline.name} lane ranges on a phone`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  test("a held drag draws a range on the grid; it moves, resizes and takes a text clip", async () => {
    await usePhone();
    await renderApp();
    const beats = await measureBeats();
    await userEvent.keyboard("{Escape}");

    // Drawn from mid-cell to mid-cell, it snaps to half-beat grid lines. It
    // starts past the lane's first beat, which #2351's tests cover.
    const toolbar = await drawRange(beats, 2.2, 5.8);
    const drawn = rangeBeats(beats);
    for (const edge of [drawn.startBeats, drawn.endBeats]) {
      expect(edge * 2).toBeCloseTo(Math.round(edge * 2), 1);
    }
    expect(drawn.startBeats).toBeGreaterThanOrEqual(2);
    expect(drawn.startBeats).toBeLessThanOrEqual(2.5);
    expect(drawn.endBeats).toBeGreaterThanOrEqual(5.5);
    expect(drawn.endBeats).toBeLessThanOrEqual(6);
    const length = drawn.endBeats - drawn.startBeats;

    // A hold inside it, then a drag, moves it a beat later.
    const middle = xAt(beats, (drawn.startBeats + drawn.endBeats) / 2);
    await drag(
      { x: middle, y: beats.y },
      { x: middle + beats.beatPx, y: beats.y },
      600,
      200,
    );
    await expect
      .poll(() => rangeBeats(beats))
      .toEqual({
        startBeats: drawn.startBeats + 1,
        endBeats: drawn.endBeats + 1,
      });

    // Its end handle stretches it by a beat.
    const end = await handleCenter("Resize selection end");
    await drag(end, { x: end.x + beats.beatPx, y: end.y }, 0, 200);
    const range = {
      startBeats: drawn.startBeats + 1,
      endBeats: drawn.endBeats + 2,
    };
    await expect.poll(() => rangeBeats(beats)).toEqual(range);
    expect(range.endBeats - range.startBeats).toBe(length + 1);

    // Text fills exactly the range with a text clip, in one undo step.
    await tap(await findByRole("button", "Text", { root: toolbar }));
    await expect.poll(clipRanges).toEqual([
      [range.startBeats, range.endBeats],
      [64, 72],
    ]);
    const { clips, undo } = await session();
    expect(
      clips.find((clip) => clip.startBeats === range.startBeats)?.kind,
    ).toBe("text");
    expect(undo).toBe("Insert text clip");
    await callZvid("undo");
    await expect.poll(clipRanges).toEqual([[64, 72]]);
  });

  test("Loop loops exactly the range and toggles off; with nothing selected it snaps a bar to the grid", async () => {
    await usePhone();
    await renderApp();
    const beats = await measureBeats();
    await userEvent.keyboard("{Escape}");

    await drawRange(beats, 2.2, 5.8);
    const range = rangeBeats(beats);
    const loop = await findByRole("button", "Loop");
    await tap(loop);
    await expect.poll(async () => (await session()).loop).toEqual(range);
    await expect.poll(selection).toBeNull();
    await expect
      .poll(() => document.querySelector('[aria-label="Selection actions"]'))
      .toBeNull();

    // Tapping it again clears the loop, as its own undo step.
    await tap(loop);
    await expect.poll(async () => (await session()).loop).toBe(null);
    expect((await session()).undo).toBe("Clear loop");

    // With nothing selected, it loops a bar from the playhead, snapped to the
    // grid's half beats.
    await callZvid("set_playhead", { beats: 2.4 });
    await expect
      .poll(async () => (await session()).playheadBeats)
      .toBeCloseTo(2.4, 5);
    await tap(loop);
    await expect
      .poll(async () => (await session()).loop)
      .toEqual({ startBeats: 2.5, endBeats: 6.5 });
  });
});
